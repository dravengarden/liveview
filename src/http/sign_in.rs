//! The `/auth` endpoints of optional sign-in (specs/architecture/sign-in.md).

use super::access::{Access, Gate, Routes, SESSION_COOKIE, cookie};
use super::*;
use crate::auth::{
    AppRequest, Failure, Finished, MARKER_LIFETIME, SIGN_IN_LIFETIME, Session, SessionKind,
    Starter, StoreError, escape, is_token, now,
};
use axum::extract::ConnectInfo;
use std::net::SocketAddr;
use std::sync::Arc;

/// Binds a sign-in to the browser that started it.
const SIGN_IN_COOKIE: &str = "__Host-liveview_signin";
/// Says that this browser signed in before. It opens nothing; `/auth/start` keeps part
/// of its allowance for browsers that have one. An app's sign-in runs in the system's
/// browser session, which shares only cookies with a lifetime.
const KNOWN_COOKIE: &str = "__Host-liveview_known";
/// Marks the sign-in of an app, so that even an expired one returns to the app.
const APP_MARK: &str = "app.";
/// Where the system browser session gives control back to the app. Only that
/// session receives it; the app never registers the scheme.
const APP_CALLBACK: &str = "liveview-signin://done";

pub(crate) fn add(routes: Routes, gate: &Arc<Gate>) -> Routes {
    routes
        .add("/auth/session", Access::Public, get(session))
        .add("/auth/start", Access::Public, get(start))
        .add("/auth/callback", Access::Public, get(callback))
        .add(
            "/auth/app/session",
            Access::Public,
            post(app_session).layer(DefaultBodyLimit::max(1024)),
        )
        .add("/auth/logout", Access::Session, post(logout))
        .with_gate(gate)
}

impl Routes {
    fn with_gate(mut self, gate: &Arc<Gate>) -> Self {
        self.router = self.router.layer(Extension(gate.clone()));
        self
    }
}

fn answer(status: StatusCode, body: serde_json::Value) -> Response {
    (status, [(header::CACHE_CONTROL, "no-store")], Json(body)).into_response()
}

fn store_failed(error: &StoreError) -> Response {
    tracing::error!(name: "sign_in.store_failed", error = %error.0, "sign-in store failed");
    answer(
        StatusCode::SERVICE_UNAVAILABLE,
        serde_json::json!({ "error": "sign-in unavailable" }),
    )
}

fn set_cookie(name: &str, value: &str, max_age: i64, same_site: &str) -> HeaderValue {
    format!("{name}={value}; Path=/; Max-Age={max_age}; Secure; HttpOnly; SameSite={same_site}")
        .parse()
        .expect("cookies are built from base64url")
}

/// Leave this page, with a cookie change. Nothing about the step may be kept.
fn leave(to: &str, cookies: impl IntoIterator<Item = HeaderValue>) -> Response {
    let mut response = StatusCode::SEE_OTHER.into_response();
    let headers = response.headers_mut();
    headers.insert(
        header::LOCATION,
        to.parse().unwrap_or(HeaderValue::from_static("/")),
    );
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    headers.insert(
        header::REFERRER_POLICY,
        HeaderValue::from_static("no-referrer"),
    );
    for cookie in cookies {
        headers.append(header::SET_COOKIE, cookie);
    }
    response
}

fn failed(app: bool, failure: Failure, cookies: impl IntoIterator<Item = HeaderValue>) -> Response {
    let reason = failure.as_str();
    let to = if app {
        format!("{APP_CALLBACK}?error={reason}")
    } else {
        format!("/?signin={reason}")
    };
    leave(&to, cookies)
}

/// `GET /auth/session`: whether this client is signed in. Answers everyone, so that
/// a reader can tell "signed out" from "no server". Not use of the session: a reader
/// also asks whenever its socket is interrupted.
async fn session(Extension(gate): Extension<Arc<Gate>>, headers: HeaderMap) -> Response {
    let token = headers
        .get(header::AUTHORIZATION)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.strip_prefix("Bearer "))
        .map(str::to_owned)
        .or_else(|| cookie(&headers, SESSION_COOKIE));
    let session = match token {
        Some(token) => match gate.auth.check(&token, now()).await {
            Ok(session) => session,
            Err(error) => return store_failed(&error),
        },
        None => None,
    };
    answer(
        StatusCode::OK,
        serde_json::json!({
            "signed_in": session.is_some(),
            "ends_at": session.as_ref().map(|s| s.idle_until.min(s.expires_at)),
            "public_origin": gate.auth.public_origin,
        }),
    )
}

#[derive(serde::Deserialize)]
struct Start {
    #[serde(rename = "return")]
    return_to: Option<String>,
    /// Both or neither: the app's S256 challenge and state.
    challenge: Option<String>,
    state: Option<String>,
}

/// `GET /auth/start`: a page navigation, not something another page can embed.
async fn start(
    Extension(gate): Extension<Arc<Gate>>,
    peer: Option<Extension<ConnectInfo<SocketAddr>>>,
    Query(query): Query<Start>,
    headers: HeaderMap,
) -> Response {
    let sent = |name: &str| headers.get(name).map(HeaderValue::as_bytes);
    let embedded = sent("sec-fetch-mode").is_some_and(|mode| mode != b"navigate")
        || sent("sec-fetch-dest").is_some_and(|dest| dest != b"document")
        // Another site may not start a sign-in: each start uses up the issuer's
        // patience with this application.
        || sent("sec-fetch-site").is_some_and(|site| site == b"cross-site");
    if embedded {
        return StatusCode::FORBIDDEN.into_response();
    }
    let app = match (query.challenge, query.state) {
        (None, None) => None,
        (Some(challenge), Some(state)) if is_token(&challenge) && is_token(&state) => {
            Some(AppRequest { challenge, state })
        }
        _ => return StatusCode::BAD_REQUEST.into_response(),
    };
    let is_app = app.is_some();
    let return_to = query.return_to.filter(|path| local_path(path));
    let forwarded: Vec<&str> = headers
        .get_all("x-forwarded-for")
        .iter()
        // A line that is no text ends the reading, like any other that names nobody.
        .map(|line| line.to_str().unwrap_or_default())
        .collect();
    let marker = cookie(&headers, KNOWN_COOKIE);
    let starter = Starter {
        client: gate.auth.proxies.client(
            peer.map(|Extension(ConnectInfo(peer))| peer.ip()),
            forwarded.into_iter(),
        ),
        marker: marker.as_deref(),
    };
    match gate
        .auth
        .start(return_to.as_deref().unwrap_or("/"), app, starter, now())
        .await
    {
        Ok(started) => {
            let mark = if is_app { APP_MARK } else { "" };
            leave(
                &started.authorize_url,
                // Lax: the issuer sends the browser back here from its own site.
                [set_cookie(
                    SIGN_IN_COOKIE,
                    &format!("{mark}{}", started.id),
                    SIGN_IN_LIFETIME,
                    "Lax",
                )],
            )
        }
        Err(failure) => failed(is_app, failure, []),
    }
}

/// A path of this site, and not `//host` or a sign-in step.
fn local_path(path: &str) -> bool {
    path.len() <= 2048
        && path.starts_with('/')
        && !path.starts_with("//")
        && !path.starts_with("/auth/")
        && path.bytes().all(|b| b.is_ascii_graphic() && b != b'\\')
}

#[derive(serde::Deserialize)]
struct Callback {
    state: Option<String>,
    code: Option<String>,
    error: Option<String>,
}

/// `GET /auth/callback`: the issuer sends the browser back here.
async fn callback(
    Extension(gate): Extension<Arc<Gate>>,
    Query(query): Query<Callback>,
    uri: axum::http::Uri,
    headers: HeaderMap,
) -> Response {
    let bound = cookie(&headers, SIGN_IN_COOKIE).unwrap_or_default();
    let (app, id) = match bound.strip_prefix(APP_MARK) {
        Some(id) => (true, id),
        None => (false, bound.as_str()),
    };
    let done = set_cookie(SIGN_IN_COOKIE, "", 0, "Lax");
    let state = query.state.unwrap_or_default();
    if !is_token(id) || !is_token(&state) {
        // Another tab may still be signing in: leave its cookie alone.
        return failed(app, Failure::Expired, []);
    }
    // Parse iss only on v1. Query refuses duplicate fields.
    #[derive(serde::Deserialize)]
    struct Issuer {
        iss: String,
    }
    if let Some(expected) = gate.auth.callback_issuer()
        && !Query::<Issuer>::try_from_uri(&uri).is_ok_and(|q| q.iss == expected)
    {
        return failed(app, Failure::Refused, []);
    }
    let finished = match (query.code, query.error) {
        (Some(code), None) => gate.auth.finish(id, &state, &code, now()).await,
        (_, error) => Err(gate
            .auth
            .fail(id, &state, &error.unwrap_or_default(), now())
            .await),
    };
    let mut cookies = vec![done];
    if finished.is_ok()
        && let Some(marker) = gate.auth.remember(now()).await
    {
        // Lax: it must also come along when the app opens the page.
        cookies.push(set_cookie(KNOWN_COOKIE, &marker, MARKER_LIFETIME, "Lax"));
    }
    match finished {
        Ok(Finished::Browser { token, return_to }) => {
            let max_age = gate.auth.session_max;
            cookies.push(set_cookie(SESSION_COOKIE, &token, max_age, "Strict"));
            leave(&return_to, cookies)
        }
        Ok(Finished::App { code, state }) => leave(
            &format!(
                "{APP_CALLBACK}?code={}&state={}",
                escape(&code),
                escape(&state)
            ),
            cookies,
        ),
        Err(failure) => failed(app, failure, cookies),
    }
}

#[derive(serde::Deserialize)]
struct AppSession {
    code: String,
    verifier: String,
}

/// `POST /auth/app/session`: the app trades its one-time code and the verifier it
/// never sent for a session token. Both travel in the body, never in a URL.
async fn app_session(
    Extension(gate): Extension<Arc<Gate>>,
    Json(request): Json<AppSession>,
) -> Response {
    match gate
        .auth
        .redeem_handoff(&request.code, &request.verifier, now())
        .await
    {
        Ok(Some(token)) => answer(StatusCode::OK, serde_json::json!({ "token": token })),
        Ok(None) => answer(
            StatusCode::BAD_REQUEST,
            serde_json::json!({ "error": "expired" }),
        ),
        Err(error) => store_failed(&error),
    }
}

#[derive(serde::Deserialize)]
struct Logout {
    #[serde(default)]
    everywhere: bool,
}

/// `POST /auth/logout`: end this session, or every session.
async fn logout(
    Extension(gate): Extension<Arc<Gate>>,
    session: Option<Extension<Session>>,
    Json(request): Json<Logout>,
) -> Response {
    let ended = match (&session, request.everywhere) {
        (_, true) => gate.auth.revoke_all(now()).await,
        (Some(Extension(session)), false) => {
            gate.auth.revoke(&session.id, now()).await.map(u64::from)
        }
        (None, false) => return StatusCode::BAD_REQUEST.into_response(),
    };
    match ended {
        Ok(ended) => {
            let mut response = answer(StatusCode::OK, serde_json::json!({ "ended": ended }));
            if session.is_some_and(|Extension(s)| s.kind == SessionKind::Browser) {
                response.headers_mut().append(
                    header::SET_COOKIE,
                    set_cookie(SESSION_COOKIE, "", 0, "Strict"),
                );
            }
            response
        }
        Err(error) => store_failed(&error),
    }
}

#[tokio::test]
async fn v1_sign_in_over_http() {
    use crate::auth::{Finished, Starter, local_issuer};
    let dir = tempfile::tempdir().unwrap();
    let v1 = local_issuer::v1(dir.path()).await;
    let (v4, stub) = local_issuer::sign_in(dir.path(), "https://reader.example.org", None).await;
    let start = v4
        .start(
            "/",
            None,
            Starter {
                client: "other".into(),
                marker: None,
            },
            now(),
        )
        .await
        .unwrap();
    let back = reqwest::Url::parse(&stub.approve(&start.authorize_url)).unwrap();
    let query: std::collections::HashMap<_, _> = back.query_pairs().collect();
    let Finished::Browser { token: old, .. } = v4
        .finish(&start.id, &query["state"], &query["code"], now())
        .await
        .unwrap()
    else {
        panic!()
    };
    assert!(v4.check(&old, now()).await.unwrap().is_some());
    assert!(v1.check(&old, now()).await.unwrap().is_none());
    let policy = HttpPolicy::parse(None, None)
        .unwrap()
        .with_sign_in(v1, false)
        .unwrap();
    let app = build_app_with_policy(policy_tests::state_with(None).await, policy);
    let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0))
        .await
        .unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    let task = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    let http = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .unwrap();
    let start = http.get(format!("{base}/auth/start")).send().await.unwrap();
    let cookie = start.headers()["set-cookie"]
        .to_str()
        .unwrap()
        .split(';')
        .next()
        .unwrap();
    let location = reqwest::Url::parse(start.headers()["location"].to_str().unwrap()).unwrap();
    let request = location
        .query_pairs()
        .find(|(k, _)| k == "request_uri")
        .unwrap()
        .1;
    let state = request.rsplit(':').next().unwrap();
    let callback = |extra: &str| {
        http.get(format!(
            "{base}/auth/callback?state={state}&code={state}{extra}"
        ))
        .header("cookie", cookie)
        .send()
    };
    let iss = "&iss=https://cardea.example.org/oidc/v1";
    for bad in ["", "&iss=wrong", &iss.repeat(2)] {
        let response = callback(bad).await.unwrap();
        assert!(response.status() == 400 || response.headers()["location"] == "/?signin=refused");
    }
    let response = callback(iss).await.unwrap();
    assert_eq!(response.headers()["location"], "/");
    let session = response
        .headers()
        .get_all("set-cookie")
        .iter()
        .filter_map(|h| h.to_str().ok())
        .find(|h| h.starts_with(SESSION_COOKIE))
        .unwrap()
        .split(';')
        .next()
        .unwrap();
    let token = session.split_once('=').unwrap().1;
    assert!(token.starts_with("AAAAAAAAAAAAAAAA"));
    assert!(v4.check(token, now()).await.unwrap().is_none());
    let status = http
        .get(format!("{base}/auth/session"))
        .header("cookie", session)
        .send()
        .await
        .unwrap()
        .text()
        .await
        .unwrap();
    assert!(status.contains("\"signed_in\":true"));
    task.abort();
}
