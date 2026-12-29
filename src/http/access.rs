//! Who may call a route. Every route of the server is declared through [`Routes`]
//! with an [`Access`], so a new one cannot be public by omission; `access_tests`
//! walks the table. Without sign-in the classes have no effect.

use super::*;
use crate::auth::{Auth, Session, now};
use axum::extract::Request;
use axum::middleware::Next;
use axum::routing::MethodRouter;
use std::sync::Arc;
use std::time::Duration;

/// The session cookie. `__Host-` pins it to this host, HTTPS and the root path.
pub(crate) const SESSION_COOKIE: &str = "__Host-liveview_session";
/// Tells a client that an answer is about sign-in and not about the resource.
pub(crate) const SIGN_IN_HEADER: &str = "x-liveview-auth";
/// How a WebSocket, which cannot send headers, carries the app's session token.
const SOCKET_TOKEN_PREFIX: &str = "lv-session.";
/// The protocol the server selects next to such a token.
pub(crate) const SOCKET_PROTOCOL: &str = "liveview.v1";
#[cfg(not(test))]
const SOCKET_CHECK: Duration = Duration::from_secs(60);
#[cfg(test)]
const SOCKET_CHECK: Duration = Duration::from_millis(50);

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Access {
    /// Anyone. Only sign-in itself and the version probe, which says what the
    /// public page already shows.
    Public,
    /// The web page and its static files: they hold no content. The app's update
    /// bundle under the same root still needs a session.
    Shell,
    /// A session or the machine credential.
    Session,
    /// As `Session`, but a refused write answers 503. Readers installed before
    /// sign-in existed drop a queued write on any 4xx and keep it on a 5xx.
    QueuedWrite,
    /// As `Session`; the APM token of a client also suffices.
    Ingest,
    /// As `Session`, for the WebSocket.
    Socket,
}

/// Sign-in and the credentials it lets through.
pub(crate) struct Gate {
    pub(crate) auth: Arc<Auth>,
    /// `Bearer …` of LIVEVIEW_ACCESS_TOKEN, when the configuration accepts it.
    pub(crate) access_token: Option<HeaderValue>,
}

pub(crate) struct Routes {
    pub(crate) router: Router<SharedState>,
    pub(crate) table: Vec<(&'static str, Access)>,
    gate: Option<Arc<Gate>>,
    apm_token: Option<Arc<str>>,
}

impl Routes {
    pub(crate) fn new(gate: Option<Arc<Gate>>, state: &SharedState) -> Self {
        Self {
            router: Router::new(),
            table: Vec::new(),
            gate,
            apm_token: state
                .apm
                .as_ref()
                .and_then(|apm| apm.token.as_deref())
                .map(Into::into),
        }
    }

    pub(crate) fn add(
        mut self,
        path: &'static str,
        access: Access,
        handlers: MethodRouter<SharedState>,
    ) -> Self {
        self.table.push((path, access));
        let handlers = self.guarded(access, handlers);
        self.router = self.router.route(path, handlers);
        self
    }

    /// The same check for what is not in the table: the static fallback.
    pub(crate) fn guarded<S: Clone + Send + Sync + 'static>(
        &self,
        access: Access,
        handlers: MethodRouter<S>,
    ) -> MethodRouter<S> {
        let Some(gate) = self.gate.clone() else {
            return handlers;
        };
        let apm_token = self.apm_token.clone();
        handlers.layer(axum::middleware::from_fn(
            move |request: Request, next: Next| {
                let (gate, apm_token) = (gate.clone(), apm_token.clone());
                async move {
                    gate.admit(access, apm_token.as_deref(), request, next)
                        .await
                }
            },
        ))
    }
}

/// Lets a socket notice that its session ended.
#[derive(Clone)]
pub(crate) struct SessionWatch {
    auth: Arc<Auth>,
    token: String,
}

impl SessionWatch {
    /// Resolves once the session cannot be used any more. An unreadable store ends
    /// nothing.
    pub(crate) async fn ended(self) {
        loop {
            tokio::time::sleep(SOCKET_CHECK).await;
            if let Ok(None) = self.auth.check(&self.token, now()).await {
                return;
            }
        }
    }
}

enum Refusal {
    SignInRequired,
    StoreFailed,
}

impl Gate {
    async fn admit(
        &self,
        access: Access,
        apm_token: Option<&str>,
        mut request: Request,
        next: Next,
    ) -> Response {
        let open = match access {
            Access::Public => true,
            Access::Shell => !names_app_bundle(request.uri().path()),
            Access::Ingest => {
                apm_token.is_some_and(|want| apm_token_matches(request.headers(), want))
            }
            _ => false,
        };
        if open {
            return next.run(request).await;
        }
        let presented = request.headers().get(header::AUTHORIZATION);
        let machine = self.access_token.as_ref().is_some_and(|want| {
            presented.is_some_and(|got| secret_eq(got.as_bytes(), want.as_bytes()))
        });
        if !machine {
            match self
                .session(access, request.method(), request.headers())
                .await
            {
                Ok((token, session)) => {
                    request.extensions_mut().insert(SessionWatch {
                        auth: self.auth.clone(),
                        token,
                    });
                    request.extensions_mut().insert(session);
                }
                Err(refusal) => return refused(access, request.method(), &refusal),
            }
        }
        let mut response = next.run(request).await;
        keep_private(response.headers_mut());
        response
    }

    async fn session(
        &self,
        access: Access,
        method: &Method,
        headers: &HeaderMap,
    ) -> Result<(String, Session), Refusal> {
        let token = match bearer(headers).or_else(|| socket_token(access, headers)) {
            Some(token) => token,
            None => {
                let cookie = cookie(headers, SESSION_COOKIE).ok_or(Refusal::SignInRequired)?;
                // A browser adds the cookie by itself, so another site must not be
                // able to act with it. Reads are covered by SameSite=Strict.
                let acts = access == Access::Socket || !method.is_safe();
                let ours = headers
                    .get(header::ORIGIN)
                    .is_some_and(|origin| origin.as_bytes() == self.auth.public_origin.as_bytes());
                if acts && !ours {
                    return Err(Refusal::SignInRequired);
                }
                cookie
            }
        };
        // What a page left open does by itself is not use: its socket, which comes
        // back after every interruption, and its telemetry.
        let found = if matches!(access, Access::Socket | Access::Ingest) {
            self.auth.check(&token, now()).await
        } else {
            self.auth.session(&token, now()).await
        };
        match found {
            Ok(Some(session)) => Ok((token, session)),
            Ok(None) => Err(Refusal::SignInRequired),
            Err(error) => {
                tracing::error!(name: "sign_in.store_failed", error = %error.0, "sign-in store failed");
                Err(Refusal::StoreFailed)
            }
        }
    }
}

fn refused(access: Access, method: &Method, refusal: &Refusal) -> Response {
    let (status, reason) = match refusal {
        Refusal::StoreFailed => (StatusCode::SERVICE_UNAVAILABLE, "unavailable"),
        Refusal::SignInRequired if access == Access::QueuedWrite && !method.is_safe() => {
            (StatusCode::SERVICE_UNAVAILABLE, "required")
        }
        Refusal::SignInRequired => (StatusCode::UNAUTHORIZED, "required"),
    };
    // No body: readers installed before sign-in existed take any JSON for the
    // resource itself, and failing to parse is what they treat as offline.
    (
        status,
        [
            (HeaderName::from_static(SIGN_IN_HEADER), reason),
            (header::CACHE_CONTROL, "no-store"),
        ],
    )
        .into_response()
}

/// Content for one signed-in reader must not stay in a shared cache, whatever a
/// handler says about how long it is good for.
fn keep_private(headers: &mut HeaderMap) {
    let value = headers
        .get(header::CACHE_CONTROL)
        .and_then(|value| value.to_str().ok())
        .unwrap_or_default();
    if value.contains("no-store") || value.contains("private") {
        return;
    }
    let rest = value
        .split(',')
        .map(str::trim)
        .filter(|part| !part.is_empty() && !part.eq_ignore_ascii_case("public"));
    let value = std::iter::once("private")
        .chain(rest)
        .collect::<Vec<_>>()
        .join(", ");
    if let Ok(value) = HeaderValue::from_str(&value) {
        headers.insert(header::CACHE_CONTROL, value);
    }
}

/// The update bundle is staged inside the public web root.
fn names_app_bundle(path: &str) -> bool {
    percent_encoding::percent_decode_str(path)
        .decode_utf8_lossy()
        .split(['/', '\\'])
        .any(|part| part.eq_ignore_ascii_case("app-bundle"))
}

fn bearer(headers: &HeaderMap) -> Option<String> {
    let value = headers.get(header::AUTHORIZATION)?.to_str().ok()?;
    value.strip_prefix("Bearer ").map(str::to_owned)
}

fn socket_token(access: Access, headers: &HeaderMap) -> Option<String> {
    if access != Access::Socket {
        return None;
    }
    headers
        .get_all(header::SEC_WEBSOCKET_PROTOCOL)
        .iter()
        .filter_map(|value| value.to_str().ok())
        .flat_map(|value| value.split(','))
        .find_map(|protocol| protocol.trim().strip_prefix(SOCKET_TOKEN_PREFIX))
        .map(str::to_owned)
}

pub(crate) fn cookie(headers: &HeaderMap, name: &str) -> Option<String> {
    headers
        .get_all(header::COOKIE)
        .iter()
        .filter_map(|value| value.to_str().ok())
        .flat_map(|value| value.split(';'))
        .find_map(|pair| {
            let (key, value) = pair.trim().split_once('=')?;
            (key == name).then(|| value.to_owned())
        })
}
