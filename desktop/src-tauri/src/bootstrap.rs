use std::env;
use std::fs;
use std::path::PathBuf;

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
struct BootstrapFile {
    #[serde(default)]
    email: String,
    #[serde(default)]
    password: String,
    #[serde(default)]
    status: Option<String>,
    #[serde(default)]
    completed: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct BootstrapCredentials {
    pub email: String,
    pub password: String,
}

fn bootstrap_path() -> Option<PathBuf> {
    if env::var("BECOUNT_DESKTOP_MODE")
        .map(|value| value.eq_ignore_ascii_case("remote"))
        .unwrap_or(false)
    {
        return None;
    }
    if let Some(target) = env::var_os("BECOUNT_DESKTOP_TARGET") {
        let target = target.to_string_lossy();
        if let Ok(url) = url::Url::parse(&target) {
            let is_local = url
                .host_str()
                .map(|host| matches!(host, "127.0.0.1" | "localhost" | "::1"))
                .unwrap_or(false);
            if !is_local {
                return None;
            }
        }
    }
    env::var_os("BECOUNT_DESKTOP_DATA_DIR").map(PathBuf::from)
}

fn read_bootstrap() -> anyhow::Result<(PathBuf, BootstrapFile)> {
    let directory =
        bootstrap_path().ok_or_else(|| anyhow::anyhow!("local bootstrap is unavailable"))?;
    let path = directory.join(".desktop-bootstrap.json");
    let value = fs::read_to_string(&path)?;
    let file = serde_json::from_str(&value)?;
    Ok((path, file))
}

#[tauri::command]
pub fn desktop_bootstrap_credentials() -> Result<Option<BootstrapCredentials>, String> {
    match read_bootstrap() {
        Ok((_, file))
            if !file.completed
                && file.status.as_deref() != Some("complete")
                && !file.email.is_empty()
                && !file.password.is_empty() =>
        {
            Ok(Some(BootstrapCredentials {
                email: file.email,
                password: file.password,
            }))
        }
        Ok(_) => Ok(None),
        Err(error)
            if error
                .downcast_ref::<std::io::Error>()
                .map(|value| value.kind() == std::io::ErrorKind::NotFound)
                .unwrap_or(false) =>
        {
            Ok(None)
        }
        Err(error) => Err(error.to_string()),
    }
}

#[tauri::command]
pub fn desktop_mark_setup_complete() -> Result<(), String> {
    let (path, mut file) = read_bootstrap().map_err(|error| error.to_string())?;
    file.completed = true;
    file.status = Some("complete".to_string());
    file.password.clear();
    let bytes = serde_json::to_vec_pretty(&file).map_err(|error| error.to_string())?;
    let temp = path.with_extension("tmp");
    fs::write(&temp, bytes).map_err(|error| error.to_string())?;
    fs::rename(&temp, &path).map_err(|error| error.to_string())
}
