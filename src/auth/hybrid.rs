//! The composite signature of the Cardea v4 profile: ML-DSA-65 and Ed25519 over
//! one message representative (RFC 10073), under the private JOSE name
//! `cardea-mldsa65-ed25519-v1`. Both halves must verify.
//!
//! Pure: the caller supplies keys and randomness. The behaviour is pinned by the
//! issuer's own golden vectors in `testdata/hybrid-v1.json`.

use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use ed25519_dalek::{Signature as EdSignature, Signer as _, SigningKey as EdSigningKey};
use ml_dsa::{EncodedSignature, EncodedVerifyingKey, MlDsa65, Seed, Signature as MlSignature};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256, Sha512};

const PREFIX: &[u8; 32] = b"CompositeAlgorithmSignatures2025";
const LABEL: &[u8] = b"COMPSIG-MLDSA65-Ed25519-SHA512";
pub const JOSE_ALG: &str = "cardea-mldsa65-ed25519-v1";
pub const KEY_ALG: &str = "ed25519-mldsa65";
/// The only signature context a relying party uses.
const JWS_CONTEXT: &str = "cardea:jws";
const ML_PUBLIC_KEY_LEN: usize = 1952;
const ML_SIGNATURE_LEN: usize = 3309;
const PUBLIC_KEY_LEN: usize = ML_PUBLIC_KEY_LEN + 32;
const SIGNATURE_LEN: usize = ML_SIGNATURE_LEN + 64;
pub const SEED_LEN: usize = 64;
/// The ceiling of the profile for one signed token.
pub const MAX_JWS_LEN: usize = 12_288;

/// Why a key or token was refused. Deliberately without detail.
#[derive(Debug, PartialEq, Eq)]
pub struct Invalid;
type Result<T> = std::result::Result<T, Invalid>;

fn check(ok: bool) -> Result<()> {
    if ok { Ok(()) } else { Err(Invalid) }
}

fn representative(context: &str, message: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(PREFIX.len() + LABEL.len() + 1 + context.len() + 64);
    out.extend_from_slice(PREFIX);
    out.extend_from_slice(LABEL);
    out.push(u8::try_from(context.len()).expect("contexts are short constants"));
    out.extend_from_slice(context.as_bytes());
    out.extend_from_slice(&Sha512::digest(message));
    out
}

fn key_id(key: &[u8]) -> String {
    framed_id(KEY_ALG, key)
}

pub fn framed_id(alg: &str, key: &[u8]) -> String {
    let mut hash = Sha256::new();
    for part in [b"cardea-key-v1".as_slice(), alg.as_bytes(), key] {
        hash.update(
            u32::try_from(part.len())
                .expect("keys are short")
                .to_be_bytes(),
        );
        hash.update(part);
    }
    URL_SAFE_NO_PAD.encode(hash.finalize())
}

/// Canonical unpadded base64url of exactly `len` bytes.
pub fn decode_exact(text: &str, len: usize) -> Result<Vec<u8>> {
    check(text.len() == (len * 8).div_ceil(6))?;
    let bytes = URL_SAFE_NO_PAD.decode(text).map_err(|_| Invalid)?;
    check(bytes.len() == len)?;
    Ok(bytes)
}

// p = 2^255 - 19, little-endian.
const P: [u8; 32] = {
    let mut p = [0xff; 32];
    p[0] = 0xed;
    p[31] = 0x7f;
    p
};
// The group order L = 2^252 + 27742317777372353535851937790883648493.
const L: [u8; 32] = [
    0xed, 0xd3, 0xf5, 0x5c, 0x1a, 0x63, 0x12, 0x58, 0xd6, 0x9c, 0xf7, 0xa2, 0xde, 0xf9, 0xde, 0x14,
    0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0x10,
];
/// The y-coordinates of the eight small-order points (each sign of `x` shares one).
const SMALL_ORDER_Y: [[u8; 32]; 5] = {
    let mut ys = [[0u8; 32]; 5];
    ys[0][0] = 1;
    ys[1] = P;
    ys[1][0] = 0xec;
    ys[3] = [
        0x26, 0xe8, 0x95, 0x8f, 0xc2, 0xb2, 0x27, 0xb0, 0x45, 0xc3, 0xf4, 0x89, 0xf2, 0xef, 0x98,
        0xf0, 0xd5, 0xdf, 0xac, 0x05, 0xd3, 0xc6, 0x33, 0x39, 0xb1, 0x38, 0x02, 0x88, 0x6d, 0x53,
        0xfc, 0x05,
    ];
    ys[4] = [
        0xc7, 0x17, 0x6a, 0x70, 0x3d, 0x4d, 0xd8, 0x4f, 0xba, 0x3c, 0x0b, 0x76, 0x0d, 0x10, 0x67,
        0x0f, 0x2a, 0x20, 0x53, 0xfa, 0x2c, 0x39, 0xcc, 0xc6, 0x4e, 0xc7, 0xfd, 0x77, 0x92, 0xac,
        0x03, 0x7a,
    ];
    ys
};

fn less_le(a: &[u8], b: &[u8]) -> bool {
    a.iter().rev().lt(b.iter().rev())
}

/// Canonical (`y < p`) and not of small order.
fn strict_point(encoded: &[u8]) -> bool {
    let mut y: [u8; 32] = encoded.try_into().expect("32-byte point");
    y[31] &= 0x7f;
    less_le(&y, &P) && !SMALL_ORDER_Y.contains(&y)
}

/// The private key: the 64-byte seed pair `xi || sk_e`, expanded once. An expanded
/// ML-DSA key is tens of kilobytes, too much to move through async stack frames.
pub struct SigningKey {
    ml: Box<ml_dsa::SigningKey<MlDsa65>>,
    ed: EdSigningKey,
    public: Vec<u8>,
}

impl SigningKey {
    pub fn from_seed(seed: &[u8; SEED_LEN]) -> Result<Self> {
        check(seed[..32] != seed[32..])?;
        let xi = Seed::try_from(&seed[..32]).map_err(|_| Invalid)?;
        let ml = Box::new(ml_dsa::SigningKey::<MlDsa65>::from_seed(&xi));
        let ed = EdSigningKey::from_bytes(seed[32..].try_into().map_err(|_| Invalid)?);
        let mut public = ml.expanded_key().verifying_key().encode().to_vec();
        public.extend_from_slice(ed.verifying_key().as_bytes());
        Ok(Self { ml, ed, public })
    }

    pub fn key_id(&self) -> String {
        key_id(&self.public)
    }

    #[cfg(test)]
    pub fn public_jwk(&self) -> PublicJwk {
        PublicJwk {
            kty: "AKP".into(),
            alg: JOSE_ALG.into(),
            public: URL_SAFE_NO_PAD.encode(&self.public),
            kid: self.key_id(),
            use_: "sig".into(),
        }
    }

    /// Hedged ML-DSA with the caller's 32 random bytes, then Ed25519.
    fn sign(&self, context: &str, message: &[u8], random: &[u8; 32]) -> Vec<u8> {
        let m = representative(context, message);
        // FIPS 204 Algorithm 2: u8(0) || u8(len(ctx)) || ctx || M'.
        let header = [0u8, LABEL.len() as u8];
        let mut out = self
            .ml
            .expanded_key()
            .sign_internal(&[&header, LABEL, &m], &ml_dsa::B32::from(*random))
            .encode()
            .to_vec();
        out.extend_from_slice(&self.ed.sign(&m).to_bytes());
        out
    }

    /// Compact JWS with the closed header `{alg, kid, typ}`.
    pub fn sign_jws(&self, typ: &str, payload: &[u8], random: &[u8; 32]) -> String {
        let header = serde_json::to_vec(&JwsHeader {
            alg: JOSE_ALG.into(),
            kid: self.key_id(),
            typ: typ.into(),
        })
        .expect("a string struct serializes");
        let input = format!(
            "{}.{}",
            URL_SAFE_NO_PAD.encode(header),
            URL_SAFE_NO_PAD.encode(payload)
        );
        let signature = self.sign(JWS_CONTEXT, input.as_bytes(), random);
        format!("{input}.{}", URL_SAFE_NO_PAD.encode(signature))
    }
}

#[derive(Clone)]
pub struct PublicKey {
    bytes: Vec<u8>,
    ml: Box<ml_dsa::VerifyingKey<MlDsa65>>,
    ed: ed25519_dalek::VerifyingKey,
}

impl PublicKey {
    pub fn from_bytes(bytes: &[u8]) -> Result<Self> {
        check(bytes.len() == PUBLIC_KEY_LEN)?;
        let (ml_bytes, ed_bytes) = bytes.split_at(ML_PUBLIC_KEY_LEN);
        check(strict_point(ed_bytes))?;
        let ed = ed25519_dalek::VerifyingKey::from_bytes(ed_bytes.try_into().map_err(|_| Invalid)?)
            .map_err(|_| Invalid)?;
        let encoded = EncodedVerifyingKey::<MlDsa65>::try_from(ml_bytes).map_err(|_| Invalid)?;
        let ml = Box::new(ml_dsa::VerifyingKey::<MlDsa65>::decode(&encoded));
        check(ml.encode().as_slice() == ml_bytes)?;
        Ok(Self {
            bytes: bytes.to_vec(),
            ml,
            ed,
        })
    }

    pub fn key_id(&self) -> String {
        key_id(&self.bytes)
    }

    /// Neither half is shared with `other`.
    fn disjoint(&self, other: &Self) -> bool {
        self.bytes[..ML_PUBLIC_KEY_LEN] != other.bytes[..ML_PUBLIC_KEY_LEN]
            && self.bytes[ML_PUBLIC_KEY_LEN..] != other.bytes[ML_PUBLIC_KEY_LEN..]
    }

    /// Runs both verifications; either failure is the same error.
    fn verify(&self, context: &str, message: &[u8], signature: &[u8]) -> Result<()> {
        check(signature.len() == SIGNATURE_LEN)?;
        let (ml_signature, ed_signature) = signature.split_at(ML_SIGNATURE_LEN);
        let m = representative(context, message);
        let ml_ok = EncodedSignature::<MlDsa65>::try_from(ml_signature)
            .ok()
            .and_then(|encoded| MlSignature::<MlDsa65>::decode(&encoded))
            .is_some_and(|signature| self.ml.verify_with_context(&m, LABEL, &signature));
        let ed_signature: &[u8; 64] = ed_signature.try_into().map_err(|_| Invalid)?;
        let ed_ok = strict_point(&ed_signature[..32])
            & less_le(&ed_signature[32..], &L)
            & self
                .ed
                .verify_strict(&m, &EdSignature::from_bytes(ed_signature))
                .is_ok();
        check(ml_ok & ed_ok)
    }
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PublicJwk {
    kty: String,
    alg: String,
    #[serde(rename = "pub")]
    public: String,
    kid: String,
    #[serde(rename = "use")]
    use_: String,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Jwks {
    pub keys: Vec<PublicJwk>,
}

/// The issuer's published keys: one, or two during a rotation. Keys that are not
/// in `pinned` are refused as a whole set, so a changed issuer needs an operator.
pub fn parse_jwks(body: &[u8], pinned: &[String]) -> Result<Vec<PublicKey>> {
    let set: Jwks = serde_json::from_slice(body).map_err(|_| Invalid)?;
    check((1..=2).contains(&set.keys.len()))?;
    let mut keys: Vec<PublicKey> = Vec::new();
    for jwk in &set.keys {
        check(jwk.kty == "AKP" && jwk.use_ == "sig" && jwk.alg == JOSE_ALG)?;
        let key = PublicKey::from_bytes(&decode_exact(&jwk.public, PUBLIC_KEY_LEN)?)?;
        check(key.key_id() == jwk.kid && pinned.contains(&jwk.kid))?;
        check(keys.iter().all(|other| other.disjoint(&key)))?;
        keys.push(key);
    }
    Ok(keys)
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct JwsHeader {
    alg: String,
    kid: String,
    typ: String,
}

/// Verify a compact JWS of one pinned `typ` and return its payload.
pub fn verify_jws(token: &str, typ: &str, keys: &[PublicKey]) -> Result<Vec<u8>> {
    check(token.len() <= MAX_JWS_LEN)?;
    let (input, signature) = token.rsplit_once('.').ok_or(Invalid)?;
    let (header, payload) = input.split_once('.').ok_or(Invalid)?;
    let header = URL_SAFE_NO_PAD.decode(header).map_err(|_| Invalid)?;
    let header: JwsHeader = serde_json::from_slice(&header).map_err(|_| Invalid)?;
    check(header.alg == JOSE_ALG && header.typ == typ)?;
    let signature = decode_exact(signature, SIGNATURE_LEN)?;
    // A further dot is not in the base64url alphabet.
    let payload = URL_SAFE_NO_PAD.decode(payload).map_err(|_| Invalid)?;
    let key = keys
        .iter()
        .find(|key| key.key_id() == header.kid)
        .ok_or(Invalid)?;
    key.verify(JWS_CONTEXT, input.as_bytes(), &signature)?;
    Ok(payload)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::Value;

    fn vectors() -> Value {
        serde_json::from_str(include_str!("testdata/hybrid-v1.json")).unwrap()
    }
    fn bytes(value: &Value) -> Vec<u8> {
        URL_SAFE_NO_PAD.decode(value.as_str().unwrap()).unwrap()
    }
    fn key(entry: &Value) -> SigningKey {
        SigningKey::from_seed(&bytes(&entry["seed"]).try_into().unwrap()).unwrap()
    }

    #[test]
    fn keys_and_signatures_match_the_golden_vectors() {
        let vectors = vectors();
        for entry in vectors["keys"].as_array().unwrap() {
            let key = key(entry);
            assert_eq!(key.public, bytes(&entry["pub"]));
            assert_eq!(key.key_id(), entry["key_id"].as_str().unwrap());
        }
        for entry in vectors["signatures"].as_array().unwrap() {
            let key = key(&vectors["keys"][entry["key"].as_u64().unwrap() as usize]);
            let (context, message) = (entry["ctx"].as_str().unwrap(), bytes(&entry["message"]));
            let signature = key.sign(context, &message, &bytes(&entry["rnd"]).try_into().unwrap());
            assert_eq!(signature, bytes(&entry["signature"]));
            let public = PublicKey::from_bytes(&key.public).unwrap();
            assert_eq!(public.verify(context, &message, &signature), Ok(()));
        }
    }

    #[test]
    fn every_negative_golden_vector_is_refused() {
        for entry in vectors()["negatives"].as_array().unwrap() {
            let verified = PublicKey::from_bytes(&bytes(&entry["pub"])).and_then(|key| {
                key.verify(
                    entry["ctx"].as_str().unwrap(),
                    &bytes(&entry["message"]),
                    &bytes(&entry["signature"]),
                )
            });
            assert_eq!(verified, Err(Invalid), "{}", entry["name"]);
        }
    }

    #[test]
    fn a_token_is_bound_to_its_type_key_and_bytes() {
        let vectors = vectors();
        let (signer, other) = (key(&vectors["keys"][0]), key(&vectors["keys"][1]));
        let public = |key: &SigningKey| PublicKey::from_bytes(&key.public).unwrap();
        let token = signer.sign_jws("id+jwt", b"{\"a\":1}", &[7; 32]);
        let verify = |token: &str, typ, key| verify_jws(token, typ, &[public(key)]);
        assert_eq!(verify(&token, "id+jwt", &signer), Ok(b"{\"a\":1}".to_vec()));
        assert_eq!(verify(&token, "cardea-at+jwt", &signer), Err(Invalid));
        assert_eq!(verify(&token, "id+jwt", &other), Err(Invalid));
        let parts: Vec<&str> = token.split('.').collect();
        let swapped = format!(
            "{}.{}.{}",
            parts[0],
            URL_SAFE_NO_PAD.encode("{\"a\":2}"),
            parts[2]
        );
        assert_eq!(verify(&swapped, "id+jwt", &signer), Err(Invalid));
        assert_eq!(
            verify(&format!("{token}.x"), "id+jwt", &signer),
            Err(Invalid)
        );
        let eddsa = format!(
            "{}.{}.{}",
            URL_SAFE_NO_PAD.encode(format!(
                r#"{{"alg":"EdDSA","kid":"{}","typ":"id+jwt"}}"#,
                signer.key_id()
            )),
            parts[1],
            parts[2]
        );
        assert_eq!(verify(&eddsa, "id+jwt", &signer), Err(Invalid));
    }

    #[test]
    fn a_key_set_with_an_unpinned_or_repeated_key_is_refused() {
        let vectors = vectors();
        let (first, second) = (key(&vectors["keys"][0]), key(&vectors["keys"][1]));
        let set = |keys: Vec<PublicJwk>| serde_json::to_vec(&Jwks { keys }).unwrap();
        let both = [first.key_id(), second.key_id()];
        let pair = set(vec![first.public_jwk(), second.public_jwk()]);
        assert_eq!(parse_jwks(&pair, &both).unwrap().len(), 2);
        assert!(parse_jwks(&pair, &both[..1]).is_err());
        assert!(parse_jwks(&set(vec![first.public_jwk(), first.public_jwk()]), &both).is_err());
        assert!(parse_jwks(&set(vec![]), &both).is_err());
    }
}
