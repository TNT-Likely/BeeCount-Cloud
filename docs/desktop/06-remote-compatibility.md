# Remote Cloud 兼容性

状态为已确认方案，实际实现和残余缺口见 R2_R4_VALIDATION_REPORT.md。

## 兼容性来源

Desktop 通过远程 Cloud 的 `/api/v1/version` 获取以下信息。

- Cloud version
- API contract
- 最低 Desktop 版本
- 推荐 Desktop 版本
- capabilities

## 版本判断

```text
版本缺失
  → 进入兼容性错误页

API contract 不兼容
  → 阻止进入业务页面

缺少非核心 capability
  → 隐藏对应入口

完全兼容
  → 进入业务页面
```

## API 兼容策略

- 新增字段保持可选
- 新增 endpoint 不影响旧客户端
- WebSocket 新事件不能破坏旧客户端解析
- 删除字段前保留迁移窗口
- 破坏性变更需要新的 API contract

## 测试矩阵

每个 Desktop release 至少测试以下 Cloud 版本。

- 当前稳定版本
- 上一个稳定版本
- 当前开发版本
- 最低支持版本

## 远端 UI 版本

Remote 模式不加载远程 Cloud 的 Web UI。桌面端使用自己的 Web UI build，因此远程 Cloud 的 API 兼容性必须进入 CI 测试。
