//! Dedicated notch-anchored receipt printer overlay window.
use serde::{Deserialize, Serialize};
use std::sync::{
    atomic::{AtomicU64, Ordering},
    Mutex,
};
use tauri::{Emitter, Manager, State, WebviewUrl, WebviewWindowBuilder};

const WINDOW_LABEL: &str = "notch-receipt";
const WINDOW_WIDTH: f64 = 440.0;
const INITIAL_HEIGHT: f64 = 680.0;
const MIN_HEIGHT: f64 = 240.0;

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NotchReceiptPayload {
    pub range: Option<String>,
    pub tools: Option<Vec<String>>,
    pub notch_inset: Option<f64>,
    pub open_seq: u64,
}

#[derive(Default)]
pub struct NotchReceiptState {
    payload: Mutex<NotchReceiptPayload>,
    seq: AtomicU64,
}

fn target_monitor(app: &tauri::AppHandle) -> Result<tauri::Monitor, String> {
    if let Some(monitor) = crate::tray_popover::anchor_monitor(app) {
        return Ok(monitor);
    }
    if let Ok(Some(monitor)) = app.primary_monitor() {
        return Ok(monitor);
    }
    app.available_monitors()
        .map_err(|e| e.to_string())?
        .into_iter()
        .next()
        .ok_or_else(|| "未找到可用显示器".to_string())
}

fn monitor_notch_inset(monitor: &tauri::Monitor) -> f64 {
    let scale = monitor.scale_factor();
    let top_inset = (monitor.work_area().position.y - monitor.position().y).max(0) as f64 / scale;
    top_inset.clamp(0.0, 48.0)
}

#[cfg(target_os = "macos")]
fn elevate_above_menubar(window: &tauri::WebviewWindow) {
    use objc2_app_kit::NSWindow;
    if let Ok(ns_win_ptr) = window.ns_window() {
        let ns_win = unsafe { &*(ns_win_ptr as *const NSWindow) };
        // NSStatusWindowLevel (25) allows the transparent notch bezel to sit flush at y = 0.
        ns_win.setLevel(25);
    }
}

fn position_under_notch(app: &tauri::AppHandle, logical_height: f64) -> Result<f64, String> {
    let window = app
        .get_webview_window(WINDOW_LABEL)
        .ok_or("刘海小票窗口不存在")?;
    let monitor = target_monitor(app)?;
    let scale = monitor.scale_factor();
    let screen_pos = monitor.position();
    let screen_size = monitor.size();
    let notch_inset = monitor_notch_inset(&monitor);
    let max_logical_h = ((screen_size.height as f64) / scale - 24.0).max(MIN_HEIGHT);
    let height_logical = logical_height.clamp(MIN_HEIGHT, max_logical_h);
    let width_logical = WINDOW_WIDTH.min((screen_size.width as f64) / scale);

    #[cfg(target_os = "macos")]
    elevate_above_menubar(&window);

    window
        .set_size(tauri::LogicalSize::new(width_logical, height_logical))
        .map_err(|e| e.to_string())?;

    let width_px = width_logical * scale;
    let x = screen_pos.x as f64 + (screen_size.width as f64 - width_px) / 2.0;
    // Anchor at the very top of the display so the black lip merges directly with the Notch.
    #[cfg(target_os = "macos")]
    let y = screen_pos.y as f64;
    #[cfg(not(target_os = "macos"))]
    let y = monitor.work_area().position.y as f64;
    window
        .set_position(tauri::PhysicalPosition::new(x.round() as i32, y.round() as i32))
        .map_err(|e| e.to_string())?;
    Ok(notch_inset)
}

fn ensure_window(app: &tauri::AppHandle) -> tauri::Result<()> {
    if app.get_webview_window(WINDOW_LABEL).is_some() {
        return Ok(());
    }
    let external_app = app.clone();
    let navigation_app = app.clone();
    let builder = WebviewWindowBuilder::new(
        app,
        WINDOW_LABEL,
        WebviewUrl::App("index.html?view=notch-receipt".into()),
    )
    .title("用量小票")
    .inner_size(WINDOW_WIDTH, INITIAL_HEIGHT)
    .decorations(false)
    .transparent(true)
    .background_color(tauri::window::Color(0, 0, 0, 0))
    .shadow(false)
    .resizable(false)
    .maximizable(false)
    .minimizable(false)
    .skip_taskbar(true)
    .always_on_top(true)
    .visible(false)
    .initialization_script(include_str!("bridge.js"))
    .initialization_script(include_str!("diagnostics.js"))
    .on_page_load(crate::diagnostics::page_load)
    .on_new_window(move |url, _| {
        crate::desktop::handle_new_window(external_app.clone(), url);
        tauri::webview::NewWindowResponse::Deny
    })
    .on_navigation(move |url| crate::diagnostics::navigation(&navigation_app, WINDOW_LABEL, url));
    #[cfg(target_os = "macos")]
    let builder = builder.visible_on_all_workspaces(true);
    builder.build()?;
    Ok(())
}

pub fn hide(app: &tauri::AppHandle) {
    if let Some(window) = app.get_webview_window(WINDOW_LABEL) {
        let _ = window.hide();
    }
}

#[tauri::command]
pub fn notch_receipt_open(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    state: State<'_, NotchReceiptState>,
    range: Option<String>,
    tools: Option<Vec<String>>,
) -> Result<(), String> {
    // Tray popover owns the primary "print receipt" affordance; main can open it too.
    if window.label() != "main" && window.label() != "tray-popover" {
        return Err("仅主窗口或托盘弹层可以打开刘海小票".into());
    }
    crate::tray_popover::hide(&app);
    ensure_window(&app).map_err(|e| e.to_string())?;
    let window = app
        .get_webview_window(WINDOW_LABEL)
        .ok_or("刘海小票窗口不存在")?;
    let current_height = window
        .inner_size()
        .ok()
        .and_then(|size| window.scale_factor().ok().map(|s| size.height as f64 / s))
        .unwrap_or(INITIAL_HEIGHT);
    let notch_inset = position_under_notch(&app, current_height)?;
    let open_seq = state.seq.fetch_add(1, Ordering::SeqCst) + 1;
    let payload = NotchReceiptPayload {
        range,
        tools,
        notch_inset: Some(notch_inset),
        open_seq,
    };
    *state.payload.lock().unwrap() = payload.clone();
    window.show().map_err(|e| e.to_string())?;
    window.set_focus().map_err(|e| e.to_string())?;
    let _ = app.emit_to(WINDOW_LABEL, "app:notch-receipt-open", payload);
    Ok(())
}

#[tauri::command]
pub fn notch_receipt_close(app: tauri::AppHandle) {
    hide(&app);
}

#[tauri::command]
pub fn notch_receipt_state(state: State<'_, NotchReceiptState>) -> NotchReceiptPayload {
    state.payload.lock().unwrap().clone()
}

#[tauri::command]
pub fn notch_receipt_resize(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    height: f64,
) -> Result<(), String> {
    if window.label() != WINDOW_LABEL || !height.is_finite() {
        return Err("无效刘海小票窗口尺寸请求".into());
    }
    position_under_notch(&app, height)?;
    Ok(())
}
