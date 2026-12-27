mod proxy;
mod target;
mod websocket_proxy;

use std::{net::SocketAddr, path::PathBuf, sync::Arc};

use anyhow::Context;
use axum::{
    body::Body,
    extract::State,
    http::StatusCode,
    response::{IntoResponse, Response},
    routing::{any, get},
    Router,
};
use serde::Serialize;
use tokio::{net::TcpListener, sync::oneshot, task::JoinHandle};
use tower_http::services::{ServeDir, ServeFile};

use self::target::GatewayTarget;

#[derive(Clone, Debug)]
pub struct GatewayConfig {
    pub static_dir: PathBuf,
    pub target_url: String,
}

#[derive(Clone)]
pub(crate) struct GatewayState {
    pub target: GatewayTarget,
    pub client: reqwest::Client,
}

#[derive(Debug, Serialize)]
struct HealthResponse {
    status: &'static str,
}

#[derive(Debug, Serialize)]
struct RuntimeResponse {
    mode: &'static str,
    target_url: String,
    gateway_url: String,
}

#[derive(Clone)]
pub struct GatewayHandle {
    address: SocketAddr,
    target: GatewayTarget,
    shutdown: Arc<tokio::sync::Mutex<Option<oneshot::Sender<()>>>>,
    task: Arc<tokio::sync::Mutex<Option<JoinHandle<()>>>>,
}

impl GatewayHandle {
    pub async fn start(config: GatewayConfig) -> anyhow::Result<Self> {
        let target = GatewayTarget::parse(&config.target_url)?;
        let client = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .context("failed to build gateway HTTP client")?;

        let static_dir = config
            .static_dir
            .canonicalize()
            .unwrap_or(config.static_dir);
        let index_file = static_dir.join("index.html");
        let state = GatewayState {
            target: target.clone(),
            client,
        };

        let app = Router::new()
            .route("/desktop/health", get(health))
            .route("/desktop/runtime", get(runtime))
            .route("/ws", get(websocket_proxy::proxy_websocket))
            .route("/api/*path", any(proxy::proxy_http))
            .fallback_service(ServeDir::new(static_dir).fallback(ServeFile::new(index_file)))
            .with_state(state);

        let listener = TcpListener::bind(("127.0.0.1", 0))
            .await
            .context("failed to bind desktop gateway")?;
        let address = listener
            .local_addr()
            .context("failed to read gateway address")?;
        let (shutdown_tx, shutdown_rx) = oneshot::channel();
        let task = tokio::spawn(async move {
            let result = axum::serve(listener, app)
                .with_graceful_shutdown(async {
                    let _ = shutdown_rx.await;
                })
                .await;
            if let Err(error) = result {
                eprintln!("desktop gateway stopped with error: {error}");
            }
        });

        Ok(Self {
            address,
            target,
            shutdown: Arc::new(tokio::sync::Mutex::new(Some(shutdown_tx))),
            task: Arc::new(tokio::sync::Mutex::new(Some(task))),
        })
    }

    pub fn base_url(&self) -> String {
        format!("http://{}", self.address)
    }

    pub fn target_url(&self) -> String {
        self.target.base_url().to_string()
    }

    pub async fn shutdown(&self) -> anyhow::Result<()> {
        if let Some(sender) = self.shutdown.lock().await.take() {
            let _ = sender.send(());
        }
        if let Some(task) = self.task.lock().await.take() {
            task.await.context("desktop gateway task failed")?;
        }
        Ok(())
    }
}

async fn health() -> impl IntoResponse {
    axum::Json(HealthResponse { status: "ok" })
}

async fn runtime(
    State(state): State<GatewayState>,
    request: axum::http::Request<Body>,
) -> Response {
    let host = request
        .headers()
        .get(axum::http::header::HOST)
        .and_then(|value| value.to_str().ok())
        .unwrap_or("127.0.0.1");
    let gateway_url = format!("http://{host}");
    axum::Json(RuntimeResponse {
        mode: "r1",
        target_url: state.target.base_url().to_string(),
        gateway_url,
    })
    .into_response()
}

pub(crate) fn bad_gateway(error: impl std::fmt::Display) -> Response {
    (
        StatusCode::BAD_GATEWAY,
        axum::Json(serde_json::json!({
            "error": "desktop_gateway_error",
            "message": error.to_string(),
        })),
    )
        .into_response()
}
