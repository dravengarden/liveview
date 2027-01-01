//! Sign-in over HTTP: which routes are open, and the whole flow against a local
//! issuer (`auth::local_issuer`).

use super::policy_tests::state_with;
use super::*;
use crate::auth::local_issuer::{LocalIssuer, sign_in};
use axum::http::Request;
use tower::ServiceExt as _;

const ORIGIN: &str = "https://reader.example.org";
const ACCESS_TOKEN: &str = "machine-secret";

struct Server {
    app: Router,
    issuer: Arc<LocalIssuer>,
    gate: Arc<Gate>,
    state: SharedState,
    dir: tempfile::TempDir,
}

async fn server_with(access_token: Option<&str>, apm: Option<&str>) -> Server {
    server_at(ORIGIN, access_token, apm, None).await
}

async fn server_at(
    origin: &str,
    access_token: Option<&str>,
    apm: Option<&str>,
    edge_key: Option<&str>,
) -> Server {
    let dir = tempfile::tempdir().unwrap();
    let (auth, issuer) = sign_in(dir.path(), origin, edge_key).await;
    let policy = HttpPolicy::parse(None, access_token.map(Into::into))
        .unwrap()
        .with_sign_in(auth, true)
        .unwrap_or_else(|error| panic!("{error}"));
    let sink = apm.map(|token| crate::server::state::ApmSink {
        victoria_logs: None,
        otlp: None,
        token: Some(token.into()),
    });
    let state = state_with(sink).await;
    let gate = policy.gate.clone().unwrap();
    Server {
        app: build_app_with_policy(state.clone(), policy),
        issuer,
        gate,
        state,
        dir,
    }
}

async fn server() -> Server {
    server_with(None, None).await
}

impl Server {
    /// Every request from an address of its own.
    async fn send(&self, request: axum::http::request::Builder, body: &'static str) -> Response {
        static NEXT: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0x0a00_0001);
        let peer = NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        self.send_from(std::net::Ipv4Addr::from(peer), request, body)
            .await
    }
    async fn send_from(
        &self,
        peer: std::net::Ipv4Addr,
        request: axum::http::request::Builder,
        body: &'static str,
    ) -> Response {
        let peer = std::net::SocketAddr::from((peer, 4000));
        let request = request.extension(axum::extract::ConnectInfo(peer));
        self.app
            .clone()
            .oneshot(request.body(Body::from(body)).unwrap())
            .await
            .unwrap()
    }
    /// Where `/auth/start` leads a client: to the issuer, or back with a reason.
    async fn start_from(&self, peer: [u8; 4], uri: &str, headers: &[(&str, &str)]) -> String {
        let request = with(Request::get(uri), headers);
        location(&self.send_from(peer.into(), request, "").await)
    }
    async fn get(&self, uri: &str, headers: &[(&str, &str)]) -> Response {
        self.send(with(Request::get(uri), headers), "").await
    }
    /// The cookie of a finished browser sign-in.
    async fn browser(&self) -> String {
        let (id, authorize) = self.started("/auth/start?return=/%3Fpath%3Da.md").await;
        let back = self.issuer.approve(&authorize);
        let done = self
            .get(back.strip_prefix(ORIGIN).unwrap(), &[("cookie", &id)])
            .await;
        assert_eq!(location(&done), "/?path=a.md");
        set_cookies(&done)
            .into_iter()
            .find(|cookie| cookie.starts_with(access::SESSION_COOKIE))
            .unwrap()
    }
    /// The sign-in cookie and the issuer's page of a new sign-in.
    async fn started(&self, uri: &str) -> (String, String) {
        let started = self.get(uri, &[]).await;
        assert_eq!(started.status(), StatusCode::SEE_OTHER);
        (set_cookies(&started).remove(0), location(&started))
    }
}

fn with(
    mut request: axum::http::request::Builder,
    headers: &[(&str, &str)],
) -> axum::http::request::Builder {
    for (name, value) in headers {
        request = request.header(*name, *value);
    }
    request
}

fn location(response: &Response) -> String {
    response.headers()[header::LOCATION]
        .to_str()
        .unwrap()
        .into()
}

/// `name=value` of every cookie set, after checking its attributes.
fn set_cookies(response: &Response) -> Vec<String> {
    response
        .headers()
        .get_all(header::SET_COOKIE)
        .iter()
        .map(|cookie| {
            let cookie = cookie.to_str().unwrap();
            assert!(cookie.starts_with("__Host-"));
            for attribute in ["Path=/", "Secure", "HttpOnly", "SameSite="] {
                assert!(cookie.contains(attribute), "{cookie}");
            }
            cookie.split(';').next().unwrap().to_string()
        })
        .collect()
}

async fn json(response: Response) -> serde_json::Value {
    let bytes = axum::body::to_bytes(response.into_body(), 1 << 20)
        .await
        .unwrap();
    serde_json::from_slice(&bytes).unwrap()
}

fn reason(response: &Response) -> Option<&str> {
    response
        .headers()
        .get(access::SIGN_IN_HEADER)
        .map(|value| value.to_str().unwrap())
}

/// Every declared route, called by nobody in particular.
#[tokio::test]
async fn every_route_needs_a_session_unless_it_is_listed_here() {
    const PUBLIC: &[&str] = &[
        "/api/version",
        "/auth/session",
        "/auth/start",
        "/auth/callback",
        "/auth/app/session",
    ];
    const SHELL: &[&str] = &["/", "/assets/{*path}", "/{*path}"];
    let server = server().await;
    let table = api_routes(&server.state, Some(server.gate.clone())).table;
    #[cfg(feature = "embedded")]
    let table = [
        table,
        page_routes(Routes::new(Some(server.gate.clone()), &server.state)).table,
    ]
    .concat();
    assert!(table.len() > 30);
    for (path, access) in table {
        match access {
            Access::Public => {
                assert!(PUBLIC.contains(&path), "{path} is public");
                continue;
            }
            Access::Shell => {
                assert!(SHELL.contains(&path), "{path} is public");
                continue;
            }
            _ => {}
        }
        let uri = path
            .replace("{slug}", "x")
            .replace("{hash}", "x")
            .replace("{*path}", "index.html");
        for method in [
            Method::GET,
            Method::HEAD,
            Method::POST,
            Method::PUT,
            Method::DELETE,
        ] {
            let request = Request::builder().method(&method).uri(&uri);
            let response = server.send(request, "{}").await;
            let queued = ["/api/progress", "/api/settings"].contains(&path);
            let expected = if queued && !method.is_safe() {
                StatusCode::SERVICE_UNAVAILABLE
            } else {
                StatusCode::UNAUTHORIZED
            };
            assert_eq!(response.status(), expected, "{method} {path}");
            assert_eq!(reason(&response), Some("required"), "{method} {path}");
            assert_eq!(response.headers()[header::CACHE_CONTROL], "no-store");
            // Older readers would take a JSON error for the resource.
            let body = axum::body::to_bytes(response.into_body(), 1024)
                .await
                .unwrap();
            assert!(body.is_empty(), "{method} {path}");
        }
    }
}

/// A route added next to the table would not be in the test above.
#[test]
fn routes_are_only_declared_through_the_table() {
    fn sources(dir: &Path, found: &mut Vec<std::path::PathBuf>) {
        for entry in std::fs::read_dir(dir).unwrap() {
            let path = entry.unwrap().path();
            if path.is_dir() {
                sources(&path, found);
            } else {
                found.push(path);
            }
        }
    }
    let mut files = Vec::new();
    sources(
        &Path::new(env!("CARGO_MANIFEST_DIR")).join("src"),
        &mut files,
    );
    let direct: Vec<_> = files
        .iter()
        .filter(|path| {
            let name = path.file_name().unwrap().to_str().unwrap();
            !name.contains("tests") && name != "local_issuer.rs"
        })
        .flat_map(|path| {
            let text = std::fs::read_to_string(path).unwrap();
            [".route(", ".nest(", ".route_service(", ".nest_service("]
                .into_iter()
                .flat_map(|call| vec![call; text.matches(call).count()])
                .map(|call| format!("{} in {}", call, path.display()))
                .collect::<Vec<_>>()
        })
        .collect();
    assert_eq!(direct.len(), 1, "only Routes::add adds a route: {direct:?}");
    assert!(direct[0].ends_with("access.rs"));
}

#[tokio::test]
async fn the_page_is_public_but_the_update_bundle_inside_it_is_not() {
    let server = server().await;
    for path in ["/", "/assets/x.js", "/favicon.svg"] {
        assert_ne!(
            server.get(path, &[]).await.status(),
            StatusCode::UNAUTHORIZED
        );
    }
    for path in [
        "/app-bundle/index.html",
        "/app%2Dbundle/index.html",
        "/./app-bundle/index.html",
        "/x/..%2fapp-bundle/index.html",
        "//app-bundle//index.html",
    ] {
        let status = server.get(path, &[]).await.status();
        assert_eq!(status, StatusCode::UNAUTHORIZED, "{path}");
    }
}

#[tokio::test]
async fn a_browser_signs_in_uses_the_library_and_signs_out() {
    let server = server().await;
    let status = json(server.get("/auth/session", &[]).await).await;
    assert_eq!(status["signed_in"], false);
    assert_eq!(status["public_origin"], ORIGIN);

    let cookie = server.browser().await;
    let books = server.get("/api/books", &[("cookie", &cookie)]).await;
    assert_eq!(books.status(), StatusCode::OK);
    assert!(
        books.headers()[header::CACHE_CONTROL]
            .to_str()
            .unwrap()
            .starts_with("private")
    );
    let status = json(server.get("/auth/session", &[("cookie", &cookie)]).await).await;
    assert_eq!(status["signed_in"], true);

    // A write by cookie needs this site's own origin.
    for (origin, allowed) in [
        (None, false),
        (Some("https://evil.example"), false),
        (Some(ORIGIN), true),
    ] {
        let mut headers = vec![
            ("cookie", cookie.as_str()),
            ("content-type", "application/json"),
        ];
        headers.extend(origin.map(|origin| ("origin", origin)));
        let write = server
            .send(
                with(Request::put("/api/speech-preparation"), &headers),
                "{}",
            )
            .await;
        assert_eq!(
            write.status() != StatusCode::UNAUTHORIZED,
            allowed,
            "{origin:?}"
        );
    }

    let headers = [
        ("cookie", cookie.as_str()),
        ("origin", ORIGIN),
        ("content-type", "application/json"),
    ];
    let out = server
        .send(with(Request::post("/auth/logout"), &headers), "{}")
        .await;
    assert_eq!(out.status(), StatusCode::OK);
    assert_eq!(set_cookies(&out), [format!("{}=", access::SESSION_COOKIE)]);
    let after = server.get("/api/books", &[("cookie", &cookie)]).await;
    assert_eq!(after.status(), StatusCode::UNAUTHORIZED);
}

/// A phone that lost the answer to its callback sends the request again.
#[tokio::test]
async fn a_repeated_callback_signs_the_same_browser_in() {
    let server = server().await;
    let (id, authorize) = server.started("/auth/start?return=/%3Fpath%3Da.md").await;
    let back = server.issuer.approve(&authorize);
    let back = back.strip_prefix(ORIGIN).unwrap();
    let session = |response: &Response| {
        set_cookies(response)
            .into_iter()
            .find(|cookie| cookie.starts_with(access::SESSION_COOKIE))
    };
    // Both at once: the second waits for the session of the first.
    let headers = [("cookie", id.as_str())];
    let (first, second) = tokio::join!(server.get(back, &headers), server.get(back, &headers));
    for response in [&first, &second] {
        assert_eq!(location(response), "/?path=a.md");
    }
    let third = server.get(back, &headers).await;
    assert_eq!(location(&third), "/?path=a.md");
    // All carry one token, so it does not matter which answer arrives, or arrives last.
    let cookie = session(&first).unwrap();
    assert_eq!(session(&second).unwrap(), cookie);
    assert_eq!(session(&third).unwrap(), cookie);
    let books = server.get("/api/books", &[("cookie", &cookie)]).await;
    assert_eq!(books.status(), StatusCode::OK);
    // Nobody else gets it: the address alone, or with the cookie of another sign-in.
    let (other, _) = server.started("/auth/start").await;
    for headers in [&[][..], &[("cookie", other.as_str())][..]] {
        let stranger = server.get(back, headers).await;
        assert_eq!(location(&stranger), "/?signin=expired");
        assert!(session(&stranger).is_none());
    }
    // A session that was revoked does not come back.
    server
        .gate
        .auth
        .revoke_all(crate::auth::now())
        .await
        .unwrap();
    let late = server.get(back, &headers).await;
    assert_eq!(location(&late), "/?signin=expired");
}

const EDGE_KEY: &str = "0123456789abcd-_";

#[tokio::test]
async fn edge_key_changes_issuance_but_only_the_whole_token_opens_a_session() {
    let original = server().await;
    let cookie = original.browser().await;
    let old = cookie.split_once('=').unwrap().1;
    assert_eq!(old.len(), 43);
    assert!(crate::auth::is_token(old));
    let (restarted, _) = sign_in(original.dir.path(), ORIGIN, Some(EDGE_KEY)).await;
    assert!(
        restarted
            .check(old, crate::auth::now())
            .await
            .unwrap()
            .is_some()
    );

    let server = server_at(ORIGIN, None, None, Some(EDGE_KEY)).await;
    let cookie = server.browser().await;
    let token = cookie.split_once('=').unwrap().1;
    assert_eq!(token.len(), 43);
    assert!(token.starts_with(EDGE_KEY) && crate::auth::is_token(token));
    assert_ne!(cookie, server.browser().await);
    let wrong = format!(
        "{EDGE_KEY}{}{}",
        if token.as_bytes()[16] == b'A' {
            "B"
        } else {
            "A"
        },
        &token[17..]
    );
    assert!(crate::auth::is_token(&wrong));
    let auth = &server.gate.auth;
    assert!(
        auth.check(token, crate::auth::now())
            .await
            .unwrap()
            .is_some()
    );
    assert!(
        auth.check(&wrong, crate::auth::now())
            .await
            .unwrap()
            .is_none()
    );
}

/// Exercise the cross-origin exchange with a token issued by the app handoff.
/// The OTA manifest route exists only in an embedded build.
async fn native_fetch(server: &Server, token: &str, path: &str) {
    let origin = "lvsync://localhost";
    let marker = format!("x-lv-{}", token[..16].to_ascii_lowercase());
    let names = format!("authorization,if-none-match,{marker}");
    let preflight = server
        .send(
            Request::builder()
                .method(Method::OPTIONS)
                .uri(path)
                .header(header::ORIGIN, origin)
                .header(header::ACCESS_CONTROL_REQUEST_METHOD, "GET")
                .header(header::ACCESS_CONTROL_REQUEST_HEADERS, &names),
            "",
        )
        .await;
    assert_eq!(preflight.status(), StatusCode::OK);
    let headers = preflight.headers();
    assert_eq!(headers[header::ACCESS_CONTROL_ALLOW_ORIGIN], origin);
    assert_eq!(headers[header::ACCESS_CONTROL_MAX_AGE], "7200");
    let allowed = headers[header::ACCESS_CONTROL_ALLOW_HEADERS]
        .to_str()
        .unwrap();
    for name in names.split(',') {
        assert!(allowed.split(',').map(str::trim).any(|h| h == name));
    }

    let mut request = vec![
        ("origin", origin),
        (marker.as_str(), "1"),
        ("if-none-match", "old"),
    ];
    assert_eq!(
        server.get(path, &request).await.status(),
        StatusCode::UNAUTHORIZED
    );
    let bearer = format!("Bearer {token}");
    request.push(("authorization", &bearer));
    let answer = server.get(path, &request).await;
    assert_eq!(answer.status(), StatusCode::OK);
    assert_eq!(
        answer.headers()[header::ACCESS_CONTROL_ALLOW_ORIGIN],
        origin
    );
    let body = json(answer).await;
    if path == "/app-dist/manifest.json" {
        assert!(body["files"].is_array());
        assert!(body["version"].is_string());
    }
}

#[tokio::test]
async fn an_app_signs_in_with_a_verifier_only_it_knows() {
    use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
    use sha2::Digest as _;
    let server = server_at(ORIGIN, None, None, Some(EDGE_KEY)).await;
    let verifier = URL_SAFE_NO_PAD.encode([5; 32]);
    let challenge = URL_SAFE_NO_PAD.encode(sha2::Sha256::digest(&verifier));
    let state = URL_SAFE_NO_PAD.encode([6; 32]);
    let start = format!("/auth/start?challenge={challenge}&state={state}");
    let (id, authorize) = server.started(&start).await;
    assert!(!authorize.contains(&challenge) && !authorize.contains(&state));
    let back = server.issuer.approve(&authorize);
    let done = server
        .get(back.strip_prefix(ORIGIN).unwrap(), &[("cookie", &id)])
        .await;
    let link = location(&done);
    let (code, sent_state) = link
        .strip_prefix("liveview-signin://done?code=")
        .and_then(|rest| rest.split_once("&state="))
        .unwrap();
    assert_eq!(sent_state, state);
    // The system browser gets no session of its own.
    assert!(
        set_cookies(&done)
            .iter()
            .all(|c| !c.starts_with(access::SESSION_COOKIE))
    );

    let exchange = async |verifier: &str| {
        let body = serde_json::json!({"code": code, "verifier": verifier}).to_string();
        let request = Request::post("/auth/app/session")
            .header("content-type", "application/json")
            .header("origin", "lvsync://localhost")
            .body(Body::from(body))
            .unwrap();
        server.app.clone().oneshot(request).await.unwrap()
    };
    assert_eq!(exchange(&state).await.status(), StatusCode::BAD_REQUEST);
    let answer = exchange(&verifier).await;
    assert_eq!(
        answer.headers()[header::ACCESS_CONTROL_ALLOW_ORIGIN],
        "lvsync://localhost"
    );
    assert_eq!(answer.headers()[header::CACHE_CONTROL], "no-store");
    let token = json(answer).await["token"].as_str().unwrap().to_string();
    assert_eq!(token.len(), 43);
    assert!(token.starts_with(EDGE_KEY) && crate::auth::is_token(&token));
    assert_eq!(exchange(&verifier).await.status(), StatusCode::BAD_REQUEST);

    native_fetch(&server, &token, "/api/books").await;
    #[cfg(feature = "embedded")]
    native_fetch(&server, &token, "/app-dist/manifest.json").await;

    let bearer = format!("Bearer {token}");
    let own = [
        ("authorization", bearer.as_str()),
        ("origin", "lvsync://localhost"),
    ];
    assert_eq!(
        server.get("/api/books", &own).await.status(),
        StatusCode::OK
    );
    // AVFoundation can only send the same token as a cookie.
    let cookie = format!("{}={token}", access::SESSION_COOKIE);
    let audio = server
        .get("/api/audio?path=x", &[("cookie", &cookie)])
        .await;
    assert_ne!(audio.status(), StatusCode::UNAUTHORIZED);

    // Signing out everywhere ends the browser's session too.
    let browser = server.browser().await;
    let mut headers = own.to_vec();
    headers.push(("content-type", "application/json"));
    let out = server
        .send(
            with(Request::post("/auth/logout"), &headers),
            r#"{"everywhere":true}"#,
        )
        .await;
    assert_eq!(json(out).await["ended"], 2);
    for headers in [&own[..], &[("cookie", browser.as_str())]] {
        let status = server.get("/api/books", headers).await.status();
        assert_eq!(status, StatusCode::UNAUTHORIZED);
    }
}

#[tokio::test]
async fn each_way_to_fail_has_its_own_outcome_and_no_session() {
    let server = server().await;
    let outcome_of = async |server: &Server, uri: &str, cookie: &str| {
        let response = server.get(uri, &[("cookie", cookie)]).await;
        assert!(
            set_cookies(&response)
                .iter()
                .all(|c| c == "__Host-liveview_signin=")
        );
        location(&response)
    };
    let outcome = async |uri: &str, cookie: &str| outcome_of(&server, uri, cookie).await;
    // Denied, and only by the browser that asked.
    let (id, authorize) = server.started("/auth/start").await;
    let back = server.issuer.approve(&authorize);
    let back = back.strip_prefix(ORIGIN).unwrap();
    let denied = format!(
        "/auth/callback?error=access_denied&state={}",
        back.split_once("&state=").unwrap().1
    );
    assert_eq!(outcome(&denied, "x=y").await, "/?signin=expired");
    assert_eq!(outcome(&denied, &id).await, "/?signin=denied");
    // That used the sign-in up, even for a real code.
    assert_eq!(outcome(back, &id).await, "/?signin=expired");

    // Approved by someone who may not read here.
    let (id, authorize) = server.started("/auth/start").await;
    server.issuer.set_subject("someone-else");
    let back = server.issuer.approve(&authorize);
    assert_eq!(
        outcome(back.strip_prefix(ORIGIN).unwrap(), &id).await,
        "/?signin=refused"
    );
    // A code that is not the issuer's.
    let (id, authorize) = server.started("/auth/start").await;
    let back = server.issuer.approve(&authorize);
    let (_, state) = back.split_once("&state=").unwrap();
    let forged = format!("/auth/callback?code={}&state={state}", "A".repeat(43));
    assert_eq!(outcome(&forged, &id).await, "/?signin=refused");

    let server = self::server().await;
    server.issuer.set_down(true);
    for reason in ["unavailable", "unavailable", "unavailable", "busy"] {
        let end = outcome_of(&server, "/auth/start", "x=y").await;
        assert_eq!(end, format!("/?signin={reason}"));
    }
}

/// The marker cookie that a finished sign-in leaves, with its attributes checked.
fn marker(done: &Response) -> String {
    let cookie = done
        .headers()
        .get_all(header::SET_COOKIE)
        .iter()
        .map(|cookie| cookie.to_str().unwrap())
        .find(|cookie| cookie.starts_with("__Host-liveview_known="))
        .expect("a finished sign-in marks its browser");
    // The app's browser session shares only cookies that last.
    assert!(cookie.contains("Max-Age=34560000"), "{cookie}");
    assert!(cookie.contains("HttpOnly") && cookie.contains("SameSite=Lax"));
    cookie.split(';').next().unwrap().to_string()
}

#[tokio::test]
async fn a_stranger_cannot_keep_a_known_browser_from_signing_in() {
    use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
    let of_app = format!(
        "/auth/start?challenge={0}&state={0}",
        URL_SAFE_NO_PAD.encode([5; 32])
    );
    for start in ["/auth/start", &of_app] {
        let server = server().await;
        let (id, authorize) = server.started(start).await;
        let back = server.issuer.approve(&authorize);
        let back = back.strip_prefix(ORIGIN).unwrap();
        let known = marker(&server.get(back, &[("cookie", &id)]).await);
        // It opens nothing.
        let books = server.get("/api/books", &[("cookie", &known)]).await;
        assert_eq!(books.status(), StatusCode::UNAUTHORIZED);

        // Strangers take all they can get, from any address and with any claim.
        let mut busy = 0;
        for n in 0..20 {
            let claim = format!("203.0.113.{n}");
            let headers = [
                ("x-forwarded-for", claim.as_str()),
                ("cookie", "__Host-liveview_known=AAAA"),
            ];
            let to = server
                .start_from([198, 51, 100, n], "/auth/start", &headers)
                .await;
            busy += usize::from(to.ends_with("=busy"));
        }
        assert_eq!(busy, 18);
        assert_eq!(server.issuer.asked(), 3);
        let own = [("cookie", known.as_str())];
        let to = server.start_from([198, 51, 100, 1], start, &own).await;
        assert!(to.starts_with(&server.issuer.url), "{to}");
        // Four in five minutes and no more; the issuer allows five.
        let to = server.start_from([198, 51, 100, 1], start, &own).await;
        assert!(to.ends_with("=busy"), "{to}");
        assert_eq!(server.issuer.asked(), 4);
    }
}

#[tokio::test]
async fn one_address_cannot_keep_out_a_new_device() {
    let server = server().await;
    for n in 0..10 {
        // The header is a claim: no proxy is configured.
        let claim = format!("203.0.113.{n}");
        let headers = [("x-forwarded-for", claim.as_str())];
        let to = server
            .start_from([198, 51, 100, 1], "/auth/start", &headers)
            .await;
        assert_eq!(to.ends_with("=busy"), n >= 2, "{n}: {to}");
    }
    let to = server
        .start_from([198, 51, 100, 2], "/auth/start", &[])
        .await;
    assert!(to.starts_with(&server.issuer.url), "{to}");
}

#[tokio::test]
async fn a_sign_in_cannot_be_started_or_steered_by_another_site() {
    let server = server().await;
    for headers in [
        [
            ("sec-fetch-site", "cross-site"),
            ("sec-fetch-mode", "navigate"),
        ],
        [
            ("sec-fetch-site", "same-origin"),
            ("sec-fetch-mode", "no-cors"),
        ],
        [("sec-fetch-mode", "navigate"), ("sec-fetch-dest", "iframe")],
    ] {
        let status = server.get("/auth/start", &headers).await.status();
        assert_eq!(status, StatusCode::FORBIDDEN, "{headers:?}");
    }
    assert_eq!(
        server.get("/auth/start?challenge=x", &[]).await.status(),
        StatusCode::BAD_REQUEST
    );
    for target in ["//evil.example", "https://evil.example", "/%5Cevil.example"] {
        let (id, authorize) = server
            .started(&format!("/auth/start?return={target}"))
            .await;
        let back = server.issuer.approve(&authorize);
        let done = server
            .get(back.strip_prefix(ORIGIN).unwrap(), &[("cookie", &id)])
            .await;
        assert_eq!(location(&done), "/");
    }
}

#[tokio::test]
async fn a_machine_credential_still_works_and_only_when_accepted() {
    let server = server_with(Some(ACCESS_TOKEN), Some("apm-secret")).await;
    let bearer = format!("Bearer {ACCESS_TOKEN}");
    let books = server
        .get("/api/books", &[("authorization", &bearer)])
        .await;
    assert_eq!(books.status(), StatusCode::OK);
    let books = server
        .get("/api/books", &[("authorization", "Bearer nope")])
        .await;
    assert_eq!(books.status(), StatusCode::UNAUTHORIZED);

    // The APM token reports events and does nothing else.
    let apm = [
        ("x-liveview-apm-token", "apm-secret"),
        ("content-type", "application/json"),
    ];
    let sent = server
        .send(with(Request::post("/api/ingest"), &apm), "[]")
        .await;
    assert_eq!(sent.status(), StatusCode::OK);
    assert_eq!(
        server.get("/api/books", &apm).await.status(),
        StatusCode::UNAUTHORIZED
    );

    let dir = tempfile::tempdir().unwrap();
    let (auth, _) = sign_in(dir.path(), ORIGIN, None).await;
    let policy = HttpPolicy::parse(None, Some(ACCESS_TOKEN.into())).unwrap();
    assert!(policy.with_sign_in(auth, false).is_err());
}

#[tokio::test]
async fn a_broken_store_is_not_a_signed_out_reader() {
    let server = server().await;
    let cookie = server.browser().await;
    let database = sqlx::sqlite::SqlitePool::connect(&format!(
        "sqlite://{}",
        server.dir.path().join("auth.sqlite").display()
    ))
    .await
    .unwrap();
    sqlx::query("ALTER TABLE sessions RENAME TO lost")
        .execute(&database)
        .await
        .unwrap();
    let response = server.get("/api/books", &[("cookie", &cookie)]).await;
    assert_eq!(response.status(), StatusCode::SERVICE_UNAVAILABLE);
    assert_eq!(reason(&response), Some("unavailable"));
}

/// Without sign-in nothing of it is visible.
#[tokio::test]
async fn without_sign_in_there_are_no_auth_routes_or_headers() {
    let state = state_with(None).await;
    let table = api_routes(&state, None).table;
    assert!(table.iter().all(|(path, _)| !path.starts_with("/auth")));
    let app = build_app_with_policy(state, HttpPolicy::parse(None, None).unwrap());
    let request = Request::get("/api/books").header("origin", "lvsync://localhost");
    let response = app
        .oneshot(request.body(Body::empty()).unwrap())
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    assert!(
        !response
            .headers()
            .contains_key(header::ACCESS_CONTROL_EXPOSE_HEADERS)
    );
    assert!(!response.headers().contains_key(access::SIGN_IN_HEADER));
}

mod socket {
    use super::*;
    use tokio::io::{AsyncReadExt as _, AsyncWriteExt as _};

    /// Open a WebSocket by hand: the status line and headers, then the stream.
    async fn open(address: std::net::SocketAddr, extra: &str) -> (String, tokio::net::TcpStream) {
        let mut stream = tokio::net::TcpStream::connect(address).await.unwrap();
        let request = format!(
            "GET /ws HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\
             Sec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n{extra}\r\n"
        );
        stream.write_all(request.as_bytes()).await.unwrap();
        let mut head = Vec::new();
        while !head.ends_with(b"\r\n\r\n") {
            head.push(stream.read_u8().await.unwrap());
        }
        (
            String::from_utf8(head).unwrap().to_ascii_lowercase(),
            stream,
        )
    }

    #[tokio::test]
    async fn a_page_left_open_does_not_keep_an_idle_session() {
        let server = server().await;
        let cookie = server.browser().await;
        let file = sqlx::sqlite::SqliteConnectOptions::new()
            .filename(server.dir.path().join("auth.sqlite"));
        let database = sqlx::SqlitePool::connect_with(file).await.unwrap();
        // Last used so long ago that any use is written down.
        sqlx::query("UPDATE sessions SET seen_at = seen_at - 7200, idle_until = idle_until - 7200")
            .execute(&database)
            .await
            .unwrap();
        let used = || async {
            sqlx::query_scalar::<_, i64>("SELECT seen_at FROM sessions")
                .fetch_one(&database)
                .await
                .unwrap()
        };
        let before = used().await;

        let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0))
            .await
            .unwrap();
        let address = listener.local_addr().unwrap();
        let app = server.app.clone();
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let own = format!("Cookie: {cookie}\r\nOrigin: {ORIGIN}\r\n");
        let (head, _socket) = open(address, &own).await;
        assert!(head.starts_with("http/1.1 101"));
        assert_eq!(used().await, before, "connecting is not use");
        // Long enough for several checks of the open socket.
        tokio::time::sleep(std::time::Duration::from_millis(300)).await;
        assert_eq!(used().await, before, "nor is staying connected");
        let state = server.get("/auth/session", &[("cookie", &cookie)]).await;
        assert_eq!(json(state).await["signed_in"], true);
        assert_eq!(used().await, before, "nor is asking about the session");

        server.get("/api/books", &[("cookie", &cookie)]).await;
        assert!(used().await > before, "reading is");
    }

    #[tokio::test]
    async fn a_socket_needs_a_session_and_closes_when_it_is_revoked() {
        let server = server().await;
        let cookie = server.browser().await;
        let token = cookie.split_once('=').unwrap().1.to_string();
        let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0))
            .await
            .unwrap();
        let address = listener.local_addr().unwrap();
        let app = server.app.clone();
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });

        assert!(open(address, "").await.0.starts_with("http/1.1 401"));
        let foreign = format!("Cookie: {cookie}\r\nOrigin: https://evil.example\r\n");
        assert!(open(address, &foreign).await.0.starts_with("http/1.1 401"));
        let own = format!("Cookie: {cookie}\r\nOrigin: {ORIGIN}\r\n");
        assert!(open(address, &own).await.0.starts_with("http/1.1 101"));

        let app = format!(
            "Origin: lvsync://localhost\r\n\
             Sec-WebSocket-Protocol: liveview.v1, lv-session.{token}\r\n"
        );
        let (head, mut stream) = open(address, &app).await;
        assert!(head.starts_with("http/1.1 101"), "{head}");
        // The token is not echoed.
        assert!(head.contains("sec-websocket-protocol: liveview.v1\r\n"));

        server
            .gate
            .auth
            .revoke_all(crate::auth::now())
            .await
            .unwrap();
        let mut received = Vec::new();
        tokio::time::timeout(
            std::time::Duration::from_secs(5),
            stream.read_to_end(&mut received),
        )
        .await
        .expect("the server closes the socket")
        .unwrap();
        // The last frame is a close frame with the code 4401.
        let code = 4401u16.to_be_bytes();
        assert!(received.windows(2).any(|pair| pair == code), "{received:?}");
    }
}

/// Serve a sign-in with the local issuer for a real browser:
/// `cargo test --features embedded serve_local_sign_in -- --ignored --nocapture`.
#[tokio::test]
#[ignore = "runs until it is stopped"]
async fn serve_local_sign_in() {
    let listener = tokio::net::TcpListener::bind(("127.0.0.1", 4170))
        .await
        .unwrap();
    let server = server_at("http://localhost:4170", None, None, None).await;
    println!("http://localhost:4170, issuer {}", server.issuer.url);
    let service = server
        .app
        .into_make_service_with_connect_info::<std::net::SocketAddr>();
    axum::serve(listener, service).await.unwrap();
}
