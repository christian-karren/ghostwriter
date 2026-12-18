use reqwest::{Client, StatusCode};
use serde::{Deserialize, Serialize};
use std::path::Path;
use std::time::Duration;

use crate::budget::{self, Usage};
use crate::error::{AppError, AppResult};

const MODEL: &str = "gpt-4.1-mini";
const URL: &str = "https://api.openai.com/v1/chat/completions";
const MAX_BODY_BYTES: usize = 256 * 1024;
const NO_USAGE: Usage = Usage {
    input: 0,
    output: 0,
};
const GENERATION_FAILED: AppError =
    AppError::Drafting("Ghostwriter could not complete this request. Please try again.");

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GenerateInput {
    system_prompt: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    user_prompt: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    messages: Option<Vec<ChatTurn>>,
    #[serde(default = "default_temperature")]
    temperature: f64,
    #[serde(default = "default_max_output_tokens")]
    max_output_tokens: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    response_format: Option<ResponseFormat>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
enum ResponseFormat {
    Email,
}

fn email_response_format() -> serde_json::Value {
    serde_json::json!({
        "type": "json_schema",
        "json_schema": {
            "name": "ghostwriter_email_v1",
            "strict": true,
            "schema": serde_json::from_str::<serde_json::Value>(include_str!("../../shared/email-response.schema.json")).expect("valid bundled email schema")
        }
    })
}

fn default_temperature() -> f64 {
    0.7
}

fn default_max_output_tokens() -> u64 {
    2048
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
enum ChatRole {
    User,
    Assistant,
}

impl ChatRole {
    fn as_str(&self) -> &'static str {
        match self {
            Self::User => "user",
            Self::Assistant => "assistant",
        }
    }
}

#[derive(Deserialize, Serialize)]
struct ChatTurn {
    role: ChatRole,
    content: String,
}

#[derive(Serialize)]
struct Message<'a> {
    role: &'static str,
    content: &'a str,
}

#[derive(Serialize)]
struct CompletionRequest<'a> {
    model: &'static str,
    messages: Vec<Message<'a>>,
    temperature: f64,
    max_completion_tokens: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    response_format: Option<serde_json::Value>,
}

impl GenerateInput {
    pub fn validate(&self) -> AppResult<()> {
        let valid_input = match (&self.user_prompt, &self.messages) {
            (Some(prompt), None) => !prompt.trim().is_empty(),
            (None, Some(turns)) => matches!(turns.last().map(|turn| &turn.role), Some(ChatRole::User))
                && turns.iter().all(|turn| !turn.content.trim().is_empty()),
            _ => false,
        };
        if self.system_prompt.trim().is_empty()
            || !valid_input
            || !(0.0..=1.0).contains(&self.temperature)
            || !(1..=8192).contains(&self.max_output_tokens)
        {
            return Err(AppError::Drafting("Invalid generation parameters."));
        }
        if serde_json::to_vec(self)?.len() > MAX_BODY_BYTES {
            return Err(AppError::Drafting("Request is too large."));
        }
        Ok(())
    }

    fn request(&self) -> CompletionRequest<'_> {
        let mut messages = vec![Message {
            role: "system",
            content: &self.system_prompt,
        }];
        if let Some(turns) = &self.messages {
            messages.extend(turns.iter().map(|turn| Message {
                role: turn.role.as_str(),
                content: &turn.content,
            }));
        } else if let Some(prompt) = &self.user_prompt {
            messages.push(Message {
                role: "user",
                content: prompt,
            });
        }
        CompletionRequest {
            model: MODEL,
            messages,
            temperature: self.temperature,
            max_completion_tokens: self.max_output_tokens,
            response_format: self.response_format.as_ref().map(|_| email_response_format()),
        }
    }

    fn estimate(&self) -> Usage {
        Usage {
            input: (self.system_prompt.len() + 128 + self.response_format.as_ref().map_or(0, |_| serde_json::to_vec(&email_response_format()).expect("serializable schema").len()) + self.messages.as_ref().map_or_else(
                || self.user_prompt.as_ref().map_or(0, String::len),
                |turns| turns.iter().map(|turn| turn.content.len() + 32).sum(),
            )) as u64,
            output: self.max_output_tokens,
        }
    }
}

#[derive(Deserialize)]
struct CompletionUsage {
    prompt_tokens: u64,
    completion_tokens: u64,
}

#[derive(Deserialize)]
struct CompletionMessage {
    content: Option<String>,
}

#[derive(Deserialize)]
struct CompletionChoice {
    message: Option<CompletionMessage>,
    finish_reason: Option<String>,
}

#[derive(Deserialize)]
struct CompletionResponse {
    model: Option<String>,
    #[serde(default)]
    choices: Vec<CompletionChoice>,
    usage: CompletionUsage,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GenerateResult {
    pub text: String,
    #[serde(default)]
    pub finish_reason: String,
    #[serde(default)]
    pub model: String,
}

pub fn client() -> Result<Client, reqwest::Error> {
    Client::builder()
        .timeout(Duration::from_secs(60))
        .https_only(true)
        .redirect(reqwest::redirect::Policy::none())
        .build()
}

pub async fn generate(
    client: &Client,
    ledger: &Path,
    key: &str,
    input: GenerateInput,
) -> AppResult<GenerateResult> {
    let reservation = budget::reserve(ledger, input.estimate())?;
    let response = match client
        .post(URL)
        .bearer_auth(key)
        .json(&input.request())
        .send()
        .await
    {
        Ok(response) => response,
        Err(error) => {
            if error.is_connect() || error.is_builder() {
                budget::settle(ledger, reservation, NO_USAGE)?;
            }
            return Err(GENERATION_FAILED);
        }
    };
    let status = response.status();
    if !status.is_success() {
        if status.is_client_error() && status != StatusCode::REQUEST_TIMEOUT {
            budget::settle(ledger, reservation, NO_USAGE)?;
        }
        if status == StatusCode::UNAUTHORIZED {
            return Err(AppError::Drafting(
                "OpenAI rejected your API key. Update it in Settings.",
            ));
        }
        return Err(GENERATION_FAILED);
    }
    let result: CompletionResponse = response.json().await.map_err(|_| GENERATION_FAILED)?;
    budget::settle(
        ledger,
        reservation,
        Usage {
            input: result.usage.prompt_tokens,
            output: result.usage.completion_tokens,
        },
    )?;
    let choice = result
        .choices
        .into_iter()
        .next()
        .ok_or(AppError::Drafting("OpenAI did not return a draft."))?;
    let text = choice
        .message
        .and_then(|message| message.content)
        .unwrap_or_default();
    if text.trim().is_empty() {
        return Err(AppError::Drafting("OpenAI did not return a draft."));
    }
    let finish_reason = match choice.finish_reason.as_deref() {
        Some("length") => "LENGTH".to_owned(),
        _ => choice.finish_reason.unwrap_or_default(),
    };
    Ok(GenerateResult {
        text: text.trim().to_owned(),
        finish_reason,
        model: result.model.unwrap_or_else(|| MODEL.to_owned()),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use reqwest::dns::{Name, Resolve, Resolving};
    use serde_json::json;
    use std::{fs, io, sync::Arc};

    struct FailingDns;

    impl Resolve for FailingDns {
        fn resolve(&self, _: Name) -> Resolving {
            Box::pin(async { Err(io::Error::other("test DNS failure").into()) })
        }
    }

    #[tokio::test]
    async fn connection_failure_releases_reserved_spend_and_tokens() {
        let client = Client::builder()
            .no_proxy()
            .dns_resolver(Arc::new(FailingDns))
            .build()
            .unwrap();
        let input =
            serde_json::from_value(json!({ "systemPrompt": "System", "userPrompt": "Draft" }))
                .unwrap();
        let dir = std::env::temp_dir().join(uuid::Uuid::now_v7().to_string());
        fs::create_dir(&dir).unwrap();
        let ledger = dir.join("usage.json");

        assert!(generate(&client, &ledger, "test-key", input).await.is_err());
        let usage: serde_json::Value = serde_json::from_slice(&fs::read(&ledger).unwrap()).unwrap();
        fs::remove_dir_all(dir).unwrap();
        assert_eq!(usage["spent"], 0);
        assert_eq!(usage["tokens"], 0);
        assert_eq!(usage["requests"], 1);
    }

    #[test]
    fn completion_request_matches_proxy_defaults_and_message_order() {
        let input: GenerateInput = serde_json::from_value(json!({
            "systemPrompt": "System",
            "userPrompt": "Résumé"
        }))
        .unwrap();
        input.validate().unwrap();
        assert_eq!(
            serde_json::to_value(input.request()).unwrap(),
            json!({
                "model": "gpt-4.1-mini",
                "messages": [
                    { "role": "system", "content": "System" },
                    { "role": "user", "content": "Résumé" }
                ],
                "temperature": 0.7,
                "max_completion_tokens": 2048
            })
        );
        assert_eq!(input.estimate().input, 142);
        assert_eq!(input.estimate().output, 2048);
    }

    #[test]
    fn email_mode_matches_the_proxy_schema_and_reserves_its_input() {
        let mut input: GenerateInput = serde_json::from_value(json!({
            "systemPrompt": "System", "userPrompt": "Draft", "responseFormat": "email"
        })).unwrap();
        input.validate().unwrap();
        let request = serde_json::to_value(input.request()).unwrap();
        assert_eq!(request["response_format"], email_response_format());
        let reserved = input.estimate().input;
        input.response_format = None;
        assert_eq!(reserved - input.estimate().input, serde_json::to_vec(&email_response_format()).unwrap().len() as u64);
        assert!(serde_json::from_value::<GenerateInput>(json!({
            "systemPrompt": "System", "userPrompt": "Draft", "responseFormat": "arbitrary"
        })).is_err());
    }

    #[test]
    fn custom_parameters_are_forwarded_only_within_proxy_limits() {
        let mut input: GenerateInput = serde_json::from_value(json!({
            "systemPrompt": "System",
            "userPrompt": "Draft",
            "temperature": 0.25,
            "maxOutputTokens": 8192
        }))
        .unwrap();
        input.validate().unwrap();
        let request = input.request();
        assert_eq!(request.temperature, 0.25);
        assert_eq!(request.max_completion_tokens, 8192);
        input.max_output_tokens = 8193;
        assert!(input.validate().is_err());
        input.max_output_tokens = 8192;
        input.user_prompt = Some("x".repeat(MAX_BODY_BYTES));
        assert!(input.validate().is_err());
    }
}
