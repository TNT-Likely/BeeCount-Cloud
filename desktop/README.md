# BeeCount Desktop

桌面目录提供 Tauri shell、本地 Gateway 和 Python/FastAPI sidecar 的打包入口。

## 当前能力

- Tauri 2 shell、托盘菜单和文件关联声明
- Gateway 绑定 `127.0.0.1` 随机端口，并持久化 Local / Remote 实例
- `/desktop/health`
- `/desktop/runtime`
- `/desktop/instances`、`/desktop/target` 和远程 Cloud 兼容性检查
- `/api/*` HTTP 代理
- `/ws` WebSocket 代理
- 本地打包 Web UI，Remote 模式通过 Gateway 访问远端 Cloud
- Local Cloud 首次启动 owner 凭证、OS 应用数据目录和单实例锁
- Local Cloud 备份、升级前快照和恢复脚本
- macOS、Windows 发布 bundle staging、校验文件和 updater manifest 生成
- LAN sharing 的显式启用状态、短期配对 token 和停止共享清理
- CSV、XLS、XLSX 启动参数解析

## 本地开发运行方式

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
export BECOUNT_DESKTOP_MODE=local
export BECOUNT_DESKTOP_DATA_DIR="$(mktemp -d /tmp/beecount-desktop.XXXXXX)"
cargo run
```

当 `BECOUNT_DESKTOP_SIDECAR_SCRIPT` 或 `BECOUNT_DESKTOP_SIDECAR` 存在时，Tauri 会先启动 sidecar，等待 `/healthz`，再启动 Gateway。

## R3 打包

先构建 Web UI 和 PyInstaller sidecar，再准备 Tauri 资源目录。

```bash
cd BeeCount-Cloud
corepack enable
pnpm --dir frontend install --frozen-lockfile
pnpm --dir frontend build
.venv/bin/python desktop/scripts/build_sidecar.py --clean \
  --distpath /tmp/beecount-sidecar-dist \
  --workpath /tmp/beecount-sidecar-build
.venv/bin/python desktop/scripts/stage_bundle.py --clean \
  --web-dist frontend/apps/web/dist \
  --sidecar-dist /tmp/beecount-sidecar-dist/beecount-cloud-sidecar \
  --output desktop/bundle
.venv/bin/python desktop/scripts/verify_bundle.py desktop/bundle --require-sidecar
.venv/bin/python desktop/scripts/generate_checksums.py desktop/bundle
```

`desktop/bundle` 会包含本地 Web UI、PyInstaller sidecar、`bundle-manifest.json`、
`SHA256SUMS`、`LICENSE` 和 `THIRD-PARTY-NOTICES.md`。Tauri 配置默认把它作为
资源目录打入安装包。签名、公证和 Windows Authenticode 只在发布环境注入凭据。

## 升级前快照

桌面端升级 Local Cloud 前调用以下脚本。脚本使用 SQLite online backup API，
同时复制附件、`rclone.conf` 和 `.jwt_secret`，写入临时目录后原子重命名。

```bash
.venv/bin/python desktop/scripts/create_runtime_snapshot.py \
  "$BEECOUNT_DATA_DIR" --label pre-upgrade
.venv/bin/python desktop/scripts/restore_runtime_snapshot.py \
  "$BEECOUNT_DATA_DIR/snapshots/<snapshot>" "$BEECOUNT_DATA_DIR" --force
```

恢复脚本会把原数据目录改名为 `*-recovery-before-restore-*` 后再写入快照，
便于 migration 失败或更新中断时回退。

## 当前限制

- 发布 workflow 已准备 target-specific sidecar、资源、校验文件和 manifest。签名、公证、
  Authenticode 和 updater 私钥仍需在 GitHub Actions secrets 中配置
- LAN 状态机已经限制为显式非回环地址和短期 token。把 sidecar 和 Gateway 重新绑定到局域网
  网卡、Windows 防火墙授权和二维码页面需要接入下一轮系统联调
- 开机启动已经生成 macOS LaunchAgent、Windows Run 或 XDG autostart 配置。系统级权限失败时
  仍保留配置文件并由诊断页提示
- 文件关联已经把路径交给 Tauri command，Web ImportPage 的原生文件读取接入需要下一轮 UI 联调

## 验证命令

```bash
cd BeeCount-Cloud
.venv/bin/python desktop/scripts/verify_r1_layout.py
.venv/bin/python desktop/scripts/smoke_sidecar.py
.venv/bin/python desktop/scripts/smoke_local_cloud.py
.venv/bin/python desktop/scripts/smoke_packaged_sidecar.py --binary <sidecar>
.venv/bin/python -m pytest -q desktop/tests/test_r3_packaging.py
.venv/bin/python -m pytest -q desktop/tests
source /Users/sunxiao/.cargo/env
CARGO_HOME=/tmp/beecount-cargo-home cargo check --manifest-path desktop/src-tauri/Cargo.toml
```
