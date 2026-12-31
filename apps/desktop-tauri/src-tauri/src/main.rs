#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
mod gateway_vault;
mod app_settings;
mod desktop;
mod desktop_widgets;
mod diagnostics;
mod native_daily;
mod notch_receipt;
mod pet;
mod sidecar;
mod supervisor;
mod tray_popover;
mod updater;
use serde::{Deserialize, Serialize};
use sidecar::Sidecar;
use std::time::Duration;
use tauri::{Emitter, Manager, State};
use tauri_plugin_opener::OpenerExt;

#[derive(Deserialize)]
struct ApiRequest {
    path: String,
    method: String,
    body: Option<String>,
}
#[derive(Serialize)]
struct ApiResponse {
    status: u16,
    body: String,
}

// Accept only the existing local API contract, never an arbitrary proxy URL.
fn validate_path(path: &str) -> bool {
    let pathname = path.split('?').next().unwrap_or_default();
    (pathname == "/health" || pathname.starts_with("/functions/tud-"))
        && !path.contains(['\\', '#', '\r', '\n'])
        && !pathname.contains("..")
        && !pathname.contains("//")
        && !pathname.contains('%')
        && !pathname.split('/').any(|part| part == ".." || part == ".")
}

fn validate_pet_request(method: &str, path: &str) -> bool {
    let pathname = path.split('?').next().unwrap_or_default();
    method == "GET"
        && matches!(
            pathname,
            "/functions/tud-usage-daily" | "/functions/tud-desktop-pets/sprite"
        )
}

fn validate_widget_request(method: &str, path: &str) -> bool {
    let pathname = path.split('?').next().unwrap_or_default();
    method == "GET"
        && matches!(
            pathname,
            "/functions/tud-usage-daily"
                | "/functions/tud-usage-hourly"
                | "/functions/tud-usage-summary"
                | "/functions/tud-sync-status"
                | "/functions/tud-config"
        )
}

#[tauri::command]
async fn api_request(
    window: tauri::WebviewWindow,
    request: ApiRequest,
    sidecar: State<'_, Sidecar>,
    client: State<'_, reqwest::Client>,
) -> Result<ApiResponse, String> {
    if !validate_path(&request.path) {
        return Err("Unsupported local API path".into());
    }
    if window.label() == "pet" && !validate_pet_request(&request.method, &request.path) {
        return Err("Pet window is restricted to readonly pet endpoints".into());
    }
    if desktop_widgets::is_widget_label(window.label())
        && !validate_widget_request(&request.method, &request.path)
    {
        return Err("Widget window is restricted to readonly usage endpoints".into());
    }
    let method = match request.method.as_str() {
        "GET" => reqwest::Method::GET,
        "POST" => reqwest::Method::POST,
        "PUT" => reqwest::Method::PUT,
        "DELETE" => reqwest::Method::DELETE,
        "PATCH" => reqwest::Method::PATCH,
        _ => return Err("Unsupported local API method".into()),
    };
    let port = sidecar.port().await?;
    if std::env::var("TUD_API_ENGINE").as_deref() == Ok("rust")
        && request.method == "GET"
        && request.path.split('?').next() == Some("/functions/tud-usage-daily")
    {
        let file = supervisor::read_snapshot_path(&sidecar.read_session);
        let session = sidecar.read_session.clone();
        let path = request.path.clone();
        let body = tauri::async_runtime::spawn_blocking(move || {
            let snapshot = std::fs::read_to_string(file).map_err(|_| {
                "Read snapshot unavailable; retry after runtime refresh".to_string()
            })?;
            native_daily::read(
                &snapshot,
                &path,
                &session,
                chrono::Utc::now().timestamp_millis(),
            )
            .map(|value| value.to_string())
        })
        .await
        .map_err(|e| e.to_string())??;
        return Ok(ApiResponse { status: 200, body });
    }
    let mut req = client
        .request(method, format!("http://127.0.0.1:{port}{}", request.path))
        .header("x-tud-host-key", &sidecar.host_key);
    if let Some(body) = request.body {
        req = req.header("content-type", "application/json").body(body);
    }
    let response = req.send().await.map_err(|e| e.to_string())?;
    let status = response.status().as_u16();
    let body = response.text().await.map_err(|e| e.to_string())?;
    Ok(ApiResponse { status, body })
}

fn is_association_url(url: &url::Url) -> bool {
    url.origin().ascii_serialization() == "https://juejin.cn"
        && url.username().is_empty()
        && url.password().is_none()
        && (url.path() == "/aiusage" || url.path().starts_with("/aiusage/"))
        && url.query_pairs().any(|(key, _)| key == "login_from_client")
}

pub(crate) async fn open_external_url(
    app: tauri::AppHandle,
    href: String,
    sidecar: State<'_, Sidecar>,
    client: State<'_, reqwest::Client>,
) -> Result<(), String> {
    let mut url = url::Url::parse(&href).map_err(|e| e.to_string())?;
    if !matches!(url.scheme(), "https" | "http") {
        return Err("Unsupported URL scheme".into());
    }
    if is_association_url(&url) {
        let port = sidecar.port().await?;
        let response = client
            .post(format!(
                "http://127.0.0.1:{port}/functions/tud-desktop-login"
            ))
            .query(&[("target", url.as_str())])
            .header("x-tud-host-key", &sidecar.host_key)
            .send()
            .await
            .map_err(|_| "无法启动账号关联".to_string())?;
        if !response.status().is_success() {
            return Err("无法启动账号关联".into());
        }
        let result: serde_json::Value = response
            .json()
            .await
            .map_err(|_| "关联响应无效".to_string())?;
        url = url::Url::parse(result["url"].as_str().ok_or("关联地址缺失")?)
            .map_err(|_| "关联地址无效".to_string())?;
        if url.host_str() != Some("127.0.0.1")
            || url.port() != Some(port)
            || url.path() != "/desktop-login/start"
        {
            return Err("关联地址无效".into());
        }
    }
    app.opener()
        .open_url(url.as_str(), None::<&str>)
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn open_external(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    href: String,
    sidecar: State<'_, Sidecar>,
    client: State<'_, reqwest::Client>,
) -> Result<(), String> {
    if window.label() != "main" {
        return Err("仅主窗口可以打开外部链接".into());
    }
    open_external_url(app, href, sidecar, client).await
}

fn main() {
    if let Ok(engine) = std::env::var("TUD_API_ENGINE") {
        assert!(
            ["node", "rust"].contains(&engine.as_str()),
            "TUD_API_ENGINE must be node or rust"
        );
    }
    // Stable OS registration key: keep the legacy name so upgrades reuse the
    // existing login item instead of leaving a second autostart registration.
    let autostart = tauri_plugin_autostart::Builder::new()
        .args(["--autostart"])
        .app_name("Juejin Usage Tauri");
    #[cfg(target_os = "macos")]
    let autostart = autostart.macos_launcher(tauri_plugin_autostart::MacosLauncher::LaunchAgent);
    let app = tauri::Builder::default()
        .plugin(autostart.build())
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_single_instance::init(|app, _, _| {
            desktop::show_main(app);
        }))
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(
            tauri_plugin_window_state::Builder::default()
                .with_denylist(&[
                    "tray-popover",
                    "pet",
                    "notch-receipt",
                    "widget-today-pulse",
                    "widget-token-mix",
                    "widget-usage-heatmap",
                    "widget-cost-ticker",
                ])
                .with_state_flags(
                    tauri_plugin_window_state::StateFlags::SIZE
                        | tauri_plugin_window_state::StateFlags::POSITION
                        | tauri_plugin_window_state::StateFlags::MAXIMIZED,
                )
                .build(),
        )
        .manage(tray_popover::PopoverState::default())
        .manage(notch_receipt::NotchReceiptState::default())
        .manage(desktop_widgets::WidgetState::default())
        .manage(diagnostics::LoadState::default())
        .manage(desktop::DesktopState::default())
        .manage(desktop::UsageState::default())
        .manage(Sidecar::default())
        .manage(updater::UpdateState::default())
        .manage(pet::PetState::default())
        .manage(
            reqwest::Client::builder()
                .no_proxy()
                .redirect(reqwest::redirect::Policy::none())
                .timeout(Duration::from_secs(120))
                .build()
                .expect("HTTP client"),
        )
        .invoke_handler(tauri::generate_handler![
            api_request,
            diagnostics::frontend_diagnostic,
            app_settings::startup_get,
            app_settings::startup_set,
            app_settings::clipboard_copy_image,
            open_external,
            desktop::window_action,
            desktop::pending_settings,
            tray_popover::tray_resize,
            desktop::theme_set,
            sidecar::runtime_status,
            sidecar::runtime_notice,
            sidecar::runtime_ack_notice,
            sidecar::runtime_retry,
            pet::pet_get,
            pet::pet_directory,
            pet::pet_set,
            pet::pet_move,
            pet::pet_roam_bounds,
            pet::pet_move_to,
            pet::pet_mouse_ignore,
            pet::pet_cursor,
            pet::pet_context,
            pet::pet_save_position,
            pet::pet_drag,
            updater::update_status,
            updater::update_ack_completed,
            updater::update_check,
            updater::update_install,
            notch_receipt::notch_receipt_open,
            notch_receipt::notch_receipt_close,
            notch_receipt::notch_receipt_state,
            notch_receipt::notch_receipt_resize,
            desktop_widgets::widgets_get,
            desktop_widgets::widgets_set,
            desktop_widgets::widget_drag,
            desktop_widgets::widget_hide,
            desktop_widgets::widget_sync_state
        ])
        .on_window_event(|window, event| {
            if window.label() == "pet" {
                if let tauri::WindowEvent::Moved(position) = event {
                    let scale = window.scale_factor().unwrap_or(1.0);
                    let _ = window.emit(
                        "desktop-pet:moved",
                        (position.x as f64 / scale, position.y as f64 / scale),
                    );
                }
            }
            if window.label() == "tray-popover" {
                match event {
                    tauri::WindowEvent::Focused(false) => tray_popover::hide(window.app_handle()),
                    tauri::WindowEvent::CloseRequested { api, .. } => {
                        api.prevent_close();
                        tray_popover::hide(window.app_handle());
                    }
                    _ => {}
                }
            }
            if window.label() == "notch-receipt" {
                if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                    api.prevent_close();
                    notch_receipt::hide(window.app_handle());
                }
            }
            if desktop_widgets::is_widget_label(window.label()) {
                match event {
                    tauri::WindowEvent::Moved(position) => {
                        desktop_widgets::record_moved(
                            window.app_handle(),
                            window.label(),
                            *position,
                        );
                    }
                    tauri::WindowEvent::CloseRequested { api, .. } => {
                        api.prevent_close();
                        let _ = desktop_widgets::hide_by_label(window.app_handle(), window.label());
                    }
                    _ => {}
                }
            }
            if window.label() == "main" {
                if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                    api.prevent_close();
                    if let Err(message) = desktop::close_main(window.app_handle()) {
                        let _ = window.hide();
                        eprintln!("关闭主窗口失败: {message}");
                    }
                }
            }
        })
        .setup(|app| {
            app.state::<pet::PetState>()
                .load(app.path().app_config_dir()?.join("desktop-ui.json"));
            app.state::<desktop_widgets::WidgetState>()
                .load(app.path().app_config_dir()?.join("desktop-widgets.json"));
            app.state::<Sidecar>()
                .start(app.handle().clone())
                .map_err(std::io::Error::other)?;
            if let Err(message) = app_settings::initialize(app.handle()) {
                eprintln!("注册开机自启失败: {message}");
            }
            updater::initialize(app.handle()).map_err(|e| std::io::Error::other(e.to_string()))?;
            desktop::install_tray(app.handle())?;
            let hidden = app_settings::hidden_launch(
                std::env::args().any(|arg| arg == "--autostart"),
                app.state::<pet::PetState>().snapshot().launch_hidden,
            );
            if !hidden {
                desktop::create_main(app.handle())?;
            }
            app_settings::apply_dock_visibility(app.handle(), !hidden);
            // The tray WebView is created on the first click, then released
            // after two minutes hidden. Background sync needs no renderer.
            pet::sync_window(app.handle()).map_err(std::io::Error::other)?;
            desktop_widgets::sync_windows(app.handle()).map_err(std::io::Error::other)?;
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("Failed to start Juejin Usage");
    app.run(|app, event| {
        if let tauri::RunEvent::ExitRequested {
            code: None, api, ..
        } = &event
        {
            api.prevent_exit();
        }
        if matches!(event, tauri::RunEvent::Exit) {
            app.state::<Sidecar>().stop();
        }
        #[cfg(target_os = "macos")]
        if matches!(event, tauri::RunEvent::Reopen { .. }) {
            desktop::show_main(app);
        }
    });
}

#[cfg(test)]
mod tests {
    use super::{is_association_url, validate_path, validate_pet_request};

    #[test]
    fn pet_window_is_restricted_to_readonly_pet_endpoints() {
        assert!(validate_pet_request("GET", "/functions/tud-usage-daily?days=7"));
        assert!(validate_pet_request("GET", "/functions/tud-desktop-pets/sprite?id=custom"));
        assert!(!validate_pet_request("POST", "/functions/tud-usage-daily"));
        assert!(!validate_pet_request("GET", "/functions/tud-config"));
        assert!(!validate_pet_request("POST", "/functions/tud-agent-router/start"));
    }
    #[test]
    fn recognizes_dashboard_association_without_taking_electron_protocol() {
        for path in ["/aiusage", "/aiusage/", "/aiusage/dashboard"] {
            assert!(is_association_url(
                &url::Url::parse(&format!(
                    "https://juejin.cn{path}?login_from_client=desktop"
                ))
                .unwrap()
            ));
        }
        assert!(!is_association_url(
            &url::Url::parse("https://example.com/aiusage/dashboard?login_from_client=desktop")
                .unwrap()
        ));
        assert!(!is_association_url(
            &url::Url::parse("https://juejin.cn/aiusage/dashboard").unwrap()
        ));
    }

    #[test]
    fn proxy_stays_inside_local_contract() {
        assert!(validate_path("/health"));
        assert!(validate_path("/functions/tud-usage-daily?days=30"));
        for path in [
            "https://evil.test",
            "//evil.test",
            "/functions/tud-../other",
            "/functions/tud-x/../../admin",
            "/functions/tud-%2e%2e/admin",
            "/functions/tud-x\\x",
            "/other",
            "/health#x",
        ] {
            assert!(!validate_path(path), "{path}");
        }
    }
}
