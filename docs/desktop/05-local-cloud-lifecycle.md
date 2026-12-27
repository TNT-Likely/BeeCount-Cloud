# Local Cloud 生命周期

状态为已确认方案，实际实现和残余缺口见 R2_R4_VALIDATION_REPORT.md。

## 启动

```text
读取配置
  ↓
获取实例锁
  ↓
创建 app-data 目录
  ↓
创建快照目录
  ↓
选择空闲端口
  ↓
启动 sidecar
  ↓
运行 Alembic
  ↓
轮询 /healthz
  ↓
检查 /api/v1/version
  ↓
Gateway target 指向 sidecar
```

## 关闭

1. 停止新请求
2. 关闭 WebSocket
3. 向 sidecar 发送优雅退出信号
4. 等待固定时间
5. 超时后强制结束
6. 写入退出日志
7. 释放实例锁

## 崩溃

sidecar 异常退出后自动重启一次。再次失败时进入诊断页面，保存 stdout、stderr、环境摘要和最近健康检查结果。

## Migration

升级前需要完成 SQLite checkpoint 和数据快照。migration 失败时不继续打开业务页面，保留旧数据和恢复入口。

## 首次初始化

桌面 setup wizard 提供 owner 邮箱和密码。Tauri 将临时 bootstrap 参数传给 sidecar，Cloud 完成用户创建后立即清理临时参数。
