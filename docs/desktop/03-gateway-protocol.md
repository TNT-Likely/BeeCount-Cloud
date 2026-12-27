# Gateway 协议

状态为已确认方案，实际实现和残余缺口见 R2_R4_VALIDATION_REPORT.md。

## 静态资源

```text
GET /
GET /app/*
GET /branding/*
GET /assets/*
GET /desktop/runtime
```

Gateway 直接返回 Desktop 打包的 React dist。

## HTTP 转发

```text
/api/v1/*
```

必须保留以下请求信息。

- method
- path
- query
- Authorization
- X-Device-ID
- Idempotency-Key
- Content-Type
- Content-Length

必须保留以下响应信息。

- status
- Content-Type
- Content-Disposition
- Cache-Control
- Retry-After

附件、CSV 和 AI 响应使用流式转发，避免 Gateway 一次性读取大文件。

## WebSocket 转发

```text
/ws?token=<token>
```

Gateway 负责建立远程 WebSocket，转发文本帧、关闭帧、ping 和 pong。前端现有的重连和 polling fallback 继续生效。

## 错误处理

- 远端连接失败返回稳定的 Gateway 错误码
- 不改写 Cloud 的业务错误 JSON
- 记录 request id，不记录 token
- 目标 Cloud 不可用时保留最近一次诊断信息

## 目标地址限制

Gateway target 只能来自已保存并经过校验的实例配置，API 请求不能覆盖目标 host，避免形成 SSRF 代理。
