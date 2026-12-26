use std::future::Future;
use std::sync::Mutex;
use std::time::Duration;

use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use reqwest::{Client, Url};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::Notify;
use tokio::task::JoinSet;

use crate::error::{AppError, AppResult};
use crate::secrets;

const AUTH_URL: &str = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_URL: &str = "https://oauth2.googleapis.com/token";
const SIGN_IN_TIMEOUT: Duration = Duration::from_secs(300);
const EXPIRY_MARGIN_SECONDS: i64 = 60;
const MAX_CALLBACK_BYTES: usize = 8 * 1024;

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Account {
    pub id: String,
    pub email: String,
}

#[derive(Clone, Serialize, Deserialize)]
struct Session {
    id: String,
    email: String,
    refresh_token: String,
}

#[derive(Deserialize)]
struct TokenResponse {
    id_token: Option<String>,
    refresh_token: Option<String>,
}

#[derive(Deserialize)]
struct TokenError {
    error: String,
}

#[derive(Deserialize)]
struct Claims {
    iss: String,
    aud: String,
    sub: String,
    exp: i64,
    email: Option<String>,
}

struct OAuthClient {
    id: String,
    secret: String,
    token_url: String,
}

pub struct Auth {
    client: Option<OAuthClient>,
    http: Client,
    session: Mutex<Option<Session>>,
    token: tokio::sync::Mutex<Option<(String, i64)>>,
    cancel: Notify,
}

fn failed(message: &str) -> AppError {
    AppError::Auth(message.into())
}

fn built_in(value: Option<&'static str>) -> Option<String> {
    value
        .map(str::trim)
        .filter(|v| !v.is_empty())
        .map(String::from)
}

/// Google account IDs name a data folder, so only digits are accepted.
fn valid_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 255 && id.bytes().all(|b| b.is_ascii_digit())
}

/// The token comes straight from Google over TLS; the service verifies its signature.
fn claims(id_token: &str, client_id: &str) -> AppResult<Claims> {
    id_token
        .split('.')
        .nth(1)
        .and_then(|part| URL_SAFE_NO_PAD.decode(part).ok())
        .and_then(|bytes| serde_json::from_slice::<Claims>(&bytes).ok())
        .filter(|c| {
            c.aud == client_id
                && matches!(
                    c.iss.as_str(),
                    "https://accounts.google.com" | "accounts.google.com"
                )
                && valid_id(&c.sub)
        })
        .ok_or_else(|| failed("Google returned an invalid sign-in response."))
}

fn random_secret() -> String {
    format!(
        "{}{}",
        uuid::Uuid::new_v4().simple(),
        uuid::Uuid::new_v4().simple()
    )
}

fn authorization_url(client_id: &str, redirect: &str, state: &str, verifier: &str) -> String {
    let challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()));
    Url::parse_with_params(
        AUTH_URL,
        [
            ("client_id", client_id),
            ("redirect_uri", redirect),
            ("response_type", "code"),
            ("scope", "openid email"),
            ("code_challenge", challenge.as_str()),
            ("code_challenge_method", "S256"),
            ("state", state),
            ("prompt", "select_account"),
        ],
    )
    .expect("static authorization URL")
    .into()
}

/// Returns `None` for requests that are not this sign-in's redirect.
fn callback(request: &str, state: &str) -> Option<Result<String, ()>> {
    let target = request.strip_prefix("GET /?")?.split(' ').next()?;
    let url = Url::parse(&format!("http://127.0.0.1/?{target}")).ok()?;
    let param = |name: &str| {
        url.query_pairs()
            .find(|(k, _)| k == name)
            .map(|(_, v)| v.into_owned())
    };
    if param("state").as_deref() != Some(state) {
        return None;
    }
    Some(param("code").ok_or(()))
}

async fn answer(mut stream: TcpStream, state: String) -> Option<Result<String, ()>> {
    let mut request = Vec::new();
    let mut chunk = [0; 1024];
    while !request.windows(4).any(|w| w == b"\r\n\r\n") {
        let read = stream.read(&mut chunk).await.ok()?;
        if read == 0 || request.len() + read > MAX_CALLBACK_BYTES {
            return None;
        }
        request.extend_from_slice(&chunk[..read]);
    }
    let result = callback(&String::from_utf8_lossy(&request), &state);
    let (status, message) = match result {
        Some(Ok(_)) => (
            "200 OK",
            "You can close this tab and return to Ghostwriter.",
        ),
        Some(Err(())) => (
            "200 OK",
            "Sign-in was not completed. Return to Ghostwriter to try again.",
        ),
        None => ("404 Not Found", "Not found."),
    };
    let response = format!(
        "HTTP/1.1 {status}\r\nContent-Type: text/plain; charset=utf-8\r\nCache-Control: no-store\r\nConnection: close\r\nContent-Length: {}\r\n\r\n{message}",
        message.len()
    );
    let _ = stream.write_all(response.as_bytes()).await;
    let _ = stream.shutdown().await;
    result
}

async fn receive_code(listener: TcpListener, state: &str) -> AppResult<String> {
    let mut connections = JoinSet::new();
    loop {
        tokio::select! {
            accepted = listener.accept() => {
                connections.spawn(answer(accepted?.0, state.to_owned()));
            }
            Some(done) = connections.join_next() => {
                if let Ok(Some(result)) = done {
                    return result.map_err(|()| failed("Google sign-in was not completed."));
                }
            }
        }
    }
}

impl Auth {
    pub fn new() -> Result<Self, reqwest::Error> {
        let client = built_in(option_env!("GHOSTWRITER_GOOGLE_CLIENT_ID"))
            .zip(built_in(option_env!("GHOSTWRITER_GOOGLE_CLIENT_SECRET")))
            .map(|(id, secret)| OAuthClient {
                id,
                secret,
                token_url: TOKEN_URL.into(),
            });
        let session = secrets::google_session()
            .ok()
            .flatten()
            .and_then(|raw| serde_json::from_str::<Session>(&raw).ok())
            .filter(|s| valid_id(&s.id));
        Self::with(client, session)
    }

    fn with(client: Option<OAuthClient>, session: Option<Session>) -> Result<Self, reqwest::Error> {
        Ok(Self {
            client,
            http: Client::builder()
                .timeout(Duration::from_secs(30))
                .redirect(reqwest::redirect::Policy::none())
                .build()?,
            session: Mutex::new(session),
            token: tokio::sync::Mutex::new(None),
            cancel: Notify::new(),
        })
    }

    pub fn configured(&self) -> bool {
        self.client.is_some()
    }

    pub fn account(&self) -> Option<Account> {
        let session = self.session.lock().unwrap();
        session
            .as_ref()
            .filter(|_| self.configured())
            .map(|s| Account {
                id: s.id.clone(),
                email: s.email.clone(),
            })
    }

    pub fn require_account(&self) -> AppResult<Account> {
        self.account()
            .ok_or_else(|| failed("Sign in with Google to continue."))
    }

    fn oauth(&self) -> AppResult<&OAuthClient> {
        self.client
            .as_ref()
            .ok_or_else(|| failed("Google sign-in is not configured in this build."))
    }

    async fn exchange(&self, grant: &[(&str, &str)]) -> AppResult<TokenResponse> {
        let oauth = self.oauth()?;
        let mut form = vec![
            ("client_id", oauth.id.as_str()),
            ("client_secret", oauth.secret.as_str()),
        ];
        form.extend_from_slice(grant);
        let unreachable = |_| {
            AppError::Proxy("Could not reach Google. Check your connection and try again.".into())
        };
        let response = self
            .http
            .post(&oauth.token_url)
            .form(&form)
            .send()
            .await
            .map_err(unreachable)?;
        let status = response.status();
        if status.is_success() {
            return response.json().await.map_err(unreachable);
        }
        match response.json::<TokenError>().await {
            Ok(body) if body.error == "invalid_grant" => Err(failed(
                "Your Google sign-in expired. Sign out in Settings, then sign in again.",
            )),
            _ if status.is_server_error() => Err(AppError::Proxy(
                "Google sign-in is temporarily unavailable. Try again.".into(),
            )),
            _ => Err(failed("Google rejected the sign-in request.")),
        }
    }

    /// Runs the installed-app flow: system browser, loopback redirect and PKCE.
    pub async fn sign_in(&self, open: impl FnOnce(String) -> AppResult<()>) -> AppResult<Account> {
        let client_id = self.oauth()?.id.clone();
        self.cancel.notify_waiters();
        let cancelled = self.cancel.notified();
        let flow = async {
            let listener = TcpListener::bind("127.0.0.1:0").await?;
            let redirect = format!("http://127.0.0.1:{}", listener.local_addr()?.port());
            let (state, verifier) = (random_secret(), random_secret());
            open(authorization_url(&client_id, &redirect, &state, &verifier))?;
            let code = tokio::time::timeout(SIGN_IN_TIMEOUT, receive_code(listener, &state))
                .await
                .map_err(|_| failed("Google sign-in timed out. Try again."))??;
            self.finish(&client_id, &code, &verifier, &redirect).await
        };
        tokio::select! {
            _ = cancelled => Err(failed("Google sign-in was canceled.")),
            result = flow => result,
        }
    }

    fn finish<'a>(
        &'a self,
        client_id: &'a str,
        code: &'a str,
        verifier: &'a str,
        redirect: &'a str,
    ) -> impl Future<Output = AppResult<Account>> + 'a {
        async move {
            let response = self
                .exchange(&[
                    ("grant_type", "authorization_code"),
                    ("code", code),
                    ("code_verifier", verifier),
                    ("redirect_uri", redirect),
                ])
                .await?;
            let (Some(id_token), Some(refresh_token)) = (response.id_token, response.refresh_token)
            else {
                return Err(failed("Google returned an incomplete sign-in response."));
            };
            let claims = claims(&id_token, client_id)?;
            let session = Session {
                id: claims.sub,
                email: claims.email.unwrap_or_default(),
                refresh_token,
            };
            secrets::save_google_session(&serde_json::to_string(&session)?)?;
            let account = Account {
                id: session.id.clone(),
                email: session.email.clone(),
            };
            *self.token.lock().await = Some((id_token, claims.exp));
            *self.session.lock().unwrap() = Some(session);
            Ok(account)
        }
    }

    pub fn cancel_sign_in(&self) {
        self.cancel.notify_waiters();
    }

    pub async fn sign_out(&self) -> AppResult<()> {
        secrets::remove_google_session()?;
        *self.token.lock().await = None;
        *self.session.lock().unwrap() = None;
        Ok(())
    }

    /// A current ID token for the drafting service, refreshed shortly before it expires.
    pub async fn id_token(&self) -> AppResult<String> {
        let client_id = self.oauth()?.id.clone();
        let mut cached = self.token.lock().await;
        let session = self
            .session
            .lock()
            .unwrap()
            .clone()
            .ok_or_else(|| failed("Sign in with Google to continue."))?;
        if let Some((token, expires)) = cached.as_ref() {
            if *expires > chrono::Utc::now().timestamp() + EXPIRY_MARGIN_SECONDS {
                return Ok(token.clone());
            }
        }
        let response = self
            .exchange(&[
                ("grant_type", "refresh_token"),
                ("refresh_token", &session.refresh_token),
            ])
            .await?;
        let token = response
            .id_token
            .ok_or_else(|| failed("Google returned an incomplete sign-in response."))?;
        let claims = claims(&token, &client_id)?;
        if claims.sub != session.id {
            return Err(failed(
                "Google returned a different account. Sign out, then sign in again.",
            ));
        }
        *cached = Some((token.clone(), claims.exp));
        Ok(token)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::io::{Read, Write};

    fn id_token(sub: &str, aud: &str, exp: i64) -> String {
        let body = json!({ "iss": "https://accounts.google.com", "aud": aud, "sub": sub, "exp": exp, "email": "writer@example.com" });
        format!("e30.{}.sig", URL_SAFE_NO_PAD.encode(body.to_string()))
    }

    fn token_server(
        status: &'static str,
        body: String,
    ) -> (String, std::thread::JoinHandle<String>) {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}/token", listener.local_addr().unwrap());
        let handle = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut received = String::new();
            let mut chunk = [0; 4096];
            loop {
                let read = stream.read(&mut chunk).unwrap();
                received.push_str(&String::from_utf8_lossy(&chunk[..read]));
                if let Some((head, sent)) = received.split_once("\r\n\r\n") {
                    let length: usize = head
                        .to_ascii_lowercase()
                        .lines()
                        .find_map(|line| {
                            line.strip_prefix("content-length: ")
                                .map(|v| v.parse().unwrap())
                        })
                        .unwrap();
                    if sent.len() >= length {
                        break;
                    }
                }
            }
            write!(stream, "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len()).unwrap();
            received
        });
        (url, handle)
    }

    fn auth(token_url: String, session: Option<Session>) -> Auth {
        let client = OAuthClient {
            id: "client".into(),
            secret: "not-confidential".into(),
            token_url,
        };
        Auth::with(Some(client), session).unwrap()
    }

    fn saved() -> Option<Session> {
        Some(Session {
            id: "42".into(),
            email: "writer@example.com".into(),
            refresh_token: "refresh".into(),
        })
    }

    #[test]
    fn id_token_claims_must_name_this_client_and_a_numeric_account() {
        assert_eq!(
            claims(&id_token("42", "client", 1), "client").unwrap().sub,
            "42"
        );
        for token in [
            id_token("42", "other", 1),
            id_token("../x", "client", 1),
            id_token("", "client", 1),
            "junk".into(),
        ] {
            assert!(claims(&token, "client").is_err(), "{token}");
        }
    }

    #[test]
    fn callback_requires_the_matching_state() {
        assert_eq!(
            callback("GET /?state=s&code=a%2Fb HTTP/1.1", "s"),
            Some(Ok("a/b".into()))
        );
        assert_eq!(
            callback("GET /?state=s&error=access_denied HTTP/1.1", "s"),
            Some(Err(()))
        );
        assert_eq!(callback("GET /?state=forged&code=x HTTP/1.1", "s"), None);
        assert_eq!(callback("GET /favicon.ico HTTP/1.1", "s"), None);
    }

    #[test]
    fn unconfigured_builds_never_report_an_account() {
        let auth = Auth::with(None, saved()).unwrap();
        assert!(!auth.configured());
        assert!(auth.account().is_none());
    }

    #[tokio::test]
    async fn sign_in_exchanges_the_loopback_code_with_its_pkce_verifier() {
        let body =
            json!({ "id_token": id_token("42", "client", i64::MAX), "refresh_token": "refresh" })
                .to_string();
        let (url, server) = token_server("200 OK", body);
        let auth = auth(url, None);
        let mut challenge = String::new();
        let account = auth
            .sign_in(|authorize| {
                let authorize = Url::parse(&authorize).unwrap();
                let param = |name: &str| {
                    authorize
                        .query_pairs()
                        .find(|(k, _)| k == name)
                        .unwrap()
                        .1
                        .into_owned()
                };
                assert_eq!(param("scope"), "openid email");
                challenge = param("code_challenge");
                let redirect = Url::parse(&param("redirect_uri")).unwrap();
                let address = format!("127.0.0.1:{}", redirect.port().unwrap());
                let state = param("state");
                std::thread::spawn(move || {
                    for query in [
                        "state=forged&code=bad".to_string(),
                        format!("state={state}&code=good"),
                    ] {
                        let mut stream = std::net::TcpStream::connect(&address).unwrap();
                        write!(stream, "GET /?{query} HTTP/1.1\r\nHost: x\r\n\r\n").unwrap();
                        let mut reply = String::new();
                        stream.read_to_string(&mut reply).unwrap();
                    }
                });
                Ok(())
            })
            .await
            .unwrap();
        assert_eq!(
            account,
            Account {
                id: "42".into(),
                email: "writer@example.com".into()
            }
        );
        assert_eq!(auth.account(), Some(account));
        let request = server.join().unwrap();
        let form = Url::parse(&format!(
            "http://x/?{}",
            request.split_once("\r\n\r\n").unwrap().1
        ))
        .unwrap();
        let param = |name: &str| {
            form.query_pairs()
                .find(|(k, _)| k == name)
                .unwrap()
                .1
                .into_owned()
        };
        assert_eq!(param("code"), "good");
        assert_eq!(
            URL_SAFE_NO_PAD.encode(Sha256::digest(param("code_verifier"))),
            challenge
        );
        auth.sign_out().await.unwrap();
        assert!(auth.account().is_none());
        assert!(auth.id_token().await.is_err());
    }

    #[tokio::test]
    async fn a_new_attempt_or_cancel_ends_a_waiting_sign_in() {
        let auth = std::sync::Arc::new(auth("http://127.0.0.1:1".into(), None));
        let (opened, waiting) = tokio::sync::oneshot::channel();
        let pending = tokio::spawn({
            let auth = auth.clone();
            async move {
                auth.sign_in(|_| {
                    let _ = opened.send(());
                    Ok(())
                })
                .await
            }
        });
        waiting.await.unwrap();
        auth.cancel_sign_in();
        assert!(pending
            .await
            .unwrap()
            .unwrap_err()
            .to_string()
            .contains("canceled"));
    }

    #[tokio::test]
    async fn expired_tokens_are_refreshed_once_and_revocation_is_explained() {
        let fresh = id_token("42", "client", i64::MAX);
        let (url, server) = token_server("200 OK", json!({ "id_token": fresh }).to_string());
        let ok = auth(url, saved());
        assert_eq!(ok.id_token().await.unwrap(), fresh);
        assert!(server.join().unwrap().contains("grant_type=refresh_token"));
        assert_eq!(ok.id_token().await.unwrap(), fresh);

        let (url, server) = token_server(
            "400 Bad Request",
            json!({ "error": "invalid_grant" }).to_string(),
        );
        let revoked = auth(url, saved());
        assert!(revoked
            .id_token()
            .await
            .unwrap_err()
            .to_string()
            .contains("expired"));
        assert!(revoked.account().is_some(), "local writing stays reachable");
        server.join().unwrap();

        let (url, server) = token_server(
            "200 OK",
            json!({ "id_token": id_token("7", "client", i64::MAX) }).to_string(),
        );
        assert!(auth(url, saved()).id_token().await.is_err());
        server.join().unwrap();
    }
}
