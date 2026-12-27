# BeeCount Desktop 总体架构

状态为已确认方案，实际实现和残余缺口见 R2_R4_VALIDATION_REPORT.md。

## 进程边界

```text
Tauri process
├── Bootstrap UI
├── Local Gateway
├── instance manager
├── sidecar supervisor
├── updater
└── diagnostics

Optional Python sidecar
├── FastAPI
├── WebSocket
├── SQLite
├── attachments
└── backups
```

Tauri 进程只处理桌面生命周期和系统能力。所有账本业务仍然通过 Cloud HTTP API 和 WebSocket 完成。

## Gateway

Gateway 负责三类请求。

- 本地静态资源
- `/api/*` HTTP 转发
- `/ws` WebSocket 转发

Local 模式将请求转发到本地 sidecar。Remote 模式将请求转发到远程 Cloud。

## 前端边界

- `frontend/apps/web` 是唯一业务 UI 来源
- `desktop/shell-ui` 只包含启动、实例、迁移、诊断页面
- 桌面 UI 通过 `/desktop/runtime` 读取当前实例信息
- 桌面 UI 不直接访问 SQLite

## 关键约束

- Gateway 默认只监听 `127.0.0.1`
- Local sidecar 使用随机端口
- sidecar 使用 OS app-data 目录
- 远程实例使用独立的 session namespace
- Local 和 Remote 不共享业务数据
