import WidgetKit

@_cdecl("juejin_reload_widget_timelines")
public func juejin_reload_widget_timelines() {
    WidgetCenter.shared.reloadAllTimelines()
}
