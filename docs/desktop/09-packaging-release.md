# 打包与发布

状态为已确认方案，实际实现和残余缺口见 R2_R4_VALIDATION_REPORT.md。

## 构建顺序

```text
构建 frontend/apps/web
  ↓
构建 Rust Gateway
  ↓
构建 Python sidecar
  ↓
准备 alembic、静态资源和可选资源
  ↓
构建 Tauri bundle
  ↓
运行 smoke test
  ↓
签名、公证和上传
```

## Sidecar

- PyInstaller 或 Nuitka
- 每个目标平台和架构分别构建
- P0 使用 `onedir`
- rclone 作为可选资源或独立 sidecar
- RAG index 作为可选资源

## 目标平台

P0 支持以下目标。

- macOS arm64
- macOS x64
- Windows x64

Linux 放到 R5，先不承诺完整发行版兼容。

## 资源清单

- `frontend/apps/web/dist`
- `alembic`
- Cloud sidecar
- rclone
- RAG index
- LICENSE
- THIRD-PARTY-NOTICES
- version manifest

## 发布流程

Cloud 继续使用现有 Docker release。Desktop 使用独立 `desktop-release.yml`。

桌面发布需要完成：

- 版本解析
- sidecar 构建
- Tauri 构建
- bundle size 报告
- 签名
- 公证
- checksums
- updater manifest
- GitHub Release assets

## 更新

Desktop updater 只更新桌面应用、Gateway、Web UI 和 bundled Cloud。更新完成后由 Local Cloud 生命周期执行 migration 和健康检查。
