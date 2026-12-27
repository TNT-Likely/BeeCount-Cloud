# BeeCount Desktop 架构决策记录

状态为已确认方案，实际实现和残余缺口见 R2_R4_VALIDATION_REPORT.md。

## D-001 使用 Tauri 2

现有 Cloud Web 是 React/Vite，Tauri 可以复用前端，并提供桌面窗口、sidecar、更新和系统能力。

## D-002 使用本地 UI + Local Gateway

Remote 模式也加载本地 UI，由 Gateway 把 API、WebSocket、附件和流式响应转发到远程 Cloud。

这保持 Web 端同源访问，避免把业务请求拆成浏览器 fetch、Tauri HTTP plugin 和独立 WebSocket 三套路径。

## D-003 Local Cloud 使用 Python sidecar

现有 FastAPI、同步、认证、备份和 Alembic 逻辑继续复用。桌面端不重写为 Rust 后端。

## D-004 Local Cloud 与 Remote Cloud 数据隔离

两种模式默认是独立实例。首版通过备份恢复和导入导出迁移，不承诺实时合并。

## D-005 Cloud 与 Desktop 分开版本

Cloud 继续发布服务端版本。Desktop 使用独立版本，内置 Cloud 版本通过兼容性元数据关联。

## D-006 默认只绑定 localhost

局域网共享需要用户主动开启，后续处理二维码、防火墙、访问 token 和休眠状态。

## D-007 先放在 BeeCount-Cloud 同一仓库

P0 使用同仓库可以锁定后端、前端、Gateway 和 sidecar 版本。桌面发布成熟后，再根据发布节奏决定是否拆成独立仓库。

## D-008 桌面业务页面不复制

`frontend/apps/web` 保持业务页面唯一来源，`desktop/shell-ui` 只负责启动、实例、迁移和诊断。
