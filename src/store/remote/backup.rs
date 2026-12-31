use super::*;
use crate::store::db::{Db, generated, lists};
use sqlx::{ConnectOptions, sqlite::SqliteConnectOptions};

const TABLES: [&str; 13] = [
    "server_state",
    "books",
    "renditions",
    "editions",
    "chapters",
    "assets",
    "speech_policy",
    "speech_jobs",
    "progress",
    "settings",
    "library_state",
    "library_history",
    "usage_day",
];

// All identifiers come from the local schema and the fixed table list. Never
// interpolate keys from a response, including generated columns like state.
async fn columns(db: &Db, table: &'static str) -> Result<Vec<String>, String> {
    let rows: Vec<(String,)> = db
        .rows(generated(
            table,
            format!("SELECT name FROM pragma_table_info('{table}') ORDER BY cid"),
            vec![],
        ))
        .await?;
    Ok(rows.into_iter().map(|(name,)| name).collect())
}

pub(super) async fn rows(db: &Db, table: &'static str) -> Result<Vec<Value>, String> {
    let fields = columns(db, table)
        .await?
        .iter()
        .map(|k| format!("'{k}',{k}"))
        .collect::<Vec<_>>()
        .join(",");
    let rows: Vec<(String,)> = db
        .rows(generated(
            table,
            format!("SELECT json_object({fields}) FROM {table}"),
            vec![],
        ))
        .await?;
    rows.into_iter()
        .map(|(s,)| serde_json::from_str(&s).map_err(error))
        .collect()
}

async fn restore(db: &Db, table: &'static str, rows: Vec<Value>) -> Result<(), String> {
    let names = columns(db, table).await?;
    for row in &rows {
        if !names.iter().all(|n| row.get(n).is_some())
            || row.as_object().is_none_or(|o| {
                o.keys()
                    .any(|n| !(names.contains(n) || table == "editions" && n == "state"))
            })
        {
            return Err(format!("unexpected {table} schema"));
        }
    }
    let fields = names
        .iter()
        .map(|k| format!("value ->> '{k}'"))
        .collect::<Vec<_>>()
        .join(",");
    let sql = format!(
        "INSERT INTO {table} ({}) SELECT {fields} FROM json_each(?1)",
        names.join(",")
    );
    let mut batch = vec![generated(table, format!("DELETE FROM {table}"), vec![])];
    for list in lists(rows) {
        batch.push(generated(table, sql.clone(), vec![list.into()]));
    }
    db.batch(batch).await?;
    Ok(())
}

pub(super) async fn copy(r: &Remote, file: &Path) -> Result<(), String> {
    let temp =
        tempfile::NamedTempFile::new_in(file.parent().unwrap_or(Path::new("."))).map_err(error)?;
    let db = Db::open(temp.path()).await?;
    // There is no snapshot handle. Bracket one read of the volatile counters
    // with two identical ordered collections, including jobs and reader state
    // whose changes need not advance content_epoch. Fail closed on churn.
    let mut digests = vec![];
    for table in TABLES {
        let rows = r.table(table).await?;
        if table == "usage_day" && rows.len() >= 250 {
            return Err("usage counters exceed a single page".into());
        }
        digests.push(blake3::hash(&serde_json::to_vec(&rows).map_err(error)?));
        restore(&db, table, rows).await?;
    }
    for (table, hash) in TABLES.into_iter().zip(digests).rev().skip(1) {
        if blake3::hash(&serde_json::to_vec(&r.table(table).await?).map_err(error)?) != hash {
            return Err(format!("{table} changed during backup; retry"));
        }
    }
    db.close().await?;
    verify(temp.path()).await?;
    temp.persist_noclobber(file).map_err(error)?;
    Ok(())
}

pub(super) async fn verify(file: &Path) -> Result<(), String> {
    let mut c = SqliteConnectOptions::new()
        .filename(file)
        .read_only(true)
        .connect()
        .await
        .map_err(error)?;
    let version: i64 = sqlx::query_scalar("PRAGMA user_version")
        .fetch_one(&mut c)
        .await
        .map_err(error)?;
    let integrity: String = sqlx::query_scalar("PRAGMA integrity_check")
        .fetch_one(&mut c)
        .await
        .map_err(error)?;
    let state: i64 =
        sqlx::query_scalar("SELECT count(*) FROM server_state WHERE id=1 AND batch_ok=0")
            .fetch_one(&mut c)
            .await
            .map_err(error)?;
    if version != crate::store::migrate::SCHEMA_VERSION
        || state != 1
        || integrity != "ok"
        || sqlx::query("PRAGMA foreign_key_check")
            .fetch_optional(&mut c)
            .await
            .map_err(error)?
            .is_some()
    {
        return Err("backup verification failed".into());
    }
    for table in TABLES {
        sqlx::query(sqlx::AssertSqlSafe(format!(
            "SELECT * FROM {table} LIMIT 1"
        )))
        .fetch_optional(&mut c)
        .await
        .map_err(error)?;
    }
    println!("verified {} shared tables", TABLES.len());
    Ok(())
}
