//! Talking to the issuer over HTTPS.

use super::cardea::Request;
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

pub struct HttpIssuer(reqwest::Client);

impl HttpIssuer {
    pub fn new() -> Result<Self, String> {
        Self::build(true)
    }

    /// A local issuer in a test has no certificate.
    #[cfg(test)]
    pub fn plain() -> Self {
        Self::build(false).unwrap()
    }

    fn build(https_only: bool) -> Result<Self, String> {
        reqwest::Client::builder()
            .https_only(https_only)
            .redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_secs(10))
            .build()
            .map(Self)
            .map_err(|error| error.to_string())
    }
}

async fn read(sent: Result<reqwest::Response, reqwest::Error>) -> Result<Answer, String> {
    // The URL of a request is never secret here, but an error needs none.
    let mut response = sent.map_err(|error| error.without_url().to_string())?;
    let status = response.status().as_u16();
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
        let sent = self
            .0
            .post(request.url)
            .header("content-type", "application/x-www-form-urlencoded")
            .header("accept", "application/json")
            .body(request.body)
            .send()
            .await;
        read(sent).await
    }

    async fn get(&self, url: &str) -> Result<Answer, String> {
        read(
            self.0
                .get(url)
                .header("accept", "application/json")
                .send()
                .await,
        )
        .await
    }
}
