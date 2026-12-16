use std::{env, io::ErrorKind, process::Stdio, time::Duration};

use chrono::{Days, Local};
use serde_json::{json, Value};
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader, Lines},
    process::{Child, ChildStdin, ChildStdout, Command},
    time::timeout,
};

const UNAVAILABLE: &str =
    "Could not start Starlee. Install Starlee or set STARLEE_MCP_COMMAND, then retry.";
const DISCONNECTED: &str = "Starlee stopped responding. Open Starlee and sign in, then retry.";
const INVALID: &str = "Starlee returned an unreadable response.";

fn command_args() -> Result<Vec<String>, String> {
    let args = env::var("STARLEE_MCP_ARGS").unwrap_or_default();
    let args = args.trim();
    if args.is_empty() {
        Ok(vec!["mcp".into(), "--cloud-read-only".into()])
    } else if args.starts_with('[') {
        serde_json::from_str(args).map_err(|_| {
            "Set STARLEE_MCP_ARGS to a JSON array of strings or space-separated arguments.".into()
        })
    } else {
        Ok(args.split_whitespace().map(str::to_owned).collect())
    }
}

fn spawn(command: &str, args: &[String]) -> std::io::Result<Child> {
    Command::new(command)
        .args(args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn()
}

struct Mcp {
    input: ChildStdin,
    output: Lines<BufReader<ChildStdout>>,
    child: Child,
    next_id: u64,
}

impl Mcp {
    fn start() -> Result<Self, String> {
        let command = env::var("STARLEE_MCP_COMMAND")
            .ok()
            .filter(|s| !s.is_empty());
        let args = command_args()?;
        let mut child = spawn(command.as_deref().unwrap_or("starlee"), &args)
            .or_else(|error| {
                if cfg!(target_os = "macos")
                    && command.is_none()
                    && error.kind() == ErrorKind::NotFound
                {
                    spawn(
                        "/Applications/Starlee.app/Contents/Resources/starlee",
                        &args,
                    )
                    .or_else(|_| spawn("/Applications/Starlee.app/Contents/MacOS/starlee", &args))
                } else {
                    Err(error)
                }
            })
            .map_err(|_| UNAVAILABLE.to_owned())?;
        let input = child.stdin.take().ok_or(DISCONNECTED)?;
        let stdout = child.stdout.take().ok_or(DISCONNECTED)?;
        Ok(Self {
            input,
            output: BufReader::new(stdout).lines(),
            child,
            next_id: 0,
        })
    }

    async fn rpc(&mut self, method: &str, params: Value) -> Result<Value, String> {
        self.next_id += 1;
        let id = self.next_id;
        let request = json!({"jsonrpc":"2.0", "id":id, "method":method, "params":params});
        self.input
            .write_all(format!("{request}\n").as_bytes())
            .await
            .map_err(|_| DISCONNECTED)?;
        while let Some(line) = self.output.next_line().await.map_err(|_| DISCONNECTED)? {
            if line.trim().is_empty() {
                continue;
            }
            let value: Value = serde_json::from_str(&line).map_err(|_| INVALID)?;
            if value["id"].as_u64() != Some(id) {
                continue;
            }
            if value["jsonrpc"] != "2.0" {
                return Err(INVALID.into());
            }
            if let Some(error) = value.get("error") {
                return Err(error["message"]
                    .as_str()
                    .unwrap_or("Starlee could not complete this request.")
                    .into());
            }
            return value.get("result").cloned().ok_or_else(|| INVALID.into());
        }
        Err(DISCONNECTED.into())
    }

    async fn initialize(&mut self) -> Result<bool, String> {
        let result = self
            .rpc(
                "initialize",
                json!({
                    "protocolVersion": "2025-11-25", "capabilities": {},
                    "clientInfo": {"name": "ghostwriter", "version": "1"}
                }),
            )
            .await?;
        Ok(result["serverInfo"]["name"] == "starlee-cloud")
    }

    async fn call(&mut self, name: &str, args: Value) -> Result<Value, String> {
        let response = self
            .rpc("tools/call", json!({"name":name, "arguments":args}))
            .await?;
        let text = response["content"].as_array().and_then(|entries| {
            entries
                .iter()
                .find(|entry| entry["type"] == "text")
                .and_then(|entry| entry["text"].as_str())
        });
        if response["isError"] == true {
            return Err(text
                .unwrap_or("Starlee could not complete this request.")
                .into());
        }
        if let Some(value) = response.get("structuredContent") {
            return Ok(value.clone());
        }
        serde_json::from_str(text.ok_or(INVALID)?).map_err(|_| INVALID.into())
    }
}

impl Drop for Mcp {
    fn drop(&mut self) {
        let _ = self.child.start_kill();
    }
}

fn fields(item: &Value) -> Result<Value, String> {
    let id = item["id"]
        .as_str()
        .filter(|id| !id.is_empty())
        .ok_or(INVALID)?;
    Ok(json!({
        "id": id,
        "title": item["title"].as_str().filter(|s| !s.is_empty()).unwrap_or("Untitled article"),
        "url": item["url"].as_str().or_else(|| item["canonical_url"].as_str()),
        "site": item["site"].as_str(),
        "author": item["author"].as_str(),
        "savedAt": item["captured_at"].as_str().or_else(|| item["saved_at"].as_str()),
    }))
}

fn normalize_recent(result: Value, limit: usize) -> Result<Value, String> {
    let rows = result
        .as_array()
        .or_else(|| result["items"].as_array())
        .ok_or(INVALID)?;
    let items = rows
        .iter()
        .take(limit)
        .map(|item| {
            let mut value = fields(item)?;
            value["summary"] = json!(item["summary"]
                .as_str()
                .or_else(|| item["snippet"].as_str()));
            Ok::<_, String>(value)
        })
        .collect::<Result<Vec<_>, _>>()?;
    Ok(json!({"items":items}))
}

fn normalize_article(result: Value) -> Result<Value, String> {
    let record = result
        .get("record")
        .or_else(|| result.get("item"))
        .ok_or("That Starlee article could not be found.")?;
    let body = record["body"]
        .as_str()
        .filter(|s| !s.trim().is_empty())
        .ok_or("That Starlee article has no saved text.")?;
    let mut article = fields(record.get("metadata").unwrap_or(record))?;
    article["text"] = json!(body);
    Ok(article)
}

#[tauri::command]
pub async fn starlee_recent(days: Option<u32>, limit: Option<usize>) -> Result<Value, String> {
    let limit = limit.unwrap_or(20);
    if !(1..=200).contains(&limit) || days.is_some_and(|days| !(1..=365).contains(&days)) {
        return Err("Invalid Starlee parameters.".into());
    }
    timeout(Duration::from_secs(15), async {
        let mut mcp = Mcp::start()?;
        let cloud = mcp.initialize().await?;
        let result = if let Some(days) = days {
            let today = Local::now().date_naive();
            let start = today - Days::new(u64::from(days - 1));
            let from = start.format("%Y-%m-%d").to_string();
            let to = today.format("%Y-%m-%d").to_string();
            if cloud {
                let midnight = |date: chrono::NaiveDate| {
                    date.and_hms_opt(0, 0, 0)
                        .and_then(|time| time.and_local_timezone(Local).earliest())
                };
                let start = midnight(start)
                    .ok_or("Could not determine the start of the Starlee date range.")?;
                let end = today
                    .succ_opt()
                    .and_then(midnight)
                    .ok_or("Could not determine the end of the Starlee date range.")?;
                let from = start.to_utc().format("%Y-%m-%d").to_string();
                let to = (end.to_utc() - chrono::TimeDelta::milliseconds(1))
                    .format("%Y-%m-%d")
                    .to_string();
                let result = mcp
                    .call("enumerate", json!({"captured_from":from, "captured_to":to}))
                    .await?;
                let items = result["items"].as_array().ok_or(INVALID)?;
                Value::Array(
                    items
                        .iter()
                        .filter(|item| {
                            item["captured_at"]
                                .as_str()
                                .and_then(|date| chrono::DateTime::parse_from_rfc3339(date).ok())
                                .is_some_and(|date| date >= start && date < end)
                        })
                        .cloned()
                        .collect(),
                )
            } else {
                mcp.call(
                    "timeline",
                    json!({"start_date":from, "end_date":to, "date_field":"captured", "k":limit}),
                )
                .await?
            }
        } else {
            mcp.call("recent", json!({"k":limit})).await?
        };
        normalize_recent(result, limit)
    })
    .await
    .map_err(|_| "Starlee timed out. Make sure Starlee is open, then retry.")?
}

#[tauri::command]
pub async fn starlee_get_article(id: String) -> Result<Value, String> {
    let id = id.trim();
    if id.is_empty() {
        return Err("Invalid Starlee parameters.".into());
    }
    timeout(Duration::from_secs(15), async {
        let mut mcp = Mcp::start()?;
        mcp.initialize().await?;
        normalize_article(mcp.call("get", json!({"id":id})).await?)
    })
    .await
    .map_err(|_| "Starlee timed out. Make sure Starlee is open, then retry.")?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_local_and_cloud_results() {
        let local =
            json!({"id":"a","title":"Story","url":"https://example.test","snippet":"Summary"});
        let cloud = json!({"id":"a","title":"Story","canonical_url":"https://example.test","summary":"Summary"});
        assert_eq!(
            normalize_recent(json!([local]), 20).unwrap(),
            normalize_recent(json!({"items":[cloud]}), 20).unwrap()
        );
        let local = json!({"source":"own","record":{"metadata":{"id":"a","title":"Story"},"body":"Full text"}});
        let cloud = json!({"result":"ready","item":{"id":"a","title":"Story","body":"Full text"}});
        assert_eq!(
            normalize_article(local).unwrap(),
            normalize_article(cloud).unwrap()
        );
    }

    #[test]
    fn distinguishes_empty_lists_and_unreadable_articles() {
        assert_eq!(
            normalize_recent(json!([]), 20).unwrap(),
            json!({"items":[]})
        );
        assert!(normalize_recent(json!({}), 20).is_err());
        assert!(normalize_article(Value::Null)
            .unwrap_err()
            .contains("not be found"));
        assert!(normalize_article(json!({"item":{"id":"a","body":""}}))
            .unwrap_err()
            .contains("no saved text"));
    }
}
