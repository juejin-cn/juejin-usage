use crate::sidecar::Sidecar;
use std::{
    sync::atomic::{AtomicBool, Ordering},
    time::{Duration, Instant},
};
use tauri::{
    menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem, Submenu},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    Emitter, Manager,
};

const MAIN_IDLE_LIFETIME: Duration = Duration::from_secs(15 * 60);

#[derive(Default)]
pub struct UsageState {
    sequence: std::sync::atomic::AtomicU64,
    items: std::sync::Mutex<Vec<CheckMenuItem<tauri::Wry>>>,
}
#[derive(Default)]
pub struct DesktopState {
    pending_settings: std::sync::Mutex<Option<String>>,
    theme: std::sync::Mutex<Option<tauri::Theme>>,
    main_hidden_at: std::sync::Mutex<Option<Instant>>,
    main_cleanup_scheduled: AtomicBool,
}

fn main_cleanup_delay(hidden_at: Option<Instant>, now: Instant) -> Option<Duration> {
    hidden_at.map(|hidden| MAIN_IDLE_LIFETIME.saturating_sub(now.saturating_duration_since(hidden)))
}

fn schedule_main_cleanup(app: &tauri::AppHandle, delay: Duration) {
    if app
        .state::<DesktopState>()
        .main_cleanup_scheduled
        .swap(true, Ordering::SeqCst)
    {
        return;
    }
    let handle = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(delay);
        let ui = handle.clone();
        if handle
            .run_on_main_thread(move || {
                ui.state::<DesktopState>()
                    .main_cleanup_scheduled
                    .store(false, Ordering::SeqCst);
                let hidden_at = *ui
                    .state::<DesktopState>()
                    .main_hidden_at
                    .lock()
                    .unwrap_or_else(|e| e.into_inner());
                let Some(remaining) = main_cleanup_delay(hidden_at, Instant::now()) else {
                    return;
                };
                let Some(window) = ui.get_webview_window("main") else {
                    return;
                };
                if window.is_visible().unwrap_or(true) {
                    return;
                }
                if remaining.is_zero() {
                    if let Err(error) = window.destroy() {
                        eprintln!("释放闲置主窗口失败: {error}");
                    }
                } else {
                    // Hidden again after reopening: honor the new hide timestamp.
                    schedule_main_cleanup(&ui, remaining);
                }
            })
            .is_err()
        {
            handle
                .state::<DesktopState>()
                .main_cleanup_scheduled
                .store(false, Ordering::SeqCst);
        }
    });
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
    *app
        .state::<DesktopState>()
        .main_hidden_at
        .lock()
        .unwrap_or_else(|e| e.into_inner()) = None;
    if app.get_webview_window("main").is_none() {
        create_main(app)?;
    }
    if let Some(window) = app.get_webview_window("main") {
        window.unminimize()?;
        window.show()?;
        window.set_focus()?;
    }
    crate::app_settings::apply_dock_visibility(app, true);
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
        window.hide().map_err(|e| e.to_string())?;
        *app
            .state::<DesktopState>()
            .main_hidden_at
            .lock()
            .unwrap_or_else(|e| e.into_inner()) = Some(Instant::now());
        schedule_main_cleanup(app, MAIN_IDLE_LIFETIME);
    }
    crate::app_settings::apply_dock_visibility(app, false);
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
    let usage_style_stacked = CheckMenuItem::with_id(
        app,
        "usage-style-stacked",
        "费用在上",
        cfg!(target_os = "macos"),
        prefs.tray_usage_style != "compact",
        None::<&str>,
    )?;
    let usage_style_compact = CheckMenuItem::with_id(
        app,
        "usage-style-compact",
        "Token 在上",
        cfg!(target_os = "macos"),
        prefs.tray_usage_style == "compact",
        None::<&str>,
    )?;
    let usage_chinese_units = CheckMenuItem::with_id(
        app,
        "usage-chinese-units",
        "中文单位（万/亿）",
        cfg!(target_os = "macos"),
        prefs.tray_usage_chinese_units,
        None::<&str>,
    )?;
    *app.state::<UsageState>().items.lock().unwrap() = vec![
        usage_enabled.clone(),
        usage_both.clone(),
        usage_tokens.clone(),
        usage_cost.clone(),
        usage_style_stacked.clone(),
        usage_style_compact.clone(),
        usage_chinese_units.clone(),
        pet_enabled.clone(),
        hawking.clone(),
        yoyo.clone(),
        click.clone(),
    ];
    let usage_menu = Submenu::with_items(
        app,
        "菜单栏用量",
        cfg!(target_os = "macos"),
        &[
            &usage_enabled,
            &usage_both,
            &usage_tokens,
            &usage_cost,
            &usage_style_stacked,
            &usage_style_compact,
            &usage_chinese_units,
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
    let icon = tauri::image::Image::from_bytes(TRAY_ICON_PNG)?;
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
            | "usage-style-stacked"
            | "usage-style-compact"
            | "usage-chinese-units" => {
                let result = app.state::<crate::pet::PetState>().update(|prefs| {
                    match event.id.as_ref() {
                        "usage-enabled" => prefs.show_tray_usage = !prefs.show_tray_usage,
                        "usage-style-stacked" => prefs.tray_usage_style = "stacked".into(),
                        "usage-style-compact" => prefs.tray_usage_style = "compact".into(),
                        "usage-chinese-units" => {
                            prefs.tray_usage_chinese_units = !prefs.tray_usage_chinese_units
                        }
                        id => {
                            if let Some(mode) = id.strip_prefix("usage-") {
                                prefs.tray_usage_mode = mode.into();
                            }
                        }
                    }
                });
                match result {
                    Ok(prefs) => {
                        let _ = usage_enabled.set_checked(prefs.show_tray_usage);
                        let _ = usage_both.set_checked(prefs.tray_usage_mode == "both");
                        let _ = usage_tokens.set_checked(prefs.tray_usage_mode == "tokens");
                        let _ = usage_cost.set_checked(prefs.tray_usage_mode == "cost");
                        let _ = usage_style_stacked.set_checked(prefs.tray_usage_style != "compact");
                        let _ = usage_style_compact.set_checked(prefs.tray_usage_style == "compact");
                        let _ = usage_chinese_units.set_checked(prefs.tray_usage_chinese_units);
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
                let Some(id) = event.id.as_ref().strip_prefix("pet-") else {
                    return;
                };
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
                    let _ = crate::updater::run_update_check(
                        app.clone(),
                        app.state::<crate::updater::UpdateState>(),
                    )
                    .await;
                });
            }
            "runtime-retry" => {
                show_main(app);
                let app = app.clone();
                tauri::async_runtime::spawn(async move {
                    let retry_app = app.clone();
                    let result = tauri::async_runtime::spawn_blocking(move || {
                        retry_app.state::<Sidecar>().retry(retry_app.clone())
                    })
                    .await;
                    match result {
                        Ok(Ok(())) => {}
                        Ok(Err(message)) => {
                            let _ = app.emit("app:shell-error", message);
                        }
                        Err(error) => {
                            let _ = app.emit("app:shell-error", error.to_string());
                        }
                    }
                });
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
                        crate::desktop_widgets::mark_native_widget_snapshot_failed(
                            result.as_ref().err().cloned(),
                        );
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
    use super::{
        compact_tokens, compact_tokens_zh, parse_theme, sync_succeeded, usage_display,
        TrayUsageDisplay,
    };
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
    fn menu_bar_usage_matches_formats_and_modes() {
        let body = serde_json::json!({"todayTokens": 1500, "todayCostUsd": 0.005});
        // Default: cost over tokens, Latin units.
        assert_eq!(
            usage_display(&body, "both", "stacked", false),
            TrayUsageDisplay::Stacked {
                top: "<$0.01".into(),
                bottom: "1.5K".into(),
            }
        );
        assert_eq!(
            usage_display(&body, "tokens", "stacked", false),
            TrayUsageDisplay::Single("1.5K".into())
        );
        assert_eq!(
            usage_display(&body, "cost", "stacked", false),
            TrayUsageDisplay::Single("<$0.01".into())
        );
        assert_eq!(compact_tokens(1e6), "1M");
        assert_eq!(compact_tokens(3.9e9), "3.9B");
        assert_eq!(compact_tokens(1.25e12), "1.2T");
        assert_eq!(compact_tokens(-1.0), "0");

        // Order swap only.
        assert_eq!(
            usage_display(&body, "both", "compact", false),
            TrayUsageDisplay::Stacked {
                top: "1.5K".into(),
                bottom: "<$0.01".into(),
            }
        );

        // Chinese units only (order unchanged).
        assert_eq!(
            usage_display(
                &serde_json::json!({"todayTokens": 200_000_000, "todayCostUsd": 1.2}),
                "both",
                "stacked",
                true
            ),
            TrayUsageDisplay::Stacked {
                top: "$1.20".into(),
                bottom: "2亿".into(),
            }
        );

        // Both options together.
        assert_eq!(
            usage_display(
                &serde_json::json!({"todayTokens": 200_000_000, "todayCostUsd": 1.2}),
                "both",
                "compact",
                true
            ),
            TrayUsageDisplay::Stacked {
                top: "2亿".into(),
                bottom: "$1.20".into(),
            }
        );
        assert_eq!(compact_tokens_zh(12_345.0), "1.2万");
        assert_eq!(compact_tokens_zh(99_999_999.0), "1亿");
        assert_eq!(compact_tokens_zh(1.2e12), "1.2万亿");
    }

    #[test]
    fn system_mode_releases_native_override() {
        assert!(parse_theme("system").unwrap().is_none());
        assert_eq!(parse_theme("dark").unwrap(), Some(tauri::Theme::Dark));
        assert_eq!(parse_theme("light").unwrap(), Some(tauri::Theme::Light));
        assert!(parse_theme("auto").is_err());
    }
}

#[cfg(target_os = "macos")]
const TRAY_ICON_PNG: &[u8] = include_bytes!("../icons/tray-template.png");

#[derive(Debug, Clone, PartialEq, Eq)]
enum TrayUsageDisplay {
    Single(String),
    Stacked { top: String, bottom: String },
}

fn compact_tokens(tokens: f64) -> String {
    let tokens = if tokens.is_finite() {
        tokens.max(0.0)
    } else {
        0.0
    };
    for (scale, suffix) in [(1e12, "T"), (1e9, "B"), (1e6, "M"), (1e3, "K")] {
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

/// Fold large counts into Chinese units (万/亿), independent of row order.
fn compact_tokens_zh(tokens: f64) -> String {
    let tokens = if tokens.is_finite() {
        tokens.max(0.0)
    } else {
        0.0
    };
    let (mut value, mut unit) = if tokens >= 1e8 {
        (tokens / 1e8, "亿")
    } else if tokens >= 1e4 {
        (tokens / 1e4, "万")
    } else {
        return format!("{tokens:.0}");
    };
    // 99,999,999 must read as 1亿, not 10000万.
    value = ((value * 10.0).round()) / 10.0;
    if value >= 10000.0 {
        value = ((value / 10000.0) * 10.0).round() / 10.0;
        unit = if unit == "亿" { "万亿" } else { "亿" };
    }
    let number = if value >= 1000.0 {
        format!("{value:.0}")
    } else {
        format!("{value:.1}").trim_end_matches(".0").to_string()
    };
    format!("{number}{unit}")
}

fn format_usage_cost(cost: f64) -> String {
    let cost = if cost.is_finite() {
        cost.max(0.0)
    } else {
        0.0
    };
    if cost > 0.0 && cost < 0.01 {
        "<$0.01".into()
    } else {
        format!("${cost:.2}")
    }
}

/// `stacked` = cost over tokens; `compact` = tokens over cost.
/// `chinese_units` independently switches Token folding to 万/亿.
fn usage_display(
    body: &serde_json::Value,
    mode: &str,
    style: &str,
    chinese_units: bool,
) -> TrayUsageDisplay {
    let cost = format_usage_cost(body["todayCostUsd"].as_f64().unwrap_or(0.0));
    let raw_tokens = body["todayTokens"].as_f64().unwrap_or(0.0);
    let tokens = if chinese_units {
        compact_tokens_zh(raw_tokens)
    } else {
        compact_tokens(raw_tokens)
    };
    match mode {
        "tokens" => TrayUsageDisplay::Single(tokens),
        "cost" => TrayUsageDisplay::Single(cost),
        _ if style == "compact" => TrayUsageDisplay::Stacked {
            top: tokens,
            bottom: cost,
        },
        _ => TrayUsageDisplay::Stacked {
            top: cost,
            bottom: tokens,
        },
    }
}

#[cfg(target_os = "macos")]
fn render_stacked_tray_icon(
    top_line: &str,
    bottom_line: &str,
) -> Result<tauri::image::Image<'static>, String> {
    use objc2::{runtime::AnyObject, AnyThread};
    use objc2_app_kit::{
        NSAttributedStringNSStringDrawing, NSBitmapFormat, NSBitmapImageRep,
        NSCalibratedRGBColorSpace, NSColor, NSCompositingOperation, NSFont, NSFontAttributeName,
        NSFontWeightSemibold, NSForegroundColorAttributeName, NSGraphicsContext, NSImage,
    };
    use objc2_core_foundation::{CGPoint, CGRect, CGSize};
    use objc2_foundation::{NSAttributedString, NSData, NSDictionary, NSString};

    const SCALE: f64 = 2.0;
    const ICON_PT: f64 = 18.0;
    const GAP_PT: f64 = 5.0;
    const RIGHT_PAD_PT: f64 = 1.0;
    const FONT_SIZE_PT: f64 = 9.0;
    const LINE_GAP_PT: f64 = 2.0;

    unsafe {
        let font = NSFont::monospacedSystemFontOfSize_weight(FONT_SIZE_PT, NSFontWeightSemibold);
        let color = NSColor::blackColor();
        let font_obj: &AnyObject = &*(&*font as *const NSFont as *const AnyObject);
        let color_obj: &AnyObject = &*(&*color as *const NSColor as *const AnyObject);
        let attrs = NSDictionary::from_slices(
            &[NSFontAttributeName, NSForegroundColorAttributeName],
            &[font_obj, color_obj],
        );

        let top_attr = NSAttributedString::initWithString_attributes(
            NSAttributedString::alloc(),
            &NSString::from_str(top_line),
            Some(&attrs),
        );
        let bottom_attr = NSAttributedString::initWithString_attributes(
            NSAttributedString::alloc(),
            &NSString::from_str(bottom_line),
            Some(&attrs),
        );

        let top_size = top_attr.size();
        let bottom_size = bottom_attr.size();
        let text_width = top_size.width.max(bottom_size.width).ceil();
        let width_pt = ICON_PT + GAP_PT + text_width + RIGHT_PAD_PT;
        let width_px = (width_pt * SCALE).ceil() as usize;
        let height_px = (ICON_PT * SCALE).round() as usize;

        let rep = NSBitmapImageRep::initWithBitmapDataPlanes_pixelsWide_pixelsHigh_bitsPerSample_samplesPerPixel_hasAlpha_isPlanar_colorSpaceName_bitmapFormat_bytesPerRow_bitsPerPixel(
            NSBitmapImageRep::alloc(),
            std::ptr::null_mut(),
            width_px as isize,
            height_px as isize,
            8,
            4,
            true,
            false,
            NSCalibratedRGBColorSpace,
            NSBitmapFormat(0),
            (width_px * 4) as isize,
            32,
        )
        .ok_or_else(|| "failed to allocate NSBitmapImageRep".to_string())?;
        rep.setSize(CGSize::new(width_pt, ICON_PT));

        let ctx = NSGraphicsContext::graphicsContextWithBitmapImageRep(&rep)
            .ok_or_else(|| "failed to create NSGraphicsContext".to_string())?;
        let previous = NSGraphicsContext::currentContext();
        NSGraphicsContext::setCurrentContext(Some(&ctx));

        let icon_data = NSData::with_bytes(TRAY_ICON_PNG);
        if let Some(icon_image) = NSImage::initWithData(NSImage::alloc(), &icon_data) {
            icon_image.drawInRect_fromRect_operation_fraction(
                CGRect::new(CGPoint::new(0.0, 0.0), CGSize::new(ICON_PT, ICON_PT)),
                CGRect::new(CGPoint::new(0.0, 0.0), CGSize::new(0.0, 0.0)),
                NSCompositingOperation::SourceOver,
                1.0,
            );
        }

        let cap = font.capHeight();
        let desc = font.descender();
        let block_height = cap * 2.0 + LINE_GAP_PT;
        let bottom_baseline = ((ICON_PT - block_height) / 2.0).max(0.5);
        let top_baseline = bottom_baseline + cap + LINE_GAP_PT;
        let text_x = ICON_PT + GAP_PT;

        top_attr.drawAtPoint(CGPoint::new(text_x, top_baseline + desc));
        bottom_attr.drawAtPoint(CGPoint::new(text_x, bottom_baseline + desc));

        ctx.flushGraphics();
        NSGraphicsContext::setCurrentContext(previous.as_deref());

        let ptr = rep.bitmapData();
        if ptr.is_null() {
            return Err("NSBitmapImageRep bitmapData is null".into());
        }
        let byte_len = width_px * height_px * 4;
        let mut rgba = std::slice::from_raw_parts(ptr, byte_len).to_vec();
        for pixel in rgba.chunks_exact_mut(4) {
            let alpha = pixel[3] as u16;
            if alpha > 0 && alpha < 255 {
                pixel[0] = ((pixel[0] as u16 * 255) / alpha).min(255) as u8;
                pixel[1] = ((pixel[1] as u16 * 255) / alpha).min(255) as u8;
                pixel[2] = ((pixel[2] as u16 * 255) / alpha).min(255) as u8;
            }
        }
        Ok(tauri::image::Image::new_owned(
            rgba,
            width_px as u32,
            height_px as u32,
        ))
    }
}

#[cfg(target_os = "macos")]
fn apply_tray_display(app: &tauri::AppHandle, display: Option<TrayUsageDisplay>) {
    let app_handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        let Some(tray) = app_handle.tray_by_id("main") else {
            return;
        };
        let restore_default_icon = || {
            if let Ok(icon) = tauri::image::Image::from_bytes(TRAY_ICON_PNG) {
                let _ = tray.set_icon(Some(icon));
                let _ = tray.set_icon_as_template(true);
            }
        };
        match display {
            None => {
                restore_default_icon();
                let _ = tray.set_title(None::<&str>);
            }
            Some(TrayUsageDisplay::Single(title)) => {
                restore_default_icon();
                let _ = tray.set_title(Some(format!(" {title}")));
            }
            Some(TrayUsageDisplay::Stacked { top, bottom }) => {
                match render_stacked_tray_icon(&top, &bottom) {
                    Ok(image) => {
                        let _ = tray.set_icon(Some(image));
                        let _ = tray.set_icon_as_template(true);
                        let _ = tray.set_title(None::<&str>);
                    }
                    Err(_) => {
                        restore_default_icon();
                        let _ = tray.set_title(Some(format!(" {top} · {bottom}")));
                    }
                }
            }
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
        prefs.tray_usage_chinese_units,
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
            apply_tray_display(&app, None);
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
        let display = if !prefs.show_tray_usage {
            None
        } else {
            Some(match result {
                Ok(body) => usage_display(
                    &body["data"],
                    &prefs.tray_usage_mode,
                    &prefs.tray_usage_style,
                    prefs.tray_usage_chinese_units,
                ),
                Err(_) => TrayUsageDisplay::Single("用量暂不可用".into()),
            })
        };
        apply_tray_display(&app, display);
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
        if let Err(message) = crate::open_external_url(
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
    use super::{is_external_window_url, main_cleanup_delay, MAIN_IDLE_LIFETIME};
    use std::time::{Duration, Instant};

    #[test]
    fn main_window_cleanup_waits_for_idle_lifetime_and_cancels_when_shown() {
        let hidden = Instant::now();
        assert_eq!(main_cleanup_delay(None, hidden), None);
        assert_eq!(
            main_cleanup_delay(Some(hidden), hidden + Duration::from_secs(60)),
            Some(MAIN_IDLE_LIFETIME - Duration::from_secs(60))
        );
        assert_eq!(
            main_cleanup_delay(Some(hidden), hidden + MAIN_IDLE_LIFETIME),
            Some(Duration::ZERO)
        );
    }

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
