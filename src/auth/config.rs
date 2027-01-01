//! Sign-in configuration: one file named by `LIVEVIEW_AUTH_CONFIG_FILE`. Without
//! the variable there is no sign-in and nothing else here runs. With it, anything
//! missing or malformed stops the server instead of opening it.

use super::cardea::{Client, Credential, kid};
use super::hybrid::{KEY_ALG, SEED_LEN, SigningKey, decode_exact};
use super::proxies::Proxies;
use serde::Deserialize;
use std::path::{Path, PathBuf};

pub const CONFIG_ENV: &str = "LIVEVIEW_AUTH_CONFIG_FILE";
const DAY: i64 = 86_400;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct V4 {
    issuer: String,
    key_file: PathBuf,
    key_generation: u64,
    capability_generation: u64,
    account_epoch: u64,
    id_token_key_ids: Vec<String>,
    allowed_subjects: Vec<String>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct V1 {
    issuer: String,
    principal_id: String,
    kid: String,
    callback_uri: String,
    subject: String,
    id_token_key_ids: Vec<String>,
    seed_file: PathBuf,
}
#[derive(Deserialize, Default)]
#[serde(rename_all = "lowercase")]
enum Version {
    #[default]
    V4,
    V1,
}
#[derive(Deserialize)]
struct File {
    #[serde(default)]
    cardea_version: Version,
    cardea_v1: Option<toml::Value>,
    #[serde(flatten)]
    v4: toml::Table,
    public_origin: String,
    edge_key_file: Option<PathBuf>,
    database: PathBuf,
    #[serde(default = "default_idle_days")]
    session_idle_days: i64,
    #[serde(default = "default_max_days")]
    session_max_days: i64,
    #[serde(default)]
    accept_access_token: bool,
    #[serde(default)]
    trusted_proxies: Vec<String>,
}

const fn default_idle_days() -> i64 {
    30
}
const fn default_max_days() -> i64 {
    90
}

/// The private file that `cardea vnext principal register --export-secret-file`
/// writes.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct KeyFile {
    principal_id: String,
    key_alg: String,
    key_id: String,
    kid: String,
    issuer: String,
    private_key_hex: String,
}

pub struct Config {
    pub client: Client,
    pub public_origin: String,
    pub allowed_subjects: Vec<String>,
    pub database: PathBuf,
    pub edge_key: Option<String>,
    pub session_idle: i64,
    pub session_max: i64,
    /// Whether LIVEVIEW_ACCESS_TOKEN still opens the server on its own.
    pub accept_access_token: bool,
    pub proxies: Proxies,
}

/// The configured file, or `None` when sign-in is off. Another `LIVEVIEW_AUTH…`
/// variable is a misspelling, and an empty value a half-made change: both are
/// errors, because "off" would leave the server open.
pub fn configured() -> Result<Option<PathBuf>, String> {
    // Lossy: a value that is not Unicode is a mistake too, and names no file.
    configured_by(std::env::vars_os().map(|(name, value)| {
        (
            name.to_string_lossy().into_owned(),
            value.to_string_lossy().into_owned(),
        )
    }))
}

fn configured_by(
    variables: impl Iterator<Item = (String, String)>,
) -> Result<Option<PathBuf>, String> {
    let mut path = None;
    for (name, value) in variables.filter(|(name, _)| name.starts_with("LIVEVIEW_AUTH")) {
        if name != CONFIG_ENV {
            return Err(format!("unknown variable {name}; expected {CONFIG_ENV}"));
        }
        if value.is_empty() {
            return Err(format!("{CONFIG_ENV} is set but empty"));
        }
        path = Some(PathBuf::from(value));
    }
    Ok(path)
}

/// Refuse a file that anyone but its owner can use.
pub fn check_private(path: &Path) -> Result<(), String> {
    let metadata = std::fs::metadata(path).map_err(|error| error.to_string())?;
    if !metadata.is_file() {
        return Err("not a regular file".into());
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt as _;
        if metadata.permissions().mode() & 0o077 != 0 {
            return Err("must be readable by its owner only (mode 0600)".into());
        }
    }
    Ok(())
}

/// `https://host[:port]` and nothing more.
fn https_origin(value: &str) -> Option<axum::http::uri::Authority> {
    let authority: axum::http::uri::Authority = value.strip_prefix("https://")?.parse().ok()?;
    let plain = !authority.as_str().contains('@')
        && !authority.host().is_empty()
        && authority.as_str() == authority.as_str().to_ascii_lowercase();
    plain.then_some(authority)
}

// Reject URL parser rewrites, including empty userinfo, dot segments and
// whitespace. A bare origin gains an implicit slash only during parsing.
fn v1_issuer(value: &str) -> bool {
    let Ok(url) = reqwest::Url::parse(value) else {
        return false;
    };
    value.starts_with("https://")
        && value.bytes().all(|b| b.is_ascii_graphic())
        && url.host().is_some()
        && url.username().is_empty()
        && url.password().is_none()
        && url.query().is_none()
        && url.fragment().is_none()
        && (url.as_str() == value || url.origin().ascii_serialization() == value)
}

fn issuer_url(value: &str) -> bool {
    let Some(rest) = value.strip_prefix("https://") else {
        return false;
    };
    let (host, path) = rest.split_once('/').unwrap_or((rest, ""));
    https_origin(&format!("https://{host}")).is_some()
        && !path.is_empty()
        && path.split('/').all(|part| {
            !part.is_empty()
                && part
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.'))
        })
}

impl Config {
    pub fn load(path: &Path) -> Result<Self, String> {
        let say =
            |error: &dyn std::fmt::Display| format!("sign-in configuration {path:?}: {error}");
        let text = std::fs::read_to_string(path).map_err(|error| say(&error))?;
        let file: File = toml::from_str(&text).map_err(|error| say(&error))?;
        Self::check(file).map_err(|error| say(&error))
    }

    fn check(file: File) -> Result<Self, String> {
        let require = |ok: bool, message: &str| if ok { Ok(()) } else { Err(message.to_string()) };
        require(
            https_origin(&file.public_origin).is_some(),
            "public_origin must be an https origin without a path",
        )?;
        let redirect_uri = format!("{}/auth/callback", file.public_origin);
        let (issuer, client_id, credential, id_token_key_ids, allowed_subjects) =
            match file.cardea_version {
                Version::V4 => {
                    let v: V4 = toml::Value::Table(file.v4)
                        .try_into()
                        .map_err(|_| "invalid v4 settings")?;
                    require(issuer_url(&v.issuer), "invalid issuer")?;
                    require(
                        v.key_generation > 0 && v.capability_generation > 0 && v.account_epoch > 0,
                        "key_generation, capability_generation and account_epoch start at 1",
                    )?;
                    require(
                        v.key_file.is_absolute(),
                        "key_file must be an absolute path",
                    )?;
                    let (id, key) = read_key(&v.key_file, &v.issuer)
                        .map_err(|error| format!("key_file {:?}: {error}", v.key_file))?;
                    require(
                        !v.id_token_key_ids.contains(&key.key_id()),
                        "id_token_key_ids names the issuer's keys, not this application's key",
                    )?;
                    (
                        v.issuer,
                        id,
                        Credential::V4 {
                            key,
                            key_generation: v.key_generation,
                            capability_generation: v.capability_generation,
                            account_epoch: v.account_epoch,
                        },
                        v.id_token_key_ids,
                        v.allowed_subjects,
                    )
                }
                Version::V1 => {
                    require(
                        file.v4.keys().all(|k| {
                            matches!(
                                k.as_str(),
                                "issuer"
                                    | "key_file"
                                    | "key_generation"
                                    | "capability_generation"
                                    | "account_epoch"
                                    | "id_token_key_ids"
                                    | "allowed_subjects"
                            )
                        }),
                        "unknown setting",
                    )?;
                    let v: V1 = file
                        .cardea_v1
                        .ok_or("missing cardea_v1")?
                        .try_into()
                        .map_err(|_| "invalid cardea_v1")?;
                    require(
                        v1_issuer(&v.issuer)
                            && decode_exact(&v.principal_id, 16).is_ok()
                            && v.callback_uri == redirect_uri
                            && v.seed_file.is_absolute(),
                        "invalid v1 registration",
                    )?;
                    check_private(&v.seed_file)?;
                    let text =
                        std::fs::read_to_string(&v.seed_file).map_err(|_| "cannot read v1 seed")?;
                    let bytes = decode_exact(line(&text), 32).map_err(|_| "invalid v1 seed")?;
                    let key = ed25519_dalek::SigningKey::from_bytes(
                        bytes.as_slice().try_into().expect("32 bytes"),
                    );
                    require(
                        bytes.iter().any(|b| *b != 0) && kid(&key) == v.kid,
                        "invalid v1 key",
                    )?;
                    (
                        v.issuer,
                        v.principal_id,
                        Credential::V1(key),
                        v.id_token_key_ids,
                        vec![v.subject],
                    )
                }
            };
        require(
            (1..=4).contains(&id_token_key_ids.len())
                && id_token_key_ids
                    .iter()
                    .all(|id| decode_exact(id, 32).is_ok()),
            "expected one to four issuer key IDs",
        )?;
        require(
            !allowed_subjects.is_empty()
                && allowed_subjects.iter().all(|s| {
                    (1..=256).contains(&s.len()) && s.bytes().all(|b| b.is_ascii_graphic())
                }),
            "invalid allowed subjects",
        )?;
        require(
            (1..=file.session_max_days).contains(&file.session_idle_days)
                && file.session_max_days <= 400,
            "session_idle_days must be at least 1 and at most session_max_days (400 or less)",
        )?;
        require(
            file.database.is_absolute(),
            "database must be an absolute path",
        )?;
        Ok(Self {
            client: Client {
                issuer,
                client_id,
                credential,
                redirect_uri,
                id_token_key_ids,
            },
            public_origin: file.public_origin,
            allowed_subjects,
            database: file.database,
            edge_key: file
                .edge_key_file
                .as_deref()
                .map(read_edge_key)
                .transpose()
                .map_err(|error| format!("edge_key_file: {error}"))?,
            session_idle: file.session_idle_days * DAY,
            session_max: file.session_max_days * DAY,
            accept_access_token: file.accept_access_token,
            proxies: Proxies::parse(&file.trusted_proxies)?,
        })
    }
}

fn line(text: &str) -> &str {
    text.strip_suffix("\r\n")
        .or_else(|| text.strip_suffix('\n'))
        .unwrap_or(text)
}

fn read_edge_key(path: &Path) -> Result<String, String> {
    if !path.is_absolute() {
        return Err("must be an absolute path".into());
    }
    check_private(path)?;
    let text = std::fs::read_to_string(path).map_err(|error| error.to_string())?;
    let key = line(&text);
    decode_exact(key, 12).map_err(|_| "expected 16 unpadded base64url characters")?;
    Ok(key.to_owned())
}

fn read_key(path: &Path, issuer: &str) -> Result<(String, SigningKey), String> {
    check_private(path)?;
    let text = std::fs::read_to_string(path).map_err(|error| error.to_string())?;
    // Never echo the parser's message: it could quote the key.
    let malformed = || "not a key exported by cardea".to_string();
    let file: KeyFile = serde_json::from_str(&text).map_err(|_| malformed())?;
    if file.issuer != issuer {
        return Err("the key belongs to another issuer".into());
    }
    let hex = file.private_key_hex.as_bytes();
    if file.key_alg != KEY_ALG
        || file.kid != file.key_id
        || decode_exact(&file.principal_id, 16).is_err()
        || hex.len() != SEED_LEN * 2
        || !hex.iter().all(u8::is_ascii_hexdigit)
    {
        return Err(malformed());
    }
    let mut seed = [0; SEED_LEN];
    for (byte, digits) in seed.iter_mut().zip(hex.chunks(2)) {
        let digits = std::str::from_utf8(digits).map_err(|_| malformed())?;
        *byte = u8::from_str_radix(digits, 16).map_err(|_| malformed())?;
    }
    let key = SigningKey::from_seed(&seed).map_err(|_| malformed())?;
    if key.key_id() != file.key_id {
        return Err("key_id does not match the key".into());
    }
    Ok((file.principal_id, key))
}

#[cfg(test)]
pub mod tests {
    use super::*;
    use crate::auth::cardea::random_id;

    pub const ISSUER: &str = "https://id.example.org/oauth2/v4";
    pub const ORIGIN: &str = "https://reader.example.org";

    /// A synthetic key: 32 bytes of 7, then 32 bytes of 8.
    pub fn key() -> SigningKey {
        let mut seed = [7; SEED_LEN];
        seed[32..].fill(8);
        SigningKey::from_seed(&seed).unwrap()
    }

    /// Write a complete configuration and return its path.
    pub fn write(dir: &Path, id_token_key_id: &str) -> PathBuf {
        let key_id = key().key_id();
        let key_file = dir.join("key.json");
        std::fs::write(
            &key_file,
            serde_json::json!({
                "principal_id": "AAAAAAAAAAAAAAAAAAAAAA", "key_alg": KEY_ALG,
                "key_id": key_id, "kid": key_id, "issuer": ISSUER,
                "private_key_hex": "07".repeat(32) + &"08".repeat(32),
            })
            .to_string(),
        )
        .unwrap();
        private(&key_file, 0o600);
        let config = dir.join("auth.toml");
        std::fs::write(
            &config,
            format!(
                "issuer = \"{ISSUER}\"\npublic_origin = \"{ORIGIN}\"\nkey_file = {key_file:?}\n\
                 key_generation = 1\ncapability_generation = 1\naccount_epoch = 1\n\
                 id_token_key_ids = [\"{id_token_key_id}\"]\nallowed_subjects = [\"owner\"]\n\
                 database = {:?}\n",
                dir.join("auth.sqlite")
            ),
        )
        .unwrap();
        config
    }

    pub(crate) fn private(path: &Path, mode: u32) {
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt as _;
            std::fs::set_permissions(path, std::fs::Permissions::from_mode(mode)).unwrap();
        }
    }

    #[test]
    fn sign_in_is_off_without_the_variable_and_never_by_mistake() {
        let from = |pairs: &[(&str, &str)]| {
            configured_by(
                pairs
                    .iter()
                    .map(|(name, value)| ((*name).to_string(), (*value).to_string()))
                    .collect::<Vec<_>>()
                    .into_iter(),
            )
        };
        assert_eq!(from(&[("LIVEVIEW_ACCESS_TOKEN", "x")]), Ok(None));
        assert_eq!(from(&[(CONFIG_ENV, "/a")]), Ok(Some("/a".into())));
        assert!(from(&[(CONFIG_ENV, "")]).is_err());
        assert!(from(&[("LIVEVIEW_AUTH_CONFIG", "/a")]).is_err());
    }

    #[test]
    fn issuer_urls_match_the_worker() {
        let v: serde_json::Value =
            serde_json::from_str(include_str!("testdata/oidc-v1.json")).unwrap();
        for (group, ok) in [("accept", true), ("reject", false)] {
            for value in v["issuers"][group].as_array().unwrap() {
                assert_eq!(v1_issuer(value.as_str().unwrap()), ok, "{value}");
            }
        }
    }

    #[test]
    fn a_complete_configuration_loads() {
        let dir = tempfile::tempdir().unwrap();
        let config = Config::load(&write(dir.path(), &random_id::<32>())).unwrap();
        assert_eq!(
            config.client.redirect_uri,
            "https://reader.example.org/auth/callback"
        );
        assert_eq!(config.session_idle, 30 * DAY);
        assert!(!config.accept_access_token);
    }

    #[test]
    fn every_missing_or_malformed_setting_is_an_error() {
        let dir = tempfile::tempdir().unwrap();
        let path = write(dir.path(), &random_id::<32>());
        let good = std::fs::read_to_string(&path).unwrap();
        let refused = |text: String| {
            std::fs::write(&path, text).unwrap();
            Config::load(&path).is_err()
        };
        for line in good.lines() {
            let without: String = good
                .lines()
                .filter(|other| *other != line)
                .map(|other| format!("{other}\n"))
                .collect();
            assert!(refused(without), "accepted without: {line}");
        }
        for (from, to) in [
            ("https://reader.example.org", "http://reader.example.org"),
            ("https://reader.example.org", "https://reader.example.org/"),
            (
                "https://id.example.org/oauth2/v4",
                "http://id.example.org/oauth2/v4",
            ),
            (
                "https://id.example.org/oauth2/v4",
                "https://other.example.org/oauth2/v4",
            ),
            (
                "https://id.example.org/oauth2/v4",
                "https://id.example.org/oauth2/v4/",
            ),
            ("account_epoch = 1", "account_epoch = 0"),
            ("[\"owner\"]", "[]"),
            ("account_epoch = 1", "account_epoch = 1\nunknown = 1"),
            (
                "account_epoch = 1",
                "account_epoch = 1\nsession_idle_days = 91",
            ),
            (
                "account_epoch = 1",
                "account_epoch = 1\ntrusted_proxies = [\"proxy.example\"]",
            ),
        ] {
            assert!(refused(good.replacen(from, to, 1)), "accepted {to}");
        }
        assert!(!refused(good.clone()));
        assert!(Config::load(&dir.path().join("absent.toml")).is_err());
        private(&dir.path().join("key.json"), 0o640);
        assert!(refused(good));
    }

    #[test]
    fn edge_key_must_be_private_and_well_formed() {
        let dir = tempfile::tempdir().unwrap();
        let path = write(dir.path(), &random_id::<32>());
        let base = std::fs::read_to_string(&path).unwrap();
        let edge = dir.path().join("edge");
        std::fs::write(&path, format!("{base}edge_key_file = {edge:?}\n")).unwrap();
        assert!(Config::load(&path).is_err());
        for bad in [
            "",
            "short",
            "0123456789abcdef=",
            "0123456789abcde+",
            "0123456789abcdef\n\n",
        ] {
            std::fs::write(&edge, bad).unwrap();
            private(&edge, 0o600);
            let error = Config::load(&path).err().unwrap();
            assert!(error.contains("edge_key_file") && !error.contains("012345"));
        }
        let key = random_id::<12>();
        std::fs::write(&edge, format!("{key}\n")).unwrap();
        assert_eq!(Config::load(&path).unwrap().edge_key, Some(key));
        #[cfg(unix)]
        {
            private(&edge, 0o644);
            assert!(Config::load(&path).is_err());
        }
    }

    #[test]
    fn a_key_file_error_never_shows_the_key() {
        let dir = tempfile::tempdir().unwrap();
        let path = write(dir.path(), &random_id::<32>());
        std::fs::write(dir.path().join("key.json"), "0707070707 not json").unwrap();
        let error = Config::load(&path).err().unwrap();
        assert!(!error.contains("0707"), "{error}");
    }
}
