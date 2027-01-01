//! Talking to the issuer over HTTPS.

use super::cardea::{Client, Request};
use async_trait::async_trait;
use std::time::Duration;

const MAX_ANSWER: usize = 64 * 1024;

pub struct Answer {
    pub status: u16,
    pub body: Vec<u8>,
}

#[async_trait]
pub trait Issuer: Send + Sync {
    async fn post(&self, request: Request) -> Result<Answer, String>;
    async fn get(&self, url: &str) -> Result<Answer, String>;
}

pub struct HttpIssuer {
    http: reqwest::Client,
    json_base: Option<String>,
    #[cfg(test)]
    loopback: Option<String>,
}

impl HttpIssuer {
    pub fn new(client: &Client) -> Result<Self, String> {
        let mut issuer = Self::build(true)?;
        if client.v1() {
            issuer.json_base = Some(format!("{}/", client.issuer.trim_end_matches('/')));
        }
        Ok(issuer)
    }

    /// A local issuer in a test has no certificate.
    #[cfg(test)]
    pub fn plain() -> Self {
        Self::build(false).unwrap()
    }

    #[cfg(test)]
    pub fn stub(client: &Client, base: String) -> Self {
        let mut issuer = Self::new(client).unwrap();
        issuer.http = Self::plain().http;
        issuer.loopback = Some(base);
        issuer
    }

    fn destination(&self, url: &str) -> (String, bool) {
        let json = self
            .json_base
            .as_ref()
            .is_some_and(|base| url.starts_with(base));
        #[cfg(test)]
        if let Some(base) = &self.loopback {
            let path = url.strip_prefix(self.json_base.as_ref().unwrap()).unwrap();
            return (format!("{base}/{path}"), json);
        }
        (url.to_owned(), json)
    }

    fn build(https_only: bool) -> Result<Self, String> {
        reqwest::Client::builder()
            .https_only(https_only)
            .redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_secs(10))
            .build()
            .map(|http| Self {
                http,
                json_base: None,
                #[cfg(test)]
                loopback: None,
            })
            .map_err(|error| error.to_string())
    }
}

async fn read(
    json: bool,
    sent: Result<reqwest::Response, reqwest::Error>,
) -> Result<Answer, String> {
    // The URL of a request is never secret here, but an error needs none.
    let mut response = sent.map_err(|error| error.without_url().to_string())?;
    let status = response.status().as_u16();
    // V4 historically checks the bytes regardless of the media type.
    if json && (200..300).contains(&status) {
        let mime = response
            .headers()
            .get("content-type")
            .and_then(|v| v.to_str().ok())
            .unwrap_or_default()
            .split(';')
            .next()
            .unwrap_or_default()
            .trim();
        if !mime.eq_ignore_ascii_case("application/json")
            && !mime.eq_ignore_ascii_case("application/jwk-set+json")
        {
            return Err("expected JSON".into());
        }
    }
    let mut body = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|error| error.without_url().to_string())?
    {
        if body.len() + chunk.len() > MAX_ANSWER {
            return Err("the answer is too large".into());
        }
        body.extend_from_slice(&chunk);
    }
    Ok(Answer { status, body })
}

#[async_trait]
impl Issuer for HttpIssuer {
    async fn post(&self, request: Request) -> Result<Answer, String> {
        let (url, json) = self.destination(&request.url);
        let sent = self
            .http
            .post(url)
            .header("content-type", "application/x-www-form-urlencoded")
            .header("accept", "application/json")
            .body(request.body)
            .send()
            .await;
        read(json, sent).await
    }

    async fn get(&self, url: &str) -> Result<Answer, String> {
        let (url, json) = self.destination(url);
        read(
            json,
            self.http
                .get(url)
                .header("accept", "application/json")
                .send()
                .await,
        )
        .await
    }
}
