# R4 桌面增强实现说明

## 托盘

Tauri 在启动时注册 BeeCount Desktop 托盘图标。托盘菜单包含打开窗口、Local Cloud 状态和退出应用。点击打开窗口会恢复隐藏窗口并聚焦主窗口。

## 文件关联

安装包声明 `csv`、`xls` 和 `xlsx` 关联。应用启动时从命令行读取这些文件，并通过 `desktop_launch_files` 命令交给 shell UI。命令返回规范化路径和小写扩展名，业务页面继续复用 Web ImportPage。

## 开机启动

`startup_status` 和 `set_startup_enabled` 提供统一的桌面配置接口。当前实现把配置保存到 OS app-config 目录的 `startup.json`，后续平台适配层根据这个状态注册 macOS LaunchAgent 或 Windows 启动项。

## 局域网共享

Local Cloud 默认保持 `127.0.0.1`。`start_lan_sharing` 只有在用户明确传入非回环接口地址时才会启用状态，并生成短期配对 token。`stop_lan_sharing` 会立即清除 token、地址和端口。R4 的 sidecar 重新绑定、二维码渲染、Windows 防火墙授权和 IP 变化处理继续由后续集成任务接入这些状态接口。

## Local Cloud 状态

托盘状态和前端命令接口共用 Gateway/sidecar 生命周期。sidecar 退出或健康检查失败时，后续诊断流程可以更新托盘菜单状态并向 shell UI 发送桌面事件。

## Setup 凭证

`desktop_bootstrap_credentials` 仅在 Local 模式读取 `BECOUNT_DESKTOP_DATA_DIR/.desktop-bootstrap.json`，Remote 模式返回空值。`desktop_mark_setup_complete` 会原子更新文件，清除密码并标记完成，避免凭证长期留在桌面运行时接口中。

