//! The self-hosted [`AuthStore`]: one SQLite file, apart from all content.

use super::store::{
    Allowance, AppRequest, Approval, AuthStore, NewSession, NewSignIn, Session, SessionKind,
    SignIn, StoreError, StoreResult,
};
use async_trait::async_trait;
use sqlx::{
    Row,
    sqlite::{SqliteConnectOptions, SqliteJournalMode, SqlitePool, SqlitePoolOptions, SqliteRow},
};
use std::path::Path;
use std::time::Duration;

/// How long a finished sign-in is kept: longer than the start budget looks back.
const SIGN_IN_RETENTION: i64 = 3600;

impl From<sqlx::Error> for StoreError {
    fn from(error: sqlx::Error) -> Self {
        Self(error.to_string())
    }
}

pub struct SqliteAuthStore(SqlitePool);

impl SqliteAuthStore {
    pub async fn open(path: &Path) -> Result<Self, String> {
        let say = |error: &dyn std::fmt::Display| format!("sign-in database {path:?}: {error}");
        if !path.is_absolute() {
            return Err(say(&"the path must be absolute"));
        }
        create_private(path).map_err(|error| say(&error))?;
        super::config::check_private(path).map_err(|error| say(&error))?;
        let options = SqliteConnectOptions::new()
            .filename(path)
            .journal_mode(SqliteJournalMode::Wal)
            // A revocation must survive a power cut.
            .synchronous(sqlx::sqlite::SqliteSynchronous::Full)
            .busy_timeout(Duration::from_secs(5));
        let pool = SqlitePoolOptions::new()
            .max_connections(4)
            .acquire_timeout(Duration::from_secs(5))
            .connect_with(options)
            .await
            .map_err(|error| say(&error))?;
        sqlx::raw_sql(include_str!("schema.sql"))
            .execute(&pool)
            .await
            .map_err(|error| say(&error))?;
        Ok(Self(pool))
    }
}

/// Create the file readable by its owner only; SQLite gives its `-wal` and `-shm`
/// files the same mode.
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

fn session_row(row: &SqliteRow) -> Result<Session, sqlx::Error> {
    Ok(Session {
        id: row.try_get("id")?,
        subject: row.try_get("subject")?,
        kind: match row.try_get::<&str, _>("kind")? {
            "app" => SessionKind::App,
            _ => SessionKind::Browser,
        },
        created_at: row.try_get("created_at")?,
        seen_at: row.try_get("seen_at")?,
        idle_until: row.try_get("idle_until")?,
        expires_at: row.try_get("expires_at")?,
    })
}

#[async_trait]
impl AuthStore for SqliteAuthStore {
    async fn begin(&self, sign_in: NewSignIn, allowance: Allowance) -> StoreResult<bool> {
        let (challenge, state) = sign_in.app.map(|app| (app.challenge, app.state)).unzip();
        let done = sqlx::query(
            "INSERT INTO sign_ins (id_hash, state_hash, nonce, verifier, return_to,
                                   app_challenge, app_state, created_at, expires_at,
                                   client, known)
             SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, browser.known
             FROM (SELECT EXISTS (SELECT 1 FROM known_browsers
                                  WHERE marker_hash = ?11 AND expires_at > ?8) AS known) browser
             WHERE (SELECT COUNT(*) FROM sign_ins WHERE created_at > ?12) < ?13
               AND (browser.known
                    OR ((SELECT COUNT(*) FROM sign_ins
                         WHERE created_at > ?12 AND known = 0) < ?14
                        AND (SELECT COUNT(*) FROM sign_ins
                             WHERE created_at > ?12 AND known = 0 AND client = ?10) < ?15))",
        )
        .bind(sign_in.id_hash)
        .bind(sign_in.state_hash)
        .bind(sign_in.nonce)
        .bind(sign_in.verifier)
        .bind(sign_in.return_to)
        .bind(challenge)
        .bind(state)
        .bind(sign_in.created_at)
        .bind(sign_in.expires_at)
        .bind(sign_in.client)
        .bind(sign_in.marker_hash)
        .bind(allowance.since)
        .bind(allowance.total)
        .bind(allowance.strangers)
        .bind(allowance.each_stranger)
        .execute(&self.0)
        .await?;
        Ok(done.rows_affected() == 1)
    }

    async fn remember(&self, marker_hash: &str, expires_at: i64) -> StoreResult<()> {
        sqlx::query("INSERT INTO known_browsers (marker_hash, expires_at) VALUES (?1, ?2)")
            .bind(marker_hash)
            .bind(expires_at)
            .execute(&self.0)
            .await?;
        Ok(())
    }

    async fn bind_request(&self, id_hash: &str, request_id: &str) -> StoreResult<bool> {
        let done = sqlx::query(
            "UPDATE sign_ins SET request_id = ?2
             WHERE id_hash = ?1 AND request_id IS NULL AND used_at IS NULL
               AND revoked_at IS NULL",
        )
        .bind(id_hash)
        .bind(request_id)
        .execute(&self.0)
        .await?;
        Ok(done.rows_affected() == 1)
    }

    async fn take(&self, id_hash: &str, state_hash: &str, now: i64) -> StoreResult<Option<SignIn>> {
        let row = sqlx::query(
            "UPDATE sign_ins SET used_at = ?3
             WHERE id_hash = ?1 AND state_hash = ?2 AND request_id IS NOT NULL
               AND used_at IS NULL AND revoked_at IS NULL AND expires_at > ?3
             RETURNING nonce, verifier, request_id, return_to, app_challenge, app_state,
                       created_at",
        )
        .bind(id_hash)
        .bind(state_hash)
        .bind(now)
        .fetch_optional(&self.0)
        .await?;
        let Some(row) = row else { return Ok(None) };
        let app = Option::zip(
            row.try_get::<Option<String>, _>("app_challenge")?,
            row.try_get::<Option<String>, _>("app_state")?,
        );
        Ok(Some(SignIn {
            nonce: row.try_get("nonce")?,
            verifier: row.try_get("verifier")?,
            request_id: row.try_get("request_id")?,
            return_to: row.try_get("return_to")?,
            app: app.map(|(challenge, state)| AppRequest { challenge, state }),
            created_at: row.try_get("created_at")?,
        }))
    }

    async fn repeated(
        &self,
        id_hash: &str,
        state_hash: &str,
        since: i64,
    ) -> StoreResult<Option<String>> {
        Ok(sqlx::query_scalar::<_, String>(
            "SELECT return_to FROM sign_ins
             WHERE id_hash = ?1 AND state_hash = ?2 AND used_at > ?3
               AND revoked_at IS NULL AND app_challenge IS NULL",
        )
        .bind(id_hash)
        .bind(state_hash)
        .bind(since)
        .fetch_optional(&self.0)
        .await?)
    }

    async fn open_session(&self, approval: &Approval, session: NewSession) -> StoreResult<bool> {
        let done = sqlx::query(
            "INSERT INTO sessions (id, token_hash, subject, kind, request_id, receipt_id,
                                   created_at, seen_at, idle_until, expires_at)
             SELECT ?1, ?2, ?3, 'browser', ?4, ?5, ?6, ?6, ?7, ?8
             WHERE EXISTS (SELECT 1 FROM sign_ins
                           WHERE request_id = ?4 AND used_at IS NOT NULL AND revoked_at IS NULL)
             ON CONFLICT DO NOTHING",
        )
        .bind(session.id)
        .bind(session.token_hash)
        .bind(&approval.subject)
        .bind(&approval.request_id)
        .bind(&approval.receipt_id)
        .bind(session.created_at)
        .bind(session.idle_until)
        .bind(session.expires_at)
        .execute(&self.0)
        .await?;
        Ok(done.rows_affected() == 1)
    }

    async fn offer(
        &self,
        code_hash: &str,
        challenge: &str,
        approval: &Approval,
        expires_at: i64,
    ) -> StoreResult<bool> {
        let done = sqlx::query(
            "INSERT INTO handoffs (code_hash, challenge, subject, request_id, receipt_id,
                                   expires_at)
             SELECT ?1, ?2, ?3, ?4, ?5, ?6
             WHERE EXISTS (SELECT 1 FROM sign_ins
                           WHERE request_id = ?4 AND used_at IS NOT NULL AND revoked_at IS NULL)
             ON CONFLICT DO NOTHING",
        )
        .bind(code_hash)
        .bind(challenge)
        .bind(&approval.subject)
        .bind(&approval.request_id)
        .bind(&approval.receipt_id)
        .bind(expires_at)
        .execute(&self.0)
        .await?;
        Ok(done.rows_affected() == 1)
    }

    async fn redeem(
        &self,
        code_hash: &str,
        challenge: &str,
        session: NewSession,
    ) -> StoreResult<bool> {
        // The handoff is spent by the session it creates: a second attempt
        // conflicts on request_id. A single statement leaves no moment in which
        // the handoff is gone and revoke_all cannot see its session yet.
        let done = sqlx::query(
            "INSERT INTO sessions (id, token_hash, subject, kind, request_id, receipt_id,
                                   created_at, seen_at, idle_until, expires_at)
             SELECT ?3, ?4, subject, 'app', request_id, receipt_id, ?5, ?5, ?6, ?7
             FROM handoffs
             WHERE code_hash = ?1 AND challenge = ?2 AND used_at IS NULL AND expires_at > ?5
             ON CONFLICT DO NOTHING",
        )
        .bind(code_hash)
        .bind(challenge)
        .bind(session.id)
        .bind(session.token_hash)
        .bind(session.created_at)
        .bind(session.idle_until)
        .bind(session.expires_at)
        .execute(&self.0)
        .await?;
        Ok(done.rows_affected() == 1)
    }

    async fn session(&self, token_hash: &str, now: i64) -> StoreResult<Option<Session>> {
        let row = sqlx::query(
            "SELECT id, subject, kind, created_at, seen_at, idle_until, expires_at FROM sessions
             WHERE token_hash = ?1 AND revoked_at IS NULL AND idle_until > ?2 AND expires_at > ?2",
        )
        .bind(token_hash)
        .bind(now)
        .fetch_optional(&self.0)
        .await?;
        Ok(row.as_ref().map(session_row).transpose()?)
    }

    async fn touch(&self, id: &str, now: i64, idle_until: i64) -> StoreResult<()> {
        sqlx::query(
            "UPDATE sessions SET seen_at = ?2, idle_until = MIN(?3, expires_at)
             WHERE id = ?1 AND revoked_at IS NULL AND seen_at < ?2",
        )
        .bind(id)
        .bind(now)
        .bind(idle_until)
        .execute(&self.0)
        .await?;
        Ok(())
    }

    async fn sessions(&self, now: i64) -> StoreResult<Vec<Session>> {
        let rows = sqlx::query(
            "SELECT id, subject, kind, created_at, seen_at, idle_until, expires_at FROM sessions
             WHERE revoked_at IS NULL AND idle_until > ?1 AND expires_at > ?1
             ORDER BY created_at DESC, id",
        )
        .bind(now)
        .fetch_all(&self.0)
        .await?;
        Ok(rows.iter().map(session_row).collect::<Result<_, _>>()?)
    }

    async fn revoke(&self, id: &str, now: i64) -> StoreResult<bool> {
        let done =
            sqlx::query("UPDATE sessions SET revoked_at = ?2 WHERE id = ?1 AND revoked_at IS NULL")
                .bind(id)
                .bind(now)
                .execute(&self.0)
                .await?;
        Ok(done.rows_affected() == 1)
    }

    async fn revoke_all(&self, now: i64) -> StoreResult<u64> {
        let mut batch = self.0.begin().await?;
        for pending in [
            "UPDATE sign_ins SET revoked_at = ?1 WHERE revoked_at IS NULL",
            "UPDATE handoffs SET used_at = ?1 WHERE used_at IS NULL",
        ] {
            sqlx::query(pending).bind(now).execute(&mut *batch).await?;
        }
        let done = sqlx::query("UPDATE sessions SET revoked_at = ?1 WHERE revoked_at IS NULL")
            .bind(now)
            .execute(&mut *batch)
            .await?;
        sqlx::query("DELETE FROM known_browsers")
            .execute(&mut *batch)
            .await?;
        batch.commit().await?;
        Ok(done.rows_affected())
    }

    async fn prune(&self, now: i64) -> StoreResult<()> {
        // A session row outlives its handoff, or the handoff could be used again.
        for (statement, before) in [
            ("DELETE FROM handoffs WHERE expires_at < ?1", now),
            ("DELETE FROM known_browsers WHERE expires_at < ?1", now),
            (
                "DELETE FROM sign_ins WHERE expires_at < ?1",
                now - SIGN_IN_RETENTION,
            ),
            (
                "DELETE FROM sessions WHERE expires_at < ?1",
                now - SIGN_IN_RETENTION,
            ),
        ] {
            sqlx::query(statement).bind(before).execute(&self.0).await?;
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    async fn store() -> (tempfile::TempDir, SqliteAuthStore) {
        let dir = tempfile::tempdir().unwrap();
        let store = SqliteAuthStore::open(&dir.path().join("auth.sqlite"))
            .await
            .unwrap();
        (dir, store)
    }
    const ANY: Allowance = Allowance {
        since: 0,
        total: 99,
        strangers: 99,
        each_stranger: 99,
    };
    fn sign_in(id: &str, now: i64) -> NewSignIn {
        NewSignIn {
            id_hash: id.into(),
            state_hash: format!("{id}-state"),
            nonce: "nonce".into(),
            verifier: "verifier".into(),
            return_to: "/".into(),
            app: None,
            client: id.into(),
            marker_hash: None,
            created_at: now,
            expires_at: now + 660,
        }
    }
    fn approval(id: &str) -> Approval {
        Approval {
            subject: "owner".into(),
            request_id: format!("{id}-request"),
            receipt_id: format!("{id}-receipt"),
        }
    }
    /// A sign-in that its callback has taken, and what its issuer then approves.
    async fn approved(store: &SqliteAuthStore, id: &str) -> Approval {
        let approval = approval(id);
        assert!(store.begin(sign_in(id, 1000), ANY).await.unwrap());
        assert!(store.bind_request(id, &approval.request_id).await.unwrap());
        let taken = store.take(id, &format!("{id}-state"), 1000).await.unwrap();
        assert_eq!(taken.unwrap().request_id, approval.request_id);
        approval
    }
    fn new_session(id: &str, now: i64) -> NewSession {
        NewSession {
            id: id.into(),
            token_hash: format!("{id}-token"),
            created_at: now,
            idle_until: now + 100,
            expires_at: now + 300,
        }
    }

    #[tokio::test]
    async fn a_sign_in_is_taken_once_by_its_own_state_and_in_time() {
        let (_dir, store) = store().await;
        assert!(store.begin(sign_in("a", 1000), ANY).await.unwrap());
        // Nothing can be taken before the issuer accepted the request.
        assert_eq!(store.take("a", "a-state", 1001).await.unwrap(), None);
        assert!(store.bind_request("a", "request").await.unwrap());
        assert!(!store.bind_request("a", "other").await.unwrap());
        assert_eq!(store.take("a", "wrong", 1001).await.unwrap(), None);
        assert_eq!(store.take("a", "a-state", 1660).await.unwrap(), None);
        let taken = store.take("a", "a-state", 1001).await.unwrap().unwrap();
        assert_eq!(taken.request_id, "request");
        assert_eq!(store.take("a", "a-state", 1001).await.unwrap(), None);
    }

    #[tokio::test]
    async fn a_taken_browser_sign_in_is_known_for_a_short_time() {
        let (_dir, store) = store().await;
        assert!(store.begin(sign_in("a", 1000), ANY).await.unwrap());
        assert!(store.bind_request("a", "request").await.unwrap());
        // Not taken yet: this is the first callback.
        assert_eq!(store.repeated("a", "a-state", 0).await.unwrap(), None);
        store.take("a", "a-state", 1001).await.unwrap().unwrap();
        let back = store.repeated("a", "a-state", 900).await.unwrap();
        assert!(back.is_some());
        assert_eq!(store.repeated("a", "wrong", 900).await.unwrap(), None);
        assert_eq!(store.repeated("a", "a-state", 1001).await.unwrap(), None);
        store.revoke_all(1004).await.unwrap();
        assert_eq!(store.repeated("a", "a-state", 900).await.unwrap(), None);
    }

    #[tokio::test]
    async fn strangers_leave_part_of_the_allowance_to_known_browsers() {
        let (_dir, store) = store().await;
        store.remember("mine", 5000).await.unwrap();
        let start = async |id: &str, client: &str, marker: Option<&str>, now: i64| {
            let sign_in = NewSignIn {
                client: client.into(),
                marker_hash: marker.map(Into::into),
                ..sign_in(id, now)
            };
            let allowance = Allowance {
                since: now - 300,
                total: 4,
                strangers: 3,
                each_stranger: 2,
            };
            store.begin(sign_in, allowance).await.unwrap()
        };
        // One address cannot take everything from the other strangers,
        assert!(start("a1", "a", None, 1000).await);
        assert!(start("a2", "a", None, 1000).await);
        assert!(!start("a3", "a", None, 1000).await);
        assert!(start("b1", "b", None, 1001).await);
        // nor all of them from a browser that signed in before, wherever it is.
        assert!(!start("c1", "c", None, 1001).await);
        assert!(!start("c2", "c", Some("made up"), 1001).await);
        assert!(start("k1", "a", Some("mine"), 1001).await);
        // The issuer never sees more than the total.
        assert!(!start("k2", "a", Some("mine"), 1001).await);
        assert!(!start("d1", "d", None, 1299).await);
        // Asking again and again while refused does not extend anything.
        assert!(start("d2", "d", None, 1300).await);

        // A known browser may use all of it, but not for ever.
        for id in ["k3", "k4", "k5", "k6"] {
            assert!(start(id, "a", Some("mine"), 3000).await, "{id}");
        }
        assert!(!start("k7", "a", Some("mine"), 3000).await);
        assert!(!start("e1", "e", None, 3000).await);
        for id in ["f1", "f2", "f3"] {
            assert!(start(id, id, None, 5000).await);
        }
        assert!(!start("k8", "k", Some("mine"), 5000).await);
        // Revoking everything forgets it, too.
        store.remember("new", 9000).await.unwrap();
        store.revoke_all(5000).await.unwrap();
        assert!(!start("k9", "k", Some("new"), 5000).await);
    }

    #[tokio::test]
    async fn concurrent_use_of_one_handoff_gives_one_session() {
        let (_dir, store) = store().await;
        let a = approved(&store, "a").await;
        assert!(store.offer("code", "challenge", &a, 1060).await.unwrap());
        assert!(!store.offer("code2", "challenge", &a, 1060).await.unwrap());
        assert!(
            !store
                .redeem("code", "wrong", new_session("x", 1000))
                .await
                .unwrap()
        );
        assert!(
            !store
                .redeem("code", "challenge", new_session("x", 1060))
                .await
                .unwrap()
        );
        let attempts = futures_util::future::join_all((0..8).map(|n| {
            let store = &store;
            async move {
                store
                    .redeem("code", "challenge", new_session(&format!("s{n}"), 1000))
                    .await
                    .unwrap()
            }
        }))
        .await;
        assert_eq!(attempts.iter().filter(|won| **won).count(), 1);
        let sessions = store.sessions(1000).await.unwrap();
        assert_eq!(sessions.len(), 1);
        assert_eq!(sessions[0].kind, SessionKind::App);
        assert_eq!(sessions[0].subject, "owner");
        // Signing out does not make the handoff usable again.
        assert!(store.revoke(&sessions[0].id, 1001).await.unwrap());
        assert!(
            !store
                .redeem("code", "challenge", new_session("y", 1002))
                .await
                .unwrap()
        );
    }

    #[tokio::test]
    async fn sessions_end_by_idleness_age_and_revocation() {
        let (_dir, store) = store().await;
        let a = approved(&store, "a").await;
        assert!(
            store
                .open_session(&a, new_session("a", 1000))
                .await
                .unwrap()
        );
        assert!(
            !store
                .open_session(&a, new_session("b", 1000))
                .await
                .unwrap()
        );
        assert!(store.session("a-token", 1099).await.unwrap().is_some());
        assert!(store.session("a-token", 1100).await.unwrap().is_none());
        // Use extends the idle limit, never the absolute one.
        store.touch("a", 1090, 9999).await.unwrap();
        assert!(store.session("a-token", 1299).await.unwrap().is_some());
        assert!(store.session("a-token", 1300).await.unwrap().is_none());
        assert!(store.revoke("a", 1200).await.unwrap());
        assert!(!store.revoke("a", 1201).await.unwrap());
        assert!(store.session("a-token", 1200).await.unwrap().is_none());
    }

    #[tokio::test]
    async fn revoking_everything_also_ends_what_is_under_way() {
        let (_dir, store) = store().await;
        assert!(store.begin(sign_in("a", 1000), ANY).await.unwrap());
        assert!(store.bind_request("a", "request").await.unwrap());
        assert!(
            store
                .offer("code", "challenge", &approved(&store, "b").await, 1060)
                .await
                .unwrap()
        );
        assert!(
            store
                .open_session(&approved(&store, "c").await, new_session("c", 1000))
                .await
                .unwrap()
        );
        assert_eq!(store.revoke_all(1001).await.unwrap(), 1);
        assert!(store.take("a", "a-state", 1002).await.unwrap().is_none());
        assert!(
            !store
                .redeem("code", "challenge", new_session("b", 1002))
                .await
                .unwrap()
        );
        assert!(store.sessions(1002).await.unwrap().is_empty());
    }

    #[tokio::test]
    async fn revoking_everything_also_ends_a_sign_in_that_waits_for_the_issuer() {
        let (_dir, store) = store().await;
        let browser = approved(&store, "a").await;
        let app = approved(&store, "b").await;
        // In the very second in which they started.
        store.revoke_all(1000).await.unwrap();
        assert!(
            !store
                .open_session(&browser, new_session("a", 1000))
                .await
                .unwrap()
        );
        assert!(!store.offer("code", "challenge", &app, 1060).await.unwrap());
        // Signing in again works at once.
        let next = approved(&store, "c").await;
        assert!(
            store
                .open_session(&next, new_session("c", 1000))
                .await
                .unwrap()
        );
        // An approval of no known sign-in gives nothing either.
        assert!(
            !store
                .open_session(&approval("x"), new_session("x", 1000))
                .await
                .unwrap()
        );
    }

    #[tokio::test]
    async fn the_file_is_private_and_keeps_revocations_across_a_restart() {
        let (dir, store) = store().await;
        let path = dir.path().join("auth.sqlite");
        assert!(
            store
                .open_session(&approved(&store, "a").await, new_session("a", 1000))
                .await
                .unwrap()
        );
        store.revoke_all(1001).await.unwrap();
        drop(store);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt as _;
            let mode = std::fs::metadata(&path).unwrap().permissions().mode();
            assert_eq!(mode & 0o777, 0o600);
        }
        let store = SqliteAuthStore::open(&path).await.unwrap();
        assert!(store.session("a-token", 1002).await.unwrap().is_none());
        store.prune(1_000_000).await.unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt as _;
            std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o644)).unwrap();
            assert!(SqliteAuthStore::open(&path).await.is_err());
        }
        assert!(
            SqliteAuthStore::open(Path::new("auth.sqlite"))
                .await
                .is_err()
        );
    }
}
