# 版本策略与发布关系

当前实现继续使用 Cloud 与 Desktop 独立发布。R2–R4 已在 `feature/beecount-desktop-r1`
完成统一 PR 的工程实现，版本策略本身不随实现分支改变。

状态为已确认方案，实际实现和残余缺口见 R2_R4_VALIDATION_REPORT.md。

## 结论

Cloud 和 Desktop 分开发布，使用独立版本号和独立更新通道。两者通过 API contract、最低版本和 capabilities 关联。

不使用一个版本号同时代表 Cloud 服务端、桌面壳、内置 Web UI 和 sidecar。

## 版本类型

### BeeCount Cloud

继续沿用当前 Cloud 的 SemVer 发布方式，保持现有 Docker 镜像和 GitHub Release 兼容。

示例为 `1.15.0` 或 `v1.15.0`，具体 tag 形式沿用当前仓库实际规则。

Cloud 版本代表以下组件的组合。

- FastAPI 服务端
- 数据库迁移
- Web 管理端
- MCP 和备份模块

### BeeCount Desktop

Desktop 使用独立 SemVer。

示例为 `1.0.0`、`1.1.0` 和 `1.1.1`。

建议使用 `desktop-v1.0.0` 作为桌面发布 tag，并由独立的 `desktop-release.yml` 构建安装包。

### 内置 Cloud 版本

Desktop 安装包内包含一个固定版本的 Cloud sidecar。

示例。

```json
{
  "desktop_version": "1.0.0",
  "bundled_cloud_version": "1.15.0",
  "web_ui_build": "desktop-1.0.0",
  "api_contract": "2026-12"
}
```

用户界面显示 Desktop 版本，诊断页面同时显示内置 Cloud 版本。

## 发布关系

### Desktop 独立修复

桌面窗口、托盘、安装、更新和 Gateway 修复可以独立发布 Desktop，不需要重新发布 Cloud。

### Cloud 独立修复

服务端性能、备份、数据库和移动端同步修复可以独立发布 Cloud，不需要重新发布 Desktop，只要 API contract 仍然兼容。

### 需要协同发布

以下变更需要创建同一 release train 下的 Cloud 和 Desktop 发布。

- Cloud API 删除或改变现有字段
- WebSocket 消息格式发生不兼容变化
- 数据迁移改变 Desktop 恢复流程
- 新增 Desktop 必须依赖的 capability
- sidecar 和 Gateway 需要同时升级

两个版本仍然保持独立编号，发布说明中互相链接。

## 远程兼容性元数据

Cloud `/api/v1/version` 应逐步增加以下字段。

```json
{
  "version": "1.15.0",
  "api_contract": "2026-12",
  "desktop_min_version": "1.0.0",
  "desktop_recommended_version": "1.1.0",
  "capabilities": [
    "transaction_move_v1",
    "recurring_rules_v1"
  ]
}
```

Desktop 启动时先检查兼容性，再打开业务页面。

## 发布资产

Desktop Release 包含以下资产。

- macOS arm64 安装包
- macOS x64 安装包
- Windows x64 安装包
- 校验文件
- 更新 manifest
- 许可证和第三方 notices
- 对应的 bundled Cloud 版本说明

推荐文件名。

```text
BeeCount-Desktop_1.0.0_macos_arm64.dmg
BeeCount-Desktop_1.0.0_macos_x64.dmg
BeeCount-Desktop_1.0.0_windows_x64.msi
```

## 更新通道

- `stable` 用于正式用户
- `beta` 用于桌面功能验收
- `nightly` 只用于内部诊断

Cloud Docker 的 `latest` 和 Desktop 的 `stable` 保持独立，避免一个产品的更新意外推动另一个产品升级。

## 兼容性政策

- Cloud API 只做向后兼容的新增字段和新增 capability
- 删除 API 或改变字段语义前，先经过兼容性文档和迁移窗口
- Desktop 记录它支持的 Cloud API contract
- 远程 Cloud 版本过低时阻止进入业务页面，并给出升级提示
- Local Cloud 使用 Desktop 内置的匹配版本
