mod proxy;
mod target;
mod websocket_proxy;

use std::{
    fs,
    net::SocketAddr,
    path::{Path, PathBuf},
    sync::Arc,
};

use anyhow::{anyhow, Context};
use axum::{
    body::Body,
    extract::{Path as AxumPath, Query, State},
    http::StatusCode,
    response::{IntoResponse, Response},
    routing::{any, delete, get, post},
    Json, Router,
};
use serde::{Deserialize, Serialize};
use tokio::{
    net::TcpListener,
    sync::{oneshot, RwLock},
    task::JoinHandle,
};
use tower_http::services::{ServeDir, ServeFile};

use self::target::GatewayTarget;

#[derive(Clone, Debug)]
pub struct GatewayConfig {
    pub static_dir: PathBuf,
    pub shell_dir: PathBuf,
    pub target_url: String,
    pub instance_store_path: PathBuf,
    pub data_dir: Option<PathBuf>,
    pub initial_instance: InstanceRecord,
}

#[derive(Clone)]
pub(crate) struct GatewayState {
    pub control: GatewayControl,
    pub client: reqwest::Client,
    pub instance_store_path: Arc<PathBuf>,
    pub data_dir: Option<Arc<PathBuf>>,
}

#[derive(Clone)]
pub(crate) struct GatewayControl {
    snapshot: Arc<RwLock<GatewaySnapshot>>,
    instances: Arc<RwLock<InstanceStore>>,
}

#[derive(Clone, Debug)]
struct GatewaySnapshot {
    target: GatewayTarget,
    instance: InstanceRecord,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum InstanceMode {
    Local,
    Remote,
}

impl InstanceMode {
    fn as_str(&self) -> &'static str {
        match self {
            Self::Local => "local",
            Self::Remote => "remote",
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct InstanceRecord {
    pub id: String,
    pub name: String,
    pub mode: InstanceMode,
    pub url: String,
}

#[derive(Debug, Serialize)]
struct HealthResponse {
    status: &'static str,
}

#[derive(Debug, Serialize)]
struct RuntimeResponse {
    mode: String,
    target_url: String,
    gateway_url: String,
    instance_id: String,
    instance_name: String,
    desktop_version: &'static str,
    bootstrap: Option<serde_json::Value>,
}

#[derive(Debug, Serialize)]
struct InstancesResponse {
    items: Vec<InstanceRecord>,
    active_instance_id: String,
}

#[derive(Debug, Deserialize)]
struct InstancePayload {
    #[serde(alias = "instance_id")]
    id: Option<String>,
    #[serde(default = "default_instance_name")]
    name: String,
    mode: Option<InstanceMode>,
    #[serde(alias = "target_url")]
    url: String,
}

#[derive(Debug, Serialize)]
struct CompatibilityResponse {
    compatible: bool,
    target_url: String,
    cloud_name: Option<String>,
    cloud_version: Option<String>,
    api_contract: Option<String>,
    desktop_min_version: Option<String>,
    desktop_recommended_version: Option<String>,
    capabilities: Vec<String>,
    reason: Option<String>,
}

#[derive(Debug, Serialize)]
struct BootstrapResponse {
    needs_setup: bool,
    active_instance_id: String,
    mode: String,
    target_url: String,
}

#[derive(Debug, Deserialize)]
struct BootstrapCompletePayload {
    #[serde(default)]
    owner_email: Option<String>,
}

#[derive(Debug, Deserialize)]
struct TargetPayload {
    mode: InstanceMode,
    target_url: Option<String>,
    name: Option<String>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
struct InstanceStore {
    instances: Vec<InstanceRecord>,
    active_instance_id: Option<String>,
}

impl InstanceStore {
    fn load(path: &Path) -> anyhow::Result<Self> {
        if !path.exists() {
            return Ok(Self::default());
        }
        let raw = fs::read_to_string(path)
            .with_context(|| format!("failed to read instance store {}", path.display()))?;
        serde_json::from_str(&raw)
            .with_context(|| format!("failed to parse instance store {}", path.display()))
    }

    fn save(&self, path: &Path) -> anyhow::Result<()> {
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).with_context(|| {
                format!(
                    "failed to create instance store directory {}",
                    parent.display()
                )
            })?;
        }
        let raw = serde_json::to_vec_pretty(self).context("failed to serialize instance store")?;
        let temp = path.with_extension("json.tmp");
        fs::write(&temp, raw)
            .with_context(|| format!("failed to write instance store {}", temp.display()))?;
        fs::rename(&temp, path)
            .with_context(|| format!("failed to replace instance store {}", path.display()))?;
        Ok(())
    }

    fn active(&self) -> Option<InstanceRecord> {
        let id = self.active_instance_id.as_deref()?;
        self.instances.iter().find(|item| item.id == id).cloned()
    }

    fn upsert(&mut self, record: InstanceRecord) {
        if let Some(existing) = self.instances.iter_mut().find(|item| item.id == record.id) {
            *existing = record;
        } else {
            self.instances.push(record);
        }
    }
}

impl GatewayControl {
    async fn snapshot(&self) -> GatewaySnapshot {
        self.snapshot.read().await.clone()
    }

    async fn instances(&self) -> InstanceStore {
        self.instances.read().await.clone()
    }

    async fn set_instance(&self, path: &Path, record: InstanceRecord) -> anyhow::Result<()> {
        let target = GatewayTarget::parse(&record.url)?;
        {
            let mut instances = self.instances.write().await;
            instances.upsert(record.clone());
            instances.active_instance_id = Some(record.id.clone());
            instances.save(path)?;
        }
        *self.snapshot.write().await = GatewaySnapshot {
            target,
            instance: record,
        };
        Ok(())
    }

    async fn delete_instance(&self, path: &Path, id: &str) -> anyhow::Result<()> {
        let mut instances = self.instances.write().await;
        if id == instances.active_instance_id.as_deref().unwrap_or_default() {
            return Err(anyhow!("active instance cannot be deleted"));
        }
        let before = instances.instances.len();
        instances.instances.retain(|item| item.id != id);
        if before == instances.instances.len() {
            return Err(anyhow!("instance not found"));
        }
        instances.save(path)?;
        Ok(())
    }
}

#[derive(Clone)]
pub struct GatewayHandle {
    address: SocketAddr,
    control: GatewayControl,
    instance_store_path: Arc<PathBuf>,
    shutdown: Arc<tokio::sync::Mutex<Option<oneshot::Sender<()>>>>,
    task: Arc<tokio::sync::Mutex<Option<JoinHandle<()>>>>,
}

impl GatewayHandle {
    pub async fn start(config: GatewayConfig) -> anyhow::Result<Self> {
        let mut store = InstanceStore::load(&config.instance_store_path)?;
        let mut initial = config.initial_instance;
        if matches!(initial.mode, InstanceMode::Local) {
            initial.url = config.target_url.clone();
            store.upsert(initial.clone());
            store.active_instance_id = Some(initial.id.clone());
        }
        let active = store.active().unwrap_or(initial);
        let target = GatewayTarget::parse(&active.url)?;
        store.upsert(active.clone());
        store.active_instance_id = Some(active.id.clone());
        store.save(&config.instance_store_path)?;

        let client = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .context("failed to build gateway HTTP client")?;

        let static_dir = config
            .static_dir
            .canonicalize()
            .unwrap_or(config.static_dir);
        let index_file = static_dir.join("index.html");
        let shell_dir = config.shell_dir.canonicalize().unwrap_or(config.shell_dir);
        let shell_index = shell_dir.join("index.html");
        let instance_store_path = Arc::new(config.instance_store_path);
        let control = GatewayControl {
            snapshot: Arc::new(RwLock::new(GatewaySnapshot {
                target,
                instance: active,
            })),
            instances: Arc::new(RwLock::new(store)),
        };
        let state = GatewayState {
            control: control.clone(),
            client,
            instance_store_path: instance_store_path.clone(),
            data_dir: config.data_dir.map(Arc::new),
        };

        let app = Router::new()
            .route("/desktop/health", get(health))
            .route("/desktop/runtime", get(runtime))
            .route(
                "/desktop/bootstrap",
                get(bootstrap_status).post(bootstrap_complete),
            )
            .route("/desktop/target", post(set_target))
            .route(
                "/desktop/instances",
                get(list_instances).post(save_instance),
            )
            .route("/desktop/instances/{id}", delete(delete_instance))
            .route("/desktop/instances/{id}/activate", post(activate_instance))
            .route("/desktop/remote-compatibility", get(remote_compatibility))
            .route("/ws", get(websocket_proxy::proxy_websocket))
            .route("/api/*path", any(proxy::proxy_http))
            .route_service("/desktop/shell", ServeFile::new(shell_index))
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
            control,
            instance_store_path,
            shutdown: Arc::new(tokio::sync::Mutex::new(Some(shutdown_tx))),
            task: Arc::new(tokio::sync::Mutex::new(Some(task))),
        })
    }

    pub fn base_url(&self) -> String {
        format!("http://{}", self.address)
    }

    pub fn target_url(&self) -> String {
        self.control
            .snapshot
            .try_read()
            .map(|snapshot| snapshot.target.base_url().to_string())
            .unwrap_or_default()
    }

    pub async fn set_target(&self, record: InstanceRecord) -> anyhow::Result<()> {
        self.control
            .set_instance(&self.instance_store_path, record)
            .await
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
    let snapshot = state.control.snapshot().await;
    axum::Json(RuntimeResponse {
        mode: snapshot.instance.mode.as_str().to_string(),
        target_url: snapshot.target.base_url().to_string(),
        gateway_url,
        instance_id: snapshot.instance.id,
        instance_name: snapshot.instance.name,
        desktop_version: env!("CARGO_PKG_VERSION"),
        bootstrap: bootstrap_payload(state.data_dir.as_ref().map(|value| value.as_path())),
    })
    .into_response()
}

async fn list_instances(State(state): State<GatewayState>) -> impl IntoResponse {
    let store = state.control.instances().await;
    Json(InstancesResponse {
        items: store.instances,
        active_instance_id: store.active_instance_id.unwrap_or_default(),
    })
}

async fn bootstrap_status(State(state): State<GatewayState>) -> impl IntoResponse {
    let snapshot = state.control.snapshot().await;
    Json(BootstrapResponse {
        needs_setup: bootstrap_payload(state.data_dir.as_ref().map(|value| value.as_path()))
            .is_some(),
        active_instance_id: snapshot.instance.id,
        mode: snapshot.instance.mode.as_str().to_string(),
        target_url: snapshot.target.base_url().to_string(),
    })
}

async fn bootstrap_complete(
    State(state): State<GatewayState>,
    Json(payload): Json<BootstrapCompletePayload>,
) -> impl IntoResponse {
    let _ = payload.owner_email;
    if let Some(data_dir) = state.data_dir.as_deref() {
        let path = data_dir.join(".desktop-bootstrap.json");
        if let Ok(raw) = fs::read_to_string(&path) {
            if let Ok(mut value) = serde_json::from_str::<serde_json::Value>(&raw) {
                if let Some(object) = value.as_object_mut() {
                    object.insert("status".to_string(), serde_json::json!("complete"));
                    object.insert("completed".to_string(), serde_json::json!(true));
                    object.remove("password");
                    if let Ok(bytes) = serde_json::to_vec_pretty(&value) {
                        let temporary = path.with_extension("tmp");
                        if fs::write(&temporary, bytes).is_ok() {
                            let _ = fs::rename(temporary, path);
                        }
                    }
                }
            }
        }
    }
    Json(serde_json::json!({"completed": true}))
}

async fn set_target(
    State(state): State<GatewayState>,
    Json(payload): Json<TargetPayload>,
) -> Response {
    let store = state.control.instances().await;
    let record = match payload.mode {
        InstanceMode::Local => store
            .instances
            .into_iter()
            .find(|item| matches!(item.mode, InstanceMode::Local))
            .ok_or_else(|| anyhow!("local instance is not configured")),
        InstanceMode::Remote => {
            let target = payload
                .target_url
                .as_deref()
                .ok_or_else(|| anyhow!("target_url is required for a remote instance"));
            target.map(|url| InstanceRecord {
                id: format!("remote-{}", uuid_like_id()),
                name: payload.name.unwrap_or_else(default_instance_name),
                mode: InstanceMode::Remote,
                url: url.to_string(),
            })
        }
    };
    let record = match record {
        Ok(record) => record,
        Err(error) => return bad_request(error),
    };
    let compatibility = if matches!(record.mode, InstanceMode::Remote) {
        match check_remote_compatibility(&state, &record).await {
            Ok(value) if !value.compatible => {
                return Json(serde_json::json!({
                    "instance": record,
                    "compatibility": value,
                }))
                .into_response();
            }
            Ok(value) => Some(value),
            Err(error) => return bad_gateway(error),
        }
    } else {
        None
    };
    if let Err(error) = state
        .control
        .set_instance(&state_path(&state), record.clone())
        .await
    {
        return bad_request(error);
    }
    Json(serde_json::json!({"instance": record, "compatibility": compatibility})).into_response()
}

async fn save_instance(
    State(state): State<GatewayState>,
    Json(payload): Json<InstancePayload>,
) -> Response {
    let id = payload
        .id
        .unwrap_or_else(|| format!("remote-{}", uuid_like_id()));
    if let Err(error) = validate_instance_id(&id) {
        return bad_request(error);
    }
    let name = payload.name.trim().to_string();
    if name.is_empty() || name.len() > 120 {
        return bad_request("instance name must be between 1 and 120 characters");
    }
    let record = InstanceRecord {
        id,
        name,
        mode: payload.mode.unwrap_or(InstanceMode::Remote),
        url: payload.url,
    };
    match state
        .control
        .set_instance(&state_path(&state), record.clone())
        .await
    {
        Ok(()) => Json(record).into_response(),
        Err(error) => bad_request(error),
    }
}

async fn activate_instance(
    State(state): State<GatewayState>,
    AxumPath(id): AxumPath<String>,
) -> Response {
    let store = state.control.instances().await;
    let Some(record) = store.instances.into_iter().find(|item| item.id == id) else {
        return (
            StatusCode::NOT_FOUND,
            Json(serde_json::json!({"error":"instance_not_found"})),
        )
            .into_response();
    };
    match state
        .control
        .set_instance(&state_path(&state), record.clone())
        .await
    {
        Ok(()) => Json(record).into_response(),
        Err(error) => bad_request(error),
    }
}

async fn delete_instance(
    State(state): State<GatewayState>,
    AxumPath(id): AxumPath<String>,
) -> Response {
    match state
        .control
        .delete_instance(&state_path(&state), &id)
        .await
    {
        Ok(()) => StatusCode::NO_CONTENT.into_response(),
        Err(error) => bad_request(error),
    }
}

async fn remote_compatibility(
    State(state): State<GatewayState>,
    Query(_query): Query<std::collections::HashMap<String, String>>,
) -> Response {
    let snapshot = state.control.snapshot().await;
    match check_remote_compatibility(
        &state,
        &InstanceRecord {
            id: snapshot.instance.id,
            name: snapshot.instance.name,
            mode: InstanceMode::Remote,
            url: snapshot.target.base_url().to_string(),
        },
    )
    .await
    {
        Ok(value) => Json(value).into_response(),
        Err(error) => bad_gateway(error),
    }
}

async fn check_remote_compatibility(
    state: &GatewayState,
    record: &InstanceRecord,
) -> anyhow::Result<CompatibilityResponse> {
    let target = GatewayTarget::parse(&record.url)?;
    let url = target.http_url("/api/v1/version")?;
    let response = state.client.get(url).send().await?;
    let status = response.status();
    let payload = response.json::<serde_json::Value>().await?;
    if !status.is_success() {
        return Err(anyhow!(
            "remote version endpoint returned {}: {}",
            status,
            payload
        ));
    }
    let cloud_version = string_field(&payload, "version");
    let min_version = string_field(&payload, "desktop_min_version");
    let api_contract = string_field(&payload, "api_contract");
    let expected_contract =
        std::env::var("BECOUNT_DESKTOP_API_CONTRACT").unwrap_or_else(|_| "2026-12".to_string());
    let contract_ok = api_contract
        .as_deref()
        .map(|value| value == expected_contract)
        .unwrap_or(true);
    let minimum_ok = min_version
        .as_deref()
        .map(|value| version_at_least(env!("CARGO_PKG_VERSION"), value))
        .unwrap_or(true);
    let compatible = contract_ok && minimum_ok;
    let reason = if !contract_ok {
        Some(format!(
            "remote API contract {api_contract:?} does not match {expected_contract}"
        ))
    } else if !minimum_ok {
        Some(format!(
            "desktop {} is below remote minimum {min_version:?}",
            env!("CARGO_PKG_VERSION")
        ))
    } else {
        None
    };
    Ok(CompatibilityResponse {
        compatible,
        target_url: record.url.clone(),
        cloud_name: string_field(&payload, "name"),
        cloud_version,
        api_contract,
        desktop_min_version: min_version,
        desktop_recommended_version: string_field(&payload, "desktop_recommended_version"),
        capabilities: payload
            .get("capabilities")
            .and_then(|value| value.as_array())
            .map(|items| {
                items
                    .iter()
                    .filter_map(|item| item.as_str().map(str::to_string))
                    .collect()
            })
            .unwrap_or_default(),
        reason,
    })
}

fn bootstrap_payload(data_dir: Option<&Path>) -> Option<serde_json::Value> {
    let path = data_dir?.join(".desktop-bootstrap.json");
    let raw = fs::read_to_string(path).ok()?;
    let value = serde_json::from_str::<serde_json::Value>(&raw).ok()?;
    let object = value.as_object()?;
    if object.get("status").and_then(|value| value.as_str()) == Some("complete")
        || object.get("completed").and_then(|value| value.as_bool()) == Some(true)
    {
        return None;
    }
    Some(value)
}

fn state_path(state: &GatewayState) -> PathBuf {
    state.instance_store_path.as_ref().clone()
}

fn string_field(payload: &serde_json::Value, key: &str) -> Option<String> {
    payload
        .get(key)
        .and_then(|value| value.as_str())
        .map(str::to_string)
}

fn version_at_least(current: &str, required: &str) -> bool {
    fn parts(value: &str) -> Option<[u64; 3]> {
        let mut result = [0_u64; 3];
        for (index, item) in value.trim_start_matches('v').split('.').take(3).enumerate() {
            result[index] = item.parse().ok()?;
        }
        Some(result)
    }
    match (parts(current), parts(required)) {
        (Some(current), Some(required)) => current >= required,
        _ => true,
    }
}

fn validate_instance_id(id: &str) -> Result<(), &'static str> {
    if id.is_empty() || id.len() > 80 {
        return Err("instance id must be between 1 and 80 characters");
    }
    if !id
        .chars()
        .all(|ch| ch.is_ascii_alphanumeric() || ch == '-' || ch == '_')
    {
        return Err("instance id may contain only letters, numbers, '-' and '_'");
    }
    Ok(())
}

fn default_instance_name() -> String {
    "BeeCount Cloud".to_string()
}

fn uuid_like_id() -> String {
    use std::time::{SystemTime, UNIX_EPOCH};
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_nanos())
        .unwrap_or_default();
    format!("{nanos:x}")
}

fn bad_request(error: impl std::fmt::Display) -> Response {
    (
        StatusCode::BAD_REQUEST,
        Json(serde_json::json!({"error": "invalid_instance", "message": error.to_string()})),
    )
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

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn test_root(label: &str) -> PathBuf {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("clock before unix epoch")
            .as_nanos();
        std::env::temp_dir().join(format!(
            "beecount-gateway-{label}-{}-{stamp}",
            std::process::id()
        ))
    }

    #[tokio::test]
    async fn gateway_serves_shell_and_runtime_from_local_control_plane() {
        let root = test_root("routes");
        let web = root.join("web");
        let shell = root.join("shell");
        std::fs::create_dir_all(&web).expect("create web directory");
        std::fs::create_dir_all(&shell).expect("create shell directory");
        std::fs::write(web.join("index.html"), "web-ui").expect("write web index");
        std::fs::write(shell.join("index.html"), "shell-ui").expect("write shell index");

        let gateway = GatewayHandle::start(GatewayConfig {
            static_dir: web,
            shell_dir: shell,
            target_url: "http://127.0.0.1:9".to_string(),
            instance_store_path: root.join("instances.json"),
            data_dir: None,
            initial_instance: InstanceRecord {
                id: "local".to_string(),
                name: "本地 Cloud".to_string(),
                mode: InstanceMode::Local,
                url: "http://127.0.0.1:9".to_string(),
            },
        })
        .await
        .expect("start gateway");

        let client = reqwest::Client::new();
        let base = gateway.base_url();
        let health = client
            .get(format!("{base}/desktop/health"))
            .send()
            .await
            .expect("health request")
            .text()
            .await
            .expect("health body");
        assert!(health.contains("ok"));
        let shell_body = client
            .get(format!("{base}/desktop/shell"))
            .send()
            .await
            .expect("shell request")
            .text()
            .await
            .expect("shell body");
        assert_eq!(shell_body, "shell-ui");
        let runtime = client
            .get(format!("{base}/desktop/runtime"))
            .send()
            .await
            .expect("runtime request")
            .json::<serde_json::Value>()
            .await
            .expect("runtime json");
        assert_eq!(runtime["mode"], "local");
        assert_eq!(runtime["instance_id"], "local");

        gateway.shutdown().await.expect("shutdown gateway");
        std::fs::remove_dir_all(root).expect("remove test root");
    }
}
