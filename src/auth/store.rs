//! What sign-in has to remember, behind an interface of its own: it shares
//! nothing with the content store. Every method is one statement or one fixed
//! batch, so one-time use and revocation cannot race.

use async_trait::async_trait;

/// The store could not answer. Never treated as "not signed in".
#[derive(Debug)]
pub struct StoreError(pub String);
pub type StoreResult<T> = Result<T, StoreError>;

/// The app that started a sign-in, and the only one that can finish it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct AppRequest {
    /// S256 challenge of the verifier that stays in the app.
    pub challenge: String,
    pub state: String,
}

pub struct NewSignIn {
    pub id_hash: String,
    pub state_hash: String,
    pub nonce: String,
    pub verifier: String,
    pub return_to: String,
    pub app: Option<AppRequest>,
    /// Whose start this is, to count by.
    pub client: String,
    /// What a browser that signed in before presents.
    pub marker_hash: Option<String>,
    pub created_at: i64,
    pub expires_at: i64,
}

/// How many sign-ins may start after `since`.
#[derive(Clone, Copy)]
pub struct Allowance {
    pub since: i64,
    /// Everyone together.
    pub total: i64,
    /// All browsers without a marker. Less than `total`: the rest is for those with one.
    pub strangers: i64,
    /// One client without a marker.
    pub each_stranger: i64,
}

/// A sign-in taken out of the store by its callback.
#[derive(Debug, PartialEq, Eq)]
pub struct SignIn {
    pub nonce: String,
    pub verifier: String,
    pub request_id: String,
    pub return_to: String,
    pub app: Option<AppRequest>,
    pub created_at: i64,
}

/// What an approval proved.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Approval {
    pub subject: String,
    pub request_id: String,
    pub receipt_id: String,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SessionKind {
    Browser,
    App,
}

impl SessionKind {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Browser => "browser",
            Self::App => "app",
        }
    }
}

pub struct NewSession {
    pub id: String,
    pub token_hash: String,
    pub created_at: i64,
    pub idle_until: i64,
    pub expires_at: i64,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Session {
    pub id: String,
    pub subject: String,
    pub kind: SessionKind,
    pub created_at: i64,
    pub seen_at: i64,
    pub idle_until: i64,
    pub expires_at: i64,
}

#[async_trait]
pub trait AuthStore: Send + Sync {
    /// Record a sign-in, unless that would exceed the allowance.
    async fn begin(&self, sign_in: NewSignIn, allowance: Allowance) -> StoreResult<bool>;
    /// Know a browser by its marker until `expires_at`. It gives nothing but the
    /// larger allowance.
    async fn remember(&self, marker_hash: &str, expires_at: i64) -> StoreResult<()>;
    /// Bind the issuer's request to a sign-in that has none.
    async fn bind_request(&self, id_hash: &str, request_id: &str) -> StoreResult<bool>;
    /// Take a sign-in, once.
    async fn take(&self, id_hash: &str, state_hash: &str, now: i64) -> StoreResult<Option<SignIn>>;

    /// Where a browser sign-in that was taken after `since` returns to. Its callback
    /// came again: the browser repeats a request whose answer it did not get.
    async fn repeated(
        &self,
        id_hash: &str,
        state_hash: &str,
        since: i64,
    ) -> StoreResult<Option<String>>;

    /// False when this approval already gave a session.
    async fn open_session(&self, approval: &Approval, session: NewSession) -> StoreResult<bool>;
    /// False when this approval was already handed to an app.
    async fn offer(
        &self,
        code_hash: &str,
        challenge: &str,
        approval: &Approval,
        expires_at: i64,
    ) -> StoreResult<bool>;
    /// Turn a handoff into an app session, once.
    async fn redeem(
        &self,
        code_hash: &str,
        challenge: &str,
        session: NewSession,
    ) -> StoreResult<bool>;

    /// The usable session of a token.
    async fn session(&self, token_hash: &str, now: i64) -> StoreResult<Option<Session>>;
    async fn touch(&self, id: &str, now: i64, idle_until: i64) -> StoreResult<()>;
    /// Every session that can still be used, newest first.
    async fn sessions(&self, now: i64) -> StoreResult<Vec<Session>>;
    async fn revoke(&self, id: &str, now: i64) -> StoreResult<bool>;
    /// Revoke every session, and whatever could still become one, and forget every
    /// marker: a lost device could use up the allowance with its own.
    async fn revoke_all(&self, now: i64) -> StoreResult<u64>;
    /// Forget what no longer decides anything.
    async fn prune(&self, now: i64) -> StoreResult<()>;
}
