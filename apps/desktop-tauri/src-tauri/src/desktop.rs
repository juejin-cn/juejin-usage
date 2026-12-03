use crate::sidecar::Sidecar;
use tauri::{
    menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem, Submenu},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    Emitter, Manager,
};

#[derive(Default)]
pub struct UsageState {
    sequence: std::sync::atomic::AtomicU64,
    /// True while the tray icon is a rendered compact capsule.
    compact_icon: std::sync::atomic::AtomicBool,
    items: std::sync::Mutex<Vec<CheckMenuItem<tauri::Wry>>>,
}
#[derive(Default)]
pub struct DesktopState {
    pending_settings: std::sync::Mutex<Option<String>>,
    theme: std::sync::Mutex<Option<tauri::Theme>>,
}

pub fn create_main(app: &tauri::AppHandle) -> tauri::Result<()> {
    let external_app = app.clone();
    let navigation_app = app.clone();
    let builder =
        tauri::WebviewWindowBuilder::new(app, "main", tauri::WebviewUrl::App("index.html".into()))
            .title("Juejin Usage")
            .theme(*app.state::<DesktopState>().theme.lock().unwrap())
            .inner_size(1024.0, 780.0)
            .min_inner_size(800.0, 600.0)
            .initialization_script(include_str!("bridge.js"))
            .initialization_script(include_str!("diagnostics.js"))
            .on_page_load(crate::diagnostics::page_load)
            .on_new_window(move |url, _| {
                handle_new_window(external_app.clone(), url);
                tauri::webview::NewWindowResponse::Deny
            })
            .on_navigation(move |url| crate::diagnostics::navigation(&navigation_app, "main", url));
    #[cfg(target_os = "macos")]
    let builder = builder
        .title_bar_style(tauri::TitleBarStyle::Overlay)
        .hidden_title(true);
    #[cfg(not(target_os = "macos"))]
    let builder = builder.decorations(false);
    builder.build()?;
    Ok(())
}
fn show_main_now(app: &tauri::AppHandle) -> tauri::Result<()> {
    crate::tray_popover::hide(app);
    if app.get_webview_window("main").is_none() {
        create_main(app)?;
    }
    if let Some(window) = app.get_webview_window("main") {
        window.unminimize()?;
        window.show()?;
        window.set_focus()?;
    }
    Ok(())
}
pub fn show_main(app: &tauri::AppHandle) {
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        if let Err(error) = show_main_now(&handle) {
            let _ = handle.emit("app:shell-error", error.to_string());
        }
    });
}
pub fn close_main(app: &tauri::AppHandle) -> Result<(), String> {
    use tauri_plugin_window_state::{AppHandleExt, StateFlags};
    app.save_window_state(StateFlags::SIZE | StateFlags::POSITION | StateFlags::MAXIMIZED)
        .map_err(|e| e.to_string())?;
    if let Some(window) = app.get_webview_window("main") {
        window.destroy().map_err(|e| e.to_string())?;
    }
    Ok(())
}
pub fn open_settings(app: &tauri::AppHandle, tab: &str) {
    let handle = app.clone();
    let tab = tab.to_string();
    let _ = app.run_on_main_thread(move || {
        *handle
            .state::<DesktopState>()
            .pending_settings
            .lock()
            .unwrap() = Some(tab.clone());
        if let Err(error) = show_main_now(&handle) {
            let _ = handle.emit("app:shell-error", error.to_string());
            return;
        }
        let _ = handle.emit("app:open-settings", serde_json::json!({"tab":tab}));
    });
}
#[tauri::command]
pub fn pending_settings(state: tauri::State<'_, DesktopState>) -> Option<String> {
    state.pending_settings.lock().unwrap().take()
}

pub fn install_tray(app: &tauri::AppHandle) -> tauri::Result<()> {
    let show = MenuItem::with_id(app, "show", "显示用量面板", true, None::<&str>)?;
    let settings = MenuItem::with_id(app, "settings", "设置", true, None::<&str>)?;
    let subscriptions = MenuItem::with_id(app, "subscriptions", "订阅渠道", true, None::<&str>)?;
    let sync = MenuItem::with_id(app, "sync", "立即同步", true, None::<&str>)?;
    let divider = PredefinedMenuItem::separator(app)?;
    let quit = MenuItem::with_id(app, "quit", "退出 Juejin Usage", true, None::<&str>)?;
    let prefs = app.state::<crate::pet::PetState>().snapshot();
    let pet_enabled = CheckMenuItem::with_id(
        app,
        "pet-enabled",
        "显示桌宠",
        true,
        prefs.enabled,
        None::<&str>,
    )?;
    let hawking = CheckMenuItem::with_id(
        app,
        "pet-hawking",
        "Hawking",
        true,
        prefs.selected_pet_id == "hawking",
        None::<&str>,
    )?;
    let yoyo = CheckMenuItem::with_id(
        app,
        "pet-yoyo",
        "Yoyo",
        true,
        prefs.selected_pet_id == "yoyo",
        None::<&str>,
    )?;
    let click = CheckMenuItem::with_id(
        app,
        "pet-click",
        "Click",
        true,
        prefs.selected_pet_id == "click",
        None::<&str>,
    )?;
    let pet_menu =
        Submenu::with_items(app, "桌宠", true, &[&pet_enabled, &hawking, &yoyo, &click])?;
    let notifications = CheckMenuItem::with_id(
        app,
        "notifications",
        "系统通知",
        true,
        prefs.notifications_enabled,
        None::<&str>,
    )?;
    let retry = MenuItem::with_id(app, "runtime-retry", "重试本地服务", true, None::<&str>)?;
    let updates = MenuItem::with_id(
        app,
        "updates",
        "检查更新",
        crate::updater::supported(app),
        None::<&str>,
    )?;
    let usage_enabled = CheckMenuItem::with_id(
        app,
        "usage-enabled",
        "显示今日用量",
        cfg!(target_os = "macos"),
        prefs.show_tray_usage,
        None::<&str>,
    )?;
    let usage_both = CheckMenuItem::with_id(
        app,
        "usage-both",
        "Token 和费用",
        cfg!(target_os = "macos"),
        prefs.tray_usage_mode == "both",
        None::<&str>,
    )?;
    let usage_tokens = CheckMenuItem::with_id(
        app,
        "usage-tokens",
        "仅 Token",
        cfg!(target_os = "macos"),
        prefs.tray_usage_mode == "tokens",
        None::<&str>,
    )?;
    let usage_cost = CheckMenuItem::with_id(
        app,
        "usage-cost",
        "仅费用",
        cfg!(target_os = "macos"),
        prefs.tray_usage_mode == "cost",
        None::<&str>,
    )?;
    let usage_style_single = CheckMenuItem::with_id(
        app,
        "usage-style-single",
        "单行",
        cfg!(target_os = "macos"),
        prefs.tray_usage_style != "compact",
        None::<&str>,
    )?;
    let usage_style_compact = CheckMenuItem::with_id(
        app,
        "usage-style-compact",
        "双行紧凑",
        cfg!(target_os = "macos"),
        prefs.tray_usage_style == "compact",
        None::<&str>,
    )?;
    *app.state::<UsageState>().items.lock().unwrap() = vec![
        usage_enabled.clone(),
        usage_both.clone(),
        usage_tokens.clone(),
        usage_cost.clone(),
        usage_style_single.clone(),
        usage_style_compact.clone(),
        pet_enabled.clone(),
        hawking.clone(),
        yoyo.clone(),
        click.clone(),
    ];
    let usage_divider = PredefinedMenuItem::separator(app)?;
    let usage_menu = Submenu::with_items(
        app,
        "菜单栏用量",
        cfg!(target_os = "macos"),
        &[
            &usage_enabled,
            &usage_both,
            &usage_tokens,
            &usage_cost,
            &usage_divider,
            &usage_style_single,
            &usage_style_compact,
        ],
    )?;
    let menu = Menu::with_items(
        app,
        &[
            &show,
            &settings,
            &subscriptions,
            &sync,
            &pet_menu,
            &notifications,
            &usage_menu,
            &retry,
            &updates,
            &divider,
            &quit,
        ],
    )?;
    #[cfg(target_os = "macos")]
    let icon = tauri::image::Image::from_bytes(include_bytes!("../icons/tray-template.png"))?;
    #[cfg(not(target_os = "macos"))]
    let icon = app.default_window_icon().expect("bundled icon").clone();
    TrayIconBuilder::with_id("main")
        .icon(icon)
        .icon_as_template(cfg!(target_os = "macos"))
        .tooltip("Juejin Usage")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(move |app, event| match event.id.as_ref() {
            "show" | "pet-show-main" => show_main(app),
            "pet-hide" => {
                if let Err(message) = crate::pet::set_enabled(app, false) {
                    let _ = app.emit("app:shell-error", message);
                }
            }
            "pet-open-settings" => {
                open_settings(app, "pet");
            }
            "usage-enabled"
            | "usage-both"
            | "usage-tokens"
            | "usage-cost"
            | "usage-style-single"
            | "usage-style-compact" => {
                let id = event.id.as_ref();
                let result = app.state::<crate::pet::PetState>().update(|prefs| {
                    if id == "usage-enabled" {
                        prefs.show_tray_usage = !prefs.show_tray_usage;
                    } else if let Some(style) = id.strip_prefix("usage-style-") {
                        prefs.tray_usage_style = style.into();
                    } else {
                        prefs.tray_usage_mode = id.strip_prefix("usage-").unwrap().into();
                    }
                });
                match result {
                    Ok(prefs) => {
                        let _ = usage_enabled.set_checked(prefs.show_tray_usage);
                        let _ = usage_both.set_checked(prefs.tray_usage_mode == "both");
                        let _ = usage_tokens.set_checked(prefs.tray_usage_mode == "tokens");
                        let _ = usage_cost.set_checked(prefs.tray_usage_mode == "cost");
                        let _ = usage_style_single.set_checked(prefs.tray_usage_style != "compact");
                        let _ =
                            usage_style_compact.set_checked(prefs.tray_usage_style == "compact");
                        refresh_usage(app.clone());
                    }
                    Err(message) => {
                        let _ = app.emit("app:shell-error", message);
                    }
                }
            }
            "pet-enabled" => {
                let enabled = !app.state::<crate::pet::PetState>().snapshot().enabled;
                if let Err(message) = crate::pet::set_enabled(app, enabled) {
                    let _ = app.emit("app:shell-error", message);
                }
                let _ =
                    pet_enabled.set_checked(app.state::<crate::pet::PetState>().snapshot().enabled);
            }
            "pet-hawking" | "pet-yoyo" | "pet-click" => {
                let id = event.id.as_ref().strip_prefix("pet-").unwrap();
                if let Err(message) = crate::pet::select(app, id) {
                    let _ = app.emit("app:shell-error", message);
                }
                let selected = app
                    .state::<crate::pet::PetState>()
                    .snapshot()
                    .selected_pet_id;
                let _ = hawking.set_checked(selected == "hawking");
                let _ = yoyo.set_checked(selected == "yoyo");
                let _ = click.set_checked(selected == "click");
            }
            "notifications" => {
                let enabled = !app
                    .state::<crate::pet::PetState>()
                    .snapshot()
                    .notifications_enabled;
                if let Err(message) = crate::pet::set_notifications(app, enabled) {
                    let _ = app.emit("app:shell-error", message);
                }
                let _ = notifications.set_checked(
                    app.state::<crate::pet::PetState>()
                        .snapshot()
                        .notifications_enabled,
                );
            }
            "updates" => {
                show_main(app);
                let app = app.clone();
                tauri::async_runtime::spawn(async move {
                    let _ = crate::updater::update_check(
                        app.clone(),
                        app.state::<crate::updater::UpdateState>(),
                    )
                    .await;
                });
            }
            "runtime-retry" => {
                show_main(app);
                if let Err(message) = app.state::<Sidecar>().retry(app.clone()) {
                    let _ = app.emit("app:shell-error", message);
                }
            }
            "settings" | "subscriptions" => {
                show_main(app);
                let tab = if event.id.as_ref() == "subscriptions" {
                    "subscription"
                } else {
                    "sync"
                };
                open_settings(app, tab);
            }
            "sync" => {
                let app = app.clone();
                tauri::async_runtime::spawn(async move {
                    let result = async {
                        let sidecar = app.state::<Sidecar>();
                        let port = sidecar.port().await?;
                        let response = app
                            .state::<reqwest::Client>()
                            .post(format!(
                                "http://127.0.0.1:{port}/functions/tud-trigger-sync"
                            ))
                            .json(&serde_json::json!({}))
                            .send()
                            .await
                            .map_err(|e| e.to_string())?;
                        let status = response.status().as_u16();
                        let body: serde_json::Value =
                            response.json().await.map_err(|e| e.to_string())?;
                        if !sync_succeeded(status, &body) {
                            return Err("同步失败，请在面板中重试".to_string());
                        }
                        Ok::<(), String>(())
                    }
                    .await;
                    if result.is_err() {
                        crate::pet::notify(
                            &app,
                            "同步失败",
                            "请打开面板检查本地服务或数据源状态。",
                        );
                    }
                    let _ = app.emit(
                        "app:sync-result",
                        serde_json::json!({"ok":result.is_ok(), "message": result.err()}),
                    );
                });
            }
            "quit" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                rect,
                ..
            } = event
            {
                #[cfg(target_os = "macos")]
                if let Err(message) = crate::tray_popover::toggle(tray.app_handle(), rect) {
                    eprintln!("托盘浮层显示失败: {message}");
                    let _ = tray.app_handle().emit("app:shell-error", message);
                }
                #[cfg(not(target_os = "macos"))]
                {
                    let _ = rect;
                    show_main(tray.app_handle());
                }
            }
        })
        .build(app)?;
    #[cfg(target_os = "macos")]
    {
        let app = app.clone();
        std::thread::spawn(move || loop {
            refresh_usage(app.clone());
            std::thread::sleep(std::time::Duration::from_secs(30));
        });
    }
    Ok(())
}

#[tauri::command]
pub fn window_action(app: tauri::AppHandle, action: String) -> Result<(), String> {
    if action == "show" {
        show_main(&app);
        return Ok(());
    }
    if action == "hide-popover" {
        crate::tray_popover::hide(&app);
        return Ok(());
    }
    let window = app.get_webview_window("main").ok_or("Window unavailable")?;
    match action.as_str() {
        "hide-popover" => {
            crate::tray_popover::hide(&app);
            return Ok(());
        }
        "drag" => window.start_dragging(),
        "minimize" => window.minimize(),
        "maximize" => {
            if window.is_maximized().map_err(|e| e.to_string())? {
                window.unmaximize()
            } else {
                window.maximize()
            }
        }
        "hide" => {
            return close_main(&app);
        }
        "show" => {
            show_main(&app);
            return Ok(());
        }
        "quit" => {
            app.exit(0);
            return Ok(());
        }
        _ => return Err("Unknown window action".into()),
    }
    .map_err(|e| e.to_string())
}

fn sync_succeeded(status: u16, body: &serde_json::Value) -> bool {
    (200..300).contains(&status) && body["success"] == true && body["data"]["ok"] == true
}

pub fn parse_theme(mode: &str) -> Result<Option<tauri::Theme>, String> {
    match mode {
        "light" => Ok(Some(tauri::Theme::Light)),
        "dark" => Ok(Some(tauri::Theme::Dark)),
        "system" => Ok(None),
        _ => Err("Invalid theme mode".into()),
    }
}

#[tauri::command]
pub fn theme_set(app: tauri::AppHandle, mode: String) -> Result<(), String> {
    let theme = parse_theme(&mode)?;
    *app.state::<DesktopState>().theme.lock().unwrap() = theme;
    for window in app.webview_windows().values() {
        // The transparent pet has fixed artwork, not themed application chrome.
        if window.label() == "pet" {
            continue;
        }
        window.set_theme(theme).map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{compact_tokens, parse_theme, sync_succeeded, usage_title};
    #[test]
    fn tray_does_not_report_failed_sync_as_success() {
        assert!(sync_succeeded(
            200,
            &serde_json::json!({"success":true,"data":{"ok":true}})
        ));
        assert!(!sync_succeeded(
            200,
            &serde_json::json!({"success":true,"data":{"ok":false}})
        ));
        assert!(!sync_succeeded(
            500,
            &serde_json::json!({"success":true,"data":{"ok":true}})
        ));
    }

    #[test]
    fn menu_bar_usage_matches_electron_formats_and_modes() {
        let body = serde_json::json!({"todayTokens": 1500, "todayCostUsd": 0.005});
        assert_eq!(usage_title(&body, "both"), "1.5K Token · <$0.01");
        assert_eq!(usage_title(&body, "tokens"), "1.5K Token");
        assert_eq!(usage_title(&body, "cost"), "<$0.01");
        assert_eq!(
            usage_title(
                &serde_json::json!({"todayTokens": 0, "todayCostUsd": 0}),
                "both"
            ),
            "0 Token · $0.00"
        );
        assert_eq!(compact_tokens(1e6), "1M");
        assert_eq!(compact_tokens(-1.0), "0");
    }

    #[test]
    fn system_mode_releases_native_override() {
        assert!(parse_theme("system").unwrap().is_none());
        assert_eq!(parse_theme("dark").unwrap(), Some(tauri::Theme::Dark));
        assert_eq!(parse_theme("light").unwrap(), Some(tauri::Theme::Light));
        assert!(parse_theme("auto").is_err());
    }
}

fn compact_tokens(tokens: f64) -> String {
    let tokens = if tokens.is_finite() {
        tokens.max(0.0)
    } else {
        0.0
    };
    for (scale, suffix) in [(1e9, "B"), (1e6, "M"), (1e3, "K")] {
        if tokens >= scale {
            return format!(
                "{}{}",
                format!("{:.1}", tokens / scale).trim_end_matches(".0"),
                suffix
            );
        }
    }
    format!("{tokens:.0}")
}
fn usage_title(body: &serde_json::Value, mode: &str) -> String {
    let tokens = format!(
        "{} Token",
        compact_tokens(body["todayTokens"].as_f64().unwrap_or(0.0))
    );
    let cost = body["todayCostUsd"].as_f64().unwrap_or(0.0).max(0.0);
    let cost = if cost > 0.0 && cost < 0.01 {
        "<$0.01".into()
    } else {
        format!("${cost:.2}")
    };
    match mode {
        "tokens" => tokens,
        "cost" => cost,
        _ => format!("{tokens} · {cost}"),
    }
}
#[cfg(target_os = "macos")]
fn default_tray_icon() -> Option<tauri::image::Image<'static>> {
    tauri::image::Image::from_bytes(include_bytes!("../icons/tray-template.png")).ok()
}

#[cfg(target_os = "macos")]
fn restore_default_icon<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    tray: &tauri::tray::TrayIcon<R>,
) {
    if app
        .state::<UsageState>()
        .compact_icon
        .swap(false, std::sync::atomic::Ordering::SeqCst)
    {
        if let Some(icon) = default_tray_icon() {
            let _ = tray.set_icon_with_as_template(Some(icon), true);
        }
    }
}

#[cfg(target_os = "macos")]
fn clear_tray_usage(app: &tauri::AppHandle) {
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        if let Some(tray) = handle.tray_by_id("main") {
            restore_default_icon(&handle, &tray);
            let _ = tray.set_title(None::<&str>);
        }
    });
}

#[cfg(target_os = "macos")]
fn apply_single_line_usage(app: &tauri::AppHandle, title: String) {
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        // A menu change may have landed while the request was in flight.
        let prefs = handle.state::<crate::pet::PetState>().snapshot();
        if !prefs.show_tray_usage || prefs.tray_usage_style == "compact" {
            return;
        }
        if let Some(tray) = handle.tray_by_id("main") {
            restore_default_icon(&handle, &tray);
            let _ = tray.set_title(Some(title));
        }
    });
}

#[cfg(target_os = "macos")]
fn apply_compact_usage(app: &tauri::AppHandle, lines: (String, String)) {
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        let prefs = handle.state::<crate::pet::PetState>().snapshot();
        if !prefs.show_tray_usage || prefs.tray_usage_style != "compact" {
            return;
        }
        let Some(tray) = handle.tray_by_id("main") else {
            return;
        };
        match crate::tray_compact::render_png(&lines.0, &lines.1) {
            Ok(png) => match tauri::image::Image::from_bytes(&png) {
                Ok(image) => {
                    let _ = tray.set_title(None::<&str>);
                    let _ = tray.set_icon_with_as_template(Some(image), true);
                    handle
                        .state::<UsageState>()
                        .compact_icon
                        .store(true, std::sync::atomic::Ordering::SeqCst);
                }
                Err(error) => eprintln!("菜单栏紧凑图标解码失败: {error}"),
            },
            Err(error) => eprintln!("菜单栏紧凑样式渲染失败: {error}"),
        }
    });
}

pub(crate) fn refresh_usage(app: tauri::AppHandle) {
    let prefs = app.state::<crate::pet::PetState>().snapshot();
    let items = app.state::<UsageState>().items.lock().unwrap().clone();
    for (item, checked) in items.iter().zip([
        prefs.show_tray_usage,
        prefs.tray_usage_mode == "both",
        prefs.tray_usage_mode == "tokens",
        prefs.tray_usage_mode == "cost",
        prefs.tray_usage_style != "compact",
        prefs.tray_usage_style == "compact",
        prefs.enabled,
        prefs.selected_pet_id == "hawking",
        prefs.selected_pet_id == "yoyo",
        prefs.selected_pet_id == "click",
    ]) {
        let _ = item.set_checked(checked);
    }
    let sequence = app
        .state::<UsageState>()
        .sequence
        .fetch_add(1, std::sync::atomic::Ordering::SeqCst)
        + 1;
    #[cfg(target_os = "macos")]
    tauri::async_runtime::spawn(async move {
        let prefs = app.state::<crate::pet::PetState>().snapshot();
        if !prefs.show_tray_usage {
            clear_tray_usage(&app);
            return;
        }
        let result = async {
            let port = app.state::<Sidecar>().port().await?;
            let response = app
                .state::<reqwest::Client>()
                .get(format!(
                    "http://127.0.0.1:{port}/functions/tud-usage-summary"
                ))
                .send()
                .await
                .map_err(|e| e.to_string())?;
            if !response.status().is_success() {
                return Err("用量读取失败".into());
            }
            let body: serde_json::Value = response.json().await.map_err(|e| e.to_string())?;
            if body["success"] != true {
                return Err("用量读取失败".into());
            }
            Ok::<_, String>(body)
        }
        .await;
        if app
            .state::<UsageState>()
            .sequence
            .load(std::sync::atomic::Ordering::SeqCst)
            != sequence
        {
            return;
        }
        // Read preferences again: a delayed request must not undo a menu change.
        let prefs = app.state::<crate::pet::PetState>().snapshot();
        if !prefs.show_tray_usage {
            clear_tray_usage(&app);
            return;
        }
        let compact = prefs.tray_usage_style == "compact";
        match result {
            Ok(body) => {
                if compact {
                    apply_compact_usage(
                        &app,
                        crate::tray_compact::usage_lines(&body["data"], &prefs.tray_usage_mode),
                    );
                } else {
                    apply_single_line_usage(
                        &app,
                        usage_title(&body["data"], &prefs.tray_usage_mode),
                    );
                }
            }
            Err(_) => {
                if compact {
                    apply_compact_usage(&app, ("—".into(), "暂不可用".into()));
                } else {
                    apply_single_line_usage(&app, "用量暂不可用".into());
                }
            }
        }
    });
    #[cfg(not(target_os = "macos"))]
    let _ = (app, sequence);
}

// Native target=_blank requests are separate from window.open() and may never
// reach a document bubble listener (e.g. React Aria's Link inside a modal).
pub(crate) fn handle_new_window(app: tauri::AppHandle, url: url::Url) {
    if !is_external_window_url(&url) {
        return;
    }
    tauri::async_runtime::spawn(async move {
        if let Err(message) = crate::open_external(
            app.clone(),
            url.to_string(),
            app.state::<Sidecar>(),
            app.state::<reqwest::Client>(),
        )
        .await
        {
            let _ = app.emit("app:shell-error", message);
        }
    });
}

fn is_external_window_url(url: &url::Url) -> bool {
    matches!(url.scheme(), "http" | "https") && url.host_str() != Some("tauri.localhost")
}
#[cfg(test)]
mod external_link_tests {
    use super::is_external_window_url;
    #[test]
    fn new_window_fallback_routes_web_links_but_never_local_views_or_files() {
        for href in [
            "https://github.com/juejin-cn/juejin-usage/issues/new",
            "https://lf3-cdn-tos.draftstatic.com/obj/ies-hotsoon-draft/juejin/policy.html",
        ] {
            assert!(is_external_window_url(&url::Url::parse(href).unwrap()));
        }
        for href in [
            "tauri://localhost/dashboard",
            "http://tauri.localhost/dashboard",
            "file:///tmp/local.html",
            "javascript:alert(1)",
        ] {
            assert!(!is_external_window_url(&url::Url::parse(href).unwrap()));
        }
    }
}
