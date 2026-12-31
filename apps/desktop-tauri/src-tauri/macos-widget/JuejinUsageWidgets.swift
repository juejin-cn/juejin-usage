import Darwin
import Foundation
import SwiftUI
import WidgetKit

// MARK: - Snapshot Model

struct WidgetSourceItem: Codable, Hashable {
    let source: String
    let label: String
    let colorHex: String
    let tokens: Double
    let pct: Int
}

struct WidgetHeatmapCell: Codable, Hashable {
    let date: String
    let tokens: Double
}

struct WidgetRecentDay: Codable, Hashable {
    let date: String
    let costUsd: Double
    let tokens: Double
}

struct WidgetSnapshot: Codable {
    let updatedAt: String
    let currencySymbol: String
    let todayCost: Double
    let todayTokens: Double
    let yesterdayCost: Double
    let yesterdayTokens: Double
    let todayHourlyTokens: [Double]
    let weekCost: Double
    let weekTokens: Double
    let cacheHitPct: Int?
    let topSources: [WidgetSourceItem]
    let streakDays: Int
    let heatmapTotalTokens: Double
    let heatmapDays: [WidgetHeatmapCell]
    let recentDays: [WidgetRecentDay]?
    let syncFailed: Bool?
    let failedAt: String?
    let syncError: String?
    let isPlaceholder: Bool?

    static let sample = WidgetSnapshot(
        updatedAt: "刚刚",
        currencySymbol: "$",
        todayCost: 4.82,
        todayTokens: 3_420_000,
        yesterdayCost: 4.08,
        yesterdayTokens: 2_890_000,
        todayHourlyTokens: [
            0, 0, 0, 0, 0, 0, 0, 0,
            120_000, 380_000, 520_000, 610_000,
            240_000, 490_000, 680_000, 380_000,
            0, 0, 0, 0, 0, 0, 0, 0
        ],
        weekCost: 28.64,
        weekTokens: 18_450_000,
        cacheHitPct: 64,
        topSources: [
            WidgetSourceItem(source: "claude-code", label: "Claude Code", colorHex: "#F97316", tokens: 9_960_000, pct: 54),
            WidgetSourceItem(source: "codex", label: "Codex", colorHex: "#1F80FF", tokens: 5_720_000, pct: 31),
            WidgetSourceItem(source: "cursor", label: "Cursor", colorHex: "#10B981", tokens: 2_770_000, pct: 15),
        ],
        streakDays: 14,
        heatmapTotalTokens: 142_800_000,
        heatmapDays: (0..<84).map { idx in
            let wave = ((idx * 17 + 7) % 11)
            let tokens: Double = wave == 0 ? 0 : Double(wave) * 320_000
            return WidgetHeatmapCell(date: "d-\(idx)", tokens: tokens)
        },
        recentDays: [
            WidgetRecentDay(date: "2026-12-17", costUsd: 3.12, tokens: 2_100_000),
            WidgetRecentDay(date: "2026-12-18", costUsd: 4.48, tokens: 3_050_000),
            WidgetRecentDay(date: "2026-12-19", costUsd: 2.96, tokens: 1_980_000),
            WidgetRecentDay(date: "2026-12-20", costUsd: 5.21, tokens: 3_640_000),
            WidgetRecentDay(date: "2026-12-21", costUsd: 4.02, tokens: 2_720_000),
            WidgetRecentDay(date: "2026-12-22", costUsd: 4.08, tokens: 2_890_000),
            WidgetRecentDay(date: "2026-12-23", costUsd: 4.82, tokens: 3_420_000),
        ],
        syncFailed: false,
        failedAt: nil,
        syncError: nil,
        isPlaceholder: true
    )
}

enum SnapshotStore {
    private static func realHomeDirectory() -> String {
        if let pw = getpwuid(getuid()), let dir = pw.pointee.pw_dir {
            return String(cString: dir)
        }
        return NSHomeDirectory()
    }

    static func load() -> WidgetSnapshot {
        let home = realHomeDirectory()
        let path = (home as NSString).appendingPathComponent(".ai-usage/widget-snapshot.json")
        guard let data = try? Data(contentsOf: URL(fileURLWithPath: path)),
              let decoded = try? JSONDecoder().decode(WidgetSnapshot.self, from: data)
        else {
            return .sample
        }
        return decoded
    }
}

// MARK: - Formatting & Color Helpers

func formatCompactTokens(_ value: Double) -> String {
    if value >= 1_000_000_000 {
        return String(format: "%.2fB", value / 1_000_000_000)
    }
    if value >= 1_000_000 {
        return String(format: "%.1fM", value / 1_000_000)
    }
    if value >= 1_000 {
        return String(format: "%.1fK", value / 1_000)
    }
    return String(format: "%.0f", value)
}

func formatCost(_ value: Double, symbol: String) -> String {
    if value >= 100 {
        return "\(symbol)\(String(format: "%.1f", value))"
    }
    return "\(symbol)\(String(format: "%.2f", value))"
}

extension Color {
    init(hex: String) {
        let cleaned = hex.trimmingCharacters(in: CharacterSet.alphanumerics.inverted)
        var int: UInt64 = 0
        Scanner(string: cleaned).scanHexInt64(&int)
        let r = Double((int >> 16) & 0xFF) / 255.0
        let g = Double((int >> 8) & 0xFF) / 255.0
        let b = Double(int & 0xFF) / 255.0
        self.init(.sRGB, red: r, green: g, blue: b, opacity: 1.0)
    }
}

extension View {
    @ViewBuilder
    func widgetSurfaceBackground() -> some View {
        if #available(macOS 14.0, *) {
            self.containerBackground(.fill.tertiary, for: .widget)
        } else {
            self.padding().background(Color(NSColor.windowBackgroundColor))
        }
    }
}

// MARK: - Timeline Provider

struct UsageEntry: TimelineEntry {
    let date: Date
    let snapshot: WidgetSnapshot
}

struct UsageTimelineProvider: TimelineProvider {
    func placeholder(in context: Context) -> UsageEntry {
        UsageEntry(date: Date(), snapshot: .sample)
    }

    func getSnapshot(in context: Context, completion: @escaping (UsageEntry) -> Void) {
        let snap = context.isPreview ? .sample : SnapshotStore.load()
        completion(UsageEntry(date: Date(), snapshot: snap))
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<UsageEntry>) -> Void) {
        let now = Date()
        let entry = UsageEntry(date: now, snapshot: SnapshotStore.load())
        let nextRefresh = Calendar.current.date(byAdding: .minute, value: 15, to: now) ?? now.addingTimeInterval(900)
        completion(Timeline(entries: [entry], policy: .after(nextRefresh)))
    }
}

// MARK: - Sync Failure Badge

/// Shown when the last sync round failed. The snapshot still carries the last
/// successful dataset, so the numbers stay visible next to this warning.
struct SyncFailedBadge: View {
    let snapshot: WidgetSnapshot

    var body: some View {
        if snapshot.syncFailed == true {
            HStack(spacing: 3) {
                Image(systemName: "exclamationmark.triangle.fill")
                    .font(.system(size: 8, weight: .semibold))
                Text("同步失败")
                    .font(.system(size: 9, weight: .semibold))
            }
            .padding(.horizontal, 5)
            .padding(.vertical, 2)
            .background(Color.orange.opacity(0.18), in: Capsule())
            .foregroundStyle(Color.orange)
            .help(snapshot.syncError ?? "同步失败，显示上次数据")
        }
    }
}

// MARK: - Widget 1: Today Pulse (Small & Medium)

struct TodayPulseView: View {
    @Environment(\.widgetFamily) var family
    let entry: UsageEntry

    private var deltaPct: Int? {
        guard entry.snapshot.yesterdayCost > 0 else { return nil }
        let ratio = (entry.snapshot.todayCost - entry.snapshot.yesterdayCost) / entry.snapshot.yesterdayCost
        return Int((ratio * 100).rounded())
    }

    var body: some View {
        let snap = entry.snapshot
        let hours = snap.todayHourlyTokens.count == 24 ? snap.todayHourlyTokens : Array(repeating: 0.0, count: 24)
        let maxHour = max(hours.max() ?? 1, 1)
        let currentHour = Calendar.current.component(.hour, from: entry.date)

        VStack(alignment: .leading, spacing: 6) {
            HStack {
                HStack(spacing: 5) {
                    Circle()
                        .fill(Color.green)
                        .frame(width: 6, height: 6)
                    Text("TODAY")
                        .font(.system(size: 10, weight: .semibold))
                        .foregroundStyle(.secondary)
                }
                SyncFailedBadge(snapshot: snap)
                Spacer()
                if snap.syncFailed != true, let pct = deltaPct {
                    Text(pct >= 0 ? "+\(pct)%" : "\(pct)%")
                        .font(.system(size: 10, weight: .semibold).monospacedDigit())
                        .lineLimit(1)
                        .padding(.horizontal, 6)
                        .padding(.vertical, 2)
                        .background((pct >= 0 ? Color.green : Color.blue).opacity(0.16), in: Capsule())
                        .foregroundStyle(pct >= 0 ? Color.green : Color.blue)
                }
            }

            if family == .systemMedium {
                HStack(alignment: .bottom, spacing: 14) {
                    VStack(alignment: .leading, spacing: 3) {
                        Text(formatCost(snap.todayCost, symbol: snap.currencySymbol))
                            .font(.system(size: 28, weight: .bold, design: .rounded).monospacedDigit())
                            .lineLimit(1)
                            .minimumScaleFactor(0.75)
                        Text("\(formatCompactTokens(snap.todayTokens)) tokens")
                            .font(.system(size: 11, weight: .medium).monospacedDigit())
                            .foregroundStyle(.secondary)
                    }
                    .frame(width: 116, alignment: .leading)

                    HourlyPulseBars(hours: hours, maxHour: maxHour, currentHour: currentHour)
                        .frame(height: 54)
                }
                .padding(.top, 2)

                if !snap.topSources.isEmpty {
                    HStack(spacing: 10) {
                        ForEach(snap.topSources.prefix(3), id: \.source) { item in
                            HStack(spacing: 4) {
                                Circle()
                                    .fill(Color(hex: item.colorHex))
                                    .frame(width: 6, height: 6)
                                Text(item.label)
                                    .font(.system(size: 10, weight: .medium))
                                    .lineLimit(1)
                                Text("\(item.pct)%")
                                    .font(.system(size: 10, weight: .semibold).monospacedDigit())
                                    .foregroundStyle(.secondary)
                            }
                        }
                        Spacer()
                    }
                }
            } else {
                Spacer(minLength: 0)
                VStack(alignment: .leading, spacing: 2) {
                    Text(formatCost(snap.todayCost, symbol: snap.currencySymbol))
                        .font(.system(size: 26, weight: .bold, design: .rounded).monospacedDigit())
                        .lineLimit(1)
                        .minimumScaleFactor(0.7)
                    Text("\(formatCompactTokens(snap.todayTokens)) tokens")
                        .font(.system(size: 11, weight: .medium).monospacedDigit())
                        .foregroundStyle(.secondary)
                }
                Spacer(minLength: 4)
                HourlyPulseBars(hours: hours, maxHour: maxHour, currentHour: currentHour)
                    .frame(height: 30)
            }
        }
        .widgetSurfaceBackground()
    }
}

struct HourlyPulseBars: View {
    let hours: [Double]
    let maxHour: Double
    let currentHour: Int

    var body: some View {
        GeometryReader { geo in
            HStack(alignment: .bottom, spacing: 2) {
                ForEach(0..<24, id: \.self) { hour in
                    let val = hours[hour]
                    let ratio = val > 0 ? max(0.16, val / maxHour) : 0.09
                    RoundedRectangle(cornerRadius: 2, style: .continuous)
                        .fill(
                            hour == currentHour
                                ? Color(hex: "#1F80FF")
                                : (val > 0 ? Color(hex: "#1F80FF").opacity(0.55) : Color.secondary.opacity(0.18))
                        )
                        .frame(height: max(2, geo.size.height * ratio))
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .bottom)
        }
    }
}

struct TodayPulseWidget: Widget {
    let kind: String = "TodayPulseWidget"

    var body: some WidgetConfiguration {
        StaticConfiguration(kind: kind, provider: UsageTimelineProvider()) { entry in
            TodayPulseView(entry: entry)
        }
        .configurationDisplayName("今日脉冲")
        .description("实时查看今日 AI 编程费用、Token 消耗与 24 小时活跃脉冲。")
        .supportedFamilies([.systemSmall, .systemMedium])
    }
}

// MARK: - Widget 2: Token Mix (Medium)

struct TokenMixView: View {
    let entry: UsageEntry

    var body: some View {
        let snap = entry.snapshot
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                Text("TOKEN MIX · 7D")
                    .font(.system(size: 10, weight: .semibold))
                    .foregroundStyle(.secondary)
                if let cache = snap.cacheHitPct {
                    Text("Cache \(cache)%")
                        .font(.system(size: 10, weight: .semibold).monospacedDigit())
                        .padding(.horizontal, 6)
                        .padding(.vertical, 2)
                        .background(Color.green.opacity(0.16), in: Capsule())
                        .foregroundStyle(Color.green)
                }
                SyncFailedBadge(snapshot: snap)
                Spacer()
                Text(snap.isPlaceholder == true ? "示例" : snap.updatedAt)
                    .font(.system(size: 10))
                    .foregroundStyle(.secondary)
            }

            HStack(alignment: .center, spacing: 14) {
                VStack(alignment: .leading, spacing: 3) {
                    Text(formatCompactTokens(snap.weekTokens))
                        .font(.system(size: 25, weight: .bold, design: .rounded).monospacedDigit())
                        .lineLimit(1)
                        .minimumScaleFactor(0.75)
                    Text(formatCost(snap.weekCost, symbol: snap.currencySymbol))
                        .font(.system(size: 12, weight: .medium).monospacedDigit())
                        .foregroundStyle(.secondary)
                }
                .frame(width: 112, alignment: .leading)

                VStack(alignment: .leading, spacing: 5) {
                    ForEach(snap.topSources.prefix(3), id: \.source) { item in
                        HStack(spacing: 6) {
                            Circle()
                                .fill(Color(hex: item.colorHex))
                                .frame(width: 7, height: 7)
                            Text(item.label)
                                .font(.system(size: 11, weight: .medium))
                                .lineLimit(1)
                            Spacer()
                            Text(formatCompactTokens(item.tokens))
                                .font(.system(size: 10).monospacedDigit())
                                .foregroundStyle(.secondary)
                            Text("\(item.pct)%")
                                .font(.system(size: 11, weight: .semibold).monospacedDigit())
                                .frame(width: 30, alignment: .trailing)
                        }
                    }
                }
            }

            Spacer(minLength: 0)

            GeometryReader { geo in
                HStack(spacing: 2) {
                    ForEach(snap.topSources.prefix(4), id: \.source) { item in
                        let w = max(6, geo.size.width * CGFloat(item.pct) / 100.0)
                        RoundedRectangle(cornerRadius: 3, style: .continuous)
                            .fill(Color(hex: item.colorHex))
                            .frame(width: w)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(Color.secondary.opacity(0.14), in: Capsule())
                .clipShape(Capsule())
            }
            .frame(height: 8)
        }
        .widgetSurfaceBackground()
    }
}

struct TokenMixWidget: Widget {
    let kind: String = "TokenMixWidget"

    var body: some WidgetConfiguration {
        StaticConfiguration(kind: kind, provider: UsageTimelineProvider()) { entry in
            TokenMixView(entry: entry)
        }
        .configurationDisplayName("工具与模型分布")
        .description("展示近 7 日 AI 工具 Token 占比、费用与缓存命中率。")
        .supportedFamilies([.systemMedium])
    }
}

// MARK: - Widget 3: Usage Heatmap (Medium)

struct UsageHeatmapView: View {
    let entry: UsageEntry

    var body: some View {
        let snap = entry.snapshot
        let cells = snap.heatmapDays.suffix(84)
        let padded: [WidgetHeatmapCell] = cells.count == 84
            ? Array(cells)
            : Array(repeating: WidgetHeatmapCell(date: "", tokens: 0), count: max(0, 84 - cells.count)) + Array(cells)
        let maxTokens = max(padded.map(\.tokens).max() ?? 1, 1)

        VStack(alignment: .leading, spacing: 6) {
            HStack {
                Text("ACTIVITY · 12W")
                    .font(.system(size: 10, weight: .semibold))
                    .foregroundStyle(.secondary)
                Text("\(snap.streakDays) 天连击")
                    .font(.system(size: 10, weight: .semibold).monospacedDigit())
                    .padding(.horizontal, 6)
                    .padding(.vertical, 2)
                    .background(Color.orange.opacity(0.16), in: Capsule())
                    .foregroundStyle(Color.orange)
                SyncFailedBadge(snapshot: snap)
                Spacer()
                Text(formatCompactTokens(snap.heatmapTotalTokens))
                    .font(.system(size: 11, weight: .semibold).monospacedDigit())
                    .foregroundStyle(.secondary)
            }

            HStack(spacing: 4) {
                ForEach(0..<12, id: \.self) { col in
                    VStack(spacing: 4) {
                        ForEach(0..<7, id: \.self) { row in
                            let idx = col * 7 + row
                            let tokens = padded[idx].tokens
                            RoundedRectangle(cornerRadius: 2.5, style: .continuous)
                                .fill(heatColor(tokens: tokens, maxTokens: maxTokens))
                        }
                    }
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
        .widgetSurfaceBackground()
    }

    private func heatColor(tokens: Double, maxTokens: Double) -> Color {
        guard tokens > 0 else { return Color.secondary.opacity(0.14) }
        let ratio = tokens / maxTokens
        if ratio < 0.25 { return Color.green.opacity(0.32) }
        if ratio < 0.50 { return Color.green.opacity(0.55) }
        if ratio < 0.78 { return Color.green.opacity(0.78) }
        return Color.green
    }
}

struct UsageHeatmapWidget: Widget {
    let kind: String = "UsageHeatmapWidget"

    var body: some WidgetConfiguration {
        StaticConfiguration(kind: kind, provider: UsageTimelineProvider()) { entry in
            UsageHeatmapView(entry: entry)
        }
        .configurationDisplayName("编程热力图")
        .description("展示过去 12 周的 AI 编程活跃度热力图与连续活跃天数。")
        .supportedFamilies([.systemMedium])
    }
}

// MARK: - Widget 4: 7-Day Cost Trend (Medium)

struct CostTrendView: View {
    let entry: UsageEntry

    private func shortDay(_ iso: String) -> String {
        let parts = iso.split(separator: "-")
        guard parts.count == 3, let month = Int(parts[1]), let day = Int(parts[2]) else { return iso }
        return "\(month)/\(day)"
    }

    var body: some View {
        let snap = entry.snapshot
        let days = snap.recentDays ?? []
        let totalCost = days.reduce(0) { $0 + $1.costUsd }
        let avgCost = days.isEmpty ? 0 : totalCost / Double(days.count)
        let maxCost = max(days.map(\.costUsd).max() ?? 0, 0.0001)
        let todayKey = days.last?.date

        VStack(alignment: .leading, spacing: 6) {
            HStack {
                Text("7D COST TREND")
                    .font(.system(size: 10, weight: .semibold))
                    .foregroundStyle(.secondary)
                SyncFailedBadge(snapshot: snap)
                Spacer()
                Text(snap.isPlaceholder == true ? "示例" : snap.updatedAt)
                    .font(.system(size: 10))
                    .foregroundStyle(.secondary)
            }

            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Text(formatCost(totalCost, symbol: snap.currencySymbol))
                    .font(.system(size: 22, weight: .bold, design: .rounded).monospacedDigit())
                    .lineLimit(1)
                    .minimumScaleFactor(0.75)
                Text("日均 \(formatCost(avgCost, symbol: snap.currencySymbol))")
                    .font(.system(size: 11, weight: .medium).monospacedDigit())
                    .foregroundStyle(.secondary)
            }

            if days.isEmpty {
                Text("暂无近 7 日消耗数据")
                    .font(.system(size: 11))
                    .foregroundStyle(.secondary)
            } else {
                HStack(alignment: .bottom, spacing: 8) {
                    ForEach(days, id: \.date) { day in
                        let ratio = day.costUsd > 0 ? max(0.12, day.costUsd / maxCost) : 0.06
                        let isToday = day.date == todayKey
                        VStack(spacing: 3) {
                            GeometryReader { geo in
                                VStack(spacing: 0) {
                                    Spacer(minLength: 0)
                                    RoundedRectangle(cornerRadius: 4, style: .continuous)
                                        .fill(
                                            isToday
                                                ? Color(hex: "#1F80FF")
                                                : Color(hex: "#1F80FF").opacity(day.costUsd > 0 ? 0.32 : 0.12)
                                        )
                                        .frame(height: max(3, geo.size.height * ratio))
                                }
                            }
                            Text(isToday ? "今" : shortDay(day.date))
                                .font(.system(size: 9, weight: isToday ? .semibold : .regular))
                                .foregroundStyle(isToday ? Color(hex: "#1F80FF") : .secondary)
                        }
                    }
                }
                .padding(.top, 2)
            }
        }
        .widgetSurfaceBackground()
    }
}

struct CostTrendWidget: Widget {
    let kind: String = "CostTrendWidget"

    var body: some WidgetConfiguration {
        StaticConfiguration(kind: kind, provider: UsageTimelineProvider()) { entry in
            CostTrendView(entry: entry)
        }
        .configurationDisplayName("7 日消耗趋势")
        .description("展示近 7 日每日消耗柱状趋势、总花费与日均花费。")
        .supportedFamilies([.systemMedium])
    }
}

// MARK: - Bundle Entry

@main
struct JuejinUsageWidgetBundle: WidgetBundle {
    var body: some Widget {
        TodayPulseWidget()
        TokenMixWidget()
        UsageHeatmapWidget()
        CostTrendWidget()
    }
}
