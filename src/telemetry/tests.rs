use super::*;
use axum::{Json, Router, http::HeaderMap, routing::post};
use tracing_subscriber::layer::SubscriberExt;

const LOCAL_ENDPOINT: &str = "http://127.0.0.1:4318";

#[test]
fn export_requires_opt_in_and_honors_signal_overrides() {
    let configure = |preview, env: &[(&str, &str)]| {
        Exporter::configure(preview, |key| {
            env.iter()
                .find(|(k, _)| *k == key)
                .map(|(_, v)| (*v).into())
        })
    };
    assert!(configure(false, &[]).unwrap().is_none());
    assert!(
        configure(false, &[("OTEL_SERVICE_NAME", "reader")])
            .unwrap()
            .is_none()
    );
    let base = ("OTEL_EXPORTER_OTLP_ENDPOINT", LOCAL_ENDPOINT);
    assert!(configure(true, &[base]).unwrap().is_none());
    assert!(
        configure(true, &[base, ("LIVEVIEW_PREVIEW_OTLP", "true")])
            .unwrap()
            .is_some()
    );
    for disable in [
        ("OTEL_SDK_DISABLED", "true"),
        ("OTEL_LOGS_EXPORTER", "none"),
    ] {
        assert!(configure(false, &[base, disable]).unwrap().is_none());
    }
    let exporter = configure(
        false,
        &[(
            "OTEL_EXPORTER_OTLP_ENDPOINT",
            "http://localhost:4318/collector/",
        )],
    )
    .unwrap()
    .unwrap();
    assert_eq!(exporter.endpoint.path(), "/collector/v1/logs");
    let exporter = configure(
        false,
        &[
            base,
            (
                "OTEL_EXPORTER_OTLP_LOGS_ENDPOINT",
                "http://localhost:4318/custom",
            ),
            ("OTEL_EXPORTER_OTLP_PROTOCOL", "grpc"),
            ("OTEL_EXPORTER_OTLP_LOGS_PROTOCOL", "http/json"),
        ],
    )
    .unwrap()
    .unwrap();
    assert_eq!(exporter.endpoint.path(), "/custom");
    assert!(configure(false, &[base, ("OTEL_EXPORTER_OTLP_PROTOCOL", "grpc")]).is_err());
    assert!(
        configure(
            false,
            &[(
                "OTEL_EXPORTER_OTLP_ENDPOINT",
                "http://localhost:4318/?key=marker"
            )]
        )
        .is_err()
    );
}

#[tokio::test]
async fn queue_drops_immediately_and_skips_record_construction_when_full_or_closed() {
    let (queue, mut receiver) = Queue::channel(1);
    queue.submit(|| json!(1));
    queue.submit(|| panic!("full queue must not construct a record"));
    assert_eq!(queue.dropped.load(Relaxed), 1);
    assert_eq!(receiver.try_recv().unwrap(), json!(1));
    queue.submit(|| json!(2));
    assert_eq!(receiver.try_recv().unwrap(), json!(2));
    drop(receiver);
    queue.submit(|| panic!("closed queue must not construct a record"));
    assert_eq!(queue.dropped.load(Relaxed), 2);
}

#[test]
fn tracing_keeps_static_name_and_typed_attributes_without_formatting_secrets() {
    let (queue, mut receiver) = Queue::channel(1);
    let subscriber = tracing_subscriber::registry().with(LogLayer(queue));
    tracing::subscriber::with_default(subscriber, || {
        let marker = "REDACTION_MARKER";
        tracing::warn!(name: "server.example", status = 503_u16, authorization = marker, error = %marker, "unexpected {marker}");
        tracing::warn!(target: "dependency", "not a LiveView event");
    });
    let log = receiver.try_recv().unwrap();
    assert_eq!(log["body"]["stringValue"], "server.example");
    assert_eq!(log["severityNumber"], 13);
    assert!(
        log["attributes"]
            .as_array()
            .unwrap()
            .contains(&attribute("status", json!({"intValue": "503"})))
    );
    assert!(!log.to_string().contains("REDACTION_MARKER"));
    assert!(receiver.try_recv().is_err());
}

#[tokio::test]
async fn otlp_http_json_posts_typed_redacted_client_records() {
    let event = json!({
        "event_type": "audio_open",
        "net": "wifi",
        "autoplay": true,
        "dur_ms": 12.5,
        "device_id": "REDACTION_MARKER",
        "authorization": "REDACTION_MARKER",
        "msg": "REDACTION_MARKER",
        "nested": {"token": "REDACTION_MARKER"}
    });
    let record = apm_record(event.as_object().unwrap(), "1783000000000000000");
    let untrusted = json!({"event_type": "REDACTION_MARKER", "net": "REDACTION_MARKER", "dur_ms": "REDACTION_MARKER"});
    let fallback = apm_record(untrusted.as_object().unwrap(), "1783000000000000000");
    let app = Router::new().route(
        "/v1/logs",
        post(
            |headers: HeaderMap, Json(payload): Json<Value>| async move {
                assert_eq!(headers["content-type"], "application/json");
                let resource = &payload["resourceLogs"][0];
                assert_eq!(
                    resource["resource"]["attributes"],
                    json!([
                        {"key": "service.name", "value": {"stringValue": "reader"}}
                    ])
                );
                let scope = &resource["scopeLogs"][0];
                assert_eq!(scope["scope"]["name"], "liveview.apm.client");
                let logs = scope["logRecords"].as_array().unwrap();
                assert_eq!(logs.len(), 2);
                assert_eq!(logs[0]["timeUnixNano"], "1783000000000000000");
                assert_eq!(logs[0]["severityNumber"], 9);
                assert_eq!(logs[0]["body"]["stringValue"], "audio_open");
                assert_eq!(
                    logs[0]["attributes"],
                    json!([
                        {"key": "event_type", "value": {"stringValue": "audio_open"}},
                        {"key": "net", "value": {"stringValue": "wifi"}},
                        {"key": "autoplay", "value": {"boolValue": true}},
                        {"key": "dur_ms", "value": {"doubleValue": 12.5}}
                    ])
                );
                assert_eq!(logs[1]["body"]["stringValue"], "event");
                assert!(!payload.to_string().contains("REDACTION_MARKER"));
                Json(json!({"partialSuccess": {"rejectedLogRecords": "1"}}))
            },
        ),
    );
    let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0))
        .await
        .unwrap();
    let address = listener.local_addr().unwrap();
    let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    let exporter = Exporter::configure(false, |key| match key {
        "OTEL_EXPORTER_OTLP_ENDPOINT" => Some(format!("http://{address}/")),
        "OTEL_SERVICE_NAME" => Some("reader".into()),
        _ => None,
    })
    .unwrap()
    .unwrap();
    assert_eq!(
        send(
            &exporter.client,
            &exporter.endpoint,
            &exporter.service,
            "liveview.apm.client",
            &[record, fallback]
        )
        .await,
        Some(1)
    );
    server.abort();
}

#[tokio::test]
async fn enabling_otlp_does_not_open_apm_ingest() {
    let exporter = Exporter::configure(false, |key| {
        (key == "OTEL_EXPORTER_OTLP_ENDPOINT").then(|| LOCAL_ENDPOINT.into())
    })
    .unwrap()
    .unwrap();
    assert!(crate::bootstrap::configure_apm(Some(&exporter), |_| None).is_none());
    let apm = crate::bootstrap::configure_apm(Some(&exporter), |key| {
        (key == "LIVEVIEW_APM_ALLOW_UNAUTHENTICATED").then(|| "true".into())
    })
    .unwrap();
    assert!(apm.victoria_logs.is_none());
    assert!(apm.otlp.is_some());
}
