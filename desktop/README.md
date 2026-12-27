# BeeCount Desktop R1

R1 目录提供 Tauri shell 和本地 Gateway 的最小骨架。

## 当前能力

- Tauri 2 配置和最小 capability
- Gateway 绑定 `127.0.0.1` 随机端口
- `/desktop/health`
- `/desktop/runtime`
- `/api/*` HTTP 代理
- `/ws` WebSocket 代理
- 本地静态 shell UI
- `BECOUNT_DESKTOP_TARGET` 配置远端或本地 Cloud target
- 可选的 Python/FastAPI sidecar supervisor

## R1 运行方式

只启动 Gateway 并代理已有 Cloud：

```bash
cd desktop/src-tauri
BECOUNT_DESKTOP_TARGET=http://127.0.0.1:8080 cargo run
```

让 Tauri 启动 Python sidecar，再把 Gateway target 指向 sidecar：

```bash
cd desktop/src-tauri
export BECOUNT_DESKTOP_SIDECAR_SCRIPT="$PWD/../sidecar/entrypoint.py"
export BECOUNT_DESKTOP_PYTHON="$(cd ../.. && pwd)/.venv/bin/python"
export BECOUNT_DESKTOP_PROJECT_ROOT="$(cd ../.. && pwd)"
export BECOUNT_DESKTOP_DATA_DIR="$(mktemp -d /tmp/beecount-desktop-r1.XXXXXX)"
cargo run
```

当 `BECOUNT_DESKTOP_SIDECAR_SCRIPT` 或 `BECOUNT_DESKTOP_SIDECAR` 存在时，Tauri 会先启动 sidecar，等待 `/healthz`，再启动 Gateway。

## 当前限制

- `bundle.active` 暂时关闭
- shell UI 只是 R1 health/runtime 验证页面
- sidecar supervisor 目前通过环境变量选择 source script 或 executable，正式打包接入 Tauri `externalBin` 放到后续迭代
- 当前 Remote target 只允许 HTTP/HTTPS，SSRF allowlist 和实例持久化放到 R2

## 验证命令

```bash
cd BeeCount-Cloud
.venv/bin/python desktop/scripts/verify_r1_layout.py
.venv/bin/python desktop/scripts/smoke_sidecar.py
.venv/bin/python desktop/scripts/smoke_local_cloud.py
.venv/bin/python desktop/scripts/smoke_packaged_sidecar.py --binary <sidecar>
.venv/bin/python -m pytest -q desktop/tests
source /Users/sunxiao/.cargo/env
CARGO_HOME=/tmp/beecount-cargo-home cargo check --manifest-path desktop/src-tauri/Cargo.toml
```
