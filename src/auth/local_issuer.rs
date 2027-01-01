//! A local stand-in for the issuer, with synthetic keys. It checks a relying party
//! as strictly as the v4 profile does and speaks its wire format, so the whole
//! sign-in runs over real sockets. It does not prove a passkey approval, the
//! issuer's own storage and limits, or a real browser's behaviour.

use super::cardea::{Client, TEST_ISSUER, random_id, sha256};
use super::config::tests as fixture;
use super::hybrid::{Jwks, PublicKey, SigningKey, decode_exact, verify_jws};
use super::issuer::HttpIssuer;
use super::{Auth, Config, now, open_store};
use axum::{
    Json, Router,
    extract::{Query, State},
    http::StatusCode,
    response::{Html, IntoResponse, Response},
    routing::{get, post},
};
use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use serde_json::{Value, json};
use std::collections::{BTreeMap, HashSet};
use std::path::Path;
use std::sync::{Arc, Mutex};

const PREFIX: &str = "urn:ietf:params:oauth:request_uri:";

struct Pushed {
    form: BTreeMap<String, String>,
    code: Option<String>,
    used: bool,
}

#[derive(Default)]
struct Memory {
    seen: HashSet<String>,
    requests: BTreeMap<String, Pushed>,
    /// What the next ID token claims instead, to test a refusal.
    subject: Option<String>,
    down: bool,
}

pub(crate) struct LocalIssuer {
    /// `http://127.0.0.1:<port>/oauth2/v4`
    pub(crate) url: String,
    key: SigningKey,
    client_key: PublicKey,
    client_id: String,
    redirect_uri: String,
    memory: Mutex<Memory>,
}

type Shared = State<Arc<LocalIssuer>>;

/// A sign-in configured like production, except that both ends are on loopback.
pub(crate) async fn sign_in(
    dir: &Path,
    public_origin: &str,
    edge_key: Option<&str>,
) -> (Auth, Arc<LocalIssuer>) {
    let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0))
        .await
        .unwrap();
    let url = format!("http://{}/oauth2/v4", listener.local_addr().unwrap());
    let mut seed = [3; 64];
    seed[32..].fill(4);
    let key = SigningKey::from_seed(&seed).unwrap();
    let mut config = Config::load(&fixture::write(dir, &key.key_id())).unwrap();
    config.edge_key = edge_key.map(str::to_owned);
    config.public_origin = public_origin.into();
    config.client = Client {
        issuer: url.clone(),
        redirect_uri: format!("{public_origin}/auth/callback"),
        ..config.client
    };
    let super::cardea::Credential::V4 {
        key: client_key, ..
    } = &config.client.credential
    else {
        panic!()
    };
    let jwk = serde_json::to_value(client_key.public_jwk()).unwrap();
    let issuer = Arc::new(LocalIssuer {
        url,
        key,
        client_key: PublicKey::from_bytes(
            &URL_SAFE_NO_PAD
                .decode(jwk["pub"].as_str().unwrap())
                .unwrap(),
        )
        .unwrap(),
        client_id: config.client.client_id.clone(),
        redirect_uri: config.client.redirect_uri.clone(),
        memory: Mutex::default(),
    });
    let app = Router::new()
        .route("/oauth2/v4/par", post(par))
        .route("/oauth2/v4/authorize", get(authorize))
        .route("/oauth2/v4/approve", get(approve))
        .route("/oauth2/v4/deny", get(deny))
        .route("/oauth2/v4/token", post(token))
        .route("/oauth2/v4/jwks", get(jwks))
        .with_state(issuer.clone());
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    let store = open_store(&config).await.unwrap();
    (
        Auth::new(config, Box::new(HttpIssuer::plain()), store),
        issuer,
    )
}

impl LocalIssuer {
    /// How many sign-ins it was asked for.
    pub(crate) fn asked(&self) -> usize {
        self.memory.lock().unwrap().requests.len()
    }
    pub(crate) fn set_subject(&self, subject: &str) {
        self.memory.lock().unwrap().subject = Some(subject.into());
    }

    pub(crate) fn set_down(&self, down: bool) {
        self.memory.lock().unwrap().down = down;
    }

    /// The owner approves the request an authorize URL names: where the browser
    /// goes next.
    pub(crate) fn approve(&self, authorize_url: &str) -> String {
        let (base, query) = authorize_url.split_once('?').unwrap();
        assert_eq!(base, format!("{}/authorize", self.url));
        let query = form(query);
        assert_eq!(query.len(), 2, "authorize takes exactly two parameters");
        assert_eq!(query["client_id"], self.client_id);
        self.approve_request(query["request_uri"].strip_prefix(PREFIX).unwrap())
    }

    fn approve_request(&self, id: &str) -> String {
        let mut memory = self.memory.lock().unwrap();
        let request = memory.requests.get_mut(id).unwrap();
        assert!(request.code.is_none(), "a request is approved once");
        let code = random_id::<32>();
        request.code = Some(code.clone());
        format!(
            "{}?code={code}&state={}",
            request.form["redirect_uri"], request.form["state"]
        )
    }

    /// Check a signed form as the profile requires; the fields without assertion.
    fn signed(&self, path: &str, body: &str) -> Result<BTreeMap<String, String>, &'static str> {
        let (exact, assertion) = body
            .split_once("&client_assertion=")
            .ok_or("the assertion comes last")?;
        let fields = form(exact);
        let names: Vec<&str> = exact
            .split('&')
            .map(|f| f.split_once('=').unwrap().0)
            .collect();
        if !names.is_sorted() || names.len() != fields.len() || exact.contains('+') {
            return Err("fields are sorted, unique and percent-encoded");
        }
        let key = std::slice::from_ref(&self.client_key);
        let claims = verify_jws(assertion, "cardea-assertion+jwt", key)
            .map_err(|_| "assertion signature")?;
        let claims: Value = serde_json::from_slice(&claims).map_err(|_| "assertion claims")?;
        let url = format!("{}/{path}", self.url);
        let iat = claims["iat"].as_i64().ok_or("iat")?;
        let jti = claims["jti"].as_str().ok_or("jti")?.to_string();
        let expected = json!({
            "iss": self.client_id, "sub": self.client_id, "aud": url, "htu": url, "htm": "POST",
            "body_digest": sha256(exact.as_bytes()), "iat": iat, "exp": iat + 60, "jti": jti,
            "key_generation": 1, "capability_generation": 1, "account_epoch": 1,
        });
        if claims != expected || (now() - iat).abs() > 10 || decode_exact(&jti, 16).is_err() {
            return Err("assertion claims");
        }
        if !self.memory.lock().unwrap().seen.insert(jti) {
            return Err("a replayed assertion");
        }
        let common = fields.get("client_id") == Some(&self.client_id)
            && fields.get("redirect_uri") == Some(&self.redirect_uri)
            && fields.get("client_assertion_type").map(String::as_str)
                == Some("urn:ietf:params:oauth:client-assertion-type:jwt-bearer");
        common.then_some(fields).ok_or("client fields")
    }

    fn mint(&self, request_id: &str, request: &Pushed, subject: Option<&String>) -> String {
        let at = now();
        let claims = json!({
            "iss": self.url, "sub": subject.map_or("owner", String::as_str),
            "aud": self.client_id, "iat": at, "exp": at + 300, "auth_time": at,
            "nonce": request.form["nonce"], "receipt_jti": random_id::<16>(),
            "request_id": request_id,
        });
        self.key
            .sign_jws("id+jwt", &serde_json::to_vec(&claims).unwrap(), &[9; 32])
    }
}

fn form(text: &str) -> BTreeMap<String, String> {
    text.split('&')
        .map(|field| {
            let (name, value) = field.split_once('=').unwrap();
            let value = percent_encoding::percent_decode_str(value)
                .decode_utf8()
                .unwrap();
            (name.to_string(), value.into_owned())
        })
        .collect()
}

fn refuse(why: &str) -> Response {
    eprintln!("local issuer refused: {why}");
    (
        StatusCode::BAD_REQUEST,
        Json(json!({"error": "invalid_request"})),
    )
        .into_response()
}

async fn par(State(issuer): Shared, body: String) -> Response {
    let fields = match issuer.signed("par", &body) {
        Ok(fields) => fields,
        Err(why) => return refuse(why),
    };
    let field = |name: &str| fields.get(name).map(String::as_str);
    if fields.len() != 9
        || field("response_type") != Some("code")
        || field("scope") != Some("openid")
        || field("code_challenge_method") != Some("S256")
        || field("code_challenge").is_none()
        || field("state").is_none()
        || field("nonce").is_none()
    {
        return refuse("authorization fields");
    }
    let mut memory = issuer.memory.lock().unwrap();
    if memory.down {
        return StatusCode::SERVICE_UNAVAILABLE.into_response();
    }
    let id = random_id::<32>();
    memory.requests.insert(
        id.clone(),
        Pushed {
            form: fields,
            code: None,
            used: false,
        },
    );
    (
        StatusCode::CREATED,
        Json(json!({"request_uri": format!("{PREFIX}{id}"), "expires_in": 300})),
    )
        .into_response()
}

async fn authorize(Query(query): Query<BTreeMap<String, String>>) -> Response {
    let id = query["request_uri"].strip_prefix(PREFIX).unwrap();
    Html(format!(
        "<h1>Local issuer</h1><p><a id=approve href=\"approve?id={id}\">Approve</a>
         <p><a id=deny href=\"deny?id={id}\">Deny</a>"
    ))
    .into_response()
}

/// How OAuth reports a refusal. The real issuer keeps it on its own page today.
async fn deny(
    State(issuer): Shared,
    Query(query): Query<BTreeMap<String, String>>,
) -> Html<String> {
    let url = {
        let memory = issuer.memory.lock().unwrap();
        let form = &memory.requests[&query["id"]].form;
        format!(
            "{}?error=access_denied&amp;state={}",
            form["redirect_uri"], form["state"]
        )
    };
    Html(format!(
        "<meta http-equiv=refresh content=\"0;url={url}\">Sign-in denied"
    ))
}

/// The real page also ends its form and leaves by a refresh.
async fn approve(
    State(issuer): Shared,
    Query(query): Query<BTreeMap<String, String>>,
) -> Html<String> {
    let url = issuer.approve_request(&query["id"]).replace('&', "&amp;");
    Html(format!(
        "<meta http-equiv=refresh content=\"0;url={url}\">Sign-in approved"
    ))
}

async fn token(State(issuer): Shared, body: String) -> Response {
    let fields = match issuer.signed("token", &body) {
        Ok(fields) => fields,
        Err(why) => return refuse(why),
    };
    if fields.len() != 6 || fields["grant_type"] != "authorization_code" {
        return refuse("token fields");
    }
    let mut memory = issuer.memory.lock().unwrap();
    let subject = memory.subject.take();
    let challenge = sha256(fields["code_verifier"].as_bytes());
    let Some((id, request)) = memory.requests.iter_mut().find(|(_, request)| {
        request.code.as_ref() == Some(&fields["code"])
            && !request.used
            && request.form["code_challenge"] == challenge
    }) else {
        return refuse("code");
    };
    request.used = true;
    let id_token = issuer.mint(id, request, subject.as_ref());
    Json(json!({
        "access_token": "unused", "token_type": "PoP", "expires_in": 300, "id_token": id_token,
    }))
    .into_response()
}

async fn jwks(State(issuer): Shared) -> Json<Jwks> {
    Json(Jwks {
        keys: vec![issuer.key.public_jwk()],
    })
}

const PRINCIPAL: &str = "AQEBAQEBAQEBAQEBAQEBAQ";

fn v1_fields(body: &str, seen: &mut HashSet<String>) -> BTreeMap<String, String> {
    use ed25519_dalek::{Signature, SigningKey as EdKey};
    let fields = form(body);
    let (input, sig) = fields["client_assertion"].rsplit_once('.').unwrap();
    let key = EdKey::from_bytes(&[7; 32]);
    key.verifying_key()
        .verify_strict(
            input.as_bytes(),
            &Signature::from_slice(&URL_SAFE_NO_PAD.decode(sig).unwrap()).unwrap(),
        )
        .unwrap();
    let (header, claims) = input.split_once('.').unwrap();
    let parse = |part: &str| {
        serde_json::from_slice::<Value>(&URL_SAFE_NO_PAD.decode(part).unwrap()).unwrap()
    };
    assert_eq!(
        parse(header),
        json!({"alg":"EdDSA","typ":"client-authentication+jwt","kid":super::cardea::kid(&key)})
    );
    let c = parse(claims);
    assert_eq!(c["aud"], TEST_ISSUER);
    assert_eq!(c["iss"], PRINCIPAL);
    assert_eq!(c["sub"], PRINCIPAL);
    let iat = c["iat"].as_i64().unwrap();
    assert!((now() - iat).abs() <= 10);
    assert_eq!(c["exp"], iat + 60);
    let jti = c["jti"].as_str().unwrap();
    decode_exact(jti, 16).unwrap();
    assert!(seen.insert(jti.into()));
    assert_eq!(fields["client_id"], PRINCIPAL);
    assert_eq!(
        fields["redirect_uri"],
        format!("{}/auth/callback", fixture::ORIGIN)
    );
    fields
}

// Reuse the public JWK from the shared test vectors. The matching throwaway
// private key is only compiled into the Rust test binary.
async fn v1_server() -> (String, String) {
    use ring::{
        rand::SystemRandom,
        signature::{RSA_PKCS1_SHA256, RsaKeyPair},
    };
    let vectors: Value = serde_json::from_str(include_str!("testdata/oidc-v1.json")).unwrap();
    let jwks = vectors["jwks"].clone();
    let pin = jwks["keys"][1]["kid"].as_str().unwrap().to_owned();
    let kid = pin.clone();
    let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0))
        .await
        .unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    type Transactions = State<Arc<Mutex<Memory>>>;
    let push = |State(memory): Transactions, body: String| async move {
        let mut memory = memory.lock().unwrap();
        let fields = v1_fields(&body, &mut memory.seen);
        assert_eq!(fields["scope"], "openid");
        assert_eq!(fields["response_type"], "code");
        assert_eq!(fields["code_challenge_method"], "S256");
        // The test browser returns the state as the one-time code.
        let state = fields["state"].clone();
        memory.requests.insert(
            state.clone(),
            Pushed {
                form: fields,
                code: None,
                used: false,
            },
        );
        (
            StatusCode::CREATED,
            Json(
                json!({"request_uri":format!("{PREFIX}{state}"),"expires_in":300,"extension":true}),
            ),
        )
    };
    let exchange = move |State(memory): Transactions, body: String| async move {
        let mut memory = memory.lock().unwrap();
        let fields = v1_fields(&body, &mut memory.seen);
        assert_eq!(fields["grant_type"], "authorization_code");
        let request = memory.requests.remove(&fields["code"]).unwrap();
        assert_eq!(
            request.form["code_challenge"],
            sha256(fields["code_verifier"].as_bytes())
        );
        let at = now();
        let part = |v: Value| URL_SAFE_NO_PAD.encode(v.to_string());
        let header = part(json!({"alg":"RS256","typ":"JWT","kid":kid}));
        let payload = part(json!({
            "iss": TEST_ISSUER, "aud": PRINCIPAL, "sub": "owner",
            "nonce": request.form["nonce"], "iat": at, "auth_time": at, "exp": at + 300,
        }));
        let input = format!("{header}.{payload}");
        let der = URL_SAFE_NO_PAD
            .decode(include_str!("testdata/throwaway-test-only-rsa.pk8.b64url").trim())
            .unwrap();
        let key = RsaKeyPair::from_pkcs8(&der).unwrap();
        let mut sig = vec![0; key.public().modulus_len()];
        key.sign(
            &RSA_PKCS1_SHA256,
            &SystemRandom::new(),
            input.as_bytes(),
            &mut sig,
        )
        .unwrap();
        let id_token = format!("{input}.{}", URL_SAFE_NO_PAD.encode(sig));
        Json(
            json!({"id_token":id_token,"access_token":"unused","token_type":"Bearer","scope":"openid","expires_in":300}),
        )
    };
    let app = Router::new()
        .route("/jwks", get(move || async move { Json(jwks) }))
        .route("/par", post(push))
        .route("/token", post(exchange))
        .with_state(Arc::new(Mutex::new(Memory::default())));
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    (base, pin)
}

pub(crate) async fn v1(dir: &Path) -> Auth {
    let (base, pin) = v1_server().await;
    let path = fixture::write(dir, &random_id::<32>());
    let old = std::fs::read_to_string(&path).unwrap();
    let seed = dir.join("seed");
    std::fs::write(&seed, URL_SAFE_NO_PAD.encode([7; 32])).unwrap();
    fixture::private(&seed, 0o600);
    let staged = format!(
        r#"{old}
[cardea_v1]
issuer="{}"
principal_id="AQEBAQEBAQEBAQEBAQEBAQ"
kid="fxA87LW3UQlp1ScN7k7OItLrotcuf-7LBG4e3xRLh6o"
subject="owner"
callback_uri="{}/auth/callback"
id_token_key_ids=["{pin}"]
seed_file={seed:?}
"#,
        TEST_ISSUER,
        fixture::ORIGIN
    );
    let load = |version: &str, text: &str| {
        std::fs::write(&path, format!("cardea_version={version:?}\n{text}")).unwrap();
        Config::load(&path)
    };
    assert!(!load("v4", &staged).unwrap().client.v1());
    assert!(load("v2", &staged).is_err());
    assert!(load("v1", &old).is_err());
    for bad in ["fxA87", "/auth/callback", "https://cardea.", "AQEBAQ"] {
        let broken = staged.replace(bad, "wrong");
        assert!(load("v1", &broken).is_err());
        assert!(load("v4", &broken).is_ok());
    }
    let mut config = load("v1", &staged.replace("key.json", "missing")).unwrap();
    let issuer = HttpIssuer::stub(&config.client, base);
    config.edge_key = Some("AAAAAAAAAAAAAAAA".into());
    let store = open_store(&config).await.unwrap();
    Auth::new(config, Box::new(issuer), store)
}
