# 安全威胁模型

状态为已确认方案，实际实现和残余缺口见 R2_R4_VALIDATION_REPORT.md。

## 本地服务

- 默认监听 `127.0.0.1`
- 不默认开放局域网
- 不默认开放公网
- 随机分配端口
- 使用 instance lock

## Gateway

- 只代理当前实例 target
- 禁止请求覆盖目标 host
- 校验 URL scheme
- 不记录 Authorization 和 refresh token
- 限制响应和上传大小
- 流式传输时避免临时文件泄露

## Tauri capability

Bootstrap UI 才拥有实例、文件和诊断权限。业务 Content UI 只拥有必要的窗口能力，不向远程页面开放 Shell、文件系统或进程执行权限。

## 远程 URL

- 公网默认要求 HTTPS
- HTTP 仅用于 localhost 或明确确认的局域网地址
- 保存 URL 前校验 scheme 和 host
- 外部链接交给系统浏览器
- 不允许 `file:`、`javascript:` 和任意协议

## 日志

以下内容不得进入普通日志。

- 密码
- access token
- refresh token
- JWT secret
- rclone secret
- AI API key

## 数据保护

- JWT secret 随 SQLite 和附件一起备份
- 备份文件默认使用私有权限
- 卸载默认保留用户数据
- 删除数据需要二次确认

## 许可证

Cloud 服务端和 Web 管理端使用 AGPL-3.0-only。Desktop 再分发 Cloud sidecar 和 Web 静态资源时，必须随包提供许可证、第三方 notices 和源码获取方式。闭源商业发行需要单独确认授权边界。
