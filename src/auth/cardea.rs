//! The relying-party side of the Cardea v4 sign-in profile: a signed pushed
//! authorization request, a browser approval, and a signed code exchange.
//!
//! Pure: it builds requests and checks answers. Sending them and the clock belong
//! to the caller, so the same code can run on another host.

use super::hybrid::{Invalid, MAX_JWS_LEN, SigningKey, decode_exact, parse_jwks, verify_jws};
use super::store::Approval;
use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use percent_encoding::{AsciiSet, NON_ALPHANUMERIC, utf8_percent_encode};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

const REQUEST_URI_PREFIX: &str = "urn:ietf:params:oauth:request_uri:";
const ASSERTION_TYPE: &str = "urn:ietf:params:oauth:client-assertion-type:jwt-bearer";
const ASSERTION_LIFETIME: i64 = 60;
const TOKEN_LIFETIME: i64 = 300;
const CLOCK_SKEW: i64 = 10;
/// RFC 3986 unreserved characters stay; everything else is escaped.
const FORM: &AsciiSet = &NON_ALPHANUMERIC
    .remove(b'-')
    .remove(b'.')
    .remove(b'_')
    .remove(b'~');

pub fn escape(value: &str) -> String {
    utf8_percent_encode(value, FORM).to_string()
}

pub fn sha256(value: &[u8]) -> String {
    URL_SAFE_NO_PAD.encode(Sha256::digest(value))
}

/// Fresh random bytes, encoded.
pub fn random_id<const N: usize>() -> String {
    URL_SAFE_NO_PAD.encode(random::<N>())
}

fn random<const N: usize>() -> [u8; N] {
    let mut bytes = [0; N];
    getrandom::fill(&mut bytes).expect("the system has randomness");
    bytes
}

/// The registration of this installation with the issuer.
pub struct Client {
    pub issuer: String,
    pub client_id: String,
    pub redirect_uri: String,
    pub key: SigningKey,
    pub key_generation: u64,
    pub capability_generation: u64,
    pub account_epoch: u64,
    /// Key IDs of the issuer's ID-token keys that this installation accepts.
    pub id_token_key_ids: Vec<String>,
}

/// One form request, ready to send.
pub struct Request {
    pub url: String,
    pub body: String,
}

/// What an ID token has to answer.
pub struct Expected<'a> {
    pub nonce: &'a str,
    pub request_id: &'a str,
    pub started_at: i64,
}

#[derive(Serialize)]
struct Assertion<'a> {
    // In the order of canonical JSON.
    account_epoch: u64,
    aud: &'a str,
    body_digest: String,
    capability_generation: u64,
    exp: i64,
    htm: &'static str,
    htu: &'a str,
    iat: i64,
    iss: &'a str,
    jti: String,
    key_generation: u64,
    sub: &'a str,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Pushed {
    request_uri: String,
    expires_in: i64,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Tokens {
    #[serde(rename = "access_token")]
    _access_token: serde::de::IgnoredAny,
    token_type: String,
    expires_in: i64,
    id_token: String,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct IdToken {
    iss: String,
    sub: String,
    aud: String,
    iat: i64,
    exp: i64,
    nonce: String,
    auth_time: i64,
    receipt_jti: String,
    request_id: String,
}

impl Client {
    pub fn push(&self, state: &str, nonce: &str, verifier: &str, now: i64) -> Request {
        self.signed(
            "par",
            vec![
                ("response_type", "code"),
                ("scope", "openid"),
                ("code_challenge_method", "S256"),
                ("code_challenge", &sha256(verifier.as_bytes())),
                ("state", state),
                ("nonce", nonce),
            ],
            now,
        )
    }

    pub fn exchange(&self, code: &str, verifier: &str, now: i64) -> Request {
        self.signed(
            "token",
            vec![
                ("grant_type", "authorization_code"),
                ("code", code),
                ("code_verifier", verifier),
            ],
            now,
        )
    }

    /// Sorted fields, then an assertion over exactly those bytes.
    fn signed<'a>(&'a self, path: &str, mut fields: Vec<(&str, &'a str)>, now: i64) -> Request {
        fields.extend([
            ("client_id", self.client_id.as_str()),
            ("redirect_uri", self.redirect_uri.as_str()),
            ("client_assertion_type", ASSERTION_TYPE),
        ]);
        fields.sort_unstable();
        let form = fields
            .iter()
            .map(|(name, value)| format!("{name}={}", escape(value)))
            .collect::<Vec<_>>()
            .join("&");
        let url = format!("{}/{path}", self.issuer);
        let claims = serde_json::to_vec(&Assertion {
            account_epoch: self.account_epoch,
            aud: &url,
            body_digest: sha256(form.as_bytes()),
            capability_generation: self.capability_generation,
            exp: now + ASSERTION_LIFETIME,
            htm: "POST",
            htu: &url,
            iat: now,
            iss: &self.client_id,
            jti: random_id::<16>(),
            key_generation: self.key_generation,
            sub: &self.client_id,
        })
        .expect("strings and integers serialize");
        let assertion = self
            .key
            .sign_jws("cardea-assertion+jwt", &claims, &random());
        Request {
            body: format!("{form}&client_assertion={assertion}"),
            url,
        }
    }

    /// The ID of an accepted request.
    pub fn pushed(&self, body: &[u8]) -> Result<String, Invalid> {
        let pushed: Pushed = serde_json::from_slice(body).map_err(|_| Invalid)?;
        let id = pushed
            .request_uri
            .strip_prefix(REQUEST_URI_PREFIX)
            .ok_or(Invalid)?;
        decode_exact(id, 32)?;
        if !(1..=TOKEN_LIFETIME).contains(&pushed.expires_in) {
            return Err(Invalid);
        }
        Ok(id.into())
    }

    /// Where the browser asks for the approval. It carries no state of ours.
    pub fn authorize_url(&self, request_id: &str) -> String {
        format!(
            "{}/authorize?client_id={}&request_uri={}",
            self.issuer,
            escape(&self.client_id),
            escape(&format!("{REQUEST_URI_PREFIX}{request_id}"))
        )
    }

    pub fn jwks_url(&self) -> String {
        format!("{}/jwks", self.issuer)
    }

    /// Check the token answer. The access token is dropped: only the approval counts.
    pub fn approval(
        &self,
        tokens: &[u8],
        jwks: &[u8],
        expected: &Expected<'_>,
        now: i64,
    ) -> Result<Approval, Invalid> {
        let tokens: Tokens = serde_json::from_slice(tokens).map_err(|_| Invalid)?;
        let keys = parse_jwks(jwks, &self.id_token_key_ids)?;
        if tokens.token_type != "PoP"
            || tokens.expires_in != TOKEN_LIFETIME
            || tokens.id_token.len() > MAX_JWS_LEN
        {
            return Err(Invalid);
        }
        let claims = verify_jws(&tokens.id_token, "id+jwt", &keys)?;
        let token: IdToken = serde_json::from_slice(&claims).map_err(|_| Invalid)?;
        decode_exact(&token.receipt_jti, 16)?;
        let fresh = token.iat <= now + CLOCK_SKEW
            && now < token.exp
            && token.exp > token.iat
            && token.exp - token.iat <= TOKEN_LIFETIME
            && token.auth_time <= token.iat
            // The approval answers this request, not an earlier one.
            && token.auth_time + CLOCK_SKEW >= expected.started_at;
        let ours = token.iss == self.issuer
            && token.aud == self.client_id
            && token.nonce == expected.nonce
            && token.request_id == expected.request_id;
        if !fresh || !ours {
            return Err(Invalid);
        }
        Ok(Approval {
            subject: token.sub,
            request_id: token.request_id,
            receipt_id: token.receipt_jti,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::super::hybrid::{Jwks, PublicKey};
    use super::*;
    use serde_json::json;

    fn client() -> (Client, SigningKey) {
        let key = |n: u8| {
            let mut seed = [n; 64];
            seed[32..].fill(n + 1);
            SigningKey::from_seed(&seed).unwrap()
        };
        let issuer_key = key(10);
        let client = Client {
            issuer: "https://id.example.org/oauth2/v4".into(),
            client_id: "AAAAAAAAAAAAAAAAAAAAAA".into(),
            redirect_uri: "https://reader.example.org/auth/callback".into(),
            key: key(20),
            key_generation: 1,
            capability_generation: 2,
            account_epoch: 3,
            id_token_key_ids: vec![issuer_key.key_id()],
        };
        (client, issuer_key)
    }

    #[test]
    fn requests_are_sorted_escaped_and_signed_over_their_exact_bytes() {
        let (client, _) = client();
        for (request, names) in [
            (
                client.push("st", "no", "ver", 1000),
                "client_assertion_type client_id code_challenge code_challenge_method nonce \
                 redirect_uri response_type scope state",
            ),
            (
                client.exchange("co", "ver", 1000),
                "client_assertion_type client_id code code_verifier grant_type redirect_uri",
            ),
        ] {
            let (form, assertion) = request.body.split_once("&client_assertion=").unwrap();
            let sent: Vec<&str> = form
                .split('&')
                .map(|field| field.split_once('=').unwrap().0)
                .collect();
            assert_eq!(sent.join(" "), names);
            assert!(
                form.contains("redirect_uri=https%3A%2F%2Freader.example.org%2Fauth%2Fcallback")
            );
            let key = PublicKey::from_bytes(
                &URL_SAFE_NO_PAD
                    .decode(
                        serde_json::to_value(client.key.public_jwk()).unwrap()["pub"]
                            .as_str()
                            .unwrap(),
                    )
                    .unwrap(),
            )
            .unwrap();
            let payload = verify_jws(assertion, "cardea-assertion+jwt", &[key]).unwrap();
            let claims: serde_json::Value = serde_json::from_slice(&payload).unwrap();
            assert_eq!(claims["body_digest"], sha256(form.as_bytes()));
            assert_eq!(claims["aud"], request.url);
            assert_eq!(claims["htu"], request.url);
            assert_eq!(claims["exp"], 1060);
            assert_eq!(claims["account_epoch"], 3);
        }
    }

    #[test]
    fn only_a_request_uri_of_the_profile_is_accepted() {
        let (client, _) = client();
        let id = random_id::<32>();
        let answer = |uri: String, ttl| {
            serde_json::to_vec(&json!({"request_uri": uri, "expires_in": ttl})).unwrap()
        };
        let good = answer(format!("{REQUEST_URI_PREFIX}{id}"), 300);
        assert_eq!(client.pushed(&good).as_deref(), Ok(id.as_str()));
        assert!(client.pushed(&answer(id.clone(), 300)).is_err());
        assert!(
            client
                .pushed(&answer(format!("{REQUEST_URI_PREFIX}x"), 300))
                .is_err()
        );
        assert!(
            client
                .pushed(&answer(format!("{REQUEST_URI_PREFIX}{id}"), 0))
                .is_err()
        );
        assert_eq!(
            client.authorize_url(&id),
            format!(
                "https://id.example.org/oauth2/v4/authorize?client_id=AAAAAAAAAAAAAAAAAAAAAA\
                 &request_uri=urn%3Aietf%3Aparams%3Aoauth%3Arequest_uri%3A{id}"
            )
        );
    }

    #[test]
    fn an_id_token_must_answer_this_request_now() {
        let (client, issuer_key) = client();
        let request_id = random_id::<32>();
        let jwks = serde_json::to_vec(&Jwks {
            keys: vec![issuer_key.public_jwk()],
        })
        .unwrap();
        let good = json!({
            "iss": client.issuer, "sub": "owner", "aud": client.client_id,
            "iat": 1000, "exp": 1300, "nonce": "nonce", "auth_time": 995,
            "receipt_jti": random_id::<16>(), "request_id": request_id,
        });
        let check = |change: &dyn Fn(&mut serde_json::Value), now| {
            let mut claims = good.clone();
            change(&mut claims);
            let token =
                issuer_key.sign_jws("id+jwt", &serde_json::to_vec(&claims).unwrap(), &[1; 32]);
            let tokens = json!({
                "access_token": "x", "token_type": "PoP", "expires_in": 300, "id_token": token,
            });
            client.approval(
                &serde_json::to_vec(&tokens).unwrap(),
                &jwks,
                &Expected {
                    nonce: "nonce",
                    request_id: &request_id,
                    started_at: 990,
                },
                now,
            )
        };
        assert_eq!(check(&|_| {}, 1001).unwrap().subject, "owner");
        assert!(check(&|_| {}, 1300).is_err());
        assert!(check(&|_| {}, 980).is_err());
        for (name, value) in [
            ("iss", json!("https://other.example.org/oauth2/v4")),
            ("aud", json!("BBBBBBBBBBBBBBBBBBBBBB")),
            ("nonce", json!("other")),
            ("request_id", json!(random_id::<32>())),
            ("receipt_jti", json!("short")),
            ("exp", json!(1301)),
            ("auth_time", json!(1001)),
            ("auth_time", json!(979)),
            ("admin", json!(true)),
        ] {
            assert!(
                check(&|claims| claims[name] = value.clone(), 1001).is_err(),
                "{name} = {value}"
            );
        }
    }
}
