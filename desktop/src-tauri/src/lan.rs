use std::net::IpAddr;
use std::str::FromStr;
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use anyhow::{anyhow, Context};
use rand::RngCore;
use serde::{Deserialize, Serialize};
use tauri::State;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LanShareStatus {
    pub enabled: bool,
    pub bind_host: String,
    pub port: Option<u16>,
    pub pairing_token: Option<String>,
    pub expires_at: Option<u64>,
    pub effective_url: Option<String>,
}

#[derive(Clone)]
pub struct LanShareState {
    inner: Arc<Mutex<LanShareStatus>>,
}

impl Default for LanShareState {
    fn default() -> Self {
        Self {
            inner: Arc::new(Mutex::new(LanShareStatus {
                enabled: false,
                bind_host: "127.0.0.1".to_string(),
                port: None,
                pairing_token: None,
                expires_at: None,
                effective_url: None,
            })),
        }
    }
}

impl LanShareState {
    fn snapshot(&self) -> LanShareStatus {
        self.inner
            .lock()
            .map(|value| value.clone())
            .unwrap_or_else(|_| LanShareStatus {
                enabled: false,
                bind_host: "127.0.0.1".to_string(),
                port: None,
                pairing_token: None,
                expires_at: None,
                effective_url: None,
            })
    }

    fn start(
        &self,
        bind_host: String,
        port: u16,
        ttl_seconds: u64,
    ) -> anyhow::Result<LanShareStatus> {
        if port == 0 {
            return Err(anyhow!("LAN sharing port must be greater than zero"));
        }
        let ip =
            IpAddr::from_str(bind_host.trim()).context("LAN sharing host must be an IP address")?;
        if ip.is_loopback() || ip.is_unspecified() {
            return Err(anyhow!(
                "LAN sharing requires an explicit non-loopback interface address"
            ));
        }
        let ttl = Duration::from_secs(ttl_seconds.clamp(60, 24 * 60 * 60));
        let expires_at = SystemTime::now()
            .checked_add(ttl)
            .and_then(|value| value.duration_since(UNIX_EPOCH).ok())
            .map(|value| value.as_secs());
        let status = LanShareStatus {
            enabled: true,
            bind_host: ip.to_string(),
            port: Some(port),
            pairing_token: Some(pairing_token()),
            expires_at,
            effective_url: Some(format!("http://{ip}:{port}")),
        };
        let mut current = self
            .inner
            .lock()
            .map_err(|_| anyhow!("LAN sharing state is unavailable"))?;
        *current = status.clone();

        // The sidecar still binds localhost in R1/R2. R4's Gateway/sidecar
        // binding work consumes this state and performs the actual rebind.
        Ok(status)
    }

    fn stop(&self) -> LanShareStatus {
        let mut current = self.inner.lock().expect("LAN sharing state poisoned");
        current.enabled = false;
        current.pairing_token = None;
        current.expires_at = None;
        current.effective_url = None;
        current.port = None;
        current.bind_host = "127.0.0.1".to_string();
        current.clone()
    }
}

fn pairing_token() -> String {
    let mut bytes = [0_u8; 24];
    rand::thread_rng().fill_bytes(&mut bytes);
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

#[tauri::command]
pub fn lan_share_status(state: State<'_, LanShareState>) -> LanShareStatus {
    state.snapshot()
}

#[tauri::command]
pub fn start_lan_sharing(
    state: State<'_, LanShareState>,
    bind_host: String,
    port: u16,
    ttl_seconds: Option<u64>,
) -> Result<LanShareStatus, String> {
    state
        .start(bind_host, port, ttl_seconds.unwrap_or(900))
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub fn stop_lan_sharing(state: State<'_, LanShareState>) -> LanShareStatus {
    state.stop()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sharing_is_disabled_by_default() {
        let state = LanShareState::default();
        let status = state.snapshot();
        assert!(!status.enabled);
        assert_eq!(status.bind_host, "127.0.0.1");
        assert!(status.pairing_token.is_none());
    }

    #[test]
    fn sharing_rejects_loopback_addresses() {
        let state = LanShareState::default();
        let error = state.start("127.0.0.1".into(), 4100, 900).unwrap_err();
        assert!(error.to_string().contains("non-loopback"));
    }

    #[test]
    fn sharing_generates_expiring_pairing_token() {
        let state = LanShareState::default();
        let status = state.start("192.0.2.10".into(), 4100, 900).unwrap();
        assert!(status.enabled);
        assert_eq!(status.pairing_token.as_deref().map(str::len), Some(48));
        assert!(status.expires_at.is_some());
        assert_eq!(
            status.effective_url.as_deref(),
            Some("http://192.0.2.10:4100")
        );
    }
}
