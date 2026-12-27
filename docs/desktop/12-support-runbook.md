# Desktop 支持与诊断

状态为已确认方案，实际实现和残余缺口见 R2_R4_VALIDATION_REPORT.md。

## 诊断包

诊断包包含：

- Desktop 版本
- bundled Cloud 版本
- Gateway 版本
- OS 和架构
- 当前模式和实例 id
- sidecar 启动状态
- 最近健康检查结果
- 脱敏日志
- 数据库 migration 状态

诊断包不得包含密码、token、JWT secret、rclone secret 或 AI key。

## 常见问题

### sidecar 启动失败

检查 sidecar 日志、资源路径、端口、数据目录权限和杀毒软件拦截。

### migration 失败

停止 sidecar，保留原数据目录，使用升级前快照恢复，再导出诊断包。

### Remote Cloud 无法连接

检查 URL、HTTPS、版本接口、API contract、代理和 WebSocket 连接。

### 数据缺失

禁止直接删除当前数据目录。先创建快照，再检查备份和附件目录。

## 用户可操作恢复

- 重新启动 sidecar
- 切换远程实例
- 导出当前数据
- 从最近快照恢复
- 打开诊断目录
- 复制诊断包
