use anyhow::Context;
use tauri::menu::{MenuBuilder, MenuItemBuilder, PredefinedMenuItem};
use tauri::tray::TrayIconBuilder;
use tauri::{AppHandle, Manager, Runtime};

pub fn install<R: Runtime>(app: &AppHandle<R>) -> anyhow::Result<()> {
    let open = MenuItemBuilder::with_id("open", "打开 BeeCount").build(app)?;
    let status = MenuItemBuilder::with_id("status", "Local Cloud 运行中")
        .enabled(false)
        .build(app)?;
    let quit = MenuItemBuilder::with_id("quit", "退出 BeeCount").build(app)?;
    let separator = PredefinedMenuItem::separator(app)?;
    let menu = MenuBuilder::new(app)
        .items(&[&open, &status, &separator, &quit])
        .build()
        .context("failed to build tray menu")?;

    TrayIconBuilder::with_id("main")
        .menu(&menu)
        .tooltip("BeeCount Desktop")
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "open" => {
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.show();
                    let _ = window.set_focus();
                }
            }
            "quit" => app.exit(0),
            _ => {}
        })
        .build(app)
        .context("failed to install tray icon")?;
    Ok(())
}
