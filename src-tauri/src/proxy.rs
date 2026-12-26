use reqwest::header::HeaderValue;
use reqwest::{Client, Url};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::future::Future;
use std::sync::Mutex;
use std::time::Duration;
use tokio::sync::watch;

use crate::error::{AppError, AppResult};
use crate::openai::{GenerateInput, GenerateResult};

const DEFAULT_PROXY_URL: &str = "http://127.0.0.1:8787";
const MAX_RESPONSE_BYTES: usize = 512 * 1024;
const MAX_DEVICE_ID_LEN: usize = 128;

pub struct ProxyClient(Client);

#[derive(Default)]
pub struct GenerationRequests(Mutex<HashMap<String, (watch::Sender<()>, bool)>>);

struct ActiveRequest<'a> {
    requests: &'a GenerationRequests,
    id: &'a str,
}

impl Drop for ActiveRequest<'_> {
    fn drop(&mut self) {
        self.requests.cancel(self.id);
    }
}

impl GenerationRequests {
    pub fn register(&self) -> String {
        let id = uuid::Uuid::now_v7().to_string();
        self.0
            .lock()
            .unwrap()
            .insert(id.clone(), (watch::channel(()).0, false));
        id
    }

    pub fn cancel(&self, id: &str) {
        self.0.lock().unwrap().remove(id);
    }

    pub async fn run<T>(
        &self,
        id: Option<&str>,
        operation: impl Future<Output = AppResult<T>>,
    ) -> AppResult<T> {
        let Some(id) = id else { return operation.await };
        let mut cancelled = {
            let mut requests = self.0.lock().unwrap();
            let Some((sender, started)) = requests.get_mut(id) else {
                return Err(AppError::GenerationCancelled);
            };
            if *started {
                return Err(AppError::Invalid("generation already started".into()));
            }
            *started = true;
            sender.subscribe()
        };
        let _request = ActiveRequest { requests: self, id };
        tokio::select! {
            biased;
            _ = cancelled.changed() => Err(AppError::GenerationCancelled),
            result = operation => result,
        }
    }
}

impl ProxyClient {
    pub fn new() -> Result<Self, reqwest::Error> {
        Client::builder()
            .timeout(Duration::from_secs(60))
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .map(Self)
    }
}

pub fn configured_base_url() -> &'static str {
    option_env!("NEXT_PUBLIC_GHOSTWRITER_PROXY_URL")
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .unwrap_or(if cfg!(debug_assertions) {
            DEFAULT_PROXY_URL
        } else {
            ""
        })
}

pub fn validate_operation(operation: Option<&str>) -> AppResult<&'static str> {
    match operation.unwrap_or("draft") {
        "draft" => Ok("draft"),
        "profile" => Ok("profile"),
        "rewrite" => Ok("rewrite"),
        _ => Err(AppError::Drafting("Invalid generation operation.")),
    }
}

pub fn build_endpoint_url(base_url: &str, operation: Option<&str>) -> AppResult<Url> {
    build_proxy_url(base_url, validate_operation(operation)?)
}

pub fn build_health_url(base_url: &str) -> AppResult<Url> {
    build_proxy_url(base_url, "health")
}

fn build_proxy_url(base_url: &str, path_segment: &str) -> AppResult<Url> {
    let trimmed = base_url.trim().trim_end_matches('/');
    if trimmed.is_empty() {
        return Err(AppError::Proxy(
            "Drafting service is not configured in this build.".into(),
        ));
    }
    let mut url = Url::parse(trimmed)
        .map_err(|_| AppError::Proxy("Invalid Ghostwriter proxy URL.".into()))?;

    if !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return Err(AppError::Proxy("Invalid Ghostwriter proxy URL.".into()));
    }

    let allowed = match url.scheme() {
        "https" => url.host().is_some(),
        "http" => is_loopback_host(&url),
        _ => false,
    };
    if !allowed {
        return Err(AppError::Proxy(
            "Ghostwriter proxy URL must use HTTPS (or HTTP on localhost).".into(),
        ));
    }

    url.path_segments_mut()
        .map_err(|_| AppError::Proxy("Invalid Ghostwriter proxy URL.".into()))?
        .pop_if_empty()
        .push(path_segment);

    Ok(url)
}

fn is_loopback_host(url: &Url) -> bool {
    let Some(host) = url.host_str() else {
        return false;
    };
    if host.eq_ignore_ascii_case("localhost") {
        return true;
    }
    let normalized = host
        .strip_prefix('[')
        .and_then(|s| s.strip_suffix(']'))
        .unwrap_or(host);
    normalized
        .parse::<std::net::IpAddr>()
        .is_ok_and(|ip| ip.is_loopback())
}

#[derive(Deserialize)]
struct ProxyErrorBody {
    error: Option<String>,
}

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ReadinessStatus {
    Ready,
    Unconfigured,
    TemporaryOutage,
    QuotaExhausted,
}

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum DraftingSource {
    PersonalKey,
    HostedService,
    None,
}

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DraftingReadiness {
    pub status: ReadinessStatus,
    pub source: DraftingSource,
    pub retryable: bool,
    pub code: Option<String>,
    pub message: Option<String>,
}

impl DraftingReadiness {
    fn ready(source: DraftingSource) -> Self {
        Self {
            status: ReadinessStatus::Ready,
            source,
            retryable: false,
            code: None,
            message: None,
        }
    }

    fn unavailable(
        status: ReadinessStatus,
        source: DraftingSource,
        code: String,
        message: String,
    ) -> Self {
        Self {
            retryable: status == ReadinessStatus::TemporaryOutage,
            status,
            source,
            code: Some(code),
            message: Some(message),
        }
    }
}

#[derive(Default, Deserialize)]
struct HealthBody {
    ok: Option<bool>,
    status: Option<String>,
    code: Option<String>,
    #[serde(rename = "retryable")]
    _retryable: Option<bool>,
    error: Option<String>,
}

fn with_device(
    request: reqwest::RequestBuilder,
    device_id: Option<&str>,
) -> reqwest::RequestBuilder {
    if let Some(device) = device_id.map(str::trim).filter(|value| !value.is_empty()) {
        if device.len() <= MAX_DEVICE_ID_LEN && device.bytes().all(|b| b.is_ascii_graphic()) {
            if let Ok(value) = HeaderValue::from_str(device) {
                return request.header("X-Ghostwriter-Device", value);
            }
        }
    }
    request
}

/// The ID token identifies the writer, so a local proxy never receives it.
fn with_token(
    request: reqwest::RequestBuilder,
    url: &Url,
    id_token: Option<&str>,
) -> reqwest::RequestBuilder {
    match id_token.filter(|_| !is_loopback_host(url)) {
        Some(token) => request.bearer_auth(token),
        None => request,
    }
}

async fn read_bounded_body(mut response: reqwest::Response) -> AppResult<Vec<u8>> {
    if response
        .content_length()
        .is_some_and(|len| len > MAX_RESPONSE_BYTES as u64)
    {
        return Err(AppError::Proxy(
            "Ghostwriter proxy response was too large.".into(),
        ));
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| {
        AppError::Proxy("Could not read response from the Ghostwriter proxy.".into())
    })? {
        if bytes.len().saturating_add(chunk.len()) > MAX_RESPONSE_BYTES {
            return Err(AppError::Proxy(
                "Ghostwriter proxy response was too large.".into(),
            ));
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok(bytes)
}

pub async fn generate(
    client: &ProxyClient,
    base_url: &str,
    operation: Option<&str>,
    device_id: Option<&str>,
    id_token: Option<&str>,
    input: &GenerateInput,
) -> AppResult<GenerateResult> {
    let url = build_endpoint_url(base_url, operation)?;
    let request = with_token(
        with_device(client.0.post(url.clone()).json(input), device_id),
        &url,
        id_token,
    );

    let response = request.send().await.map_err(|_| {
        AppError::Proxy("Could not reach the Ghostwriter proxy. Check that it is running.".into())
    })?;
    let status = response.status();
    let body = read_bounded_body(response).await?;

    if !status.is_success() {
        if let Ok(parsed) = serde_json::from_slice::<ProxyErrorBody>(&body) {
            if let Some(message) = parsed
                .error
                .map(|msg| msg.trim().to_owned())
                .filter(|msg| !msg.is_empty())
            {
                return Err(AppError::Proxy(message));
            }
        }
        return Err(AppError::Proxy(format!(
            "Ghostwriter proxy returned HTTP {}.",
            status.as_u16()
        )));
    }

    let result: GenerateResult = serde_json::from_slice(&body)
        .map_err(|_| AppError::Proxy("Ghostwriter proxy returned an invalid response.".into()))?;
    if result.text.trim().is_empty() {
        return Err(AppError::Proxy(
            "Ghostwriter proxy did not return a draft.".into(),
        ));
    }
    Ok(result)
}

pub async fn check_readiness(
    has_personal_key: bool,
    client: &ProxyClient,
    base_url: &str,
    device_id: Option<&str>,
    id_token: Option<&str>,
) -> DraftingReadiness {
    use DraftingSource::{HostedService, PersonalKey};
    use ReadinessStatus::{QuotaExhausted, TemporaryOutage, Unconfigured};

    if has_personal_key {
        return DraftingReadiness::ready(PersonalKey);
    }
    let url = match build_health_url(base_url) {
        Ok(url) => url,
        Err(error) => {
            let code = if base_url.trim().is_empty() {
                "unconfigured"
            } else {
                "invalid_config"
            };
            return DraftingReadiness::unavailable(
                Unconfigured,
                DraftingSource::None,
                code.into(),
                error.to_string(),
            );
        }
    };
    let unreachable = || {
        DraftingReadiness::unavailable(
            TemporaryOutage,
            HostedService,
            "temporary_outage".into(),
            "Drafting service is temporarily unreachable. Check your connection and try again."
                .into(),
        )
    };
    let request = with_token(
        with_device(
            client.0.get(url.clone()).timeout(Duration::from_secs(5)),
            device_id,
        ),
        &url,
        id_token,
    );
    let Ok(response) = request.send().await else {
        return unreachable();
    };
    let status = response.status();
    let Ok(bytes) = read_bounded_body(response).await else {
        return unreachable();
    };
    let body = serde_json::from_slice::<HealthBody>(&bytes).unwrap_or_default();
    let body_status = body.status.as_deref();
    let code = body.code.as_deref();
    let quota_code = matches!(code, Some("quota_exhausted" | "service_quota_exhausted"));
    let (readiness_status, fallback_code, fallback_message) = if status.as_u16() == 401 {
        (
            Unconfigured,
            "auth_error",
            "Sign in with Google to use drafting.",
        )
    } else if status.as_u16() == 429
        || quota_code
        || (status.is_success() && body_status == Some("quota_exhausted"))
    {
        (
            QuotaExhausted,
            "quota_exhausted",
            "Drafting service quota has been reached.",
        )
    } else if (status.as_u16() == 503 && code == Some("unconfigured"))
        || (status.is_success()
            && (body_status == Some("unconfigured") || code == Some("unconfigured")))
    {
        (
            Unconfigured,
            "unconfigured",
            "Drafting service is not configured.",
        )
    } else if status.is_success()
        && body.ok != Some(false)
        && matches!(body_status, None | Some("ready"))
        && code != Some("temporary_outage")
    {
        return DraftingReadiness::ready(HostedService);
    } else {
        (
            TemporaryOutage,
            "temporary_outage",
            "Drafting service is temporarily unavailable. Try again.",
        )
    };
    DraftingReadiness::unavailable(
        readiness_status,
        HostedService,
        body.code
            .filter(|code| !code.trim().is_empty())
            .unwrap_or_else(|| fallback_code.into()),
        body.error
            .filter(|error| !error.trim().is_empty())
            .unwrap_or_else(|| fallback_message.into()),
    )
}

pub async fn dispatch_generate<F, Fut>(
    key: Option<String>,
    direct: F,
    proxy_client: &ProxyClient,
    base_url: &str,
    operation: Option<&str>,
    device_id: Option<&str>,
    id_token: Option<&str>,
    input: GenerateInput,
) -> AppResult<GenerateResult>
where
    F: FnOnce(String, GenerateInput) -> Fut,
    Fut: Future<Output = AppResult<GenerateResult>>,
{
    input.validate()?;
    if let Some(api_key) = key {
        return direct(api_key, input).await;
    }
    generate(
        proxy_client,
        base_url,
        operation,
        device_id,
        id_token,
        &input,
    )
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{json, Value};
    use std::io::{Read, Write};
    use std::net::TcpListener;
    use std::sync::mpsc;
    use std::thread;

    #[test]
    fn id_token_goes_only_to_a_hosted_service() {
        let client = reqwest::Client::new();
        let authorization = |address: &str| {
            let url = Url::parse(address).unwrap();
            let request = with_token(client.get(url.clone()), &url, Some("token"));
            let request = request.build().unwrap();
            request.headers().get("authorization").cloned()
        };
        assert_eq!(
            authorization("https://proxy.example/draft").unwrap(),
            "Bearer token"
        );
        for local in [
            "http://127.0.0.1:8787/draft",
            "http://localhost:8787/health",
            "http://[::1]:8787/draft",
            "https://127.0.0.2/draft",
        ] {
            assert!(authorization(local).is_none(), "{local}");
        }
    }

    #[test]
    fn unconfigured_service_fails_before_sending_private_writing() {
        let error = build_endpoint_url("", Some("draft")).unwrap_err();
        assert!(error.to_string().contains("not configured"));
        if option_env!("NEXT_PUBLIC_GHOSTWRITER_PROXY_URL").is_none() {
            assert_eq!(
                configured_base_url(),
                if cfg!(debug_assertions) {
                    DEFAULT_PROXY_URL
                } else {
                    ""
                }
            );
        }
    }

    struct CapturedRequest {
        method: String,
        path: String,
        headers: Vec<(String, String)>,
        body: String,
    }

    fn spawn_single_response_server(
        status_line: &'static str,
        response_body: String,
    ) -> (
        String,
        mpsc::Receiver<CapturedRequest>,
        thread::JoinHandle<()>,
    ) {
        spawn_response_server(status_line, response_body, |_| true)
    }

    fn spawn_response_server(
        status_line: &'static str,
        response_body: String,
        before_reply: impl FnOnce(&mut std::net::TcpStream) -> bool + Send + 'static,
    ) -> (
        String,
        mpsc::Receiver<CapturedRequest>,
        thread::JoinHandle<()>,
    ) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let (tx, rx) = mpsc::channel();
        let handle = thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut raw = Vec::new();
            let mut buf = [0u8; 4096];
            let mut header_end = None;
            let mut content_length = 0usize;

            loop {
                let n = stream.read(&mut buf).unwrap();
                if n == 0 {
                    break;
                }
                raw.extend_from_slice(&buf[..n]);
                if header_end.is_none() {
                    if let Some(pos) = raw.windows(4).position(|w| w == b"\r\n\r\n") {
                        let end = pos + 4;
                        header_end = Some(end);
                        let head = String::from_utf8_lossy(&raw[..pos]);
                        for line in head.lines().skip(1) {
                            if let Some((k, v)) = line.split_once(':') {
                                if k.eq_ignore_ascii_case("content-length") {
                                    content_length = v.trim().parse().unwrap_or(0);
                                }
                            }
                        }
                    }
                }
                if let Some(end) = header_end {
                    if raw.len() >= end + content_length {
                        break;
                    }
                }
            }

            let end = header_end.unwrap();
            let head = String::from_utf8_lossy(&raw[..end - 4]);
            let mut lines = head.lines();
            let mut request_line = lines.next().unwrap_or("").split_whitespace();
            let method = request_line.next().unwrap_or("").to_owned();
            let path = request_line.next().unwrap_or("").to_owned();
            let headers = lines
                .filter_map(|line| {
                    line.split_once(':')
                        .map(|(k, v)| (k.trim().to_ascii_lowercase(), v.trim().to_owned()))
                })
                .collect();
            let body = String::from_utf8_lossy(&raw[end..end + content_length]).into_owned();
            let _ = tx.send(CapturedRequest {
                method,
                path,
                headers,
                body,
            });

            if !before_reply(&mut stream) {
                return;
            }

            let reply = format!(
                "HTTP/1.1 {status_line}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                response_body.len(),
                response_body
            );
            let _ = stream.write_all(reply.as_bytes());
            let _ = stream.flush();
        });
        (format!("http://{addr}"), rx, handle)
    }

    fn sample_input() -> GenerateInput {
        serde_json::from_value(json!({
            "systemPrompt": "Write concisely.",
            "messages": [{ "role": "user", "content": "Say hello." }],
            "temperature": 0.4,
            "maxOutputTokens": 512
        }))
        .unwrap()
    }

    #[tokio::test]
    async fn cancel_before_start_does_not_poll_the_generation() {
        let requests = GenerationRequests::default();
        let id = requests.register();
        requests.cancel(&id);
        let result: AppResult<()> = requests
            .run(Some(&id), async {
                unreachable!("cancelled generation should never start")
            })
            .await;
        assert!(matches!(result, Err(AppError::GenerationCancelled)));
        assert!(requests.0.lock().unwrap().is_empty());
    }

    #[tokio::test]
    async fn cancels_delayed_native_http_and_next_request_succeeds() {
        let requests = std::sync::Arc::new(GenerationRequests::default());
        let id = requests.register();
        let (closed_tx, closed_rx) = mpsc::channel();
        let (base, arrived, server) = spawn_response_server(
            "200 OK",
            String::new(),
            move |stream| {
                stream
                    .set_read_timeout(Some(Duration::from_secs(3)))
                    .unwrap();
                let result = stream.read(&mut [0; 1]);
                closed_tx.send(matches!(result, Ok(0)) ||
                matches!(result, Err(error) if error.kind() == std::io::ErrorKind::ConnectionReset)).unwrap();
                false
            },
        );
        let handle = tokio::spawn({
            let requests = requests.clone();
            let id = id.clone();
            async move {
                let client = ProxyClient::new().unwrap();
                requests
                    .run(
                        Some(&id),
                        dispatch_generate(
                            None,
                            |_, _| async {
                                unreachable!("synthetic request should use the loopback proxy")
                            },
                            &client,
                            &base,
                            Some("draft"),
                            None,
                            None,
                            sample_input(),
                        ),
                    )
                    .await
            }
        });
        let arrived =
            tokio::task::spawn_blocking(move || arrived.recv_timeout(Duration::from_secs(3)))
                .await
                .unwrap()
                .unwrap();
        assert_eq!(
            (arrived.method.as_str(), arrived.path.as_str()),
            ("POST", "/draft")
        );
        requests.cancel(&id);
        let result = tokio::time::timeout(Duration::from_secs(2), handle)
            .await
            .unwrap()
            .unwrap();
        assert!(matches!(result, Err(AppError::GenerationCancelled)));
        assert!(
            tokio::task::spawn_blocking(move || closed_rx.recv_timeout(Duration::from_secs(3)))
                .await
                .unwrap()
                .unwrap()
        );
        server.join().unwrap();
        assert!(requests.0.lock().unwrap().is_empty());

        let (base, _arrived, server) = spawn_single_response_server(
            "200 OK",
            json!({"text":"next draft","finishReason":"stop","model":"test"}).to_string(),
        );
        let client = ProxyClient::new().unwrap();
        let next_id = requests.register();
        let result = requests
            .run(
                Some(&next_id),
                dispatch_generate(
                    None,
                    |_, _| async {
                        unreachable!("synthetic request should use the loopback proxy")
                    },
                    &client,
                    &base,
                    Some("draft"),
                    None,
                    None,
                    sample_input(),
                ),
            )
            .await
            .unwrap();
        assert_eq!(result.text, "next draft");
        server.join().unwrap();
        assert!(requests.0.lock().unwrap().is_empty());
    }

    #[test]
    fn health_url_uses_the_same_proxy_rules_as_generation() {
        assert_eq!(
            build_health_url(" https://proxy.example.com/v1/// ")
                .unwrap()
                .as_str(),
            "https://proxy.example.com/v1/health"
        );
        assert_eq!(
            build_health_url("http://[::1]:8787").unwrap().as_str(),
            "http://[::1]:8787/health"
        );
        for base in [
            "",
            "http://proxy.example.com",
            "https://user@proxy.example.com",
            "https://proxy.example.com?",
            "https://proxy.example.com#",
        ] {
            assert!(build_health_url(base).is_err(), "{base}");
        }
    }

    #[tokio::test]
    async fn readiness_short_circuits_for_personal_key_and_invalid_configuration() {
        let client = ProxyClient::new().unwrap();
        let personal = check_readiness(true, &client, "not a URL", None, None).await;
        assert_eq!(
            serde_json::to_value(personal).unwrap(),
            json!({
                "status": "ready", "source": "personal_key", "retryable": false, "code": null, "message": null
            })
        );
        for (base, code, message) in [
            (
                "  ",
                "unconfigured",
                "Drafting service is not configured in this build.",
            ),
            (
                "not a URL",
                "invalid_config",
                "Invalid Ghostwriter proxy URL.",
            ),
        ] {
            let readiness = check_readiness(false, &client, base, None, None).await;
            assert_eq!(readiness.status, ReadinessStatus::Unconfigured);
            assert_eq!(readiness.source, DraftingSource::None);
            assert!(!readiness.retryable);
            assert_eq!(readiness.code.as_deref(), Some(code));
            assert_eq!(readiness.message.as_deref(), Some(message));
        }
    }

    #[tokio::test]
    async fn readiness_reads_health_with_no_writing_and_classifies_responses() {
        let client = ProxyClient::new().unwrap();
        for (http, body, expected, retryable, expected_code) in [
            (
                "200 OK",
                json!({"ok":true,"status":"ready"}),
                ReadinessStatus::Ready,
                false,
                None,
            ),
            (
                "503 Service Unavailable",
                json!({"code":"unconfigured","error":"Not configured."}),
                ReadinessStatus::Unconfigured,
                false,
                Some("unconfigured"),
            ),
            (
                "429 Too Many Requests",
                json!({"error":"Try tomorrow."}),
                ReadinessStatus::QuotaExhausted,
                false,
                Some("quota_exhausted"),
            ),
            (
                "200 OK",
                json!({"code":"service_quota_exhausted","status":"quota_exhausted","retryable":true}),
                ReadinessStatus::QuotaExhausted,
                false,
                Some("service_quota_exhausted"),
            ),
            (
                "502 Bad Gateway",
                json!({"retryable":false}),
                ReadinessStatus::TemporaryOutage,
                true,
                Some("temporary_outage"),
            ),
        ] {
            let (base, rx, handle) = spawn_single_response_server(http, body.to_string());
            let device = "11111111-2222-3333-4444-555555555555";
            let readiness = check_readiness(false, &client, &base, Some(device), None).await;
            handle.join().unwrap();
            let captured = rx.recv().unwrap();
            assert_eq!(captured.method, "GET");
            assert_eq!(captured.path, "/health");
            assert!(captured.body.is_empty());
            assert!(captured
                .headers
                .iter()
                .any(|(k, v)| k == "x-ghostwriter-device" && v == device));
            assert_eq!(readiness.status, expected);
            assert_eq!(readiness.source, DraftingSource::HostedService);
            assert_eq!(readiness.code.as_deref(), expected_code);
            assert_eq!(readiness.retryable, retryable);
            if let Some(error) = body["error"].as_str() {
                assert_eq!(readiness.message.as_deref(), Some(error));
            }
        }
    }

    #[tokio::test]
    async fn readiness_classifies_an_unreachable_port() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        drop(listener);
        let client = ProxyClient::new().unwrap();
        let readiness =
            check_readiness(false, &client, &format!("http://{addr}"), None, None).await;
        assert_eq!(readiness.status, ReadinessStatus::TemporaryOutage);
        assert_eq!(readiness.source, DraftingSource::HostedService);
        assert!(readiness.retryable);
        assert_eq!(readiness.code.as_deref(), Some("temporary_outage"));
        assert_eq!(
            readiness.message.as_deref(),
            Some(
                "Drafting service is temporarily unreachable. Check your connection and try again."
            )
        );
    }

    #[test]
    fn validates_proxy_urls_and_operations() {
        assert_eq!(
            build_endpoint_url("https://proxy.example.com/", None)
                .unwrap()
                .as_str(),
            "https://proxy.example.com/draft"
        );
        assert_eq!(
            build_endpoint_url("https://proxy.example.com/v1/", Some("rewrite"))
                .unwrap()
                .as_str(),
            "https://proxy.example.com/v1/rewrite"
        );
        assert_eq!(
            build_endpoint_url("http://127.0.0.1:8787", Some("profile"))
                .unwrap()
                .as_str(),
            "http://127.0.0.1:8787/profile"
        );
        assert_eq!(
            build_endpoint_url("http://localhost:8787", Some("draft"))
                .unwrap()
                .as_str(),
            "http://localhost:8787/draft"
        );
        assert_eq!(
            build_endpoint_url("http://[::1]:8787", Some("draft"))
                .unwrap()
                .as_str(),
            "http://[::1]:8787/draft"
        );

        assert!(build_endpoint_url("http://proxy.example.com", Some("draft")).is_err());
        assert!(build_endpoint_url("http://192.168.1.10:8787", Some("draft")).is_err());
        assert!(build_endpoint_url("ftp://127.0.0.1:8787", Some("draft")).is_err());
        assert!(build_endpoint_url("https://user:pass@proxy.example.com", Some("draft")).is_err());
        assert!(build_endpoint_url("https://proxy.example.com?x=1", Some("draft")).is_err());
        assert!(build_endpoint_url("https://proxy.example.com#frag", Some("draft")).is_err());
        assert!(build_endpoint_url("https://proxy.example.com", Some("../admin")).is_err());
        assert!(build_endpoint_url("https://proxy.example.com", Some("")).is_err());
    }

    #[tokio::test]
    async fn forwards_route_device_header_and_clean_json_payload() {
        let (base_url, rx, handle) = spawn_single_response_server(
            "200 OK",
            json!({
                "text": "Hello from hosted proxy.",
                "finishReason": "stop",
                "model": "gpt-4.1-mini"
            })
            .to_string(),
        );
        let client = ProxyClient::new().unwrap();
        let input = sample_input();

        let result = generate(
            &client,
            &base_url,
            Some("rewrite"),
            Some("11111111-2222-3333-4444-555555555555"),
            Some("google-id-token"),
            &input,
        )
        .await
        .unwrap();

        handle.join().unwrap();
        let captured = rx.recv().unwrap();
        assert_eq!(captured.path, "/rewrite");
        assert!(captured.headers.iter().any(|(k, v)| {
            k == "x-ghostwriter-device" && v == "11111111-2222-3333-4444-555555555555"
        }));
        assert!(captured.headers.iter().all(|(k, _)| k != "authorization"));
        let payload: Value = serde_json::from_str(&captured.body).unwrap();
        assert_eq!(payload["systemPrompt"], "Write concisely.");
        assert_eq!(payload["messages"][0]["content"], "Say hello.");
        assert!(payload.get("userPrompt").is_none());
        assert_eq!(payload["temperature"], 0.4);
        assert_eq!(payload["maxOutputTokens"], 512);

        assert_eq!(result.text, "Hello from hosted proxy.");
        assert_eq!(result.finish_reason, "stop");
        assert_eq!(result.model, "gpt-4.1-mini");
    }

    #[tokio::test]
    async fn preserves_proxy_quota_429_and_non_json_http_errors() {
        let client = ProxyClient::new().unwrap();
        let input = sample_input();

        let (base_url, _rx, handle) = spawn_single_response_server(
            "429 Too Many Requests",
            json!({ "error": "Daily drafting limit reached. Try again tomorrow." }).to_string(),
        );
        let err = generate(&client, &base_url, Some("draft"), None, None, &input)
            .await
            .unwrap_err();
        handle.join().unwrap();
        assert_eq!(
            err.to_string(),
            "Daily drafting limit reached. Try again tomorrow."
        );

        let (base_url, _rx, handle) =
            spawn_single_response_server("502 Bad Gateway", "upstream error".into());
        let err = generate(&client, &base_url, None, None, None, &input)
            .await
            .unwrap_err();
        handle.join().unwrap();
        assert_eq!(err.to_string(), "Ghostwriter proxy returned HTTP 502.");
    }

    #[tokio::test]
    async fn no_key_dispatches_to_proxy_and_key_override_dispatches_direct() {
        let client = ProxyClient::new().unwrap();
        let (base_url, rx, handle) = spawn_single_response_server(
            "200 OK",
            json!({
                "text": "Proxied draft",
                "finishReason": "stop",
                "model": "gpt-4.1-mini"
            })
            .to_string(),
        );

        let proxied = dispatch_generate(
            None,
            |_key, _input| async { panic!("direct path must not run without a Keychain key") },
            &client,
            &base_url,
            None,
            None,
            None,
            sample_input(),
        )
        .await
        .unwrap();
        handle.join().unwrap();
        let captured = rx.recv().unwrap();
        assert_eq!(captured.path, "/draft");
        assert!(!captured
            .headers
            .iter()
            .any(|(k, _)| k == "x-ghostwriter-device"));
        assert_eq!(proxied.text, "Proxied draft");

        let direct = dispatch_generate(
            Some("sk-override".into()),
            |key, _input| async move {
                assert_eq!(key, "sk-override");
                Ok(GenerateResult {
                    text: "Direct draft".into(),
                    finish_reason: "stop".into(),
                    model: "gpt-4.1-mini".into(),
                })
            },
            &client,
            "http://127.0.0.1:1",
            Some("draft"),
            None,
            None,
            sample_input(),
        )
        .await
        .unwrap();
        assert_eq!(direct.text, "Direct draft");
    }
}
