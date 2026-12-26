use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager};

use crate::auth::Auth;
use crate::error::{AppError, AppResult};

pub struct DataRoot(pub PathBuf);

impl DataRoot {
    /// The signed-in account's folder. Files written before sign-in stay outside it.
    pub fn resolve(app: &AppHandle) -> AppResult<Self> {
        let account = app.state::<Auth>().require_account()?;
        Self::for_account(Self::app_wide(app)?.0, &account.id)
    }

    /// Data shared by every account, such as the OpenAI spend ledger.
    pub fn app_wide(app: &AppHandle) -> AppResult<Self> {
        let base = app
            .path()
            .app_data_dir()
            .map_err(|e| AppError::Invalid(format!("could not resolve app data dir: {e}")))?;
        Ok(Self(base))
    }

    fn for_account(base: PathBuf, id: &str) -> AppResult<Self> {
        Ok(Self(safe_join(&base.join("accounts"), id)?))
    }

    pub fn schema(&self) -> PathBuf {
        self.0.join("schema.json")
    }
    pub fn settings(&self) -> PathBuf {
        self.0.join("settings.json")
    }

    pub fn samples_dir(&self) -> PathBuf {
        self.0.join("samples")
    }
    pub fn samples_raw(&self) -> PathBuf {
        self.samples_dir().join("raw")
    }
    pub fn samples_extracted(&self) -> PathBuf {
        self.samples_dir().join("extracted")
    }
    pub fn samples_meta(&self) -> PathBuf {
        self.samples_dir().join("meta")
    }

    pub fn voice_dir(&self) -> PathBuf {
        self.0.join("voice")
    }
    pub fn voice_profile_md(&self) -> PathBuf {
        self.voice_dir().join("profile.md")
    }
    pub fn voice_profile_meta(&self) -> PathBuf {
        self.voice_dir().join("profile.meta.json")
    }
    pub fn voice_corrections_md(&self) -> PathBuf {
        self.voice_dir().join("corrections.md")
    }
    pub fn voice_corrections_meta(&self) -> PathBuf {
        self.voice_dir().join("corrections.meta.json")
    }
    pub fn voice_corrections_dir(&self) -> PathBuf {
        self.voice_dir().join("corrections")
    }
    pub fn voice_history(&self) -> PathBuf {
        self.voice_dir().join(".history")
    }

    pub fn history_dir(&self) -> PathBuf {
        self.0.join("history")
    }
    pub fn studio_dir(&self) -> PathBuf {
        self.0.join("studio")
    }
    pub fn studio_drafts_dir(&self) -> PathBuf {
        self.studio_dir().join("drafts")
    }
    pub fn studio_last_good_dir(&self) -> PathBuf {
        self.studio_dir().join(".last-good")
    }
    pub fn studio_meta(&self) -> PathBuf {
        self.studio_dir().join("state.json")
    }

    pub async fn ensure_all(&self) -> AppResult<()> {
        for p in [
            self.0.as_path(),
            &self.samples_raw(),
            &self.samples_extracted(),
            &self.samples_meta(),
            &self.voice_dir(),
            &self.voice_corrections_dir(),
            &self.voice_history(),
            &self.history_dir(),
            &self.studio_dir(),
            &self.studio_drafts_dir(),
            &self.studio_last_good_dir(),
        ] {
            tokio::fs::create_dir_all(p).await?;
        }

        let schema = self.schema();
        if !schema.exists() {
            let body = serde_json::json!({ "version": 1 });
            tokio::fs::write(&schema, serde_json::to_vec_pretty(&body)?).await?;
        }
        Ok(())
    }
}

pub fn safe_join(base: &Path, child: &str) -> AppResult<PathBuf> {
    if child.is_empty()
        || child == "."
        || child.contains("..")
        || child.contains('/')
        || child.contains('\\')
        || child.contains('\0')
        || child.contains(':')
    {
        return Err(AppError::Invalid(format!("unsafe path component: {child}")));
    }
    let mut components = Path::new(child).components();
    match (components.next(), components.next()) {
        (Some(std::path::Component::Normal(_)), None) => Ok(base.join(child)),
        _ => Err(AppError::Invalid(format!("unsafe path component: {child}"))),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn a_new_account_starts_empty_and_earlier_writing_is_untouched() {
        let base = std::env::temp_dir().join(uuid::Uuid::now_v7().to_string());
        let earlier = DataRoot(base.clone());
        earlier.ensure_all().await.unwrap();
        std::fs::write(earlier.voice_profile_md(), "earlier voice").unwrap();

        let first = DataRoot::for_account(base.clone(), "1").unwrap();
        let second = DataRoot::for_account(base.clone(), "2").unwrap();
        first.ensure_all().await.unwrap();
        assert!(!first.voice_profile_md().exists());
        assert!(crate::studio::read(&first).await.unwrap().state.is_none());
        std::fs::write(first.voice_profile_md(), "first voice").unwrap();
        second.ensure_all().await.unwrap();
        assert!(!second.voice_profile_md().exists());
        assert_eq!(
            std::fs::read_to_string(earlier.voice_profile_md()).unwrap(),
            "earlier voice"
        );
        for unsafe_id in ["", "..", "a/b"] {
            assert!(DataRoot::for_account(base.clone(), unsafe_id).is_err());
        }
        std::fs::remove_dir_all(base).unwrap();
    }
}
