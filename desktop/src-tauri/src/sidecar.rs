use std::env;
use std::fs::{self, File, OpenOptions};
use std::net::TcpListener as StdTcpListener;
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use anyhow::{anyhow, Context};
use reqwest::Client;

/// R1 sidecar supervisor.
///
/// The packaged build will eventually provide `BECOUNT_DESKTOP_SIDECAR` as an
/// executable produced by PyInstaller. Source-checkout development can instead
/// set `BECOUNT_DESKTOP_SIDECAR_SCRIPT` and `BECOUNT_DESKTOP_PYTHON`.
#[derive(Clone, Default)]
pub struct SidecarSupervisor {
    child: Arc<Mutex<Option<Child>>>,
    lock: Arc<Mutex<Option<(PathBuf, File)>>>,
}

impl SidecarSupervisor {
    pub async fn start_from_environment() -> anyhow::Result<(Self, Option<String>)> {
        let executable = env::var_os("BECOUNT_DESKTOP_SIDECAR");
        let script = env::var_os("BECOUNT_DESKTOP_SIDECAR_SCRIPT");

        if executable.is_none() && script.is_none() {
            return Ok((Self::default(), None));
        }

        if executable.is_some() && script.is_some() {
            return Err(anyhow!(
                "set only one of BECOUNT_DESKTOP_SIDECAR and BECOUNT_DESKTOP_SIDECAR_SCRIPT"
            ));
        }

        let host =
            env::var("BECOUNT_DESKTOP_SIDECAR_HOST").unwrap_or_else(|_| "127.0.0.1".to_string());
        if host != "127.0.0.1" {
            return Err(anyhow!("R1 sidecar host must remain 127.0.0.1"));
        }

        let port = env::var("BECOUNT_DESKTOP_SIDECAR_PORT")
            .ok()
            .and_then(|value| value.parse::<u16>().ok())
            .filter(|value| *value > 0)
            .unwrap_or_else(free_port);
        let data_dir = env::var_os("BECOUNT_DESKTOP_DATA_DIR")
            .map(PathBuf::from)
            .ok_or_else(|| {
                anyhow!("BECOUNT_DESKTOP_DATA_DIR is required when starting a sidecar")
            })?;
        let lock = acquire_instance_lock(&data_dir)?;
        let script_mode = script.is_some();
        let project_root = env::var_os("BECOUNT_DESKTOP_PROJECT_ROOT")
            .map(PathBuf::from)
            .or_else(|| {
                script_mode.then(|| PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../.."))
            });
        let web_static_dir = env::var_os("BECOUNT_DESKTOP_WEB_DIR")
            .map(PathBuf::from)
            .or_else(|| {
                project_root
                    .as_ref()
                    .map(|root| root.join("frontend/apps/web/dist"))
            })
            .or_else(|| {
                executable.as_ref().and_then(|path| {
                    PathBuf::from(path)
                        .parent()
                        .map(|parent| parent.join("web"))
                })
            })
            .ok_or_else(|| anyhow!("BECOUNT_DESKTOP_WEB_DIR is required for a packaged sidecar"))?;

        let mut command = if let Some(path) = executable {
            Command::new(path)
        } else {
            let python = env::var_os("BECOUNT_DESKTOP_PYTHON").unwrap_or_else(|| "python3".into());
            let mut command = Command::new(python);
            command.arg(script.expect("script was checked above"));
            command
        };

        command
            .args([
                "--host",
                &host,
                "--port",
                &port.to_string(),
                "--data-dir",
                data_dir.to_string_lossy().as_ref(),
                "--web-static-dir",
                web_static_dir.to_string_lossy().as_ref(),
            ])
            .stdin(Stdio::null())
            .stdout(Stdio::inherit())
            .stderr(Stdio::inherit());
        if let Some(project_root) = project_root {
            command
                .arg("--project-root")
                .arg(&project_root)
                .current_dir(project_root);
        }

        let child = command
            .spawn()
            .context("failed to spawn BeeCount Cloud sidecar")?;
        let supervisor = Self {
            child: Arc::new(Mutex::new(Some(child))),
            lock: Arc::new(Mutex::new(Some(lock))),
        };
        let target = format!("http://{host}:{port}");
        if let Err(error) = wait_for_health(&target).await {
            supervisor.stop();
            return Err(error.context("BeeCount Cloud sidecar health check failed"));
        }
        Ok((supervisor, Some(target)))
    }

    pub fn stop(&self) {
        let Ok(mut guard) = self.child.lock() else {
            return;
        };
        let Some(mut child) = guard.take() else {
            if let Ok(mut lock) = self.lock.lock() {
                release_instance_lock(lock.take());
            }
            return;
        };
        let _ = child.kill();
        let _ = child.wait();
        if let Ok(mut lock) = self.lock.lock() {
            release_instance_lock(lock.take());
        }
    }

    pub fn is_running(&self) -> bool {
        let Ok(mut guard) = self.child.lock() else {
            return false;
        };
        let Some(child) = guard.as_mut() else {
            return false;
        };
        match child.try_wait() {
            Ok(None) => true,
            Ok(Some(_)) | Err(_) => false,
        }
    }
}

fn acquire_instance_lock(data_dir: &PathBuf) -> anyhow::Result<(PathBuf, File)> {
    fs::create_dir_all(data_dir)
        .with_context(|| format!("failed to create data directory {}", data_dir.display()))?;
    let path = data_dir.join(".desktop-instance.lock");
    match OpenOptions::new().write(true).create_new(true).open(&path) {
        Ok(mut file) => {
            use std::io::Write;
            writeln!(file, "{}", std::process::id())?;
            Ok((path, file))
        }
        Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {
            #[cfg(unix)]
            if let Ok(raw_pid) = fs::read_to_string(&path) {
                let pid = raw_pid.trim();
                let running = !pid.is_empty()
                    && Command::new("kill")
                        .args(["-0", pid])
                        .status()
                        .map(|status| status.success())
                        .unwrap_or(false);
                if !running {
                    let _ = fs::remove_file(&path);
                    return acquire_instance_lock(data_dir);
                }
            }
            Err(anyhow!(
                "another BeeCount Desktop local Cloud is already using {}",
                data_dir.display()
            ))
        }
        Err(error) => Err(error).with_context(|| format!("failed to lock {}", data_dir.display())),
    }
}

fn release_instance_lock(lock: Option<(PathBuf, File)>) {
    if let Some((path, _file)) = lock {
        let _ = fs::remove_file(path);
    }
}

impl Drop for SidecarSupervisor {
    fn drop(&mut self) {
        self.stop();
    }
}

fn free_port() -> u16 {
    StdTcpListener::bind(("127.0.0.1", 0))
        .and_then(|listener| listener.local_addr())
        .map(|address| address.port())
        .expect("failed to allocate a local sidecar port")
}

async fn wait_for_health(base_url: &str) -> anyhow::Result<()> {
    let client = Client::builder()
        .timeout(Duration::from_secs(2))
        .build()
        .context("failed to build sidecar health client")?;
    let deadline = tokio::time::Instant::now() + Duration::from_secs(30);
    let health_url = format!("{base_url}/healthz");

    loop {
        if tokio::time::Instant::now() >= deadline {
            return Err(anyhow!("timed out waiting for {health_url}"));
        }
        if let Ok(response) = client.get(&health_url).send().await {
            if response.status().is_success() {
                return Ok(());
            }
        }
        tokio::time::sleep(Duration::from_millis(150)).await;
    }
}
