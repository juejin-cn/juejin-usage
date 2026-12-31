//! Native desktop widget cards (macOS Widget-style floating / desktop-level surfaces).
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    path::PathBuf,
    sync::Mutex,
};
use tauri::{Emitter, Manager, State, WebviewUrl, WebviewWindowBuilder};

pub const WIDGET_IDS: [&str; 4] = [
    "today-pulse",
    "token-mix",
    "usage-heatmap",
    "cost-ticker",
];

/// Window height (logical px) of a card collapsed into its single-line strip.
pub const COLLAPSED_HEIGHT: f64 = 48.0;

#[derive(Clone, Copy, Debug)]
pub struct WidgetSpec {
    pub id: &'static str,
    pub label: &'static str,
    pub title: &'static str,
    pub width: f64,
    pub height: f64,
}

pub fn widget_spec(id: &str) -> Option<WidgetSpec> {
    match id {
        "today-pulse" => Some(WidgetSpec {
            id: "today-pulse",
            label: "widget-today-pulse",
            title: "今日脉冲",
            width: 176.0,
            height: 176.0,
        }),
        "token-mix" => Some(WidgetSpec {
            id: "token-mix",
            label: "widget-token-mix",
            title: "工具与模型分布",
            width: 364.0,
            height: 176.0,
        }),
        "usage-heatmap" => Some(WidgetSpec {
            id: "usage-heatmap",
            label: "widget-usage-heatmap",
            title: "编程热力图",
            width: 364.0,
            height: 176.0,
        }),
        "cost-ticker" => Some(WidgetSpec {
            id: "cost-ticker",
            label: "widget-cost-ticker",
            title: "7日消耗趋势",
            width: 364.0,
            height: 176.0,
        }),
        _ => None,
    }
}

pub fn widget_window_height(spec: WidgetSpec, collapsed: bool) -> f64 {
    if collapsed {
        COLLAPSED_HEIGHT
    } else {
        spec.height
    }
}

pub fn widget_id_from_label(label: &str) -> Option<&'static str> {
    let id = label.strip_prefix("widget-")?;
    widget_spec(id).map(|spec| spec.id)
}

pub fn is_widget_label(label: &str) -> bool {
    widget_id_from_label(label).is_some()
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct WidgetInstanceConfig {
    pub enabled: bool,
    pub position: Option<(i32, i32)>,
    /// Collapsed to the compact single-line strip instead of hidden.
    pub collapsed: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct WidgetPreferences {
    /// `"desktop"` (pinned above wallpaper, below app windows) or `"floating"` (always on top).
    pub layer: String,
    /// `"glass"` (vibrancy popover), `"dark-glass"` (HUD vibrancy), or `"solid"`.
    pub material: String,
    /// Prevent accidental dragging when locked.
    pub locked: bool,
    pub widgets: HashMap<String, WidgetInstanceConfig>,
}

impl Default for WidgetPreferences {
    fn default() -> Self {
        let mut widgets = HashMap::new();
        for id in WIDGET_IDS {
            widgets.insert(id.to_string(), WidgetInstanceConfig::default());
        }
        Self {
            layer: "desktop".into(),
            material: "glass".into(),
            locked: false,
            widgets,
        }
    }
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WidgetPreferenceChanges {
    pub layer: Option<String>,
    pub material: Option<String>,
    pub locked: Option<bool>,
    pub toggle: Option<(String, bool)>,
    pub toggle_collapse: Option<(String, bool)>,
    pub reset_positions: Option<bool>,
}

#[derive(Default)]
pub struct WidgetState {
    prefs: Mutex<WidgetPreferences>,
    path: Mutex<Option<PathBuf>>,
}

impl WidgetState {
    pub fn load(&self, path: PathBuf) {
        if let Ok(raw) = std::fs::read(&path) {
            if let Ok(mut prefs) = serde_json::from_slice::<WidgetPreferences>(&raw) {
                if !matches!(prefs.layer.as_str(), "desktop" | "floating") {
                    prefs.layer = "desktop".into();
                }
                if !matches!(prefs.material.as_str(), "glass" | "dark-glass" | "solid") {
                    prefs.material = "glass".into();
                }
                prefs.widgets.retain(|id, _| widget_spec(id).is_some());
                for id in WIDGET_IDS {
                    prefs.widgets.entry(id.to_string()).or_default();
                }
                *self.prefs.lock().unwrap() = prefs;
            }
        }
        *self.path.lock().unwrap() = Some(path);
    }

    pub fn snapshot(&self) -> WidgetPreferences {
        self.prefs.lock().unwrap().clone()
    }

    pub fn update(
        &self,
        change: impl FnOnce(&mut WidgetPreferences),
    ) -> Result<WidgetPreferences, String> {
        let next = {
            let mut guard = self.prefs.lock().unwrap();
            change(&mut guard);
            guard.clone()
        };
        if let Some(path) = self.path.lock().unwrap().clone() {
            if let Some(parent) = path.parent() {
                std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
            }
            let bytes = serde_json::to_vec_pretty(&next).map_err(|e| e.to_string())?;
            std::fs::write(&path, bytes).map_err(|e| e.to_string())?;
        }
        Ok(next)
    }
}

fn default_position(app: &tauri::AppHandle, spec: WidgetSpec) -> Option<tauri::PhysicalPosition<i32>> {
    let monitor = app
        .primary_monitor()
        .ok()
        .flatten()
        .or_else(|| app.available_monitors().ok()?.into_iter().next())?;
    let scale = monitor.scale_factor();
    let area = monitor.work_area();
    let margin = (24.0 * scale).round() as i32;
    let gap = (14.0 * scale).round() as i32;
    let card_w = (spec.width * scale).round() as i32;
    let card_h = (spec.height * scale).round() as i32;
    let right_x = area.position.x + area.size.width as i32 - card_w - margin;
    let top_y = area.position.y + margin;

    let (x, y) = match spec.id {
        "today-pulse" => (right_x, top_y),
        "token-mix" => (right_x, top_y + card_h + gap),
        "usage-heatmap" => (right_x, top_y + (card_h + gap) * 2),
        "cost-ticker" => (right_x - card_w - gap, top_y),
        _ => (right_x, top_y),
    };
    Some(tauri::PhysicalPosition::new(
        x.max(area.position.x + margin),
        y.max(area.position.y + margin),
    ))
}

fn position_in_monitors(app: &tauri::AppHandle, x: i32, y: i32) -> bool {
    let Ok(monitors) = app.available_monitors() else {
        return false;
    };
    monitors.iter().any(|monitor| {
        let pos = monitor.position();
        let size = monitor.size();
        (x as i64) >= pos.x as i64 - 80
            && (y as i64) >= pos.y as i64 - 40
            && (x as i64) < pos.x as i64 + size.width as i64 - 40
            && (y as i64) < pos.y as i64 + size.height as i64 - 40
    })
}

#[cfg(target_os = "macos")]
fn apply_macos_window_style(app: &tauri::AppHandle, label: &str, layer: &str) {
    let handle = app.clone();
    let label = label.to_string();
    let floating = layer == "floating";
    let _ = app.run_on_main_thread(move || {
        use objc2_app_kit::{NSColor, NSWindow, NSWindowCollectionBehavior};
        let Some(window) = handle.get_webview_window(&label) else {
            return;
        };
        let Ok(raw) = window.ns_window() else {
            return;
        };
        if raw.is_null() {
            return;
        }
        let native = unsafe { &*(raw as *const NSWindow) };
        native.setOpaque(false);
        native.setBackgroundColor(Some(&NSColor::clearColor()));
        native.setHasShadow(true);
        // kCGDesktopIconWindowLevel is -2147483603 (CGWindowLevelKey::DesktopIconWindow).
        // +1 keeps widgets above Finder's desktop icon layer (so clicks & drags work)
        // while staying below all normal application windows.
        let level: isize = if floating { 3 } else { -2147483602 };
        native.setLevel(level);
        let behavior = NSWindowCollectionBehavior::CanJoinAllSpaces
            | NSWindowCollectionBehavior::Stationary
            | NSWindowCollectionBehavior::IgnoresCycle;
        native.setCollectionBehavior(behavior);
        native.invalidateShadow();
    });
}

#[cfg(target_os = "macos")]
fn apply_material_effect(window: &tauri::WebviewWindow, material: &str) {
    use tauri::window::{Effect, EffectState, EffectsBuilder};
    let effects = match material {
        "glass" => Some(
            EffectsBuilder::new()
                .effect(Effect::Popover)
                .state(EffectState::Active)
                .radius(22.0)
                .build(),
        ),
        "dark-glass" => Some(
            EffectsBuilder::new()
                .effect(Effect::HudWindow)
                .state(EffectState::Active)
                .radius(22.0)
                .build(),
        ),
        _ => None,
    };
    let _ = window.set_effects(effects);
}

fn ensure_widget_window(
    app: &tauri::AppHandle,
    spec: WidgetSpec,
    prefs: &WidgetPreferences,
) -> Result<(), String> {
    let instance = prefs.widgets.get(spec.id).cloned().unwrap_or_default();
    let height = widget_window_height(spec, instance.collapsed);
    if let Some(existing) = app.get_webview_window(spec.label) {
        let _ = existing.set_always_on_top(prefs.layer == "floating");
        #[cfg(target_os = "macos")]
        {
            apply_material_effect(&existing, &prefs.material);
            apply_macos_window_style(app, spec.label, &prefs.layer);
        }
        let _ = existing.set_size(tauri::Size::Logical(tauri::LogicalSize::new(
            spec.width, height,
        )));
        if let Some((x, y)) = instance.position {
            if position_in_monitors(app, x, y) {
                let _ = existing.set_position(tauri::PhysicalPosition::new(x, y));
            }
        }
        let _ = existing.show();
        return Ok(());
    }

    let external_app = app.clone();
    let navigation_app = app.clone();
    let label = spec.label.to_string();
    let url = format!("index.html?view=desktop-widget&id={}", spec.id);
    let mut builder = WebviewWindowBuilder::new(app, spec.label, WebviewUrl::App(url.into()))
        .title(spec.title)
        .inner_size(spec.width, height)
        .decorations(false)
        .transparent(true)
        .background_color(tauri::window::Color(0, 0, 0, 0))
        .shadow(true)
        .resizable(false)
        .maximizable(false)
        .minimizable(false)
        .skip_taskbar(true)
        .always_on_top(prefs.layer == "floating")
        .visible(false)
        .focused(false)
        .accept_first_mouse(true)
        .initialization_script(include_str!("bridge.js"))
        .initialization_script(include_str!("diagnostics.js"))
        .on_page_load(crate::diagnostics::page_load)
        .on_new_window(move |url, _| {
            crate::desktop::handle_new_window(external_app.clone(), url);
            tauri::webview::NewWindowResponse::Deny
        })
        .on_navigation(move |url| crate::diagnostics::navigation(&navigation_app, &label, url));

    #[cfg(target_os = "macos")]
    {
        use tauri::window::{Effect, EffectState, EffectsBuilder};
        let effects = match prefs.material.as_str() {
            "glass" => Some(
                EffectsBuilder::new()
                    .effect(Effect::Popover)
                    .state(EffectState::Active)
                    .radius(22.0)
                    .build(),
            ),
            "dark-glass" => Some(
                EffectsBuilder::new()
                    .effect(Effect::HudWindow)
                    .state(EffectState::Active)
                    .radius(22.0)
                    .build(),
            ),
            _ => None,
        };
        if let Some(effects) = effects {
            builder = builder.effects(effects);
        }
    }

    let window = builder.build().map_err(|e| e.to_string())?;
    if let Some((x, y)) = instance.position.filter(|(x, y)| position_in_monitors(app, *x, *y)) {
        let _ = window.set_position(tauri::PhysicalPosition::new(x, y));
    } else if let Some(pos) = default_position(app, spec) {
        let _ = window.set_position(pos);
    }
    window.show().map_err(|e| e.to_string())?;

    #[cfg(target_os = "macos")]
    apply_macos_window_style(app, spec.label, &prefs.layer);

    Ok(())
}

pub fn sync_windows(app: &tauri::AppHandle) -> Result<(), String> {
    let prefs = app.state::<WidgetState>().snapshot();
    for id in WIDGET_IDS {
        let Some(spec) = widget_spec(id) else {
            continue;
        };
        let enabled = prefs.widgets.get(id).is_some_and(|item| item.enabled);
        if enabled {
            ensure_widget_window(app, spec, &prefs)?;
        } else if let Some(window) = app.get_webview_window(spec.label) {
            let _ = window.destroy();
        }
    }
    let _ = app.emit("desktop-widgets:preferences", &prefs);
    Ok(())
}

pub fn record_moved(app: &tauri::AppHandle, label: &str, position: tauri::PhysicalPosition<i32>) {
    let Some(id) = widget_id_from_label(label) else {
        return;
    };
    let _ = app.state::<WidgetState>().update(|prefs| {
        let entry = prefs.widgets.entry(id.to_string()).or_default();
        entry.position = Some((position.x, position.y));
    });
}

#[tauri::command]
pub fn widgets_get(state: State<'_, WidgetState>) -> WidgetPreferences {
    state.snapshot()
}

#[tauri::command]
pub fn widgets_set(
    app: tauri::AppHandle,
    state: State<'_, WidgetState>,
    changes: WidgetPreferenceChanges,
) -> Result<WidgetPreferences, String> {
    let mut reset_positions = false;
    let next = state.update(|prefs| {
        if let Some(layer) = changes.layer.as_deref() {
            if matches!(layer, "desktop" | "floating") {
                prefs.layer = layer.into();
            }
        }
        if let Some(material) = changes.material.as_deref() {
            if matches!(material, "glass" | "dark-glass" | "solid") {
                prefs.material = material.into();
            }
        }
        if let Some(locked) = changes.locked {
            prefs.locked = locked;
        }
        if let Some((id, enabled)) = changes.toggle.as_ref() {
            if widget_spec(id).is_some() {
                prefs.widgets.entry(id.clone()).or_default().enabled = *enabled;
            }
        }
        if let Some((id, collapsed)) = changes.toggle_collapse.as_ref() {
            if widget_spec(id).is_some() {
                prefs.widgets.entry(id.clone()).or_default().collapsed = *collapsed;
            }
        }
        if changes.reset_positions == Some(true) {
            reset_positions = true;
            for item in prefs.widgets.values_mut() {
                item.position = None;
            }
        }
    })?;

    sync_windows(&app)?;

    if reset_positions {
        for id in WIDGET_IDS {
            let Some(spec) = widget_spec(id) else {
                continue;
            };
            if let (Some(window), Some(pos)) = (
                app.get_webview_window(spec.label),
                default_position(&app, spec),
            ) {
                let _ = window.set_position(pos);
            }
        }
    }

    Ok(next)
}

#[tauri::command]
pub fn widget_drag(window: tauri::WebviewWindow, state: State<'_, WidgetState>) -> Result<(), String> {
    if !is_widget_label(window.label()) {
        return Err("仅桌面卡片窗口可以拖动".into());
    }
    if state.snapshot().locked {
        return Ok(());
    }
    window.start_dragging().map_err(|e| e.to_string())
}

pub fn hide_by_label(app: &tauri::AppHandle, label: &str) -> Result<(), String> {
    let Some(id) = widget_id_from_label(label) else {
        return Err("无效桌面卡片窗口".into());
    };
    app.state::<WidgetState>().update(|prefs| {
        prefs.widgets.entry(id.to_string()).or_default().enabled = false;
    })?;
    sync_windows(app)?;
    Ok(())
}

#[tauri::command]
pub fn widget_hide(app: tauri::AppHandle, window: tauri::WebviewWindow) -> Result<(), String> {
    hide_by_label(&app, window.label())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct NativeWidgetSourceItem {
    source: String,
    label: String,
    color_hex: String,
    tokens: f64,
    pct: i64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct NativeWidgetHeatmapCell {
    date: String,
    tokens: f64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct NativeWidgetRecentDay {
    date: String,
    cost_usd: f64,
    tokens: f64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct NativeWidgetSnapshot {
    updated_at: String,
    currency_symbol: String,
    today_cost: f64,
    today_tokens: f64,
    yesterday_cost: f64,
    yesterday_tokens: f64,
    today_hourly_tokens: Vec<f64>,
    week_cost: f64,
    week_tokens: f64,
    cache_hit_pct: Option<i64>,
    top_sources: Vec<NativeWidgetSourceItem>,
    streak_days: i64,
    heatmap_total_tokens: f64,
    heatmap_days: Vec<NativeWidgetHeatmapCell>,
    /// Last 7 local days, oldest first; drives the 7-day cost trend widget.
    recent_days: Vec<NativeWidgetRecentDay>,
    /// True when the most recent sync round failed; the rest of the snapshot
    /// still holds the last successful dataset.
    sync_failed: bool,
    sync_error: Option<String>,
    failed_at: Option<String>,
    is_placeholder: bool,
}

fn widget_snapshot_dir() -> Option<PathBuf> {
    std::env::var_os("HOME").map(|home| PathBuf::from(home).join(".ai-usage"))
}

#[derive(Clone, Debug, Default)]
struct WidgetSyncMark {
    failed: bool,
    error: Option<String>,
    failed_at: Option<String>,
}

static SYNC_MARK: Mutex<WidgetSyncMark> = Mutex::new(WidgetSyncMark {
    failed: false,
    error: None,
    failed_at: None,
});

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WidgetSyncStateView {
    pub failed: bool,
    pub message: Option<String>,
    pub failed_at: Option<String>,
}

fn sync_mark() -> WidgetSyncMark {
    SYNC_MARK.lock().unwrap_or_else(|e| e.into_inner()).clone()
}

fn set_sync_mark(next: WidgetSyncMark) {
    *SYNC_MARK.lock().unwrap_or_else(|e| e.into_inner()) = next;
}

pub fn widget_sync_state_view() -> WidgetSyncStateView {
    let mark = sync_mark();
    WidgetSyncStateView {
        failed: mark.failed,
        message: mark.error,
        failed_at: mark.failed_at,
    }
}

#[tauri::command]
pub fn widget_sync_state() -> WidgetSyncStateView {
    widget_sync_state_view()
}

pub fn clear_native_widget_sync_failure() {
    set_sync_mark(WidgetSyncMark::default());
}

#[cfg(target_os = "macos")]
unsafe extern "C" {
    fn juejin_reload_widget_timelines();
}

fn reload_macos_widgets() {
    #[cfg(target_os = "macos")]
    unsafe {
        juejin_reload_widget_timelines();
    }
}

fn write_widget_snapshot(dir: &std::path::Path, value: &serde_json::Value) -> bool {
    if std::fs::create_dir_all(dir).is_err() {
        return false;
    }
    let Ok(bytes) = serde_json::to_vec(value) else {
        return false;
    };
    let target = dir.join("widget-snapshot.json");
    let tmp = dir.join("widget-snapshot.json.tmp");
    let wrote = if std::fs::write(&tmp, bytes).is_ok() {
        std::fs::rename(&tmp, &target).is_ok()
    } else {
        false
    };
    if wrote && !cfg!(test) {
        reload_macos_widgets();
    }
    wrote
}

fn usage_payload_ok(status: u16, json: &serde_json::Value) -> bool {
    (200..300).contains(&status) && json.get("success") == Some(&serde_json::Value::Bool(true))
}

fn empty_failed_snapshot(message: Option<&str>, failed_at: &str) -> serde_json::Value {
    let mut value = serde_json::json!({
        "updatedAt": failed_at,
        "currencySymbol": "$",
        "todayCost": 0,
        "todayTokens": 0,
        "yesterdayCost": 0,
        "yesterdayTokens": 0,
        "todayHourlyTokens": vec![0; 24],
        "weekCost": 0,
        "weekTokens": 0,
        "cacheHitPct": null,
        "topSources": [],
        "streakDays": 0,
        "heatmapTotalTokens": 0,
        "heatmapDays": [],
        "recentDays": [],
        "syncFailed": true,
        "syncError": null,
        "failedAt": failed_at,
        "isPlaceholder": false,
    });
    if let Some(msg) = message.map(str::trim).filter(|m| !m.is_empty()) {
        value["syncError"] = serde_json::Value::String(msg.to_string());
    }
    value
}

fn overlay_sync_mark(value: &mut serde_json::Value, mark: &WidgetSyncMark) {
    let Some(obj) = value.as_object_mut() else {
        return;
    };
    obj.insert("syncFailed".into(), serde_json::Value::Bool(mark.failed));
    match &mark.failed_at {
        Some(failed_at) if mark.failed => {
            obj.insert("failedAt".into(), serde_json::Value::String(failed_at.clone()));
        }
        _ => {
            obj.insert("failedAt".into(), serde_json::Value::Null);
        }
    }
    match mark.error.as_deref().map(str::trim).filter(|m| !m.is_empty()) {
        Some(msg) if mark.failed => {
            obj.insert("syncError".into(), serde_json::Value::String(msg.to_string()));
        }
        _ => {
            obj.insert("syncError".into(), serde_json::Value::Null);
        }
    }
}

/// Pure helper: mark an existing snapshot JSON as failed while keeping every
/// metric from the last successful refresh.
fn apply_snapshot_failure(
    raw: &[u8],
    message: Option<&str>,
    failed_at: &str,
) -> Option<serde_json::Value> {
    let mut value = serde_json::from_slice::<serde_json::Value>(raw).ok()?;
    let obj = value.as_object_mut()?;
    obj.insert("syncFailed".into(), serde_json::Value::Bool(true));
    obj.insert(
        "failedAt".into(),
        serde_json::Value::String(failed_at.to_string()),
    );
    match message.map(str::trim).filter(|m| !m.is_empty()) {
        Some(msg) => {
            obj.insert(
                "syncError".into(),
                serde_json::Value::String(msg.to_string()),
            );
        }
        None => {
            obj.remove("syncError");
        }
    }
    Some(value)
}

/// Flag the native macOS widget snapshot as stale after a failed sync round.
pub fn mark_native_widget_snapshot_failed(message: Option<String>) {
    let failed_at = chrono::Local::now().format("%H:%M").to_string();
    let trimmed = message
        .as_deref()
        .map(str::trim)
        .filter(|m| !m.is_empty())
        .map(str::to_string);
    set_sync_mark(WidgetSyncMark {
        failed: true,
        error: trimmed.clone(),
        failed_at: Some(failed_at.clone()),
    });
    let Some(dir) = widget_snapshot_dir() else {
        return;
    };
    let target = dir.join("widget-snapshot.json");
    let value = match std::fs::read(&target) {
        Ok(raw) => apply_snapshot_failure(&raw, trimmed.as_deref(), &failed_at)
            .unwrap_or_else(|| empty_failed_snapshot(trimmed.as_deref(), &failed_at)),
        Err(_) => empty_failed_snapshot(trimmed.as_deref(), &failed_at),
    };
    write_widget_snapshot(&dir, &value);
}

fn source_meta(source: &str) -> (&'static str, &'static str) {
    match source {
        "claude-code" | "claude" => ("Claude Code", "#F97316"),
        "codex" => ("Codex", "#1F80FF"),
        "cursor" => ("Cursor", "#10B981"),
        "copilot" | "github-copilot" => ("Copilot", "#6366F1"),
        "trae" | "trae-cn" | "trae-global" => ("Trae", "#06B6D4"),
        "antigravity" => ("Antigravity", "#8B5CF6"),
        "opencode" => ("OpenCode", "#EC4899"),
        "cline" => ("Cline", "#14B8A6"),
        "deepseek" => ("DeepSeek", "#3B82F6"),
        _ => ("AI Tool", "#64748B"),
    }
}

pub fn refresh_native_widget_snapshot(app: tauri::AppHandle) {
    #[cfg(target_os = "macos")]
    tauri::async_runtime::spawn(async move {
        let Ok(port) = app.state::<crate::sidecar::Sidecar>().port().await else {
            mark_native_widget_snapshot_failed(Some("本地服务未就绪".into()));
            return;
        };
        let host_key = app.state::<crate::sidecar::Sidecar>().host_key.clone();
        let client = app.state::<reqwest::Client>();
        let daily_res = client
            .get(format!("http://127.0.0.1:{port}/functions/tud-usage-daily?days=84"))
            .header("x-tud-host-key", &host_key)
            .send()
            .await;
        let hourly_res = client
            .get(format!("http://127.0.0.1:{port}/functions/tud-usage-hourly?days=1"))
            .header("x-tud-host-key", &host_key)
            .send()
            .await;
        let (Ok(daily_res), Ok(hourly_res)) = (daily_res, hourly_res) else {
            mark_native_widget_snapshot_failed(Some("本地数据服务请求失败".into()));
            return;
        };
        let daily_status = daily_res.status().as_u16();
        let hourly_status = hourly_res.status().as_u16();
        let Ok(daily_json) = daily_res.json::<serde_json::Value>().await else {
            mark_native_widget_snapshot_failed(Some("本地用量数据解析失败".into()));
            return;
        };
        let Ok(hourly_json) = hourly_res.json::<serde_json::Value>().await else {
            mark_native_widget_snapshot_failed(Some("本地用量数据解析失败".into()));
            return;
        };
        if !usage_payload_ok(daily_status, &daily_json) || !usage_payload_ok(hourly_status, &hourly_json) {
            mark_native_widget_snapshot_failed(Some("本地用量数据请求失败".into()));
            return;
        }
        let days = daily_json["data"]["days"]
            .as_array()
            .cloned()
            .unwrap_or_default();
        let hours = hourly_json["data"]["hours"]
            .as_array()
            .cloned()
            .unwrap_or_default();

        let today = chrono::Local::now().date_naive();
        let today_iso = today.format("%Y-%m-%d").to_string();
        let yesterday_iso = (today - chrono::Duration::days(1))
            .format("%Y-%m-%d")
            .to_string();

        let mut day_map: HashMap<String, &serde_json::Value> = HashMap::new();
        for row in &days {
            if let Some(date) = row["date"].as_str() {
                day_map.insert(date.to_string(), row);
            }
        }

        let today_row = day_map.get(&today_iso);
        let yesterday_row = day_map.get(&yesterday_iso);
        let today_cost = today_row.and_then(|r| r["costUsd"].as_f64()).unwrap_or(0.0);
        let today_tokens = today_row.and_then(|r| r["tokens"].as_f64()).unwrap_or(0.0);
        let yesterday_cost = yesterday_row
            .and_then(|r| r["costUsd"].as_f64())
            .unwrap_or(0.0);
        let yesterday_tokens = yesterday_row
            .and_then(|r| r["tokens"].as_f64())
            .unwrap_or(0.0);

        let mut today_hourly_tokens = vec![0.0; 24];
        for row in &hours {
            if row["date"].as_str() == Some(today_iso.as_str()) {
                if let Some(hour) = row["hour"].as_u64() {
                    if (hour as usize) < 24 {
                        today_hourly_tokens[hour as usize] +=
                            row["tokens"].as_f64().unwrap_or(0.0);
                    }
                }
            }
        }

        let mut week_cost = 0.0;
        let mut week_tokens = 0.0;
        let mut week_input = 0.0;
        let mut week_cached = 0.0;
        let mut by_source: HashMap<String, f64> = HashMap::new();

        for offset in 0..7 {
            let key = (today - chrono::Duration::days(offset))
                .format("%Y-%m-%d")
                .to_string();
            if let Some(row) = day_map.get(&key) {
                week_cost += row["costUsd"].as_f64().unwrap_or(0.0);
                week_tokens += row["tokens"].as_f64().unwrap_or(0.0);
                let input = row["inputTokens"].as_f64().unwrap_or(0.0);
                let cached = row["cachedInputTokens"].as_f64().unwrap_or(0.0);
                week_input += input + cached;
                week_cached += cached;
                if let Some(sources) = row["sources"].as_array() {
                    for src in sources {
                        if let Some(name) = src["source"].as_str() {
                            let val = src["tokens"].as_f64().unwrap_or(0.0);
                            *by_source.entry(name.to_string()).or_insert(0.0) += val;
                        }
                    }
                }
            }
        }

        let mut source_vec: Vec<(String, f64)> = by_source
            .into_iter()
            .filter(|(_, val)| *val > 0.0)
            .collect();
        source_vec.sort_by(|a, b| b.1.total_cmp(&a.1));
        let top_sources = source_vec
            .into_iter()
            .take(4)
            .map(|(source, tokens)| {
                let (default_label, color_hex) = source_meta(&source);
                let label = if default_label == "AI Tool" {
                    source.clone()
                } else {
                    default_label.to_string()
                };
                let pct = if week_tokens > 0.0 {
                    ((tokens / week_tokens) * 100.0).round() as i64
                } else {
                    0
                };
                NativeWidgetSourceItem {
                    source,
                    label,
                    color_hex: color_hex.to_string(),
                    tokens,
                    pct,
                }
            })
            .collect();

        let cache_hit_pct = if week_input > 0.0 {
            Some(((week_cached / week_input) * 100.0).round() as i64)
        } else {
            None
        };

        let mut heatmap_days = Vec::with_capacity(84);
        let mut heatmap_total_tokens = 0.0;
        for offset in (0..84).rev() {
            let key = (today - chrono::Duration::days(offset))
                .format("%Y-%m-%d")
                .to_string();
            let tokens = day_map
                .get(&key)
                .and_then(|r| r["tokens"].as_f64())
                .unwrap_or(0.0);
            heatmap_total_tokens += tokens;
            heatmap_days.push(NativeWidgetHeatmapCell { date: key, tokens });
        }

        let mut streak_days = 0;
        for offset in 0..84 {
            let key = (today - chrono::Duration::days(offset))
                .format("%Y-%m-%d")
                .to_string();
            let tokens = day_map
                .get(&key)
                .and_then(|r| r["tokens"].as_f64())
                .unwrap_or(0.0);
            if tokens > 0.0 {
                streak_days += 1;
            } else if offset == 0 {
                continue;
            } else {
                break;
            }
        }

        let mut recent_days = Vec::with_capacity(7);
        for offset in (0..7).rev() {
            let key = (today - chrono::Duration::days(offset))
                .format("%Y-%m-%d")
                .to_string();
            let row = day_map.get(&key);
            recent_days.push(NativeWidgetRecentDay {
                date: key,
                cost_usd: row.and_then(|r| r["costUsd"].as_f64()).unwrap_or(0.0),
                tokens: row.and_then(|r| r["tokens"].as_f64()).unwrap_or(0.0),
            });
        }

        let snapshot = NativeWidgetSnapshot {
            updated_at: chrono::Local::now().format("%H:%M").to_string(),
            currency_symbol: "$".into(),
            today_cost,
            today_tokens,
            yesterday_cost,
            yesterday_tokens,
            today_hourly_tokens,
            week_cost,
            week_tokens,
            cache_hit_pct,
            top_sources,
            streak_days,
            heatmap_total_tokens,
            heatmap_days,
            recent_days,
            sync_failed: false,
            sync_error: None,
            failed_at: None,
            is_placeholder: false,
        };

        let Some(dir) = widget_snapshot_dir() else {
            return;
        };
        if let Ok(mut value) = serde_json::to_value(&snapshot) {
            overlay_sync_mark(&mut value, &sync_mark());
            write_widget_snapshot(&dir, &value);
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn defaults_are_disabled_and_valid() {
        let prefs = WidgetPreferences::default();
        assert_eq!(prefs.layer, "desktop");
        assert_eq!(prefs.material, "glass");
        assert!(!prefs.locked);
        for id in WIDGET_IDS {
            assert!(!prefs.widgets.get(id).unwrap().enabled);
            assert!(widget_spec(id).is_some());
        }
    }

    #[test]
    fn widget_label_mapping_round_trips() {
        for id in WIDGET_IDS {
            let spec = widget_spec(id).unwrap();
            assert_eq!(widget_id_from_label(spec.label), Some(id));
            assert!(is_widget_label(spec.label));
        }
        assert!(!is_widget_label("main"));
        assert!(!is_widget_label("widget-unknown"));
    }

    #[test]
    fn preferences_persist_round_trip() {
        let dir = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        let state = WidgetState::default();
        state.load(dir.join("desktop-widgets.json"));
        state
            .update(|p| {
                p.layer = "floating".into();
                p.material = "dark-glass".into();
                p.locked = true;
                p.widgets.get_mut("today-pulse").unwrap().enabled = true;
                p.widgets.get_mut("today-pulse").unwrap().position = Some((120, 80));
            })
            .unwrap();

        let restored = WidgetState::default();
        restored.load(dir.join("desktop-widgets.json"));
        let snap = restored.snapshot();
        assert_eq!(snap.layer, "floating");
        assert_eq!(snap.material, "dark-glass");
        assert!(snap.locked);
        let item = snap.widgets.get("today-pulse").unwrap();
        assert!(item.enabled);
        assert_eq!(item.position, Some((120, 80)));
        assert!(!item.collapsed);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn collapsed_cards_persist_and_shrink_to_strip_height() {
        let dir = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        let state = WidgetState::default();
        state.load(dir.join("desktop-widgets.json"));
        state
            .update(|p| {
                let item = p.widgets.get_mut("cost-ticker").unwrap();
                item.enabled = true;
                item.collapsed = true;
            })
            .unwrap();

        let restored = WidgetState::default();
        restored.load(dir.join("desktop-widgets.json"));
        assert!(restored.snapshot().widgets.get("cost-ticker").unwrap().collapsed);

        for id in WIDGET_IDS {
            let spec = widget_spec(id).unwrap();
            assert_eq!(widget_window_height(spec, false), spec.height);
            assert_eq!(widget_window_height(spec, true), COLLAPSED_HEIGHT);
        }
        assert!(COLLAPSED_HEIGHT < widget_spec("today-pulse").unwrap().height);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn failed_sync_marks_snapshot_without_dropping_last_data() {
        let raw = br#"{"updatedAt":"09:05","todayCost":4.82,"recentDays":[{"date":"2026-12-23","costUsd":4.82,"tokens":400}],"syncFailed":false,"syncError":null}"#;
        let marked = apply_snapshot_failure(raw, Some("  本地服务正在恢复  "), "09:12").unwrap();
        assert_eq!(marked["syncFailed"], serde_json::json!(true));
        assert_eq!(marked["failedAt"], serde_json::json!("09:12"));
        assert_eq!(marked["syncError"], serde_json::json!("本地服务正在恢复"));
        assert_eq!(marked["updatedAt"], serde_json::json!("09:05"));
        assert_eq!(marked["todayCost"], serde_json::json!(4.82));
        assert_eq!(marked["recentDays"][0]["costUsd"], serde_json::json!(4.82));

        let without_reason = apply_snapshot_failure(&marked.to_string().into_bytes(), None, "09:13").unwrap();
        assert_eq!(without_reason["syncFailed"], serde_json::json!(true));
        assert!(without_reason.get("syncError").is_none());
        assert!(apply_snapshot_failure(b"not json", None, "09:13").is_none());
    }

    #[test]
    fn missing_snapshot_failure_keeps_a_decodable_marker() {
        let marked = empty_failed_snapshot(Some("  本地服务未就绪  "), "09:14");
        assert_eq!(marked["syncFailed"], serde_json::json!(true));
        assert_eq!(marked["syncError"], serde_json::json!("本地服务未就绪"));
        assert_eq!(marked["failedAt"], serde_json::json!("09:14"));
        assert_eq!(marked["todayHourlyTokens"].as_array().unwrap().len(), 24);
        assert_eq!(marked["recentDays"], serde_json::json!([]));
    }

    #[test]
    fn successful_refresh_keeps_the_current_failure_mark() {
        let mut value = serde_json::json!({
            "todayCost": 4.82,
            "syncFailed": false,
            "syncError": null,
            "failedAt": null,
        });
        overlay_sync_mark(
            &mut value,
            &WidgetSyncMark {
                failed: true,
                error: Some("Trae 国际版登录已过期".into()),
                failed_at: Some("09:16".into()),
            },
        );
        assert_eq!(value["todayCost"], serde_json::json!(4.82));
        assert_eq!(value["syncFailed"], serde_json::json!(true));
        assert_eq!(value["syncError"], serde_json::json!("Trae 国际版登录已过期"));
        assert_eq!(value["failedAt"], serde_json::json!("09:16"));

        overlay_sync_mark(&mut value, &WidgetSyncMark::default());
        assert_eq!(value["syncFailed"], serde_json::json!(false));
        assert_eq!(value["syncError"], serde_json::Value::Null);
        assert_eq!(value["todayCost"], serde_json::json!(4.82));
    }

    #[test]
    fn usage_errors_are_not_treated_as_empty_success() {
        assert!(usage_payload_ok(200, &serde_json::json!({"success": true, "data": {"days": []}})));
        assert!(!usage_payload_ok(500, &serde_json::json!({"success": true})));
        assert!(!usage_payload_ok(200, &serde_json::json!({"success": false, "data": null})));
        assert!(!usage_payload_ok(200, &serde_json::json!({"data": {"days": []}})));
    }

    #[test]
    fn snapshot_write_clears_previous_failure() {
        let dir = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        let fresh = serde_json::json!({
            "updatedAt": "09:20",
            "syncFailed": false,
            "syncError": null,
            "failedAt": null,
            "recentDays": [{"date": "2026-12-23", "costUsd": 4.82, "tokens": 400}],
        });
        assert!(write_widget_snapshot(&dir, &fresh));
        let stored: serde_json::Value =
            serde_json::from_slice(&std::fs::read(dir.join("widget-snapshot.json")).unwrap()).unwrap();
        assert_eq!(stored["syncFailed"], serde_json::json!(false));
        assert_eq!(stored["recentDays"].as_array().unwrap().len(), 1);
        std::fs::remove_dir_all(dir).unwrap();
    }
}
