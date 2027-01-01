//! Optional sign-in with Cardea (specs/architecture/sign-in.md).
//!
//! [`Auth`] owns the flow and the sessions. It knows no HTTP server, clock or
//! database: callers pass the time, and the issuer and the store are interfaces.
//! `http::sign_in` puts it on the wire.

mod cardea;
pub(crate) mod config;
mod hybrid;
mod issuer;
#[cfg(test)]
pub(crate) mod local_issuer;
mod proxies;
mod sqlite;
mod store;

pub(crate) use cardea::escape;
pub(crate) use config::Config;
pub(crate) use store::{AppRequest, Session, SessionKind, StoreError};

use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use cardea::{Client, Expected, random_id, sha256};
use hybrid::decode_exact;
use issuer::{HttpIssuer, Issuer};
use proxies::Proxies;
use store::{Allowance, Approval, AuthStore, NewSession, NewSignIn, SignIn};

/// The issuer keeps a request for 300 s and an opened one for up to 300 s more.
pub(crate) const SIGN_IN_LIFETIME: i64 = 660;
/// The issuer blocks an application that keeps asking for more than it allows, and
/// anyone can press "sign in". So stay below its limit of five in five minutes.
const START_WINDOW: i64 = 300;
const START_LIMIT: i64 = 4;
/// On a public address strangers press it too. One address gets two starts, so that
/// one of them cannot keep out a new device; all strangers together get three, so that
/// one is always left for the browsers that signed in before.
const STRANGERS_LIMIT: i64 = 3;
const EACH_STRANGER_LIMIT: i64 = 2;
/// How long a browser is known after a sign-in: the most that browsers keep a cookie.
pub(crate) const MARKER_LIFETIME: i64 = 400 * 86_400;
/// How long the app has to collect its session after the browser finished.
const HANDOFF_LIFETIME: i64 = 60;
/// How long the browser that finished a sign-in may ask for its outcome again.
const REPEAT_WINDOW: i64 = 120;
/// How often a repeated callback looks for the session that the first one is opening.
const REPEAT_TRIES: u32 = 8;
const REPEAT_PAUSE: std::time::Duration = std::time::Duration::from_millis(750);
/// Write a session's last use at most this often.
const TOUCH_INTERVAL: i64 = 3600;

/// Why a sign-in did not finish. Each one has its own message in the reader.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Failure {
    /// Too many sign-ins were started; wait.
    Busy,
    /// The issuer or the store did not answer.
    Unavailable,
    /// The sign-in is too old, was already used, or began in another browser.
    Expired,
    /// The issuer reported that the owner said no.
    Denied,
    /// The answer did not check out, or this person may not sign in here.
    Refused,
}

impl Failure {
    pub(crate) const fn as_str(self) -> &'static str {
        match self {
            Self::Busy => "busy",
            Self::Unavailable => "unavailable",
            Self::Expired => "expired",
            Self::Denied => "denied",
            Self::Refused => "refused",
        }
    }
}

impl From<StoreError> for Failure {
    fn from(error: StoreError) -> Self {
        tracing::error!(name: "sign_in.store_failed", error = %error.0, "sign-in store failed");
        Self::Unavailable
    }
}

/// Who starts a sign-in, to count by.
pub(crate) struct Starter<'a> {
    pub(crate) client: String,
    /// The marker of an earlier sign-in, as the browser presents it.
    pub(crate) marker: Option<&'a str>,
}

/// A started sign-in: the ID that binds it to this browser, and where to go.
pub(crate) struct Started {
    pub(crate) id: String,
    pub(crate) authorize_url: String,
}

/// A finished sign-in.
pub(crate) enum Finished {
    Browser {
        token: String,
        return_to: String,
    },
    /// The one-time code the app exchanges with its verifier.
    App {
        code: String,
        state: String,
    },
}

pub(crate) struct Auth {
    client: Client,
    issuer: Box<dyn Issuer>,
    store: Box<dyn AuthStore>,
    allowed_subjects: Vec<String>,
    pub(crate) public_origin: String,
    pub(crate) session_max: i64,
    session_idle: i64,
    edge_key: Option<String>,
    pub(crate) proxies: Proxies,
}

impl Auth {
    pub(crate) fn callback_issuer(&self) -> Option<&str> {
        self.client.v1().then_some(&self.client.issuer)
    }

    // Preserve every v4 lookup. Domain-separate v1 sessions and both transient credentials.
    fn lookup(&self, value: &str) -> String {
        if self.client.v1() {
            sha256(format!("liveview:v1:{value}").as_bytes())
        } else {
            sha256(value.as_bytes())
        }
    }

    pub(crate) async fn open(config: Config) -> Result<Self, String> {
        let store = open_store(&config).await?;
        let issuer = HttpIssuer::new(&config.client)?;
        Ok(Self::new(config, Box::new(issuer), store))
    }

    fn new(config: Config, issuer: Box<dyn Issuer>, store: Box<dyn AuthStore>) -> Self {
        Self {
            client: config.client,
            issuer,
            store,
            allowed_subjects: config.allowed_subjects,
            public_origin: config.public_origin,
            session_max: config.session_max,
            session_idle: config.session_idle,
            edge_key: config.edge_key,
            proxies: config.proxies,
        }
    }

    pub(crate) async fn start(
        &self,
        return_to: &str,
        app: Option<AppRequest>,
        starter: Starter<'_>,
        now: i64,
    ) -> Result<Started, Failure> {
        if let Err(error) = self.store.prune(now).await {
            tracing::warn!(error = %error.0, "sign-in store was not pruned");
        }
        let [id, state, nonce, verifier] = std::array::from_fn(|_| random_id::<32>());
        let id_hash = self.lookup(&id);
        let begun = self
            .store
            .begin(
                NewSignIn {
                    id_hash: id_hash.clone(),
                    state_hash: sha256(state.as_bytes()),
                    nonce: nonce.clone(),
                    verifier: verifier.clone(),
                    return_to: return_to.into(),
                    app,
                    client: starter.client,
                    marker_hash: starter.marker.map(|marker| sha256(marker.as_bytes())),
                    created_at: now,
                    expires_at: now + SIGN_IN_LIFETIME,
                },
                Allowance {
                    since: now - START_WINDOW,
                    total: START_LIMIT,
                    strangers: STRANGERS_LIMIT,
                    each_stranger: EACH_STRANGER_LIMIT,
                },
            )
            .await?;
        if !begun {
            return Err(Failure::Busy);
        }
        let answer = self
            .issuer
            .post(self.client.push(&state, &nonce, &verifier, now))
            .await
            .map_err(|error| unreachable_issuer("request", &error))?;
        if answer.status == 429 {
            return Err(Failure::Busy);
        }
        // The profile answers 201; accept any success with a valid body.
        let request_id = accepted("request", &answer).and_then(|()| {
            self.client
                .pushed(&answer.body)
                .map_err(|_| Failure::Refused)
        })?;
        if !self.store.bind_request(&id_hash, &request_id).await? {
            return Err(Failure::Expired);
        }
        Ok(Started {
            id,
            authorize_url: self.client.authorize_url(&request_id),
        })
    }

    /// The browser came back with a code.
    pub(crate) async fn finish(
        &self,
        id: &str,
        state: &str,
        code: &str,
        now: i64,
    ) -> Result<Finished, Failure> {
        let sign_in = match self.take(id, state, now).await {
            Err(Failure::Expired) => return self.repeat(id, state, now).await,
            taken => taken?,
        };
        decode_exact(code, 32).map_err(|_| Failure::Refused)?;
        let approval = self.redeem(&sign_in, code, now).await?;
        if !self.allowed_subjects.contains(&approval.subject) {
            tracing::warn!(name: "sign_in.subject_refused", "an approved person may not sign in here");
            return Err(Failure::Refused);
        }
        if let Some(app) = sign_in.app {
            let code = random_id::<32>();
            let offered = self
                .store
                .offer(
                    &self.lookup(&code),
                    &app.challenge,
                    &approval,
                    now + HANDOFF_LIFETIME,
                )
                .await?;
            return if offered {
                Ok(Finished::App {
                    code,
                    state: app.state,
                })
            } else {
                Err(Failure::Refused)
            };
        }
        let token = self.browser_token(id);
        let session = self.new_session(&token, now);
        if !self.store.open_session(&approval, session).await? {
            return Err(Failure::Refused);
        }
        tracing::info!(name: "sign_in.finished", kind = "browser", "signed in");
        Ok(Finished::Browser {
            token,
            return_to: sign_in.return_to,
        })
    }

    /// The same browser sent its callback again, because the first answer, and the cookie
    /// in it, did not arrive. It holds the sign-in's own cookie and state, so it gets the
    /// same answer, once the session exists. The code is not used again.
    async fn repeat(&self, id: &str, state: &str, now: i64) -> Result<Finished, Failure> {
        let return_to = self
            .store
            .repeated(
                &self.lookup(id),
                &sha256(state.as_bytes()),
                now - REPEAT_WINDOW,
            )
            .await?
            .ok_or(Failure::Expired)?;
        let token = self.browser_token(id);
        let token_hash = self.lookup(&token);
        for attempt in 0..REPEAT_TRIES {
            if attempt > 0 {
                tokio::time::sleep(REPEAT_PAUSE).await;
            }
            if self.store.session(&token_hash, now).await?.is_some() {
                tracing::info!(name: "sign_in.repeated", "answered a repeated callback");
                return Ok(Finished::Browser { token, return_to });
            }
        }
        Err(Failure::Expired)
    }

    /// A new marker for a browser whose sign-in finished. None when it could not be
    /// kept: the sign-in stands without it.
    pub(crate) async fn remember(&self, now: i64) -> Option<String> {
        let marker = random_id::<32>();
        let kept = self
            .store
            .remember(&sha256(marker.as_bytes()), now + MARKER_LIFETIME)
            .await;
        if let Err(error) = &kept {
            tracing::warn!(error = %error.0, "browser was not remembered");
        }
        kept.is_ok().then_some(marker)
    }

    /// The browser came back with an error instead of a code. Only the browser that
    /// started the sign-in can end it.
    pub(crate) async fn fail(&self, id: &str, state: &str, error: &str, now: i64) -> Failure {
        match self.take(id, state, now).await {
            Ok(_) if error == "access_denied" => Failure::Denied,
            Ok(_) => Failure::Refused,
            Err(failure) => failure,
        }
    }

    async fn take(&self, id: &str, state: &str, now: i64) -> Result<SignIn, Failure> {
        self.store
            .take(&self.lookup(id), &sha256(state.as_bytes()), now)
            .await?
            .ok_or(Failure::Expired)
    }

    async fn redeem(&self, sign_in: &SignIn, code: &str, now: i64) -> Result<Approval, Failure> {
        let tokens = self
            .issuer
            .post(self.client.exchange(code, &sign_in.verifier, now))
            .await
            .map_err(|error| unreachable_issuer("token", &error))?;
        accepted("token", &tokens)?;
        let jwks = self
            .issuer
            .get(&self.client.jwks_url())
            .await
            .map_err(|error| unreachable_issuer("keys", &error))?;
        accepted("keys", &jwks)?;
        self.client
            .approval(
                &tokens.body,
                &jwks.body,
                &Expected {
                    nonce: &sign_in.nonce,
                    request_id: &sign_in.request_id,
                    started_at: sign_in.created_at,
                },
                now,
            )
            .map_err(|_| {
                tracing::warn!(name: "sign_in.token_refused", "the issuer's answer did not verify");
                Failure::Refused
            })
    }

    /// The app trades its one-time code for a session token.
    pub(crate) async fn redeem_handoff(
        &self,
        code: &str,
        verifier: &str,
        now: i64,
    ) -> Result<Option<String>, StoreError> {
        let token = self.token(random_id::<20>(), random_id::<32>());
        let session = self.new_session(&token, now);
        let redeemed = self
            .store
            .redeem(&self.lookup(code), &sha256(verifier.as_bytes()), session)
            .await?;
        if redeemed {
            tracing::info!(name: "sign_in.finished", kind = "app", "signed in");
        }
        Ok(redeemed.then_some(token))
    }

    /// The token of a browser's session. It follows from the secret in the sign-in's
    /// cookie, so that every answer to one callback carries the same token, in whatever
    /// order they arrive. The store has only hashes of that secret, of another form.
    fn browser_token(&self, id: &str) -> String {
        let bytes: [u8; 32] =
            decode_exact(&sha256(format!("liveview:session:{id}").as_bytes()), 32)
                .ok()
                .and_then(|bytes| bytes.try_into().ok())
                .expect("a SHA-256 digest has 32 bytes");
        self.token(
            URL_SAFE_NO_PAD.encode(&bytes[..20]),
            URL_SAFE_NO_PAD.encode(bytes),
        )
    }

    /// Twelve bytes end on a base64 quantum boundary, so the key and `after_key` join exactly.
    fn token(&self, after_key: String, whole: String) -> String {
        match &self.edge_key {
            Some(key) => format!("{key}{after_key}"),
            None => whole,
        }
    }

    fn new_session(&self, token: &str, now: i64) -> NewSession {
        NewSession {
            id: random_id::<12>(),
            token_hash: self.lookup(token),
            created_at: now,
            idle_until: now + self.session_idle,
            expires_at: now + self.session_max,
        }
    }

    /// The session a token opens now, without counting as use of it. A person removed
    /// from the configuration loses their sessions with it.
    pub(crate) async fn check(&self, token: &str, now: i64) -> Result<Option<Session>, StoreError> {
        if decode_exact(token, 32).is_err() {
            return Ok(None);
        }
        let Some(session) = self.store.session(&self.lookup(token), now).await? else {
            return Ok(None);
        };
        Ok(self
            .allowed_subjects
            .contains(&session.subject)
            .then_some(session))
    }

    /// As [`Self::check`], and the session is in use: its idle time starts again.
    pub(crate) async fn session(
        &self,
        token: &str,
        now: i64,
    ) -> Result<Option<Session>, StoreError> {
        let Some(session) = self.check(token, now).await? else {
            return Ok(None);
        };
        if now - session.seen_at >= TOUCH_INTERVAL
            && let Err(error) = self
                .store
                .touch(&session.id, now, now + self.session_idle)
                .await
        {
            // The session stands; it only ends sooner when this keeps failing.
            tracing::warn!(error = %error.0, "session use was not recorded");
        }
        Ok(Some(session))
    }

    pub(crate) async fn revoke(&self, id: &str, now: i64) -> Result<bool, StoreError> {
        self.store.revoke(id, now).await
    }

    pub(crate) async fn revoke_all(&self, now: i64) -> Result<u64, StoreError> {
        self.store.revoke_all(now).await
    }
}

async fn open_store(config: &Config) -> Result<Box<dyn AuthStore>, String> {
    Ok(Box::new(
        sqlite::SqliteAuthStore::open(&config.database).await?,
    ))
}

fn unreachable_issuer(step: &'static str, error: &str) -> Failure {
    tracing::warn!(name: "sign_in.issuer_unreachable", step, error, "the issuer did not answer");
    Failure::Unavailable
}

fn accepted(step: &'static str, answer: &issuer::Answer) -> Result<(), Failure> {
    if (200..300).contains(&answer.status) {
        return Ok(());
    }
    // The body may repeat what was sent; the status is enough.
    tracing::warn!(name: "sign_in.issuer_refused", step, status = answer.status, "the issuer refused");
    Err(if answer.status >= 500 {
        Failure::Unavailable
    } else {
        Failure::Refused
    })
}

pub(crate) fn now() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |since| since.as_secs().cast_signed())
}

/// Whether a value is what a client of ours makes from 32 random bytes or SHA-256.
pub(crate) fn is_token(value: &str) -> bool {
    decode_exact(value, 32).is_ok()
}

/// `liveview sessions`: the same file as the server, but only its database.
pub(crate) async fn run_sessions(args: &crate::cli::SessionsArgs) -> Result<(), String> {
    use crate::cli::SessionsCommand;
    let path = config::configured()?
        .ok_or_else(|| format!("sign-in is off: {} is not set", config::CONFIG_ENV))?;
    let store = open_store(&Config::load(&path)?).await?;
    let now = now();
    match &args.command {
        SessionsCommand::List => {
            for session in store.sessions(now).await.map_err(|error| error.0)? {
                println!(
                    "{}\t{}\t{}\tcreated {}\tlast used {}\tends {}",
                    session.id,
                    session.kind.as_str(),
                    session.subject,
                    session.created_at,
                    session.seen_at,
                    session.idle_until.min(session.expires_at),
                );
            }
        }
        SessionsCommand::Revoke { id: Some(id), .. } => {
            if !store.revoke(id, now).await.map_err(|error| error.0)? {
                return Err("no such session, or it had already ended".into());
            }
            println!("revoked {id}");
        }
        SessionsCommand::Revoke { .. } => {
            let count = store.revoke_all(now).await.map_err(|error| error.0)?;
            println!("revoked {count} sessions");
        }
    }
    Ok(())
}
