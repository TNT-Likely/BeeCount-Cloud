# BeeCount Desktop 确认清单

这份清单用于确认规划方向。确认后再进入 R1 技术验证。

## 产品范围

- [x] 产品名称使用 BeeCount Desktop
- [x] 首版同时包含 Local Cloud 和 Remote Cloud
- [x] Remote 模式使用本地打包 UI，通过 Gateway 访问远程 Cloud
- [x] Local Cloud 与 Remote Cloud 首版保持独立数据源
- [x] 首版用备份恢复和导入导出完成迁移

## 技术架构

- [x] 使用 Tauri 2
- [x] 使用 Rust Gateway 统一提供本地 UI 和 API/WS 代理
- [x] 使用 Python/FastAPI sidecar 运行 Local Cloud
- [x] 不重写现有 Cloud 业务后端
- [x] 业务页面继续复用 `frontend/apps/web`

## 平台范围

- [x] P0 支持 macOS arm64
- [x] P0 支持 macOS x64
- [x] P0 支持 Windows x64
- [x] Linux 放到后续阶段

## 网络和安全

- [x] Local Cloud 默认只监听 localhost
- [x] 局域网共享放到 P1
- [x] 公网访问不由桌面端默认提供
- [x] Gateway 只代理用户确认的 Cloud 地址
- [x] 远程页面不获得 Tauri 原生权限

## 版本和发布

- [x] Cloud 和 Desktop 使用独立版本号
- [x] Cloud 继续使用现有 Docker release
- [x] Desktop 使用 `desktop-vX.Y.Z` tag 和独立 release workflow
- [x] Desktop 安装包显示 bundled Cloud 版本
- [x] Remote Cloud 通过 API contract 和 capabilities 进行兼容检查
- [x] API 不兼容时阻止进入业务页面

## 交付节奏

- [x] 先做 R0 文档确认
- [x] 再做 R1 单平台技术验证
- [x] R1 通过后才进入 macOS + Windows MVP
- [x] 托盘、LAN、通知和文件关联放到 R4
