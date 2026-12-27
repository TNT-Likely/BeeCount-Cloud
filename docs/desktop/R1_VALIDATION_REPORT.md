# R1 技术验证报告

验证日期为 2026 年 12 月 27 日。

## 验证目标

验证 BeeCount Desktop 的基础链路是否可以进入后续 MVP。

```text
Tauri shell
  → Rust Gateway
  → Python/FastAPI sidecar
  → Alembic migration
  → SQLite
  → /healthz 和 /api/v1/version
```

## 已完成

### Rust/Tauri

- Rust `1.101.0`
- Tauri `2.13.1`
- Axum `0.7.9`
- Gateway 绑定 `127.0.0.1` 随机端口
- `/desktop/health`
- `/desktop/runtime`
- `/api/*` HTTP 流式代理
- `/ws` WebSocket 代理
- 本地静态 shell UI
- 可选 Python sidecar supervisor
- `cargo fmt -- --check` 通过
- `cargo check` 通过
- `cargo build` 通过

### Python sidecar

- source checkout sidecar 启动成功
- Alembic migration 成功
- `/healthz` 返回 200
- `/api/v1/version` 返回版本和 capabilities
- SQLite、attachments、backups、restore 目录生成成功
- 同一数据目录二次启动成功
- PyInstaller `onedir` 构建成功
- macOS arm64 sidecar 产物约 87 MB
- 打包后的 sidecar 真实启动和健康检查通过

### 自动化验证

```text
R1 layout and Python compile checks passed
R1 local Cloud lifecycle smoke test passed
2 passed
R1 packaged sidecar lifecycle smoke test passed
ruff check ... passed
cargo fmt -- --check passed
cargo check passed
cargo build passed
```

## 已知限制

- Tauri bundle 仍然关闭，尚未生成 DMG 或 MSI
- Tauri GUI 窗口的自动化启动和关闭还没有接入 CI
- PyInstaller sidecar 尚未接入 Tauri `externalBin` 的正式打包流程
- shell UI 仍然是 health/runtime 验证页面
- Local Cloud 数据目录和实例配置还没有接入持久化实例管理
- Remote URL allowlist、SSRF 防护和多实例 session namespace 放到 R2
- macOS 签名、公证、Windows 签名和自动更新放到 R3

## R1 结论

Tauri、Rust Gateway、Python sidecar 和现有 FastAPI Cloud 可以在当前仓库组成可运行的本地链路。安装包体积和 PyInstaller 动态导入是后续生产化的主要工程项。

R2 可以开始实现 Local Cloud setup wizard、Remote Cloud 实例配置和本地 UI + 远程 API 的完整业务入口。
