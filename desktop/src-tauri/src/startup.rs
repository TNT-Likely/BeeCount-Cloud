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
                platform_registration_name().to_string()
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
        apply_platform_registration(enabled)?;
        if let Ok(mut config) = self.config.lock() {
            config.enabled = enabled;
        }
        Ok(self.status())
    }
}

fn platform_registration_name() -> &'static str {
    #[cfg(target_os = "macos")]
    {
        return "macos-launch-agent";
    }
    #[cfg(target_os = "windows")]
    {
        return "windows-user-run";
    }
    #[cfg(target_os = "linux")]
    {
        return "xdg-autostart";
    }
    #[allow(unreachable_code)]
    "config-only"
}

fn apply_platform_registration(enabled: bool) -> anyhow::Result<()> {
    if std::env::var("BECOUNT_DESKTOP_DISABLE_PLATFORM_STARTUP").as_deref() == Ok("1") {
        return Ok(());
    }
    #[cfg(target_os = "macos")]
    {
        let home = std::env::var_os("HOME").context("HOME is unavailable")?;
        let path =
            PathBuf::from(home).join("Library/LaunchAgents/com.tntlikely.beecount.desktop.plist");
        if enabled {
            let executable = std::env::current_exe()?.display().to_string();
            let content = format!(
                "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<!DOCTYPE plist PUBLIC \"-//Apple//DTD PLIST 1.0//EN\" \"http://www.apple.com/DTDs/PropertyList-1.0.dtd\">\n<plist version=\"1.0\"><dict><key>Label</key><string>com.tntlikely.beecount.desktop</string><key>ProgramArguments</key><array><string>{executable}</string></array><key>RunAtLoad</key><true/></dict></plist>\n"
            );
            if let Some(parent) = path.parent() {
                std::fs::create_dir_all(parent)?;
            }
            std::fs::write(path, content)?;
        } else {
            let _ = std::fs::remove_file(path);
        }
        return Ok(());
    }
    #[cfg(target_os = "windows")]
    {
        let executable = std::env::current_exe()?.to_string_lossy().into_owned();
        let status = if enabled {
            std::process::Command::new("reg")
                .args([
                    "ADD",
                    r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run",
                    "/v",
                    "BeeCountDesktop",
                    "/t",
                    "REG_SZ",
                    "/d",
                    &executable,
                    "/f",
                ])
                .status()?
        } else {
            std::process::Command::new("reg")
                .args([
                    "DELETE",
                    r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run",
                    "/v",
                    "BeeCountDesktop",
                    "/f",
                ])
                .status()?
        };
        if !status.success() && enabled {
            anyhow::bail!("failed to register Windows startup entry")
        }
        return Ok(());
    }
    #[cfg(target_os = "linux")]
    {
        let home = std::env::var_os("HOME").context("HOME is unavailable")?;
        let path = PathBuf::from(home).join(".config/autostart/beecount-desktop.desktop");
        if enabled {
            let executable = std::env::current_exe()?.display();
            if let Some(parent) = path.parent() {
                std::fs::create_dir_all(parent)?;
            }
            std::fs::write(path, format!("[Desktop Entry]\nType=Application\nName=BeeCount Desktop\nExec={executable}\nX-GNOME-Autostart-enabled=true\n"))?;
        } else {
            let _ = std::fs::remove_file(path);
        }
        return Ok(());
    }
    #[allow(unreachable_code)]
    {
        let _ = enabled;
        Ok(())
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
        std::env::set_var("BECOUNT_DESKTOP_DISABLE_PLATFORM_STARTUP", "1");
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
