use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use anyhow::Context;
use serde::{Deserialize, Serialize};
use tauri::State;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StartupStatus {
    pub enabled: bool,
    pub registration: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
struct StartupConfig {
    enabled: bool,
}

#[derive(Clone, Default)]
pub struct StartupState {
    config: Arc<Mutex<StartupConfig>>,
    path: Arc<Mutex<Option<PathBuf>>>,
}

impl StartupState {
    pub fn configure_path(&self, path: PathBuf) {
        let loaded = std::fs::read_to_string(&path)
            .ok()
            .and_then(|value| serde_json::from_str::<StartupConfig>(&value).ok())
            .unwrap_or(StartupConfig { enabled: false });
        if let Ok(mut config) = self.config.lock() {
            *config = loaded;
        }
        if let Ok(mut target) = self.path.lock() {
            *target = Some(path);
        }
    }

    fn status(&self) -> StartupStatus {
        let enabled = self
            .config
            .lock()
            .map(|value| value.enabled)
            .unwrap_or(false);
        StartupStatus {
            enabled,
            registration: if enabled {
                "configured".to_string()
            } else {
                "disabled".to_string()
            },
        }
    }

    fn set_enabled(&self, enabled: bool) -> anyhow::Result<StartupStatus> {
        let path = self
            .path
            .lock()
            .map_err(|_| anyhow::anyhow!("startup state is unavailable"))?
            .clone()
            .context("startup config path is not configured")?;
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent)
                .with_context(|| format!("failed to create {}", parent.display()))?;
        }
        let bytes = serde_json::to_vec_pretty(&StartupConfig { enabled })?;
        let temp = path.with_extension("tmp");
        std::fs::write(&temp, bytes)?;
        std::fs::rename(&temp, &path)?;
        if let Ok(mut config) = self.config.lock() {
            config.enabled = enabled;
        }
        Ok(self.status())
    }
}

#[tauri::command]
pub fn startup_status(state: State<'_, StartupState>) -> StartupStatus {
    state.status()
}

#[tauri::command]
pub fn set_startup_enabled(
    state: State<'_, StartupState>,
    enabled: bool,
) -> Result<StartupStatus, String> {
    state
        .set_enabled(enabled)
        .map_err(|error| error.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn startup_state_persists_configuration() {
        let directory = std::env::temp_dir().join(format!(
            "beecount-desktop-startup-test-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&directory);
        let path = directory.join("startup.json");
        let state = StartupState::default();
        state.configure_path(path.clone());
        assert!(!state.status().enabled);
        state.set_enabled(true).unwrap();
        assert!(state.status().enabled);

        let restored = StartupState::default();
        restored.configure_path(path);
        assert!(restored.status().enabled);
        let _ = std::fs::remove_dir_all(directory);
    }
}
