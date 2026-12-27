# 运行模式

状态为已确认方案，实际实现和残余缺口见 R2_R4_VALIDATION_REPORT.md。

## 模式状态机

```text
NoInstance
  ↓
SelectingInstance
  ↓
Preparing
  ├── LocalStarting → Migrating → HealthChecking → Ready
  └── RemoteChecking → CompatibilityChecking → Ready
```

任何状态失败时进入 `Diagnostics`，保留错误日志和恢复入口。

## Local Cloud

1. 读取本地实例配置
2. 获取 instance lock
3. 准备数据目录
4. 选择 sidecar 端口
5. 注入环境变量
6. 启动 sidecar
7. 执行 migration
8. 检查 `/healthz`
9. Gateway target 指向 sidecar
10. 打开本地业务 UI

## Remote Cloud

1. 读取远程实例配置
2. 校验 URL scheme 和 host
3. 请求 `/api/v1/version`
4. 检查 API contract 和最低 Desktop 版本
5. Gateway target 指向远程 Cloud
6. 打开本地业务 UI

## 切换实例

切换实例时必须停止当前 WebSocket，更新 Gateway target，加载新的 runtime 信息，并使用新的 session namespace。

切换操作不迁移账本数据。
