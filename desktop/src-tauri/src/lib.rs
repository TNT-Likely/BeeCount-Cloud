#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod bootstrap;
mod gateway;
mod lan;
mod launch;
mod sidecar;
mod startup;
mod tray;

use std::env;
use std::path::PathBuf;

use anyhow::Context;
use gateway::{GatewayConfig, GatewayHandle, InstanceMode, InstanceRecord};
use serde::Serialize;
use sidecar::SidecarSupervisor;
use tauri::{AppHandle, Manager, State, WindowEvent};

#[derive(Clone)]
struct DesktopState {
    gateway: GatewayHandle,
    sidecar: SidecarSupervisor,
}

#[derive(Debug, Serialize)]
struct DesktopStatus {
    gateway_url: String,
    target_url: String,
    sidecar_running: bool,
}

#[tauri::command]
fn desktop_status(state: State<'_, DesktopState>) -> DesktopStatus {
    DesktopStatus {
        gateway_url: state.gateway.base_url(),
        target_url: state.gateway.target_url(),
        sidecar_running: state.sidecar.is_running(),
    }
}

#[tauri::command]
async fn set_desktop_instance(
    state: State<'_, DesktopState>,
    instance: InstanceRecord,
) -> Result<(), String> {
    state
        .gateway
        .set_target(instance)
        .await
        .map_err(|error| error.to_string())
}

#[tauri::command]
async fn stop_gateway(app: AppHandle) -> Result<(), String> {
    let state = app.state::<DesktopState>();
    state
        .gateway
        .shutdown()
        .await
        .map_err(|error| error.to_string())?;
    state.sidecar.stop();
    Ok(())
}

fn web_resource_path() -> PathBuf {
    env::var_os("BECOUNT_DESKTOP_WEB_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(|| {
            PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../frontend/apps/web/dist")
        })
}

fn shell_resource_path() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../shell-ui")
}

fn target_url() -> String {
    env::var("BECOUNT_DESKTOP_TARGET").unwrap_or_else(|_| "http://127.0.0.1:8080".to_string())
}

fn packaged_resource_root() -> Option<PathBuf> {
    let executable = env::current_exe().ok()?;
    let parent = executable.parent()?.to_path_buf();
    let candidates = [
        parent.join("resources").join("bundle"),
        parent.join("../Resources").join("bundle"),
        parent.join("bundle"),
    ];
    candidates.into_iter().find(|path| path.is_dir())
}

fn packaged_sidecar_path() -> Option<PathBuf> {
    let root = packaged_resource_root()?;
    let candidates = [
        root.join("beecount-cloud-sidecar"),
        root.join("beecount-cloud-sidecar.exe"),
        root.join("sidecar").join("beecount-cloud-sidecar"),
        root.join("sidecar").join("beecount-cloud-sidecar.exe"),
    ];
    candidates.into_iter().find(|path| path.is_file())
}

fn local_data_path() -> PathBuf {
    if let Some(path) = env::var_os("BECOUNT_DESKTOP_DATA_DIR") {
        return PathBuf::from(path);
    }
    instance_store_path()
        .parent()
        .unwrap_or_else(|| std::path::Path::new("."))
        .join("local")
}

fn prepare_packaged_environment() {
    if env::var_os("BECOUNT_DESKTOP_SIDECAR").is_none() {
        if let Some(path) = packaged_sidecar_path() {
            env::set_var("BECOUNT_DESKTOP_SIDECAR", path);
        }
    }
    if env::var_os("BECOUNT_DESKTOP_SIDECAR").is_none()
        && env::var_os("BECOUNT_DESKTOP_SIDECAR_SCRIPT").is_none()
    {
        return;
    }
    env::set_var("BECOUNT_DESKTOP_MODE", "local");
    env::set_var("BECOUNT_DESKTOP_DATA_DIR", local_data_path());
    if env::var_os("BECOUNT_DESKTOP_WEB_DIR").is_none() {
        if let Some(root) = packaged_resource_root() {
            let web = root.join("web");
            if web.is_dir() {
                env::set_var("BECOUNT_DESKTOP_WEB_DIR", web);
            }
        }
    }
}

fn instance_store_path() -> PathBuf {
    if let Some(path) = env::var_os("BECOUNT_DESKTOP_INSTANCE_FILE") {
        return PathBuf::from(path);
    }
    if let Some(path) = env::var_os("BECOUNT_DESKTOP_DATA_DIR") {
        return PathBuf::from(path).join("desktop-instances.json");
    }
    #[cfg(target_os = "windows")]
    if let Some(path) = env::var_os("APPDATA") {
        return PathBuf::from(path)
            .join("BeeCount")
            .join("Desktop")
            .join("desktop-instances.json");
    }
    #[cfg(target_os = "macos")]
    if let Some(path) = env::var_os("HOME") {
        return PathBuf::from(path)
            .join("Library")
            .join("Application Support")
            .join("BeeCount")
            .join("Desktop")
            .join("desktop-instances.json");
    }
    if let Some(path) = env::var_os("HOME") {
        return PathBuf::from(path)
            .join(".local")
            .join("share")
            .join("BeeCount")
            .join("Desktop")
            .join("desktop-instances.json");
    }
    PathBuf::from("desktop-instances.json")
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    prepare_packaged_environment();
    let (sidecar, sidecar_target) =
        tauri::async_runtime::block_on(async { SidecarSupervisor::start_from_environment().await })
            .context("failed to start desktop sidecar")
            .expect("desktop sidecar must start");

    let initial_target = sidecar_target.unwrap_or_else(target_url);
    let local_mode = env::var("BECOUNT_DESKTOP_MODE")
        .map(|value| value.eq_ignore_ascii_case("local"))
        .unwrap_or(false)
        || env::var_os("BECOUNT_DESKTOP_SIDECAR").is_some()
        || env::var_os("BECOUNT_DESKTOP_SIDECAR_SCRIPT").is_some();
    let initial_mode = if local_mode {
        InstanceMode::Local
    } else {
        InstanceMode::Remote
    };
    let initial_id = if local_mode {
        "local"
    } else {
        "remote-default"
    };
    let initial_name = if local_mode {
        "本地 Cloud"
    } else {
        "远程 Cloud"
    };
    let gateway = tauri::async_runtime::block_on(async {
        GatewayHandle::start(GatewayConfig {
            static_dir: web_resource_path(),
            shell_dir: shell_resource_path(),
            target_url: initial_target.clone(),
            instance_store_path: instance_store_path(),
            data_dir: env::var_os("BECOUNT_DESKTOP_DATA_DIR").map(PathBuf::from),
            initial_instance: InstanceRecord {
                id: initial_id.to_string(),
                name: initial_name.to_string(),
                mode: initial_mode,
                url: initial_target,
            },
        })
        .await
    })
    .context("failed to start desktop gateway")
    .expect("desktop gateway must start");

    let gateway_url = gateway.base_url();
    let gateway_for_shutdown = gateway.clone();
    let sidecar_for_shutdown = sidecar.clone();
    let state = DesktopState { gateway, sidecar };
    let launch_state = launch::LaunchState::from_process_args();
    let startup_state = startup::StartupState::default();

    let app = tauri::Builder::default()
        .manage(state)
        .manage(launch_state)
        .manage(lan::LanShareState::default())
        .manage(startup_state)
        .invoke_handler(tauri::generate_handler![
            desktop_status,
            set_desktop_instance,
            stop_gateway,
            launch::desktop_launch_files,
            lan::lan_share_status,
            lan::start_lan_sharing,
            lan::stop_lan_sharing,
            startup::startup_status,
            startup::set_startup_enabled,
            bootstrap::desktop_bootstrap_credentials,
            bootstrap::desktop_mark_setup_complete
        ])
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let _ = window.hide();
            }
        })
        .setup(move |app| {
            if let Ok(config_dir) = app.path().app_config_dir() {
                app.state::<startup::StartupState>()
                    .configure_path(config_dir.join("startup.json"));
            }
            tray::install(app.handle()).context("failed to install desktop tray")?;
            let url = format!("{gateway_url}/desktop/shell")
                .parse()
                .context("invalid gateway URL")?;
            tauri::WebviewWindowBuilder::new(app, "main", tauri::WebviewUrl::External(url))
                .title("BeeCount Desktop")
                .inner_size(1100.0, 760.0)
                .min_inner_size(860.0, 620.0)
                .build()
                .context("failed to create desktop window")?;
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("failed to build BeeCount Desktop application");

    app.run(|app, event| {
        if let tauri::RunEvent::Opened { urls } = event {
            app.state::<launch::LaunchState>().add_urls(urls);
        }
    });

    let _ = tauri::async_runtime::block_on(async {
        let _ = gateway_for_shutdown.shutdown().await;
        sidecar_for_shutdown.stop();
    });
}
