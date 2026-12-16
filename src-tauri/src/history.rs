use serde::{Deserialize, Serialize};
use std::path::PathBuf;

use crate::error::{AppError, AppResult};
use crate::paths::{safe_join, DataRoot};

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GenerationMeta {
    pub model: String,
    pub temperature: f64,
    pub finish_reason: String,
    pub ms: u64,
    #[serde(default)]
    pub accepted: bool,
    #[serde(default)]
    pub retried: bool,
    #[serde(default)]
    pub flagged_phrases: Vec<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GenerationSummary {
    pub id: String,
    pub created_at: i64,
    pub request: String,
    pub accepted: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GenerationFull {
    pub id: String,
    pub created_at: i64,
    pub request: String,
    pub source: Option<String>,
    pub final_text: String,
    pub meta: Option<GenerationMeta>,
}

fn parse_dirname_timestamp(name: &str) -> Option<i64> {
    if !name.is_ascii() || name.len() < 20 {
        return None;
    }
    let date = &name[0..10];
    let h = &name[11..13];
    let m = &name[14..16];
    let s = &name[17..19];
    let iso = format!("{date}T{h}:{m}:{s}Z");
    chrono::DateTime::parse_from_rfc3339(&iso)
        .ok()
        .map(|dt| dt.timestamp_millis())
}

async fn maybe_read_string(path: PathBuf) -> Option<String> {
    if !path.exists() {
        return None;
    }
    tokio::fs::read_to_string(path).await.ok()
}

pub async fn list(root: &DataRoot) -> AppResult<Vec<GenerationSummary>> {
    let dir = root.history_dir();
    let mut out: Vec<GenerationSummary> = Vec::new();
    if !dir.exists() {
        return Ok(out);
    }
    let mut entries = tokio::fs::read_dir(&dir).await?;
    while let Some(entry) = entries.next_entry().await? {
        let path = entry.path();
        if !path.is_dir() {
            continue;
        }
        let name = path
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("")
            .to_string();
        if name.is_empty() {
            continue;
        }
        let created_at = parse_dirname_timestamp(&name).unwrap_or(0);
        let request = maybe_read_string(path.join("request.txt"))
            .await
            .unwrap_or_default();
        let accepted = maybe_read_string(path.join("meta.json"))
            .await
            .and_then(|s| serde_json::from_str::<GenerationMeta>(&s).ok())
            .map(|m| m.accepted)
            .unwrap_or(false);
        out.push(GenerationSummary {
            id: name,
            created_at,
            request,
            accepted,
        });
    }
    out.sort_by(|a, b| b.created_at.cmp(&a.created_at));
    Ok(out)
}

pub async fn read(root: &DataRoot, id: &str) -> AppResult<GenerationFull> {
    let dir = safe_join(&root.history_dir(), id)?;
    if !dir.exists() {
        return Err(AppError::NotFound(format!("generation {id}")));
    }
    let request = maybe_read_string(dir.join("request.txt"))
        .await
        .unwrap_or_default();
    let source = maybe_read_string(dir.join("source.txt")).await;
    let final_text = maybe_read_string(dir.join("final.txt"))
        .await
        .unwrap_or_default();
    let meta = maybe_read_string(dir.join("meta.json"))
        .await
        .and_then(|s| serde_json::from_str::<GenerationMeta>(&s).ok());
    let created_at = parse_dirname_timestamp(id).unwrap_or(0);
    Ok(GenerationFull {
        id: id.to_string(),
        created_at,
        request,
        source,
        final_text,
        meta,
    })
}
