use std::{
    collections::BTreeMap,
    path::{Path, PathBuf},
};

use base64::{engine::general_purpose::STANDARD, Engine};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::AppHandle;

use crate::{
    atomic::write_atomic,
    error::{AppError, AppResult},
    hash::sha256_hex,
    paths::{safe_join, DataRoot},
    studio::{self, StudioState},
};

const FORMAT: &str = "ghostwriter-backup.v1";
const FIXED_FILES: &[&str] = &[
    "settings.json",
    "voice/profile.md",
    "voice/profile.meta.json",
    "voice/corrections.md",
    "voice/corrections.meta.json",
];
const FILE_DIRS: &[&str] = &[
    "samples/meta",
    "samples/extracted",
    "samples/raw",
    "voice/corrections",
];
const HISTORY_FILES: &[&str] = &["request.txt", "source.txt", "final.txt", "meta.json"];

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Bundle {
    format: String,
    version: u8,
    exported_at: i64,
    checksum: String,
    payload: String,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Payload {
    storage: String,
    studio: Option<StudioState>,
    files: BTreeMap<String, String>,
}

#[derive(Default, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RestoreSummary {
    drafts: usize,
    samples: usize,
    corrections: usize,
    has_profile: bool,
    has_settings: bool,
}

fn invalid(reason: &str) -> AppError {
    AppError::Invalid(format!("Backup: {reason}"))
}

fn secret_field(key: &str) -> bool {
    let key = key.to_ascii_lowercase().replace(['_', '-', '.', ' '], "");
    matches!(
        key.as_str(),
        "key" | "token" | "authorization" | "password" | "credentials" | "deviceid"
    ) || [
        "apikey",
        "privatekey",
        "secret",
        "accesstoken",
        "refreshtoken",
    ]
    .iter()
    .any(|term| key.contains(term))
}

fn strip_secrets(value: &mut Value) -> bool {
    match value {
        Value::Object(fields) => {
            let len = fields.len();
            fields.retain(|key, _| !secret_field(key));
            let removed = len != fields.len();
            fields
                .values_mut()
                .fold(removed, |found, value| strip_secrets(value) || found)
        }
        Value::Array(items) => items
            .iter_mut()
            .fold(false, |found, value| strip_secrets(value) || found),
        _ => false,
    }
}

fn allowed(name: &str) -> bool {
    if FIXED_FILES.contains(&name) {
        return true;
    }
    let parts: Vec<_> = name.split('/').collect();
    match parts.as_slice() {
        ["samples", "meta", file] | ["voice", "corrections", file] => file.ends_with(".json"),
        ["samples", "extracted", file] => file.ends_with(".txt"),
        ["samples", "raw", file] => {
            !file.starts_with('.') && !file.eq_ignore_ascii_case("openai-usage.json")
        }
        ["history", _, file] => HISTORY_FILES.contains(file),
        _ => false,
    }
}

async fn checked_path(root: &DataRoot, name: &str) -> AppResult<PathBuf> {
    let mut path = root.0.clone();
    for part in name.split('/') {
        path = safe_join(&path, part)?;
        match tokio::fs::symlink_metadata(&path).await {
            Ok(meta) if meta.is_symlink() => {
                return Err(invalid("symbolic links are not supported"))
            }
            Ok(_) => {}
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => {}
            Err(err) => return Err(err.into()),
        }
    }
    Ok(path)
}

async fn entries(dir: &Path, directories: bool) -> AppResult<Vec<String>> {
    let mut found = Vec::new();
    let mut entries = match tokio::fs::read_dir(dir).await {
        Ok(entries) => entries,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(found),
        Err(err) => return Err(err.into()),
    };
    while let Some(entry) = entries.next_entry().await? {
        let kind = entry.file_type().await?;
        if (directories && kind.is_dir()) || (!directories && kind.is_file()) {
            if let Some(name) = entry
                .file_name()
                .to_str()
                .filter(|name| !name.starts_with('.'))
            {
                found.push(name.to_owned());
            }
        }
    }
    Ok(found)
}

fn is_json(name: &str) -> bool {
    !name.starts_with("samples/raw/") && name.ends_with(".json")
}

pub async fn export_bundle(root: &DataRoot) -> AppResult<String> {
    let _lock = studio::lock(root).await?;
    let studio = studio::read_locked(root)
        .await?
        .state
        .map(|state| -> AppResult<_> {
            let mut state = serde_json::to_value(state)?;
            strip_secrets(&mut state);
            Ok(serde_json::from_value(state)?)
        })
        .transpose()?;
    let mut names: Vec<String> = FIXED_FILES.iter().map(|name| (*name).into()).collect();
    for dir in FILE_DIRS {
        for file in entries(&checked_path(root, dir).await?, false).await? {
            names.push(format!("{dir}/{file}"));
        }
    }
    for dir in entries(&checked_path(root, "history").await?, true).await? {
        for file in HISTORY_FILES {
            names.push(format!("history/{dir}/{file}"));
        }
    }
    let mut files = BTreeMap::new();
    for name in names.into_iter().filter(|name| allowed(name)) {
        let path = checked_path(root, &name).await?;
        let bytes = match tokio::fs::read(path).await {
            Ok(bytes) => bytes,
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => continue,
            Err(err) => return Err(err.into()),
        };
        let bytes = if is_json(&name) {
            let mut value = serde_json::from_slice(&bytes)?;
            if strip_secrets(&mut value) {
                serde_json::to_vec(&value)?
            } else {
                bytes
            }
        } else {
            bytes
        };
        files.insert(name, STANDARD.encode(bytes));
    }
    let payload = serde_json::to_string(&Payload {
        storage: "desktop".into(),
        studio,
        files,
    })?;
    Ok(serde_json::to_string(&Bundle {
        format: FORMAT.into(),
        version: 1,
        exported_at: chrono::Utc::now().timestamp_millis(),
        checksum: sha256_hex(payload.as_bytes()),
        payload,
    })?)
}

pub async fn import_bundle(root: &DataRoot, bundle_json: &str) -> AppResult<RestoreSummary> {
    let mut value: Value = serde_json::from_str(bundle_json)?;
    if value.get("format").is_none()
        && value.get("activeId").is_some()
        && value.get("drafts").is_some()
        && value.get("jobs").is_some()
    {
        if strip_secrets(&mut value) {
            return Err(invalid("contains credential fields"));
        }
        let state: StudioState = serde_json::from_value(value)?;
        studio::validate(&state)?;
        let _lock = studio::lock(root).await?;
        studio::restore_locked(root, &state).await?;
        return Ok(RestoreSummary {
            drafts: state.drafts.len(),
            ..Default::default()
        });
    }
    let bundle: Bundle = serde_json::from_value(value)?;
    if bundle.format != FORMAT || bundle.version != 1 {
        return Err(invalid("unsupported format or version"));
    }
    if sha256_hex(bundle.payload.as_bytes()) != bundle.checksum {
        return Err(invalid("checksum mismatch; nothing was restored"));
    }
    let mut value: Value = serde_json::from_str(&bundle.payload)?;
    if strip_secrets(&mut value) {
        return Err(invalid("contains credential fields"));
    }
    let payload: Payload = serde_json::from_value(value)?;
    if payload.storage != "desktop" {
        return Err(invalid("this backup is not from the desktop app"));
    }
    if let Some(state) = &payload.studio {
        studio::validate(state)?;
    }
    let mut summary = RestoreSummary::default();
    let mut staged = Vec::new();
    let mut destinations = std::collections::HashSet::new();
    for (name, data) in payload.files {
        if !allowed(&name) || !destinations.insert(name.to_ascii_lowercase()) {
            return Err(invalid("contains an unexpected or duplicate data path"));
        }
        let path = checked_path(root, &name).await?;
        let bytes = STANDARD
            .decode(data)
            .map_err(|_| invalid("invalid file encoding"))?;
        if is_json(&name) && strip_secrets(&mut serde_json::from_slice(&bytes)?) {
            return Err(invalid("contains credential fields"));
        }
        summary.samples += usize::from(name.starts_with("samples/meta/"));
        summary.corrections += usize::from(name.starts_with("voice/corrections/"));
        summary.has_profile |= name == "voice/profile.md";
        summary.has_settings |= name == "settings.json";
        staged.push((path, bytes));
    }
    let _lock = studio::lock(root).await?;
    for (path, bytes) in staged {
        write_atomic(&path, &bytes).await?;
    }
    if let Some(state) = payload.studio {
        studio::restore_locked(root, &state).await?;
        summary.drafts = state.drafts.len();
    }
    Ok(summary)
}

#[tauri::command]
pub async fn export_backup(app: AppHandle) -> AppResult<String> {
    export_bundle(&DataRoot::resolve(&app)?).await
}

#[tauri::command]
pub async fn import_backup(app: AppHandle, bundle_json: String) -> AppResult<RestoreSummary> {
    import_bundle(&DataRoot::resolve(&app)?, &bundle_json).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn backup_file_errors_leave_existing_drafts_untouched() {
        let source = DataRoot(std::env::temp_dir().join(uuid::Uuid::now_v7().to_string()));
        let target = DataRoot(std::env::temp_dir().join(uuid::Uuid::now_v7().to_string()));
        let existing = studio::tests::snapshot("keep this draft");
        studio::write(&source, &studio::tests::snapshot("backup draft"), Some(0))
            .await
            .unwrap();
        studio::write(&target, &existing, Some(0)).await.unwrap();
        write_atomic(&source.samples_raw().join("test.pdf"), b"sample")
            .await
            .unwrap();
        write_atomic(&source.settings(), br#"{"temperature":0.5}"#)
            .await
            .unwrap();
        let bundle_json = export_bundle(&source).await.unwrap();

        let mut bundle: Bundle = serde_json::from_str(&bundle_json).unwrap();
        let mut payload: Payload = serde_json::from_str(&bundle.payload).unwrap();
        payload
            .files
            .insert("settings.json".into(), "invalid base64!".into());
        bundle.payload = serde_json::to_string(&payload).unwrap();
        bundle.checksum = sha256_hex(bundle.payload.as_bytes());
        assert!(
            import_bundle(&target, &serde_json::to_string(&bundle).unwrap())
                .await
                .is_err()
        );
        assert!(!target.samples_raw().join("test.pdf").exists());

        tokio::fs::create_dir_all(target.samples_raw().join("test.pdf"))
            .await
            .unwrap();
        assert!(matches!(
            import_bundle(&target, &bundle_json).await,
            Err(AppError::Io(_))
        ));
        let studio = studio::read(&target).await.unwrap();
        assert_eq!(studio.revision, 1);
        assert_eq!(studio.state, Some(existing));
        for root in [source, target] {
            tokio::fs::remove_dir_all(&root.0).await.unwrap();
        }
    }

    #[tokio::test]
    async fn explicit_backup_restore_can_replace_two_corrupt_metadata_copies() {
        let source = DataRoot(std::env::temp_dir().join(uuid::Uuid::now_v7().to_string()));
        let restored = studio::tests::snapshot("recover this draft");
        studio::write(&source, &restored, Some(0)).await.unwrap();
        let bundle = export_bundle(&source).await.unwrap();
        for backup in [bundle, serde_json::to_string(&restored).unwrap()] {
            let target = DataRoot(std::env::temp_dir().join(uuid::Uuid::now_v7().to_string()));
            write_atomic(&target.studio_meta(), b"{").await.unwrap();
            write_atomic(
                &target.studio_last_good_dir().join("state.json"),
                b"invalid",
            )
            .await
            .unwrap();
            assert!(studio::read(&target).await.is_err());
            assert!(studio::write(&target, &restored, Some(0)).await.is_err());
            assert_eq!(import_bundle(&target, &backup).await.unwrap().drafts, 1);
            let persisted = studio::read(&target).await.unwrap();
            assert_eq!(persisted.state, Some(restored.clone()));
            assert_eq!(persisted.revision, 1);
            tokio::fs::remove_dir_all(&target.0).await.unwrap();
        }
        tokio::fs::remove_dir_all(&source.0).await.unwrap();
    }

    #[tokio::test]
    async fn restore_raw_studio_recovery_copy() {
        let root = DataRoot(std::env::temp_dir().join(uuid::Uuid::now_v7().to_string()));
        let recovered = studio::tests::snapshot("unsaved text");
        let mut invalid = serde_json::to_value(&recovered).unwrap();
        invalid["drafts"][0]["canvas"] = Value::Null;
        assert!(import_bundle(&root, &invalid.to_string()).await.is_err());
        assert!(!root.0.exists());
        let restored = import_bundle(&root, &serde_json::to_string(&recovered).unwrap())
            .await
            .unwrap();
        assert_eq!(
            restored,
            RestoreSummary {
                drafts: 1,
                ..Default::default()
            }
        );
        assert_eq!(studio::read(&root).await.unwrap().state, Some(recovered));
        tokio::fs::remove_dir_all(&root.0).await.unwrap();
    }

    #[tokio::test]
    async fn round_trip_and_strip_credentials() {
        let source = DataRoot(std::env::temp_dir().join(uuid::Uuid::now_v7().to_string()));
        let target = DataRoot(std::env::temp_dir().join(uuid::Uuid::now_v7().to_string()));
        let state = studio::tests::snapshot("saved writing");
        studio::write(&source, &state, Some(0)).await.unwrap();
        let files: &[(&str, &[u8])] = &[
            ("samples/meta/test.json", br#"{"name":"Test"}"#),
            ("samples/raw/test.pdf", b"%PDF\xff"),
            ("samples/extracted/test.txt", b"sample text"),
            ("voice/profile.md", b"profile text"),
            ("voice/profile.meta.json", br#"{"userEdited":true}"#),
            ("voice/corrections/a.json", br#"{"rewrite":"Preference"}"#),
            ("voice/corrections.md", b"digest"),
            ("voice/corrections.meta.json", br#"{"sourceIds":["a"]}"#),
            ("history/generation/final.txt", b"archive"),
        ];
        for (path, bytes) in files {
            write_atomic(&source.0.join(path), bytes).await.unwrap();
        }
        write_atomic(
            &source.settings(),
            br#"{"temperature":0.5,"apiKey":"credential"}"#,
        )
        .await
        .unwrap();
        write_atomic(&source.0.join("openai-usage.json"), b"usage")
            .await
            .unwrap();
        let bundle = export_bundle(&source).await.unwrap();
        let mut corrupt: Bundle = serde_json::from_str(&bundle).unwrap();
        corrupt.payload.push(' ');
        assert!(
            import_bundle(&target, &serde_json::to_string(&corrupt).unwrap())
                .await
                .is_err()
        );
        assert!(!target.0.exists());
        let summary = import_bundle(&target, &bundle).await.unwrap();
        assert_eq!(
            summary,
            RestoreSummary {
                drafts: 1,
                samples: 1,
                corrections: 1,
                has_profile: true,
                has_settings: true
            }
        );
        assert_eq!(studio::read(&target).await.unwrap().state, Some(state));
        for (path, bytes) in files {
            assert_eq!(tokio::fs::read(target.0.join(path)).await.unwrap(), *bytes);
        }
        assert_eq!(
            tokio::fs::read(target.settings()).await.unwrap(),
            br#"{"temperature":0.5}"#
        );
        assert!(!target.0.join("openai-usage.json").exists());
        for root in [source, target] {
            tokio::fs::remove_dir_all(root.0).await.unwrap();
        }
    }
}
