use serde::{Deserialize, Serialize};

use crate::atomic::write_atomic;
use crate::error::{AppError, AppResult};
use crate::paths::DataRoot;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Settings {
    pub temperature: f64,
    #[serde(default)]
    pub onboarding_complete: bool,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            temperature: 0.7,
            onboarding_complete: false,
        }
    }
}

pub async fn read(root: &DataRoot) -> AppResult<Settings> {
    let path = root.settings();
    if !path.exists() {
        return Ok(Settings::default());
    }
    let bytes = tokio::fs::read(&path).await?;
    let mut settings: Settings = serde_json::from_slice(&bytes).unwrap_or_default();
    if !settings.temperature.is_finite() || !(0.0..=1.0).contains(&settings.temperature) {
        settings.temperature = Settings::default().temperature;
    }
    Ok(settings)
}

pub async fn write(root: &DataRoot, s: Settings) -> AppResult<Settings> {
    if !s.temperature.is_finite() || !(0.0..=1.0).contains(&s.temperature) {
        return Err(AppError::Invalid(
            "temperature must be between 0.0 and 1.0".into(),
        ));
    }
    let path = root.settings();
    write_atomic(&path, &serde_json::to_vec_pretty(&s)?).await?;
    Ok(s)
}
