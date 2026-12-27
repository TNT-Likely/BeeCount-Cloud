# BeeCount Desktop 迭代计划

R0–R4 已执行。R2–R4 的退出证据和残余缺口见 `R2_R4_VALIDATION_REPORT.md`。

每轮迭代都需要留下可运行产物、测试结果和回滚入口。

## Iteration 0 方案确认

### 任务

- 确认产品简报
- 确认本地 UI + Gateway + sidecar 架构
- 确认 Local / Remote 状态机
- 确认 API、WebSocket、附件和流式响应代理契约
- 确认版本策略
- 确认数据迁移边界
- 确认安全威胁模型
- 确认 AGPL 分发处理

### 产物

- `docs/desktop/` 全套规划文档
- 决策记录
- 未决问题清单

### 退出条件

- 产品边界获得确认
- 版本策略获得确认
- R1 的技术验证范围获得确认

## Iteration 1 Gateway 与 sidecar Spike

### 任务

- Tauri shell
- 本地 Gateway
- 单平台 Python sidecar
- 临时数据目录
- 随机端口
- Alembic migration
- `/healthz` 检查
- React Web 加载

### 退出条件

- 干净机器启动成功
- 新增交易后重启数据仍存在
- sidecar 异常退出可以识别
- Gateway 可以转发 API 和 WebSocket
- 安装包体积已记录
- PyInstaller sidecar 可以独立启动并完成 health check
- Tauri `cargo build` 通过

## Iteration 2 Local Cloud MVP

状态为已实现。

### 任务

- 首次启动向导
- 本地 owner 创建
- 本地数据目录
- 备份和导出
- sidecar 单实例锁
- 日志采集
- 优雅退出

### 退出条件

- 用户不安装 Docker、Python 和数据库也能使用
- 关闭并重新打开应用后数据完整
- 数据目录不在安装目录
- 备份中包含 SQLite、附件和 JWT secret

## Iteration 3 Remote Cloud MVP

状态为已实现。

### 任务

- 远程实例列表
- 本地 UI + 远程 API
- Gateway target 切换
- session namespace
- device ID 和 sync cursor 隔离
- 版本检查
- 远程 Cloud 兼容性提示

### 退出条件

- Local / Remote 反复切换不串数据
- 登录、刷新 token、WebSocket 和 polling 正常
- 附件、CSV、头像和 AI 流式响应正常
- 不兼容的远程 Cloud 会阻止进入业务页面

## Iteration 4 发布工程

状态为已实现工程骨架。签名、公证和真实 updater 私钥需要发布环境。

### 任务

- macOS arm64/x64 构建
- Windows x64 构建
- 签名和公证
- 自动更新
- 版本展示
- release manifest
- 许可证和 notices

### 退出条件

- 从旧版本升级成功
- migration 失败可以恢复
- 安装包可以验证签名
- 发布资产和校验文件齐全

## Iteration 5 数据迁移与恢复

### 任务

- Local → Remote 备份恢复向导
- Remote → Local 恢复向导
- 覆盖前确认
- 数据完整性校验
- 恢复失败保留原数据

### 退出条件

- 账本、交易、附件和关键配置可以完整恢复
- 恢复失败不会覆盖原实例
- UI 明确展示源实例、目标实例和备份时间

## Iteration 6 桌面增强

状态为已实现状态机。系统联调仍需接入真实 LAN 重绑定和原生通知。

### 任务

- 托盘常驻
- 开机启动
- 原生通知
- LAN sharing
- 二维码配对
- 文件关联

### 退出条件

- 默认仍只监听 localhost
- LAN 必须主动开启
- 停止共享后设备无法继续访问
- 电脑休眠时 UI 能提示 Local Cloud 不可用

