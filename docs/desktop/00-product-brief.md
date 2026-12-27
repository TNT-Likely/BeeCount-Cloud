# BeeCount Desktop 产品简报

状态为已确认方案，实际实现和残余缺口见 R2_R4_VALIDATION_REPORT.md。

## 产品目标

BeeCount Desktop 解决两个问题。

1. 没有 Docker、NAS 或 VPS 的用户可以直接安装桌面应用，获得本地 Cloud。
2. 已部署 Cloud 的用户可以获得统一的桌面窗口、文件关联、托盘和通知体验。

## 目标用户

| 用户 | 主要需求 |
| --- | --- |
| 普通桌面用户 | 无需安装 Docker，开箱使用本地账本 |
| NAS / VPS 用户 | 连接已有 Cloud，获得更好的桌面入口 |
| 家庭用户 | 桌面作为本地 Cloud 主机，后续允许手机局域网接入 |
| 重度录入用户 | 大屏、键盘、批量导入和文件关联 |

## 运行模式

### Local Cloud

桌面端启动随应用分发的 FastAPI Cloud sidecar，使用本地 SQLite、附件和备份目录。

### Remote Cloud

桌面端加载本地打包的 React UI，Gateway 把 API 和 WebSocket 转发到用户配置的远程 Cloud。

## 产品边界

- 业务页面复用现有 Cloud Web UI
- 桌面端不重写账本、同步和备份业务
- Local Cloud 与 Remote Cloud 默认是独立数据源
- 首版通过备份恢复和导入导出迁移数据
- 局域网共享作为后续功能，默认关闭

## 暂不承诺

- Local Cloud 与 Remote Cloud 的实时双向合并
- 桌面电脑默认作为公网服务器
- 首版支持所有 Linux 发行版
- 桌面端替代移动 App 的系统级能力

## 成功指标

- 干净机器安装后可以完成本地 Cloud 首次启动
- 无 Docker 用户可以独立完成创建账本和记账
- 远程 Cloud 用户无需修改服务端代码即可连接
- Local / Remote 切换不会串登录态和同步游标
- 升级失败可以恢复原有数据
- 桌面端发布拥有可重复的签名、安装和回滚流程
