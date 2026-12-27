# BeeCount Desktop 发布检查清单

状态为已确认方案，实际实现和残余缺口见 R2_R4_VALIDATION_REPORT.md。

## 版本

- [ ] Desktop 版本已确定
- [ ] bundled Cloud 版本已确定
- [ ] API contract 已确定
- [ ] 远程 Cloud 最低版本已确定
- [ ] Release channel 已确定

## 构建

- [ ] Web UI 构建成功
- [ ] Gateway 构建成功
- [ ] Python sidecar 构建成功
- [ ] rclone 资源策略已确认
- [ ] RAG 资源策略已确认
- [ ] 资源清单和构建 SHA 已保存

## Local Cloud

- [ ] 干净机器首次启动
- [ ] setup wizard 创建 owner
- [ ] SQLite 创建成功
- [ ] migration 执行成功
- [ ] 新增交易并重启后数据存在
- [ ] 附件上传和下载成功
- [ ] 数据目录不在安装目录

## Remote Cloud

- [ ] 新增远程实例
- [ ] 登录和刷新 token
- [ ] WebSocket 连接和重连
- [ ] polling fallback
- [ ] 附件和 CSV
- [ ] AI 流式响应
- [ ] 版本不兼容时阻止进入业务页面
- [ ] 多实例 session 不串联

## 升级和回滚

- [ ] 从上一版本升级
- [ ] 升级前自动快照
- [ ] migration 失败恢复
- [ ] sidecar 崩溃诊断
- [ ] 更新中断后重新启动
- [ ] 卸载后保留数据选项可用

## 安全和合规

- [ ] 默认只监听 localhost
- [ ] 远程 URL 校验
- [ ] 不记录 token 和密码
- [ ] capability 最小化
- [ ] AGPL 许可证已随包提供
- [ ] 第三方 notices 已随包提供
- [ ] 源码获取方式已写入 Release

## 发布资产

- [ ] macOS arm64
- [ ] macOS x64
- [ ] Windows x64
- [ ] checksums
- [ ] 更新 manifest
- [ ] 签名和公证
- [ ] Release notes
