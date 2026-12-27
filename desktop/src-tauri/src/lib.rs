#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod gateway;
mod sidecar;

use std::env;
use std::path::PathBuf;

use anyhow::Context;
use gateway::{GatewayConfig, GatewayHandle};
use serde::Serialize;
use sidecar::SidecarSupervisor;
use tauri::{AppHandle, Manager, State};

#[derive(Clone)]
struct DesktopState {
    gateway: GatewayHandle,
    sidecar: SidecarSupervisor,
}

#[derive(Debug, Serialize)]
struct DesktopStatus {
    gateway_url: String,
    target_url: String,
}

#[tauri::command]
fn desktop_status(state: State<'_, DesktopState>) -> DesktopStatus {
    DesktopStatus {
        gateway_url: state.gateway.base_url(),
        target_url: state.gateway.target_url(),
    }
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

fn resource_path() -> PathBuf {
    env::var_os("BECOUNT_DESKTOP_WEB_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../shell-ui"))
}

fn target_url() -> String {
    env::var("BECOUNT_DESKTOP_TARGET").unwrap_or_else(|_| "http://127.0.0.1:8080".to_string())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let (sidecar, sidecar_target) =
        tauri::async_runtime::block_on(async { SidecarSupervisor::start_from_environment().await })
            .context("failed to start desktop sidecar")
            .expect("desktop sidecar must start");

    let gateway = tauri::async_runtime::block_on(async {
        GatewayHandle::start(GatewayConfig {
            static_dir: resource_path(),
            target_url: sidecar_target.unwrap_or_else(target_url),
        })
        .await
    })
    .context("failed to start desktop gateway")
    .expect("desktop gateway must start");

    let gateway_url = gateway.base_url();
    let gateway_for_shutdown = gateway.clone();
    let sidecar_for_shutdown = sidecar.clone();
    let state = DesktopState { gateway, sidecar };

    tauri::Builder::default()
        .manage(state)
        .invoke_handler(tauri::generate_handler![desktop_status, stop_gateway])
        .setup(move |app| {
            let url = gateway_url.parse().context("invalid gateway URL")?;
            tauri::WebviewWindowBuilder::new(app, "main", tauri::WebviewUrl::External(url))
                .title("BeeCount Desktop")
                .inner_size(1100.0, 760.0)
                .min_inner_size(860.0, 620.0)
                .build()
                .context("failed to create desktop window")?;
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running BeeCount Desktop");

    let _ = tauri::async_runtime::block_on(async {
        let _ = gateway_for_shutdown.shutdown().await;
        sidecar_for_shutdown.stop();
    });
}
