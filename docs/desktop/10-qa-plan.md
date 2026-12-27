# Desktop QA 计划

状态为已确认方案，实际实现和残余缺口见 R2_R4_VALIDATION_REPORT.md。

## 安装

- 干净机器安装
- 已有旧版本升级
- 取消安装
- 磁盘空间不足
- 签名和公证校验

## Local Cloud

- 首次创建 owner
- SQLite 创建
- migration
- 新增交易
- 附件上传和下载
- 关闭重启
- sidecar 崩溃
- 端口冲突
- 数据目录权限不足

## Remote Cloud

- 新增远程实例
- 登录和刷新 token
- 多实例切换
- WebSocket 重连
- polling fallback
- 远程版本过低
- HTTP 局域网地址
- HTTPS 公网地址

## 数据

- Local → Remote 备份恢复
- Remote → Local 恢复
- migration 失败
- 备份损坏
- 附件缺失
- JWT secret 缺失

## 回归

- CSV/XLSX 导入
- CSV 导出
- 头像
- 附件缩略图
- AI 流式响应
- WebSocket 事件
- 共享账本
- 备份进度

## 证据

每个发布候选版本需要保存：

- 平台和架构
- Desktop 版本
- bundled Cloud 版本
- Remote Cloud 版本
- 测试 fixture
- 日志和截图
- 失败重现步骤
