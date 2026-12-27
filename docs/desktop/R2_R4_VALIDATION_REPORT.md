# BeeCount Desktop R2–R4 验证报告

本报告记录 `feature/beecount-desktop-r1` 上 R2–R4 的实际实现和验证结果。

## 已验证范围

### R2 Local Cloud

- FastAPI sidecar 在独立临时数据目录执行 Alembic migration
- Local 模式生成一次性 owner 凭证并写入 `.desktop-bootstrap.json`
- sidecar 只绑定 loopback，数据文件不写入安装目录
- sidecar 重启复用同一 SQLite、附件、备份和恢复目录
- sidecar supervisor 持有单实例锁
- Gateway 提供 runtime、实例切换、bootstrap 和本地静态 shell 路由
- Local 数据备份模块覆盖 SQLite、附件、备份目录和 `.jwt_secret`

### R2 Remote Cloud

- 本地打包 Web UI 通过 Gateway 访问远程 Cloud
- Gateway target 可在 Local / Remote 实例间动态切换
- `/api/*`、`/ws`、附件和流式响应继续走同一代理路径
- 远程 `/api/v1/version` 检查 `api_contract`、`desktop_min_version` 和 capabilities
- token、refresh token、device id、user id、sync cursor 按 instance id 隔离
- 不兼容远程 Cloud 不会成为当前 active instance

### R3 发布工程

- Web dist、PyInstaller onedir sidecar、许可证和第三方声明可以 staging 到 `desktop/bundle`
- Tauri release config 为 macOS arm64、macOS x64、Windows x64 生成 target-specific externalBin
- `bundle-manifest.json`、`SHA256SUMS` 和 updater manifest 生成脚本已加入发布流程
- SQLite online backup、附件和运行时 secret 快照可在升级前创建
- restore 脚本在写入新数据前保留 `*-recovery-before-restore-*` 目录
- Tauri bundle 已启用，签名、公证和 Authenticode 通过 CI secrets 注入

### R4 桌面增强

- 托盘菜单注册并可恢复主窗口或退出进程
- CSV、XLS、XLSX 启动参数规范化为可交给 ImportPage 的文件记录
- macOS LaunchAgent、Windows Run 和 XDG autostart 配置入口已实现
- LAN sharing 默认关闭，启用时要求明确非回环地址，生成短期 pairing token，停止时清除状态

## 执行结果

```text
ruff check src/desktop_runtime desktop/sidecar desktop/scripts desktop/tests   PASS
python -m pytest -q desktop/tests                                      7 passed
python desktop/scripts/verify_r1_layout.py                             PASS
python desktop/scripts/smoke_local_cloud.py                            PASS
pnpm -C frontend/apps/web build                                        PASS
pnpm -C frontend/apps/web test -- --run                                209 passed
cargo fmt --manifest-path desktop/src-tauri/Cargo.toml -- --check        PASS
cargo check --manifest-path desktop/src-tauri/Cargo.toml                PASS
cargo test --manifest-path desktop/src-tauri/Cargo.toml                 5 passed
tauri build --debug --no-bundle                                      PASS
PyInstaller macOS arm64 + packaged sidecar smoke                         PASS
staged bundle size (macOS arm64 sample)                              109 MB
pytest tests/test_version_compatibility.py                              11 passed
pytest -q                                                         PASS
```

## 尚未在本机验证的发布条件

- 当前机器未执行 macOS 签名、公证或 Windows Authenticode，因为没有发布证书和 CI secrets
- 当前机器未生成真实 DMG、MSI 并在干净 macOS/Windows 主机安装验证
- updater manifest 已生成器和 CI 接线，真实签名字段仍需发布阶段写入
- LAN 状态机已经完成安全约束。Gateway 和 sidecar 的运行时重绑定、Windows 防火墙授权、二维码展示和原生通知需要系统联调
- 文件关联已经接收启动参数。把原生路径转为 Web ImportPage 的 File 对象仍需 Tauri fs/dialog 能力接入

## 回滚入口

```bash
.venv/bin/python desktop/scripts/restore_runtime_snapshot.py \
  "$BEECOUNT_DATA_DIR/snapshots/<snapshot>" "$BEECOUNT_DATA_DIR" --force
```

该命令会先把当前数据目录改名为 `*-recovery-before-restore-*`，恢复失败时仍可从该目录取回原始数据。
