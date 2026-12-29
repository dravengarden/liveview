//! The SQLite file: opening and migrating it, the named statements of
//! `sql/queries.sql`, and the one way to write.
//!
//! The same statements run on Cloudflare D1, which has no interactive
//! transaction. So nothing here offers one: a write is a [`Db::batch`], applied
//! as a whole or not at all, with no read in between.

use std::borrow::Cow;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;
use std::time::Duration;

use sqlx::sqlite::{
    SqliteArguments, SqliteConnectOptions, SqliteConnection, SqliteJournalMode, SqlitePool,
    SqlitePoolOptions, SqliteRow, SqliteSynchronous,
};
use sqlx::{Arguments, AssertSqlSafe, ConnectOptions, FromRow, Row, TypeInfo, ValueRef};

const SCHEMA: &str = include_str!("sql/schema.sql");
const TRANSITION: &str = include_str!("sql/transition.sql");
const QUERIES: &str = include_str!("sql/queries.sql");

/// `PRAGMA user_version` of a file with the current schema.
const SCHEMA_VERSION: i64 = 1;

/// The largest list that one JSON parameter carries; D1 refuses 2 MB.
const LIST_BYTES: usize = 1_500_000;

fn queries() -> &'static HashMap<&'static str, &'static str> {
    static PARSED: OnceLock<HashMap<&'static str, &'static str>> = OnceLock::new();
    PARSED.get_or_init(|| {
        QUERIES
            .split("-- name: ")
            .skip(1)
            .map(|part| {
                let (head, sql) = part.split_once('\n').expect("a statement after its name");
                let name = head.split_whitespace().next().expect("a statement name");
                (name, sql)
            })
            .collect()
    })
}

/// One parameter of a statement.
#[derive(Clone, Debug, PartialEq)]
pub enum Value {
    Null,
    Int(i64),
    Real(f64),
    Text(String),
}

impl From<i64> for Value {
    fn from(value: i64) -> Self {
        Self::Int(value)
    }
}
impl From<i32> for Value {
    fn from(value: i32) -> Self {
        Self::Int(value.into())
    }
}
impl From<bool> for Value {
    fn from(value: bool) -> Self {
        Self::Int(value.into())
    }
}
impl From<f64> for Value {
    fn from(value: f64) -> Self {
        Self::Real(value)
    }
}
impl From<&str> for Value {
    fn from(value: &str) -> Self {
        Self::Text(value.to_owned())
    }
}
impl From<&String> for Value {
    fn from(value: &String) -> Self {
        Self::Text(value.clone())
    }
}
impl From<String> for Value {
    fn from(value: String) -> Self {
        Self::Text(value)
    }
}
impl From<&Option<String>> for Value {
    fn from(value: &Option<String>) -> Self {
        value.as_ref().into()
    }
}
impl<T: Into<Value>> From<Option<T>> for Value {
    fn from(value: Option<T>) -> Self {
        value.map_or(Self::Null, Into::into)
    }
}

/// A named statement of `sql/queries.sql` with its parameters, in order.
#[derive(Clone, Debug)]
pub struct Statement {
    name: &'static str,
    sql: Cow<'static, str>,
    values: Vec<Value>,
}

/// A statement made by the program from its own names, for `name`'s table.
pub(super) fn generated(name: &'static str, sql: String, values: Vec<Value>) -> Statement {
    Statement {
        name,
        sql: sql.into(),
        values,
    }
}

/// The statement called `name`. A name that `queries.sql` does not have is a
/// programming error.
pub fn statement(name: &'static str) -> Statement {
    let sql = queries().get(name);
    Statement {
        name,
        sql: Cow::Borrowed(sql.unwrap_or_else(|| panic!("no statement called {name}"))),
        values: Vec::new(),
    }
}

impl Statement {
    pub fn bind(mut self, value: impl Into<Value>) -> Self {
        self.values.push(value.into());
        self
    }

    /// Bind the four parts of a chapter's key.
    pub fn chapter(self, book: &str, rendition: &str, lang: &str, path: &str) -> Self {
        self.bind(book).bind(rendition).bind(lang).bind(path)
    }

    fn parts(self) -> Result<(AssertSqlSafe<String>, SqliteArguments), String> {
        let mut arguments = SqliteArguments::default();
        for value in self.values {
            match value {
                Value::Null => arguments.add(None::<String>),
                Value::Int(value) => arguments.add(value),
                Value::Real(value) => arguments.add(value),
                Value::Text(value) => arguments.add(value),
            }
            .map_err(|error| format!("{}: {error}", self.name))?;
        }
        // Only this program's own text is in it; every value is a parameter.
        Ok((AssertSqlSafe(self.sql.into_owned()), arguments))
    }
}

/// Split rows into JSON lists that each fit into one parameter. No rows give no
/// list, so a statement without work is not sent at all.
pub fn lists(rows: impl IntoIterator<Item = serde_json::Value>) -> Vec<String> {
    let mut lists = Vec::new();
    let mut list = String::new();
    for row in rows {
        let row = row.to_string();
        if !list.is_empty() && list.len() + row.len() + 2 > LIST_BYTES {
            list.push(']');
            lists.push(std::mem::take(&mut list));
        }
        list.push(if list.is_empty() { '[' } else { ',' });
        list.push_str(&row);
    }
    if !list.is_empty() {
        list.push(']');
        lists.push(list);
    }
    lists
}

/// One SQLite file. Readers never wait: writes go through one connection of
/// their own, and another process that writes is waited for.
#[derive(Clone)]
pub struct Db {
    path: PathBuf,
    read: SqlitePool,
    write: SqlitePool,
}

impl Db {
    /// Open the file, create it when it is missing, and bring its schema up to
    /// date. The directory must exist.
    pub async fn open(path: &Path) -> Result<Self, String> {
        let say = |error: &dyn std::fmt::Display| format!("database {}: {error}", path.display());
        create_private(path).map_err(|error| say(&error))?;
        let pool = |connections| {
            SqlitePoolOptions::new()
                .max_connections(connections)
                .connect_with(options(path))
        };
        // The writer comes first: the readers then find a migrated file.
        let write = pool(1).await.map_err(|error| say(&error))?;
        let db = Self {
            path: path.to_owned(),
            read: write.clone(),
            write,
        };
        db.migrate().await.map_err(|error| say(&error))?;
        let read = pool(8).await.map_err(|error| say(&error))?;
        Ok(Self { read, ..db })
    }

    /// `BEGIN IMMEDIATE` lets one process migrate while the others wait.
    async fn migrate(&self) -> Result<(), String> {
        let mut tx = self
            .write
            .begin_with("BEGIN IMMEDIATE")
            .await
            .map_err(|error| error.to_string())?;
        let version: i64 = sqlx::query_scalar("PRAGMA user_version")
            .fetch_one(&mut *tx)
            .await
            .map_err(|error| error.to_string())?;
        if version == SCHEMA_VERSION {
            return Ok(());
        }
        if version != 0 {
            return Err(format!(
                "schema version {version}, and this program knows {SCHEMA_VERSION}"
            ));
        }
        for script in [SCHEMA, TRANSITION, "PRAGMA user_version = 1"] {
            sqlx::raw_sql(script)
                .execute(&mut *tx)
                .await
                .map_err(|error| error.to_string())?;
        }
        tx.commit().await.map_err(|error| error.to_string())
    }

    /// The directory of the file.
    pub fn dir(&self) -> &Path {
        self.path.parent().unwrap_or(Path::new("."))
    }

    pub async fn rows<T>(&self, statement: Statement) -> Result<Vec<T>, String>
    where
        T: for<'r> FromRow<'r, SqliteRow> + Send + Unpin,
    {
        let name = statement.name;
        let (sql, arguments) = statement.parts()?;
        sqlx::query_as_with(sql, arguments)
            .fetch_all(&self.read)
            .await
            .map_err(|error| format!("{name}: {error}"))
    }

    pub async fn row<T>(&self, statement: Statement) -> Result<Option<T>, String>
    where
        T: for<'r> FromRow<'r, SqliteRow> + Send + Unpin,
    {
        let name = statement.name;
        let (sql, arguments) = statement.parts()?;
        sqlx::query_as_with(sql, arguments)
            .fetch_optional(&self.read)
            .await
            .map_err(|error| format!("{name}: {error}"))
    }

    /// All rows as they are stored, whatever their types.
    pub(super) async fn values(&self, statement: Statement) -> Result<Vec<Vec<Value>>, String> {
        let name = statement.name;
        let say = |error: sqlx::Error| format!("{name}: {error}");
        let (sql, arguments) = statement.parts()?;
        let rows = sqlx::query_with(sql, arguments)
            .fetch_all(&self.read)
            .await
            .map_err(say)?;
        let value = |row: &SqliteRow, n: usize| {
            let raw = row.try_get_raw(n)?;
            if raw.is_null() {
                return Ok(Value::Null);
            }
            Ok(match raw.type_info().name() {
                "INTEGER" => Value::Int(row.try_get_unchecked(n)?),
                "REAL" => Value::Real(row.try_get_unchecked(n)?),
                _ => Value::Text(row.try_get_unchecked(n)?),
            })
        };
        rows.iter()
            .map(|row| (0..row.len()).map(|n| value(row, n)).collect())
            .collect::<Result<_, _>>()
            .map_err(say)
    }

    /// Apply the statements in order, all or nothing. Returns how many rows each
    /// one changed; rows that a foreign key removed are not counted.
    pub async fn batch(&self, statements: Vec<Statement>) -> Result<Vec<u64>, String> {
        let mut tx = self
            .write
            .begin_with("BEGIN IMMEDIATE")
            .await
            .map_err(|error| format!("begin: {error}"))?;
        let mut changes = Vec::with_capacity(statements.len());
        for statement in statements {
            let name = statement.name;
            let (sql, arguments) = statement.parts()?;
            let done = sqlx::query_with(sql, arguments)
                .execute(&mut *tx)
                .await
                .map_err(|error| format!("{name}: {error}"))?;
            changes.push(done.rows_affected());
        }
        tx.commit()
            .await
            .map_err(|error| format!("commit: {error}"))?;
        Ok(changes)
    }

    /// One writing statement; how many rows it changed.
    pub async fn execute(&self, statement: Statement) -> Result<u64, String> {
        Ok(self.batch(vec![statement]).await?.iter().sum())
    }

    /// One writing statement that returns the row it changed, if any.
    pub async fn returning<T>(&self, statement: Statement) -> Result<Option<T>, String>
    where
        T: for<'r> FromRow<'r, SqliteRow> + Send + Unpin,
    {
        let name = statement.name;
        let (sql, arguments) = statement.parts()?;
        // All rows, not the first: SQLite finishes a write when it is read out.
        let mut rows: Vec<T> = sqlx::query_as_with(sql, arguments)
            .fetch_all(&self.write)
            .await
            .map_err(|error| format!("{name}: {error}"))?;
        Ok(rows.pop())
    }

    /// A connection of its own that sees when any other one has written.
    pub async fn watch(&self) -> Result<Watch, String> {
        let mut connection = options(&self.path)
            .connect()
            .await
            .map_err(|error| error.to_string())?;
        let version = data_version(&mut connection).await?;
        Ok(Watch {
            connection,
            version,
        })
    }

    /// Problems that SQLite itself finds in the file.
    pub async fn check(&self) -> Result<Vec<String>, String> {
        let mut problems = Vec::new();
        for pragma in ["PRAGMA integrity_check", "PRAGMA foreign_key_check"] {
            let rows = sqlx::query(pragma)
                .fetch_all(&self.read)
                .await
                .map_err(|error| format!("{pragma}: {error}"))?;
            problems.extend(
                rows.iter()
                    .map(|row| row.try_get(0).unwrap_or_else(|_| "unreadable".to_owned()))
                    .filter(|problem: &String| problem != "ok")
                    .map(|problem| format!("{pragma}: {problem}")),
            );
        }
        Ok(problems)
    }

    /// Finish all writes into the one file and close it.
    pub async fn close(self) -> Result<(), String> {
        self.read.close().await;
        sqlx::query("PRAGMA wal_checkpoint(TRUNCATE)")
            .execute(&self.write)
            .await
            .map_err(|error| format!("checkpoint: {error}"))?;
        self.write.close().await;
        Ok(())
    }

    /// Take every connection for reading, so that all other reads wait.
    #[cfg(test)]
    pub async fn all_readers(&self) -> Vec<sqlx::pool::PoolConnection<sqlx::Sqlite>> {
        let mut readers = Vec::new();
        for _ in 0..self.read.options().get_max_connections() {
            readers.push(self.read.acquire().await.unwrap());
        }
        readers
    }

    #[cfg(test)]
    pub fn pool(&self) -> &SqlitePool {
        &self.write
    }
}

/// See [`Db::watch`].
pub struct Watch {
    connection: SqliteConnection,
    version: i64,
}

impl Watch {
    /// Whether another connection has written since the last call.
    pub async fn changed(&mut self) -> Result<bool, String> {
        let version = data_version(&mut self.connection).await?;
        Ok(std::mem::replace(&mut self.version, version) != version)
    }
}

async fn data_version(connection: &mut SqliteConnection) -> Result<i64, String> {
    sqlx::query_scalar("PRAGMA data_version")
        .fetch_one(connection)
        .await
        .map_err(|error| format!("data_version: {error}"))
}

fn options(path: &Path) -> SqliteConnectOptions {
    SqliteConnectOptions::new()
        .filename(path)
        .journal_mode(SqliteJournalMode::Wal)
        // A reading position that was acknowledged survives a power cut.
        .synchronous(SqliteSynchronous::Full)
        .foreign_keys(true)
        .busy_timeout(Duration::from_secs(5))
}

/// Create the file for its owner only; SQLite gives its `-wal` and `-shm` files
/// the same mode.
fn create_private(path: &Path) -> std::io::Result<()> {
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    match options.open(path) {
        Err(error) if error.kind() != std::io::ErrorKind::AlreadyExists => Err(error),
        _ => Ok(()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    async fn open() -> (tempfile::TempDir, Db) {
        let dir = tempfile::tempdir().unwrap();
        let db = Db::open(&dir.path().join("liveview.db")).await.unwrap();
        (dir, db)
    }

    #[tokio::test]
    async fn every_statement_fits_the_schema() {
        let (_dir, db) = open().await;
        assert_eq!(
            queries().len(),
            QUERIES.matches("-- name: ").count(),
            "every name is used once"
        );
        for (name, sql) in queries() {
            sqlx::raw_sql(sqlx::AssertSqlSafe(format!("EXPLAIN {}", strip(sql))))
                .execute(db.pool())
                .await
                .unwrap_or_else(|error| panic!("{name}: {error}"));
        }
    }

    /// The statement without comment lines, which belong to the next one.
    fn strip(sql: &str) -> String {
        sql.lines()
            .filter(|line| !line.starts_with("--"))
            .collect::<Vec<_>>()
            .join("\n")
    }

    #[tokio::test]
    async fn an_error_undoes_the_whole_batch() {
        let (_dir, db) = open().await;
        let put = |key: &str| statement("settings_put").bind(key).bind("on").bind(1);
        let failed = db
            .batch(vec![
                put("kept.out"),
                statement("progress_put").bind("book/01.md"),
            ])
            .await;
        assert!(failed.unwrap_err().starts_with("progress_put: "));
        let rows: Vec<(String,)> = db.rows(statement("settings")).await.unwrap();
        assert!(rows.is_empty());
        assert_eq!(db.batch(vec![put("a"), put("b")]).await.unwrap(), [1, 1]);
    }

    #[tokio::test]
    async fn a_file_is_reopened_private_and_a_newer_one_is_refused() {
        let (dir, db) = open().await;
        let path = dir.path().join("liveview.db");
        db.close().await.unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(&path).unwrap().permissions().mode();
            assert_eq!(mode & 0o777, 0o600);
        }
        let db = Db::open(&path).await.unwrap();
        assert!(db.check().await.unwrap().is_empty());
        sqlx::raw_sql("PRAGMA user_version = 2")
            .execute(db.pool())
            .await
            .unwrap();
        db.close().await.unwrap();
        let refused = Db::open(&path).await.err().unwrap();
        assert!(refused.contains("schema version 2"), "{refused}");
    }

    #[tokio::test]
    async fn a_watch_sees_the_writes_of_others() {
        let (dir, db) = open().await;
        let mut watch = db.watch().await.unwrap();
        assert!(!watch.changed().await.unwrap());
        let other = Db::open(&dir.path().join("liveview.db")).await.unwrap();
        let put = statement("settings_put").bind("a").bind("b").bind(1);
        other.execute(put).await.unwrap();
        assert!(watch.changed().await.unwrap());
        assert!(!watch.changed().await.unwrap());
    }

    #[test]
    fn lists_stay_below_the_parameter_limit() {
        assert!(lists([]).is_empty());
        let rows = (0..40).map(|n| serde_json::json!([n, "x".repeat(100_000)]));
        let lists = lists(rows);
        assert!(lists.len() > 1 && lists.iter().all(|list| list.len() <= LIST_BYTES));
        let read: Vec<i64> = lists
            .iter()
            .flat_map(|list| serde_json::from_str::<Vec<(i64, String)>>(list).unwrap())
            .map(|(n, _)| n)
            .collect();
        assert_eq!(read, (0..40).collect::<Vec<_>>());
    }
}
