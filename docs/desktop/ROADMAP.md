# BeeCount Desktop Roadmap

状态为待确认方案。

## 阶段总览

| 阶段 | 目标 | 估算 | 主要产物 |
| --- | --- | ---: | --- |
| R0 | 方案冻结 | 1 周 | 产品、架构、兼容性、安全和版本策略 |
| R1 | 技术验证 | 10–15 人日 | Tauri、Gateway、sidecar、SQLite 启动链路 |
| R2 | MVP | 30–50 人日 | Local、Remote、本地 UI、实例管理、导出 |
| R3 | 生产化 | 20–30 人日 | 签名、更新、迁移回滚、诊断和安装 QA |
| R4 | 桌面增强 | 15–30 人日 | 托盘、通知、LAN、二维码、文件关联 |
| R5 | 扩展 | 后续评估 | Linux、更多架构、持续同步 |

## R0 方案冻结

### 目标

- 确认 Local Cloud 和 Remote Cloud 的产品边界
- 确认本地 UI、Gateway、sidecar 的进程边界
- 确认独立版本号和发布方式
- 确认 AGPL 分发边界
- 确认迁移、回滚和兼容性原则

### 退出条件

- 关键文档全部完成草案
- Gateway `/api`、`/ws`、文件和流式响应契约已确认
- Local / Remote 数据隔离规则已确认
- 没有未处理的 CORS、WebSocket 和 sidecar 生命周期阻塞

## R1 技术验证

### 目标

- 单平台启动 Tauri
- 启动 Python sidecar
- Gateway 提供本地 React UI
- Local Cloud 完成 migration、health check 和基本记账
- Remote Cloud 通过本地 UI 连接远程 API

### 退出条件

- 干净机器可以启动
- sidecar 重启后数据仍然存在
- Remote API 和 WebSocket 可以正常工作
- 已测量安装包大小、启动时间和内存占用
- PyInstaller sidecar 可以在目标平台启动并通过 health check
- Tauri Gateway 完成 `cargo build`

## R2 MVP

### 目标

- macOS 和 Windows 安装包
- Local Cloud setup wizard
- Remote Cloud 实例配置
- session namespace
- API 版本检查
- 导出和基础恢复
- 日志导出

### 退出条件

- Local / Remote 反复切换不串 token、device ID 和 cursor
- 远程 Cloud 版本过低时阻止进入业务页面
- 附件上传、下载、CSV 导出、AI 流式响应和 WebSocket 通过回归

## R3 生产化

### 目标

- 自动更新
- macOS 签名与公证
- Windows 签名
- 升级前快照
- migration 失败恢复
- sidecar 崩溃诊断
- 许可证和第三方 notices

### 退出条件

- 从至少一个旧版本升级成功
- 人为制造 migration 失败后可以恢复
- 更新中断后可以重新启动
- 安装包和更新包可以校验签名

## R4 桌面增强

- 托盘常驻
- 开机启动
- 原生通知
- 局域网共享
- 二维码配对
- Windows 防火墙提示
- CSV/XLSX 文件关联

## R5 扩展

R5 只有在 macOS 和 Windows 的稳定数据达到目标后启动。

- Linux
- 更多 CPU 架构
- 后台系统服务
- Local Cloud 接入 Remote Cloud 的持续同步
- 更深的系统文件和协议集成
