use std::{collections::HashSet, path::Path};

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::AppHandle;

use crate::{
    atomic::write_atomic_string,
    error::{AppError, AppResult},
    paths::{safe_join, DataRoot},
};

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StudioState {
    version: u8,
    active_id: String,
    pub(crate) drafts: Vec<Value>,
    jobs: Vec<Value>,
}

#[derive(Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Metadata {
    version: u8,
    active_id: String,
    draft_ids: Vec<String>,
    jobs: Vec<Value>,
    revision: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    migrated_at: Option<u64>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StudioRead {
    pub state: Option<StudioState>,
    pub revision: u64,
    pub recovered_from_last_good: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Migration {
    verified: bool,
    revision: u64,
    draft_count: usize,
}

fn invalid(reason: &str) -> AppError {
    AppError::Invalid(format!("Studio: {reason}"))
}

fn draft_name(id: &str) -> AppResult<String> {
    if id.is_empty()
        || id.len() > 100
        || !id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
    {
        return Err(invalid("invalid draft ID"));
    }
    Ok(if id.eq_ignore_ascii_case("state") {
        format!("draft.{id}.json")
    } else {
        format!("{id}.json")
    })
}

fn strings(value: &Value, keys: &[&str]) -> bool {
    keys.iter().all(|key| value[key].is_string())
}

fn valid_format(value: &Value) -> bool {
    matches!(value.as_str(), Some("email" | "tweet" | "blog"))
}

fn valid_job(job: &Value) -> bool {
    strings(
        job,
        &["id", "draftId", "request", "voiceId", "draft", "rewrite"],
    ) && valid_format(&job["format"])
        && matches!(
            job["status"].as_str(),
            Some("proposed" | "pending" | "failed" | "done")
        )
        && ["summary", "proposedRule", "before", "after"]
            .iter()
            .all(|key| job.get(key).map_or(true, Value::is_string))
}

fn valid_draft(draft: &Value, id: &str) -> bool {
    draft["id"].as_str() == Some(id)
        && strings(draft, &["title", "voiceId", "canvas", "baseline", "composer"])
        && valid_format(&draft["format"])
        && draft["segments"].as_array().is_some_and(|segments| segments.iter().all(|pair| strings(pair, &["draft", "rewrite"])))
        && draft["turns"].as_array().is_some_and(|turns| turns.iter().all(|turn| {
            matches!(turn["role"].as_str(), Some("user" | "assistant")) && turn["content"].is_string()
        }))
        && draft["context"].as_array().is_some_and(|context| context.iter().all(|context| strings(context, &["id", "name", "text"])))
        && draft["updatedAt"].is_number()
        && draft.get("submittedAt").map_or(true, Value::is_number)
        && draft.get("suggestion").map_or(true, |suggestion| {
            strings(suggestion, &["base", "text", "instruction"])
                && suggestion.get("selection").map_or(true, |selection| {
                    let limit = suggestion["base"].as_str().unwrap_or_default().encode_utf16().count() as u64;
                    matches!((selection["start"].as_u64(), selection["end"].as_u64()), (Some(start), Some(end)) if start < end && end <= limit)
                })
        })
        && draft["done"].is_boolean()
}

fn valid_meta(meta: &Metadata) -> bool {
    let mut seen = HashSet::new();
    meta.version == 1
        && meta.revision > 0
        && meta.draft_ids.contains(&meta.active_id)
        && meta
            .draft_ids
            .iter()
            .all(|id| draft_name(id).is_ok() && seen.insert(id.to_ascii_lowercase()))
        && meta.jobs.iter().all(valid_job)
}

enum Stored<T> {
    Missing,
    Invalid,
    Valid(T, String),
}

async fn stored<T: for<'de> Deserialize<'de>>(
    path: &Path,
    validate: impl Fn(&T) -> bool,
) -> AppResult<Stored<T>> {
    let raw = match tokio::fs::read(path).await {
        Ok(bytes) => match String::from_utf8(bytes) {
            Ok(raw) => raw,
            Err(_) => return Ok(Stored::Invalid),
        },
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(Stored::Missing),
        Err(error) => return Err(error.into()),
    };
    match serde_json::from_str(&raw) {
        Ok(parsed) if validate(&parsed) => Ok(Stored::Valid(parsed, raw)),
        _ => Ok(Stored::Invalid),
    }
}

async fn recover<T: for<'de> Deserialize<'de>>(
    path: &Path,
    backup: &Path,
    validate: impl Fn(&T) -> bool,
    recovered: &mut bool,
) -> AppResult<Option<T>> {
    let missing = match stored(path, &validate).await? {
        Stored::Valid(value, _) => return Ok(Some(value)),
        Stored::Missing => true,
        Stored::Invalid => false,
    };
    match stored(backup, validate).await? {
        Stored::Valid(value, _) => {
            *recovered = true;
            Ok(Some(value))
        }
        Stored::Missing if missing => Ok(None),
        _ => Err(invalid(
            "a saved file could not be opened and has no usable last-good copy",
        )),
    }
}

async fn replace<T: for<'de> Deserialize<'de> + Serialize>(
    path: &Path,
    backup: &Path,
    value: &T,
    validate: impl Fn(&T) -> bool,
) -> AppResult<()> {
    let raw = serde_json::to_string(value)?;
    if let Stored::Valid(_, previous) = stored(path, validate).await? {
        if previous == raw {
            return Ok(());
        }
        write_atomic_string(backup, &previous).await?;
    }
    write_atomic_string(path, &raw).await
}

pub(crate) async fn lock(root: &DataRoot) -> AppResult<std::fs::File> {
    let dir = root.studio_dir();
    tokio::task::spawn_blocking(move || -> AppResult<_> {
        std::fs::create_dir_all(&dir)?;
        let file = std::fs::OpenOptions::new()
            .create(true)
            .truncate(false)
            .write(true)
            .open(dir.join(".lock"))?;
        fs2::FileExt::lock_exclusive(&file)?;
        Ok(file)
    })
    .await
    .map_err(|_| invalid("could not lock storage"))?
}

fn current_revision(meta: &Metadata, recovered: bool) -> AppResult<u64> {
    meta.revision
        .checked_add(if recovered { 2 } else { 0 })
        .ok_or_else(|| invalid("revision overflow"))
}

async fn read_files(root: &DataRoot) -> AppResult<(StudioRead, Option<Metadata>)> {
    let mut recovered = false;
    let Some(meta) = recover(
        &root.studio_meta(),
        &root.studio_last_good_dir().join("state.json"),
        valid_meta,
        &mut recovered,
    )
    .await?
    else {
        return Ok((
            StudioRead {
                state: None,
                revision: 0,
                recovered_from_last_good: false,
            },
            None,
        ));
    };
    let revision = current_revision(&meta, recovered)?;
    let mut drafts = Vec::new();
    for id in &meta.draft_ids {
        let name = draft_name(id)?;
        let draft = recover(
            &safe_join(&root.studio_drafts_dir(), &name)?,
            &safe_join(&root.studio_last_good_dir(), &name)?,
            |draft| valid_draft(draft, id),
            &mut recovered,
        )
        .await?
        .ok_or_else(|| invalid("a referenced draft is missing"))?;
        drafts.push(draft);
    }
    Ok((
        StudioRead {
            state: Some(StudioState {
                version: 1,
                active_id: meta.active_id.clone(),
                drafts,
                jobs: meta.jobs.clone(),
            }),
            revision,
            recovered_from_last_good: recovered,
        },
        Some(meta),
    ))
}

pub async fn read(root: &DataRoot) -> AppResult<StudioRead> {
    let _lock = lock(root).await?;
    read_locked(root).await
}

pub(crate) async fn read_locked(root: &DataRoot) -> AppResult<StudioRead> {
    Ok(read_files(root).await?.0)
}

pub(crate) fn validate(state: &StudioState) -> AppResult<Vec<String>> {
    let mut seen = HashSet::new();
    let ids = state
        .drafts
        .iter()
        .map(|draft| {
            let id = draft["id"]
                .as_str()
                .ok_or_else(|| invalid("missing draft ID"))?;
            if draft_name(id).is_err()
                || !seen.insert(id.to_ascii_lowercase())
                || !valid_draft(draft, id)
            {
                return Err(invalid("invalid or duplicate draft"));
            }
            Ok(id.to_owned())
        })
        .collect::<AppResult<Vec<_>>>()?;
    if state.version != 1 || !ids.contains(&state.active_id) || !state.jobs.iter().all(valid_job) {
        return Err(invalid("invalid state"));
    }
    Ok(ids)
}

enum SaveMode {
    Edit(Option<u64>),
    Migrate,
    Restore,
}

async fn prune_deleted_drafts(dir: &Path, retained: &HashSet<String>) -> AppResult<()> {
    let mut entries = match tokio::fs::read_dir(dir).await {
        Ok(entries) => entries,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(error.into()),
    };
    while let Some(entry) = entries.next_entry().await? {
        let path = entry.path();
        let name = entry.file_name();
        if name != "state.json"
            && path
                .extension()
                .is_some_and(|extension| extension == "json")
            && !name.to_str().is_some_and(|name| retained.contains(name))
            && !entry.file_type().await?.is_dir()
        {
            tokio::fs::remove_file(path).await?;
        }
    }
    Ok(())
}

async fn save(root: &DataRoot, state: &StudioState, mode: SaveMode) -> AppResult<Metadata> {
    let mut recovered = false;
    let meta_path = root.studio_meta();
    let backup_path = root.studio_last_good_dir().join("state.json");
    let previous = match recover(&meta_path, &backup_path, valid_meta, &mut recovered).await {
        Err(_) if matches!(mode, SaveMode::Restore) => None,
        result => result?,
    };
    let revision = previous
        .as_ref()
        .map_or(Ok(0), |meta| current_revision(meta, recovered))?;
    let expected_revision = match mode {
        SaveMode::Edit(expected) => expected,
        SaveMode::Migrate => Some(0),
        SaveMode::Restore => None,
    };
    if expected_revision.is_some_and(|expected| expected != revision) {
        return Err(AppError::Proxy("CONFLICT: Studio changed in another window. Copy or export this draft before reloading.".into()));
    }
    let ids = validate(state)?;
    let meta = Metadata {
        version: state.version,
        active_id: state.active_id.clone(),
        draft_ids: ids,
        jobs: state.jobs.clone(),
        revision: revision
            .checked_add(1)
            .ok_or_else(|| invalid("revision overflow"))?,
        migrated_at: if matches!(mode, SaveMode::Migrate) {
            Some(chrono::Utc::now().timestamp_millis() as u64)
        } else {
            previous.as_ref().and_then(|meta| meta.migrated_at)
        },
    };
    let mut retained_files = HashSet::new();
    for (draft, id) in state.drafts.iter().zip(&meta.draft_ids) {
        let name = draft_name(id)?;
        replace(
            &root.studio_drafts_dir().join(&name),
            &root.studio_last_good_dir().join(&name),
            draft,
            |value| valid_draft(value, id),
        )
        .await?;
        retained_files.insert(name);
    }
    write_atomic_string(&meta_path, &serde_json::to_string(&meta)?).await?;
    if let Some(mut last_good) = previous {
        let retained_drafts: HashSet<_> = meta.draft_ids.iter().collect();
        last_good
            .draft_ids
            .retain(|id| retained_drafts.contains(id));
        if last_good.draft_ids.is_empty() {
            last_good.draft_ids.clone_from(&meta.draft_ids);
            last_good.active_id.clone_from(&meta.active_id);
        } else if !last_good.draft_ids.contains(&last_good.active_id) {
            last_good.active_id.clone_from(&last_good.draft_ids[0]);
        }
        let retained: HashSet<_> = state
            .jobs
            .iter()
            .filter_map(|job| job["id"].as_str())
            .collect();
        last_good
            .jobs
            .retain(|job| job["id"].as_str().is_some_and(|id| retained.contains(id)));
        last_good.revision = revision;
        let _ = write_atomic_string(&backup_path, &serde_json::to_string(&last_good)?).await;
    }
    let _ = prune_deleted_drafts(&root.studio_drafts_dir(), &retained_files).await;
    let _ = prune_deleted_drafts(&root.studio_last_good_dir(), &retained_files).await;
    Ok(meta)
}

pub async fn write(
    root: &DataRoot,
    state: &StudioState,
    expected_revision: Option<u64>,
) -> AppResult<u64> {
    let _lock = lock(root).await?;
    Ok(save(root, state, SaveMode::Edit(expected_revision))
        .await?
        .revision)
}

pub(crate) async fn restore_locked(root: &DataRoot, state: &StudioState) -> AppResult<()> {
    save(root, state, SaveMode::Restore).await?;
    Ok(())
}

pub async fn migrate(root: &DataRoot, state: &StudioState) -> AppResult<Migration> {
    let _lock = lock(root).await?;
    let expected = save(root, state, SaveMode::Migrate).await?;
    let (copied, meta) = read_files(root).await?;
    if copied.recovered_from_last_good
        || copied.state.as_ref() != Some(state)
        || meta.as_ref() != Some(&expected)
    {
        return Err(invalid("migration could not be verified"));
    }
    Ok(Migration {
        verified: true,
        revision: expected.revision,
        draft_count: expected.draft_ids.len(),
    })
}

#[tauri::command]
pub async fn read_studio(app: AppHandle) -> AppResult<StudioRead> {
    read(&DataRoot::resolve(&app)?).await
}

#[tauri::command]
pub async fn write_studio(
    app: AppHandle,
    state: StudioState,
    expected_revision: Option<u64>,
) -> AppResult<u64> {
    write(&DataRoot::resolve(&app)?, &state, expected_revision).await
}

#[tauri::command]
pub async fn migrate_studio(app: AppHandle, state: StudioState) -> AppResult<Migration> {
    migrate(&DataRoot::resolve(&app)?, &state).await
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use serde_json::json;

    pub(crate) fn snapshot(canvas: &str) -> StudioState {
        serde_json::from_value(json!({"version":1,"activeId":"a","jobs":[],"drafts":[{
            "id":"a","canvas":canvas,"format":"email","title":"Test","voiceId":"self","baseline":"",
            "composer":"","segments":[],"turns":[],"context":[],"updatedAt":0,"done":false
        }]}))
        .unwrap()
    }

    #[tokio::test]
    async fn proposed_learning_jobs_survive_storage_but_purged_copies_do_not_recover() {
        let root = DataRoot(std::env::temp_dir().join(uuid::Uuid::now_v7().to_string()));
        let mut state = snapshot("my edit");
        state.jobs = ["purged", "kept"].iter().map(|id| json!({
            "id": id, "draftId": "a", "draft": "before", "rewrite": "after",
            "request": "test request", "voiceId": "self", "format": "email", "status": "proposed",
            "before": "before", "after": "after", "proposedRule": "Prefer active voice."
        })).collect();
        assert_eq!(write(&root, &state, Some(0)).await.unwrap(), 1);
        assert_eq!(read(&root).await.unwrap().state.as_ref(), Some(&state));
        let stale = state.clone();
        state.jobs.remove(0);
        assert_eq!(write(&root, &state, Some(1)).await.unwrap(), 2);
        tokio::fs::write(root.studio_meta(), b"{").await.unwrap();
        let restored = read(&root).await.unwrap();
        assert!(restored.recovered_from_last_good);
        assert_eq!(restored.state.as_ref(), Some(&state));
        assert!(write(&root, &stale, Some(1))
            .await
            .unwrap_err()
            .to_string()
            .starts_with("CONFLICT:"));
        assert_eq!(
            write(&root, &state, Some(restored.revision)).await.unwrap(),
            restored.revision + 1
        );
        tokio::fs::remove_dir_all(&root.0).await.unwrap();
    }

    #[tokio::test]
    async fn deleting_a_draft_prunes_its_files_without_breaking_last_good_recovery() {
        let root = DataRoot(std::env::temp_dir().join(uuid::Uuid::now_v7().to_string()));
        let mut state = snapshot("delete me");
        let mut kept = snapshot("keep me").drafts.remove(0);
        kept["id"] = json!("state");
        state.drafts.push(kept);
        write(&root, &state, Some(0)).await.unwrap();
        for draft in &mut state.drafts {
            draft["canvas"] = json!("updated");
        }
        write(&root, &state, Some(1)).await.unwrap();
        for dir in [root.studio_drafts_dir(), root.studio_last_good_dir()] {
            assert!(dir.join("a.json").is_file());
            assert!(dir.join("draft.state.json").is_file());
            write_atomic_string(&dir.join("orphan.json"), "{}")
                .await
                .unwrap();
            write_atomic_string(&dir.join("unrelated.txt"), "keep this")
                .await
                .unwrap();
        }
        state.drafts.remove(0);
        state.active_id = "state".into();
        write(&root, &state, Some(2)).await.unwrap();
        for dir in [root.studio_drafts_dir(), root.studio_last_good_dir()] {
            assert!(!dir.join("a.json").exists());
            assert!(!dir.join("orphan.json").exists());
            assert!(dir.join("draft.state.json").is_file());
            assert!(dir.join("unrelated.txt").is_file());
        }
        tokio::fs::write(root.studio_meta(), b"{").await.unwrap();
        let recovered = read(&root).await.unwrap();
        assert!(recovered.recovered_from_last_good);
        assert_eq!(recovered.state, Some(state));
        tokio::fs::remove_dir_all(&root.0).await.unwrap();
    }

    #[tokio::test]
    async fn migration_recovers_from_a_partial_attempt_and_checks_the_copy() {
        let root = DataRoot(std::env::temp_dir().join(uuid::Uuid::now_v7().to_string()));
        tokio::fs::create_dir_all(root.studio_drafts_dir().join("a.json"))
            .await
            .unwrap();
        assert!(migrate(&root, &snapshot("original")).await.is_err());
        assert!(read(&root).await.unwrap().state.is_none());
        tokio::fs::remove_dir(root.studio_drafts_dir().join("a.json"))
            .await
            .unwrap();
        assert!(
            migrate(&root, &snapshot("original"))
                .await
                .unwrap()
                .verified
        );
        assert_eq!(read(&root).await.unwrap().state, Some(snapshot("original")));
        tokio::fs::remove_dir_all(&root.0).await.unwrap();
    }

    #[tokio::test]
    async fn stale_write_conflicts_and_corrupt_draft_uses_last_good() {
        let root = DataRoot(std::env::temp_dir().join(uuid::Uuid::now_v7().to_string()));
        assert_eq!(
            write(&root, &snapshot("original"), Some(0)).await.unwrap(),
            1
        );
        assert_eq!(write(&root, &snapshot("new"), Some(1)).await.unwrap(), 2);
        assert!(write(&root, &snapshot("stale"), Some(1))
            .await
            .unwrap_err()
            .to_string()
            .starts_with("CONFLICT:"));
        assert_eq!(read(&root).await.unwrap().state, Some(snapshot("new")));
        tokio::fs::write(root.studio_drafts_dir().join("a.json"), b"{")
            .await
            .unwrap();
        let recovered = read(&root).await.unwrap();
        assert_eq!(recovered.state, Some(snapshot("original")));
        assert!(recovered.recovered_from_last_good);
        tokio::fs::remove_dir_all(&root.0).await.unwrap();
    }
}
