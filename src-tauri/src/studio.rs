use std::{
    collections::{HashMap, HashSet},
    future::Future,
    path::{Path, PathBuf},
};

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::AppHandle;

use crate::{
    atomic::write_atomic_string,
    error::{AppError, AppResult},
    paths::DataRoot,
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
    #[serde(skip)]
    recovery_blocked: bool,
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

struct Library {
    dir: PathBuf,
    committed_revision: Option<u64>,
}

impl Library {
    fn studio_meta(&self) -> PathBuf {
        self.dir.join("state.json")
    }

    fn studio_drafts_dir(&self) -> PathBuf {
        self.dir.join("drafts")
    }

    fn studio_last_good_dir(&self) -> PathBuf {
        self.dir.join(".last-good")
    }
}

fn generations(root: &DataRoot) -> PathBuf {
    root.studio_dir().join("generations")
}

async fn active_library(root: &DataRoot) -> AppResult<Library> {
    let mut active = Library {
        dir: root.studio_dir(),
        committed_revision: None,
    };
    let mut entries = match tokio::fs::read_dir(generations(root)).await {
        Ok(entries) => entries,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(active),
        Err(error) => return Err(error.into()),
    };
    while let Some(entry) = entries.next_entry().await? {
        let Some(revision) = entry
            .file_name()
            .to_str()
            .and_then(|name| name.parse::<u64>().ok())
        else {
            continue;
        };
        if revision > active.committed_revision.unwrap_or(0) && entry.file_type().await?.is_dir() {
            active = Library {
                dir: entry.path(),
                committed_revision: Some(revision),
            };
        }
    }
    Ok(active)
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

async fn read_files(root: &DataRoot) -> AppResult<(StudioRead, Option<Metadata>)> {
    read_library(&active_library(root).await?).await
}

async fn read_metadata(library: &Library, recovered: &mut bool) -> AppResult<Option<Metadata>> {
    let meta = recover(
        &library.studio_meta(),
        &library.studio_last_good_dir().join("state.json"),
        |meta| {
            valid_meta(meta)
                && library
                    .committed_revision
                    .map_or(true, |rev| meta.revision == rev)
        },
        recovered,
    )
    .await?;
    if meta.is_none() && library.committed_revision.is_some() {
        return Err(invalid("committed studio metadata is missing"));
    }
    Ok(meta)
}

fn observed_revision(meta: &Metadata, recovered: bool) -> AppResult<u64> {
    meta.revision
        .checked_add(if recovered { 2 } else { 0 })
        .ok_or_else(|| invalid("revision overflow"))
}

async fn read_library(library: &Library) -> AppResult<(StudioRead, Option<Metadata>)> {
    let mut recovered = false;
    let Some(meta) = read_metadata(library, &mut recovered).await? else {
        return Ok((
            StudioRead {
                state: None,
                revision: 0,
                recovered_from_last_good: false,
                recovery_blocked: false,
            },
            None,
        ));
    };
    let recovered_metadata = recovered;
    let mut drafts = Vec::new();
    for id in &meta.draft_ids {
        let name = draft_name(id)?;
        let draft = recover(
            &library.studio_drafts_dir().join(&name),
            &library.studio_last_good_dir().join(&name),
            |draft| valid_draft(draft, id),
            &mut recovered,
        )
        .await?
        .ok_or_else(|| invalid("a referenced draft is missing"))?;
        drafts.push(draft);
    }
    let recovery_blocked = if recovered_metadata {
        let (additional, blocked) = unindexed_live_drafts(library, &meta.draft_ids).await?;
        drafts.extend(additional);
        blocked
    } else {
        false
    };
    let revision = observed_revision(&meta, recovered)?;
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
            recovery_blocked,
        },
        Some(meta),
    ))
}

async fn unindexed_live_drafts(
    library: &Library,
    indexed: &[String],
) -> AppResult<(Vec<Value>, bool)> {
    let mut entries = match tokio::fs::read_dir(library.studio_drafts_dir()).await {
        Ok(entries) => entries,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            return Ok((Vec::new(), false))
        }
        Err(error) => return Err(error.into()),
    };
    let mut files = Vec::new();
    while let Some(entry) = entries.next_entry().await? {
        files.push(entry.path());
    }
    files.sort_unstable();
    let mut seen: HashSet<_> = indexed.iter().map(|id| id.to_ascii_lowercase()).collect();
    let indexed_files = indexed
        .iter()
        .map(|id| draft_name(id))
        .collect::<AppResult<HashSet<_>>>()?;
    let mut drafts = Vec::new();
    let mut blocked = false;
    for file in files {
        let Some(name) = file.file_name().and_then(|name| name.to_str()) else {
            continue;
        };
        let Some(stem) = name.strip_suffix(".json") else {
            continue;
        };
        let id = stem.strip_prefix("draft.").unwrap_or(stem);
        if indexed_files.contains(name) || !draft_name(id).is_ok_and(|expected| expected == name) {
            continue;
        }
        if tokio::fs::symlink_metadata(&file)
            .await
            .is_ok_and(|metadata| metadata.is_file())
        {
            if let Ok(Stored::Valid(draft, _)) = stored(&file, |value| valid_draft(value, id)).await
            {
                if seen.insert(id.to_ascii_lowercase()) {
                    drafts.push(draft);
                    continue;
                }
            }
        }
        blocked = true;
    }
    Ok((drafts, blocked))
}

pub async fn read(root: &DataRoot) -> AppResult<StudioRead> {
    let _lock = lock(root).await?;
    let mut snapshot = read_locked(root).await?;
    if snapshot.recovery_blocked {
        snapshot.revision = 0;
    } else if snapshot.recovered_from_last_good {
        if let Some(state) = &snapshot.state {
            // Never give an editable revision to a recovery that could not be committed.
            snapshot.revision = save(root, state, SaveMode::Repair)
                .await
                .map_or(0, |saved| saved.revision);
        }
    }
    Ok(snapshot)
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
    Repair,
}

async fn prune_legacy_drafts(dir: &Path) -> AppResult<()> {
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
            && !entry.file_type().await?.is_dir()
        {
            tokio::fs::remove_file(path).await?;
        }
    }
    Ok(())
}

async fn save(root: &DataRoot, state: &StudioState, mode: SaveMode) -> AppResult<Metadata> {
    save_with_commit(root, state, mode, tokio::fs::rename, sync_directory).await
}

async fn save_with_commit<F, S>(
    root: &DataRoot,
    state: &StudioState,
    mode: SaveMode,
    commit: impl FnOnce(PathBuf, PathBuf) -> F,
    sync_published: impl FnOnce(PathBuf) -> S,
) -> AppResult<Metadata>
where
    F: Future<Output = std::io::Result<()>>,
    S: Future<Output = AppResult<()>>,
{
    let ids = validate(state)?;
    let library = active_library(root).await?;
    let (revision, previous, previous_state) = match read_library(&library).await {
        Ok((snapshot, _))
            if (snapshot.recovered_from_last_good && matches!(mode, SaveMode::Edit(_)))
                || (snapshot.recovery_blocked && matches!(mode, SaveMode::Repair)) =>
        {
            return Err(conflict());
        }
        Ok((snapshot, meta)) => (snapshot.revision, meta, snapshot.state),
        Err(_) if matches!(mode, SaveMode::Restore) => {
            let mut recovered = false;
            let revision = match read_metadata(&library, &mut recovered).await {
                Ok(Some(meta)) => observed_revision(&meta, recovered)?,
                _ => library.committed_revision.unwrap_or(0),
            };
            (revision, None, None)
        }
        Err(error) => return Err(error),
    };
    let expected_revision = match mode {
        SaveMode::Edit(expected) => expected,
        SaveMode::Migrate => Some(0),
        SaveMode::Restore | SaveMode::Repair => None,
    };
    if expected_revision.is_some_and(|expected| expected != revision) {
        return Err(conflict());
    }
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
    let dir = generations(root);
    tokio::fs::create_dir_all(&dir).await?;
    prune_generation_dirs(&dir, |name| name.starts_with(".pending-")).await?;
    sync_directory(root.studio_dir()).await?;
    let staging = Library {
        dir: dir.join(format!(".pending-{}", uuid::Uuid::now_v7())),
        committed_revision: None,
    };
    tokio::fs::create_dir(&staging.dir).await?;
    let result = async {
        stage_library(&staging, &library, state, &meta, previous, previous_state).await?;
        sync_directory(staging.studio_drafts_dir()).await?;
        sync_directory(staging.studio_last_good_dir()).await?;
        sync_directory(staging.dir.clone()).await?;
        // Readers only recognize numbered generations. This rename publishes the entire save.
        commit(staging.dir.clone(), dir.join(meta.revision.to_string())).await?;
        Ok::<_, AppError>(())
    }
    .await;
    if let Err(error) = result {
        let _ = tokio::fs::remove_dir_all(&staging.dir).await;
        return Err(error);
    }
    // The rename is visible but may not survive a crash. Retain the old generation.
    sync_published(dir.clone()).await.map_err(|error| {
        AppError::Proxy(format!("Could not confirm the studio save reached disk. Copy or export your draft before reloading. ({error})"))
    })?;
    let _ = prune_generation_dirs(&dir, |name| {
        name.parse::<u64>().is_ok_and(|old| old < meta.revision)
    })
    .await;
    let _ = prune_legacy_drafts(&root.studio_drafts_dir()).await;
    let _ = prune_legacy_drafts(&root.studio_last_good_dir()).await;
    let _ = tokio::fs::remove_file(root.studio_meta()).await;
    let _ = tokio::fs::remove_file(root.studio_last_good_dir().join("state.json")).await;
    Ok(meta)
}

async fn prune_generation_dirs(dir: &Path, should_prune: impl Fn(&str) -> bool) -> AppResult<()> {
    let mut entries = tokio::fs::read_dir(dir).await?;
    while let Some(entry) = entries.next_entry().await? {
        let name = entry.file_name();
        if name.to_str().is_some_and(&should_prune) && entry.file_type().await?.is_dir() {
            let _ = tokio::fs::remove_dir_all(entry.path()).await;
        }
    }
    Ok(())
}

fn conflict() -> AppError {
    AppError::Proxy(
        "CONFLICT: Studio changed in another window. Copy or export this draft before reloading."
            .into(),
    )
}

async fn sync_directory(dir: PathBuf) -> AppResult<()> {
    #[cfg(unix)]
    {
        tokio::fs::File::open(dir).await?.sync_all().await?;
    }
    #[cfg(not(unix))]
    let _ = dir;
    Ok(())
}

async fn stage_library(
    staging: &Library,
    library: &Library,
    state: &StudioState,
    meta: &Metadata,
    previous: Option<Metadata>,
    previous_state: Option<StudioState>,
) -> AppResult<()> {
    tokio::fs::create_dir(staging.studio_last_good_dir()).await?;
    let previous_drafts: HashMap<_, _> = previous_state
        .iter()
        .flat_map(|state| &state.drafts)
        .filter_map(|draft| Some((draft["id"].as_str()?, draft)))
        .collect();
    for (draft, id) in state.drafts.iter().zip(&meta.draft_ids) {
        let name = draft_name(id)?;
        write_atomic_string(
            &staging.studio_drafts_dir().join(&name),
            &serde_json::to_string(draft)?,
        )
        .await?;
        let previous_draft = previous_drafts.get(id.as_str()).copied();
        let last_good = if previous_draft == Some(draft) {
            match stored(&library.studio_last_good_dir().join(&name), |value| {
                valid_draft(value, id)
            })
            .await?
            {
                Stored::Valid(_, raw) => Some(raw),
                _ => None,
            }
        } else {
            previous_draft.map(serde_json::to_string).transpose()?
        };
        if let Some(last_good) = last_good {
            write_atomic_string(&staging.studio_last_good_dir().join(&name), &last_good).await?;
        }
    }
    write_atomic_string(&staging.studio_meta(), &serde_json::to_string(meta)?).await?;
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
        last_good.revision = meta.revision;
        write_atomic_string(
            &staging.studio_last_good_dir().join("state.json"),
            &serde_json::to_string(&last_good)?,
        )
        .await?;
    }
    Ok(())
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
    expected_revision: u64,
) -> AppResult<u64> {
    write(&DataRoot::resolve(&app)?, &state, Some(expected_revision)).await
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
        tokio::fs::write(active_library(&root).await.unwrap().studio_meta(), b"{")
            .await
            .unwrap();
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
        let previous = active_library(&root).await.unwrap();
        for dir in [
            previous.studio_drafts_dir(),
            previous.studio_last_good_dir(),
        ] {
            assert!(dir.join("a.json").is_file());
            assert!(dir.join("draft.state.json").is_file());
            write_atomic_string(&dir.join("orphan.json"), "{}")
                .await
                .unwrap();
        }
        for dir in [root.studio_drafts_dir(), root.studio_last_good_dir()] {
            write_atomic_string(&dir.join("unrelated.txt"), "keep this")
                .await
                .unwrap();
        }
        state.drafts.remove(0);
        state.active_id = "state".into();
        write(&root, &state, Some(2)).await.unwrap();
        let live = active_library(&root).await.unwrap();
        assert!(!previous.dir.exists());
        for dir in [live.studio_drafts_dir(), live.studio_last_good_dir()] {
            assert!(!dir.join("a.json").exists());
            assert!(!dir.join("orphan.json").exists());
            assert!(dir.join("draft.state.json").is_file());
        }
        for dir in [root.studio_drafts_dir(), root.studio_last_good_dir()] {
            assert!(dir.join("unrelated.txt").is_file());
        }
        tokio::fs::write(live.studio_meta(), b"{").await.unwrap();
        let recovered = read(&root).await.unwrap();
        assert!(recovered.recovered_from_last_good);
        assert_eq!(recovered.state, Some(state));
        tokio::fs::remove_dir_all(&root.0).await.unwrap();
    }

    #[tokio::test]
    async fn migration_recovers_from_a_partial_attempt_and_checks_the_copy() {
        let root = DataRoot(std::env::temp_dir().join(uuid::Uuid::now_v7().to_string()));
        let interrupted = generations(&root).join(".pending-interrupted");
        write_atomic_string(&interrupted.join("drafts/a.json"), "{")
            .await
            .unwrap();
        assert!(read(&root).await.unwrap().state.is_none());
        assert!(
            migrate(&root, &snapshot("original"))
                .await
                .unwrap()
                .verified
        );
        assert_eq!(read(&root).await.unwrap().state, Some(snapshot("original")));
        assert!(!interrupted.exists());
        tokio::fs::remove_dir_all(&root.0).await.unwrap();
    }

    #[tokio::test]
    async fn recovering_metadata_preserves_new_drafts_missing_from_the_last_good_index() {
        let root = DataRoot(std::env::temp_dir().join(uuid::Uuid::now_v7().to_string()));
        let mut state = snapshot("existing");
        write(&root, &state, Some(0)).await.unwrap();
        let mut added = snapshot("intact new work").drafts.remove(0);
        added["id"] = json!("state");
        state.drafts.push(added);
        write(&root, &state, Some(1)).await.unwrap();
        let library = active_library(&root).await.unwrap();
        let backup = tokio::fs::read_to_string(library.studio_last_good_dir().join("state.json"))
            .await
            .unwrap();
        assert_eq!(
            serde_json::from_str::<Metadata>(&backup).unwrap().draft_ids,
            ["a"]
        );
        write_atomic_string(
            &library.studio_drafts_dir().join("unrelated.notes.json"),
            "{}",
        )
        .await
        .unwrap();
        write_atomic_string(&library.studio_meta(), "{")
            .await
            .unwrap();
        let recovered = read(&root).await.unwrap();
        assert!(recovered.recovered_from_last_good);
        assert_eq!(recovered.state.as_ref(), Some(&state));
        assert_eq!(read(&root).await.unwrap().state, Some(state));
        assert!(!library.dir.exists());
        tokio::fs::remove_dir_all(&root.0).await.unwrap();
    }

    #[tokio::test]
    async fn metadata_repair_preserves_unreadable_unindexed_draft_originals() {
        let root = DataRoot(std::env::temp_dir().join(uuid::Uuid::now_v7().to_string()));
        let mut state = snapshot("recoverable draft");
        write(&root, &state, Some(0)).await.unwrap();
        let mut newer = snapshot("newer work").drafts.remove(0);
        newer["id"] = json!("newer");
        state.drafts.push(newer);
        let revision = write(&root, &state, Some(1)).await.unwrap();
        let library = active_library(&root).await.unwrap();
        let unavailable = library.studio_drafts_dir().join("newer.json");
        write_atomic_string(&library.studio_meta(), "{")
            .await
            .unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let permissions = tokio::fs::metadata(&unavailable)
                .await
                .unwrap()
                .permissions();
            tokio::fs::set_permissions(&unavailable, std::fs::Permissions::from_mode(0))
                .await
                .unwrap();
            if tokio::fs::read(&unavailable).await.is_err() {
                assert_eq!(read(&root).await.unwrap().revision, 0);
            }
            tokio::fs::set_permissions(&unavailable, permissions)
                .await
                .unwrap();
            assert_eq!(
                tokio::fs::read_to_string(&unavailable).await.unwrap(),
                state.drafts[1].to_string()
            );
        }
        write_atomic_string(&unavailable, "{broken draft bytes")
            .await
            .unwrap();

        let recovered = read(&root).await.unwrap();
        assert!(recovered.recovered_from_last_good);
        assert_eq!(recovered.state, Some(snapshot("recoverable draft")));
        assert_eq!(recovered.revision, 0);
        assert_eq!(
            tokio::fs::read_to_string(&unavailable).await.unwrap(),
            "{broken draft bytes"
        );
        assert_eq!(
            active_library(&root).await.unwrap().committed_revision,
            Some(revision)
        );
        assert!(
            write(&root, &snapshot("overwrite"), Some(recovered.revision))
                .await
                .is_err()
        );

        write_atomic_string(&unavailable, &state.drafts[1].to_string())
            .await
            .unwrap();
        let repaired = read(&root).await.unwrap();
        assert_eq!(repaired.state, Some(state));
        assert!(repaired.revision > revision);
        tokio::fs::remove_dir_all(&root.0).await.unwrap();
    }

    #[tokio::test]
    async fn abandoned_staging_is_reclaimed_even_if_the_next_save_fails() {
        let root = DataRoot(std::env::temp_dir().join(uuid::Uuid::now_v7().to_string()));
        let saved = snapshot("last saved");
        let revision = write(&root, &saved, Some(0)).await.unwrap();
        let abandoned = generations(&root).join(".pending-abandoned");
        write_atomic_string(&abandoned.join("drafts/a.json"), "abandoned")
            .await
            .unwrap();
        let result = {
            let _lock = lock(&root).await.unwrap();
            save_with_commit(
                &root,
                &snapshot("next save"),
                SaveMode::Edit(Some(revision)),
                |staged, _| async move {
                    assert!(!abandoned.exists());
                    assert!(staged.join("drafts/a.json").is_file());
                    Err(std::io::Error::other("synthetic save failure"))
                },
                sync_directory,
            )
            .await
        };
        assert!(matches!(result, Err(AppError::Io(_))));
        let mut entries = tokio::fs::read_dir(generations(&root)).await.unwrap();
        assert_eq!(
            entries.next_entry().await.unwrap().unwrap().file_name(),
            revision.to_string().as_str()
        );
        assert!(entries.next_entry().await.unwrap().is_none());
        assert_eq!(read(&root).await.unwrap().state, Some(saved));
        tokio::fs::remove_dir_all(&root.0).await.unwrap();
    }

    #[tokio::test]
    async fn an_existing_flat_library_is_upgraded_on_save() {
        let root = DataRoot(std::env::temp_dir().join(uuid::Uuid::now_v7().to_string()));
        let existing = snapshot("already on disk");
        let draft_file = root.studio_drafts_dir().join("a.json");
        write_atomic_string(
            &draft_file,
            &serde_json::to_string(&existing.drafts[0]).unwrap(),
        )
        .await
        .unwrap();
        write_atomic_string(
            &root.studio_meta(),
            &json!({
                "version": 1, "activeId": "a", "draftIds": ["a"], "jobs": [], "revision": 12
            })
            .to_string(),
        )
        .await
        .unwrap();
        let loaded = read(&root).await.unwrap();
        assert_eq!(loaded.state, Some(existing));
        assert_eq!(loaded.revision, 12);
        let edited = snapshot("new generation");
        assert_eq!(
            write(&root, &edited, Some(loaded.revision)).await.unwrap(),
            13
        );
        assert_eq!(read(&root).await.unwrap().state, Some(edited));
        assert!(!draft_file.exists());
        assert!(!root.studio_meta().exists());
        tokio::fs::remove_dir_all(&root.0).await.unwrap();
    }

    #[tokio::test]
    async fn restoring_an_unreadable_legacy_draft_invalidates_its_open_editor() {
        let root = DataRoot(std::env::temp_dir().join(uuid::Uuid::now_v7().to_string()));
        write_atomic_string(
            &root.studio_meta(),
            &json!({
                "version": 1, "activeId": "a", "draftIds": ["a"], "jobs": [], "revision": 1
            })
            .to_string(),
        )
        .await
        .unwrap();
        let draft_file = root.studio_drafts_dir().join("a.json");
        let stale = snapshot("my open draft");
        write_atomic_string(
            &draft_file,
            &serde_json::to_string(&stale.drafts[0]).unwrap(),
        )
        .await
        .unwrap();
        let stale_revision = read(&root).await.unwrap().revision;
        write_atomic_string(&draft_file, "{").await.unwrap();
        assert!(read(&root).await.is_err());
        let restored = snapshot("from a backup");
        {
            let _lock = lock(&root).await.unwrap();
            restore_locked(&root, &restored).await.unwrap();
        }
        let snapshot = read(&root).await.unwrap();
        assert_eq!(snapshot.revision, stale_revision + 1);
        assert!(write(&root, &stale, Some(stale_revision))
            .await
            .unwrap_err()
            .to_string()
            .starts_with("CONFLICT:"));
        assert_eq!(read(&root).await.unwrap().state, Some(restored));
        tokio::fs::remove_dir_all(&root.0).await.unwrap();
    }

    #[tokio::test]
    async fn failed_save_preserves_live_and_last_good_files() {
        let root = DataRoot(std::env::temp_dir().join(uuid::Uuid::now_v7().to_string()));
        let mut first = snapshot("first");
        let mut other = snapshot("unchanged").drafts.remove(0);
        other["id"] = json!("other");
        first.drafts.push(other);
        write(&root, &first, Some(0)).await.unwrap();
        let mut second = first;
        second.drafts[0]["canvas"] = json!("second");
        write(&root, &second, Some(1)).await.unwrap();
        let library = active_library(&root).await.unwrap();
        let files = [
            library.studio_meta(),
            library.studio_last_good_dir().join("state.json"),
            library.studio_drafts_dir().join("a.json"),
            library.studio_last_good_dir().join("a.json"),
            library.studio_drafts_dir().join("other.json"),
        ];
        let before: Vec<_> = files
            .iter()
            .map(|path| std::fs::read(path).unwrap())
            .collect();
        let mut changed = second.clone();
        changed.drafts[0]["canvas"] = json!("must not commit");
        let blocked_backup = library.studio_last_good_dir().join("other.json");
        tokio::fs::create_dir(&blocked_backup).await.unwrap();
        assert!(matches!(
            write(&root, &changed, Some(2)).await,
            Err(AppError::Io(_))
        ));
        for (path, bytes) in files.iter().zip(&before) {
            assert_eq!(
                &tokio::fs::read(path).await.unwrap(),
                bytes,
                "{}",
                path.display()
            );
        }
        tokio::fs::remove_dir(blocked_backup).await.unwrap();
        let blocked = root.studio_dir().join("not-a-directory");
        write_atomic_string(&blocked, "blocked").await.unwrap();
        let lock = lock(&root).await.unwrap();
        let result = save_with_commit(
            &root,
            &changed,
            SaveMode::Edit(Some(2)),
            |staging, _| async move {
                assert!(staging.join("drafts/a.json").is_file());
                assert!(staging.join("drafts/other.json").is_file());
                tokio::fs::rename(staging, blocked).await
            },
            sync_directory,
        )
        .await;
        drop(lock);
        assert!(matches!(result, Err(AppError::Io(_))));
        for (path, bytes) in files.iter().zip(before) {
            assert_eq!(
                tokio::fs::read(path).await.unwrap(),
                bytes,
                "{}",
                path.display()
            );
        }
        assert_eq!(read(&root).await.unwrap().state, Some(second));
        let mut entries = tokio::fs::read_dir(generations(&root)).await.unwrap();
        assert_eq!(
            entries.next_entry().await.unwrap().unwrap().file_name(),
            "2"
        );
        assert!(entries.next_entry().await.unwrap().is_none());
        tokio::fs::remove_dir_all(&root.0).await.unwrap();
    }

    #[tokio::test]
    async fn a_post_publish_sync_failure_is_reported_and_retains_the_previous_generation() {
        let root = DataRoot(std::env::temp_dir().join(uuid::Uuid::now_v7().to_string()));
        let before = snapshot("saved before");
        let edited = snapshot("not confirmed durable");
        let revision = write(&root, &before, Some(0)).await.unwrap();
        let previous = active_library(&root).await.unwrap();
        let result = {
            let _lock = lock(&root).await.unwrap();
            save_with_commit(
                &root,
                &edited,
                SaveMode::Edit(Some(revision)),
                tokio::fs::rename,
                |dir| async move {
                    assert!(dir.join((revision + 1).to_string()).is_dir());
                    Err(std::io::Error::other("test directory sync failure").into())
                },
            )
            .await
        };
        let error = result.unwrap_err().to_string();
        assert!(error.contains("Could not confirm the studio save reached disk"));
        assert!(error.contains("test directory sync failure"));
        assert_eq!(read_library(&previous).await.unwrap().0.state, Some(before));
        assert!(write(&root, &edited, Some(revision))
            .await
            .unwrap_err()
            .to_string()
            .starts_with("CONFLICT:"));
        let reloaded = read(&root).await.unwrap();
        assert_eq!(reloaded.state.as_ref(), Some(&edited));
        write(&root, &edited, Some(reloaded.revision))
            .await
            .unwrap();
        assert!(!previous.dir.exists());
        tokio::fs::remove_dir_all(&root.0).await.unwrap();
    }

    #[tokio::test]
    async fn writers_loaded_before_draft_recovery_must_reload() {
        let root = DataRoot(std::env::temp_dir().join(uuid::Uuid::now_v7().to_string()));
        write(&root, &snapshot("first"), Some(0)).await.unwrap();
        let stale_revision = write(&root, &snapshot("second"), Some(1)).await.unwrap();
        let library = active_library(&root).await.unwrap();
        tokio::fs::remove_file(library.studio_drafts_dir().join("a.json"))
            .await
            .unwrap();
        assert!(write(&root, &snapshot("stale"), Some(stale_revision))
            .await
            .unwrap_err()
            .to_string()
            .starts_with("CONFLICT:"));
        let recovered = read(&root).await.unwrap();
        assert_eq!(recovered.state, Some(snapshot("first")));
        assert!(recovered.recovered_from_last_good);
        assert!(write(&root, &snapshot("stale"), Some(stale_revision))
            .await
            .unwrap_err()
            .to_string()
            .starts_with("CONFLICT:"));
        assert_eq!(read(&root).await.unwrap().state, recovered.state);
        assert_eq!(
            write(&root, &snapshot("reloaded"), Some(recovered.revision))
                .await
                .unwrap(),
            recovered.revision + 1
        );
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
        tokio::fs::write(
            active_library(&root)
                .await
                .unwrap()
                .studio_drafts_dir()
                .join("a.json"),
            b"{",
        )
        .await
        .unwrap();
        let recovered = read(&root).await.unwrap();
        assert_eq!(recovered.state, Some(snapshot("original")));
        assert!(recovered.recovered_from_last_good);
        tokio::fs::remove_dir_all(&root.0).await.unwrap();
    }
}
