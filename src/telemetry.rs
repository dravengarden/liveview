//! Bounded, best-effort OTLP/HTTP JSON log export.

use std::sync::{
    Arc,
    atomic::{AtomicU64, Ordering::Relaxed},
};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use reqwest::{Client, Url};
use serde_json::{Map, Value, json};
use tokio::sync::mpsc;
use tracing::{Event, Level, Subscriber, field};
use tracing_subscriber::layer::{Context, Layer};

const QUEUE_CAPACITY: usize = 1024;
const BATCH_SIZE: usize = 64;

pub(crate) struct Exporter {
    endpoint: Url,
    service: String,
    client: Client,
}

fn enabled(value: &str) -> bool {
    value.eq_ignore_ascii_case("true") || value == "1"
}

impl Exporter {
    pub(crate) fn from_env(preview: bool) -> Option<Self> {
        match Self::configure(preview, |key| std::env::var(key).ok()) {
            Ok(exporter) => exporter,
            Err(reason) => {
                eprintln!("OTLP log export disabled ({reason})");
                None
            }
        }
    }

    fn configure(
        preview: bool,
        env: impl Fn(&str) -> Option<String>,
    ) -> Result<Option<Self>, &'static str> {
        let get = |key| env(key).filter(|s| !s.trim().is_empty());
        if (preview && !get("LIVEVIEW_PREVIEW_OTLP").is_some_and(|s| enabled(&s)))
            || get("OTEL_SDK_DISABLED").is_some_and(|s| enabled(&s))
            || get("OTEL_LOGS_EXPORTER").is_some_and(|s| s.eq_ignore_ascii_case("none"))
        {
            return Ok(None);
        }
        let logs = get("OTEL_EXPORTER_OTLP_LOGS_ENDPOINT");
        let Some(raw) = logs.clone().or_else(|| get("OTEL_EXPORTER_OTLP_ENDPOINT")) else {
            return Ok(None);
        };
        if get("OTEL_EXPORTER_OTLP_LOGS_PROTOCOL")
            .or_else(|| get("OTEL_EXPORTER_OTLP_PROTOCOL"))
            .is_some_and(|value| value != "http/json")
        {
            return Err("set the OTLP logs protocol to http/json");
        }
        if get("OTEL_EXPORTER_OTLP_LOGS_HEADERS")
            .or_else(|| get("OTEL_EXPORTER_OTLP_HEADERS"))
            .is_some()
        {
            return Err("custom OTLP headers are unsupported");
        }
        let mut endpoint = Url::parse(&raw).map_err(|_| "invalid collector URL")?;
        if !matches!(endpoint.scheme(), "http" | "https")
            || !endpoint.username().is_empty()
            || endpoint.password().is_some()
            || endpoint.query().is_some()
            || endpoint.fragment().is_some()
        {
            return Err("collector URL must use HTTP(S) without userinfo, query or fragment");
        }
        if logs.is_none() {
            endpoint
                .path_segments_mut()
                .map_err(|_| "invalid collector path")?
                .pop_if_empty()
                .extend(["v1", "logs"]);
        }
        let service = get("OTEL_SERVICE_NAME").unwrap_or_else(|| "liveview".into());
        if service.len() > 128 || service.chars().any(char::is_control) {
            return Err("invalid service name");
        }
        let client = Client::builder()
            .timeout(Duration::from_secs(5))
            .redirect(reqwest::redirect::Policy::none())
            .no_proxy()
            .build()
            .map_err(|_| "could not build HTTP client")?;
        Ok(Some(Self {
            endpoint,
            service,
            client,
        }))
    }

    pub(crate) fn tracing_layer(&self, rt: &tokio::runtime::Runtime) -> LogLayer {
        LogLayer(self.spawn(rt.handle(), "liveview.server"))
    }

    pub(crate) fn apm_queue(&self) -> Queue {
        self.spawn(&tokio::runtime::Handle::current(), "liveview.apm.client")
    }

    fn spawn(&self, rt: &tokio::runtime::Handle, scope: &'static str) -> Queue {
        let (queue, receiver) = Queue::channel(QUEUE_CAPACITY);
        rt.spawn(export(
            self.client.clone(),
            self.endpoint.clone(),
            self.service.clone(),
            scope,
            receiver,
            queue.dropped.clone(),
        ));
        queue
    }
}

#[derive(Clone)]
pub(crate) struct Queue {
    sender: mpsc::Sender<Value>,
    dropped: Arc<AtomicU64>,
}

impl Queue {
    pub(crate) fn channel(capacity: usize) -> (Self, mpsc::Receiver<Value>) {
        let (sender, receiver) = mpsc::channel(capacity);
        let dropped = Arc::new(AtomicU64::new(0));
        (Self { sender, dropped }, receiver)
    }

    fn submit(&self, make_record: impl FnOnce() -> Value) {
        if let Ok(permit) = self.sender.try_reserve() {
            permit.send(make_record());
        } else {
            self.dropped.fetch_add(1, Relaxed);
        }
    }

    pub(crate) fn submit_apm(&self, events: &[Map<String, Value>]) {
        let received = now_nanos();
        for event in events {
            self.submit(|| apm_record(event, &received));
        }
    }
}

fn now_nanos() -> String {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos()
        .to_string()
}

fn apm_record(event: &Map<String, Value>, received: &str) -> Value {
    const EVENT_TYPES: &[&str] = &[
        "error",
        "net_online",
        "net_offline",
        "session_start",
        "app_foreground",
        "app_background",
        "open_chapter",
        "audio_play_unconfirmed",
        "audio_ended",
        "audio_waiting",
        "audio_open",
        "audio_play",
        "audio_pause",
        "audio_seek",
        "rate_change",
    ];
    let name = event
        .get("event_type")
        .and_then(Value::as_str)
        .filter(|name| EVENT_TYPES.contains(name))
        .unwrap_or("event");
    // Use collector-facing receipt time and a closed schema. The client can
    // supply arbitrary values, including URLs and credentials in nested data.
    let mut attributes = vec![attribute("event_type", json!({"stringValue": name}))];
    if let Some(net @ ("wifi" | "cell" | "none" | "unknown")) =
        event.get("net").and_then(Value::as_str)
    {
        attributes.push(attribute("net", json!({"stringValue": net})));
    }
    for key in ["reachable", "autoplay"] {
        if let Some(value) = event.get(key).and_then(Value::as_bool) {
            attributes.push(attribute(key, json!({"boolValue": value})));
        }
    }
    for key in ["dur_ms", "position", "delta", "rate"] {
        if let Some(value) = event.get(key).and_then(Value::as_f64) {
            attributes.push(attribute(key, json!({"doubleValue": value})));
        }
    }
    record(received, &Level::INFO, name, attributes)
}

fn attribute(key: &str, value: Value) -> Value {
    json!({"key": key, "value": value})
}

fn record(time: &str, level: &Level, body: &str, attributes: Vec<Value>) -> Value {
    let severity = match *level {
        Level::TRACE => 1,
        Level::DEBUG => 5,
        Level::INFO => 9,
        Level::WARN => 13,
        Level::ERROR => 17,
    };
    json!({
        "timeUnixNano": time,
        "observedTimeUnixNano": time,
        "severityNumber": severity,
        "severityText": level.as_str(),
        "body": {"stringValue": body},
        "attributes": attributes,
    })
}

pub(crate) struct LogLayer(Queue);

impl<S: Subscriber> Layer<S> for LogLayer {
    fn on_event(&self, event: &Event<'_>, _: Context<'_, S>) {
        let meta = event.metadata();
        let target = meta.target();
        if target != "liveview" && !target.starts_with("liveview::") {
            return;
        }
        self.0.submit(|| {
            let mut fields = SafeFields(vec![attribute(
                "log.target",
                json!({"stringValue": target}),
            )]);
            if let Some(module) = meta.module_path() {
                fields
                    .0
                    .push(attribute("code.namespace", json!({"stringValue": module})));
            }
            if let Some(line) = meta.line() {
                fields.0.push(attribute(
                    "code.line.number",
                    json!({"intValue": line.to_string()}),
                ));
            }
            event.record(&mut fields);
            let body = if meta.name().starts_with("event ") {
                target
            } else {
                meta.name()
            };
            record(&now_nanos(), meta.level(), body, fields.0)
        });
    }
}

struct SafeFields(Vec<Value>);

impl field::Visit for SafeFields {
    fn record_debug(&mut self, _: &field::Field, _: &dyn std::fmt::Debug) {
        // Formatting arbitrary messages, strings or errors can disclose secrets.
    }

    fn record_u64(&mut self, field: &field::Field, value: u64) {
        if let Ok(value) = i64::try_from(value) {
            self.record_i64(field, value);
        }
    }

    fn record_i64(&mut self, field: &field::Field, value: i64) {
        if matches!(field.name(), "books" | "port" | "status") {
            self.0.push(attribute(
                field.name(),
                json!({"intValue": value.to_string()}),
            ));
        }
    }
}

async fn export(
    client: Client,
    endpoint: Url,
    service: String,
    scope: &'static str,
    mut receiver: mpsc::Receiver<Value>,
    dropped: Arc<AtomicU64>,
) {
    let mut batch = Vec::with_capacity(BATCH_SIZE);
    let mut report = tokio::time::interval(Duration::from_secs(30));
    report.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    let mut last_reported = 0;
    loop {
        tokio::select! {
            _ = report.tick() => {
                let total = dropped.load(Relaxed);
                if total != last_reported {
                    eprintln!("OTLP {scope} dropped {total} log records (cumulative)");
                    last_reported = total;
                }
            }
            count = receiver.recv_many(&mut batch, BATCH_SIZE) => {
                if count == 0 {
                    break;
                }
                let rejected = send(&client, &endpoint, &service, scope, &batch)
                    .await
                    .unwrap_or(count as u64);
                dropped.fetch_add(rejected.min(count as u64), Relaxed);
                batch.clear();
            }
        }
    }
}

async fn send(
    client: &Client,
    endpoint: &Url,
    service: &str,
    scope: &str,
    batch: &[Value],
) -> Option<u64> {
    let payload = json!({"resourceLogs": [{
        "resource": {"attributes": [attribute("service.name", json!({"stringValue": service}))]},
        "scopeLogs": [{"scope": {"name": scope}, "logRecords": batch}],
    }]});
    let mut response = client
        .post(endpoint.clone())
        .header("content-type", "application/json")
        .body(payload.to_string())
        .send()
        .await
        .ok()?;
    if !response.status().is_success() {
        return None;
    }

    let mut body = Vec::new();
    while let Some(chunk) = response.chunk().await.ok()? {
        if body.len() + chunk.len() > 64 * 1024 {
            return None;
        }
        body.extend_from_slice(&chunk);
    }
    if body.is_empty() {
        return Some(0);
    }
    let ack: Value = serde_json::from_slice(&body).ok()?;
    let partial = ack
        .get("partialSuccess")
        .or_else(|| ack.get("partial_success"));
    let rejected = partial.and_then(|p| {
        p.get("rejectedLogRecords")
            .or_else(|| p.get("rejected_log_records"))
    });
    match rejected {
        Some(value) => value.as_u64().or_else(|| value.as_str()?.parse().ok()),
        None => Some(0),
    }
}

#[cfg(test)]
mod tests;
