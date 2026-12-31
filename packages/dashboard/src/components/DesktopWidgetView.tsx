import { useCallback, useEffect, useMemo, useState, type MouseEvent } from 'react';
import {
  ArrowsRotateRight,
  ArrowUpRightFromSquare,
  ChevronDown,
  ChevronUp,
  Gear,
  TriangleExclamation,
  Xmark,
} from '@gravity-ui/icons';
import {
  fetchDaily,
  fetchHourly,
  type DailyUsageRow,
  type HourlyUsageRow,
} from '@/lib/api';
import { formatDisplayCost } from '@/lib/currency';
import { formatTokens } from '@/lib/format';
import { useCurrency } from '@/hooks/useCurrency';
import { DATA_SYNCED_EVENT } from '@/lib/shell-events';
import { localDateNow } from '@/lib/stats-timezone';
import { sourceColor, sourceLabel } from '@/lib/tokens';
import {
  getTauriDesktopBridge,
  type TauriWidgetId,
  type TauriWidgetLayer,
  type TauriWidgetMaterial,
  type TauriWidgetPreferences,
} from '@/lib/tauri-desktop';
import { cn } from '@/lib/utils';
import {
  collapsedWidgetMetric,
  describeWidgetSyncStatus,
  desktopWidgetRecentDateKeys as buildRecentDateKeys,
  type DesktopWidgetId,
  type WidgetSyncFailure,
  type WidgetSyncStatus,
} from '@/lib/desktop-widget';
import './DesktopWidgetView.css';

const WIDGET_POLL_MS = 60_000;

interface WidgetDataset {
  days: DailyUsageRow[];
  hours: HourlyUsageRow[];
  loading: boolean;
  error: string | null;
  /** Local timestamp of the last successful data load; kept across failures. */
  lastUpdatedAt: number | null;
}

function resolveWidgetId(): TauriWidgetId {
  const raw = new URLSearchParams(location.search).get('id');
  if (
    raw === 'today-pulse' ||
    raw === 'token-mix' ||
    raw === 'usage-heatmap' ||
    raw === 'cost-ticker'
  ) {
    return raw;
  }
  return 'today-pulse';
}

function shortDayLabel(iso: string): string {
  const [, m = '', d = ''] = iso.split('-');
  return `${Number(m)}/${Number(d)}`;
}

function computeStreak(daysMap: Map<string, DailyUsageRow>, todayIso: string): number {
  const keys = buildRecentDateKeys(90, todayIso).reverse();
  let streak = 0;
  for (let i = 0; i < keys.length; i += 1) {
    const row = daysMap.get(keys[i]!);
    if (row && row.tokens > 0) {
      streak += 1;
    } else if (i === 0) {
      // Allow today to have 0 usage yet without breaking yesterday's streak.
      continue;
    } else {
      break;
    }
  }
  return streak;
}

function useWidgetDataset(widgetId: TauriWidgetId) {
  const [state, setState] = useState<WidgetDataset>({
    days: [],
    hours: [],
    loading: true,
    error: null,
    lastUpdatedAt: null,
  });

  const reload = useCallback(async () => {
    try {
      const needDays = widgetId === 'usage-heatmap' ? 84 : 14;
      const [dailyRes, hourlyRes] = await Promise.all([
        fetchDaily(needDays),
        widgetId === 'today-pulse' ? fetchHourly(1) : Promise.resolve({ hours: [], timeZone: '' }),
      ]);
      setState({
        days: dailyRes.days ?? [],
        hours: hourlyRes.hours ?? [],
        loading: false,
        error: null,
        lastUpdatedAt: Date.now(),
      });
    } catch (err) {
      // Keep the previous dataset on screen and surface the failure instead.
      setState((prev) => ({
        ...prev,
        loading: false,
        error: err instanceof Error ? err.message : '数据加载失败',
      }));
    }
  }, [widgetId]);

  useEffect(() => {
    void reload();
    const timer = window.setInterval(() => void reload(), WIDGET_POLL_MS);
    const onSynced = () => void reload();
    window.addEventListener(DATA_SYNCED_EVENT, onSynced);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener(DATA_SYNCED_EVENT, onSynced);
    };
  }, [reload]);

  return { ...state, reload };
}

function WidgetSyncChip({ syncStatus, compact = false }: { syncStatus: WidgetSyncStatus; compact?: boolean }) {
  if (!syncStatus.failed) return null;
  return (
    <span
      role="status"
      title={syncStatus.detail}
      className="inline-flex shrink-0 items-center gap-1 rounded-full bg-amber-500/18 px-1.5 py-0.5 text-[10px] font-semibold leading-none text-amber-600 dark:text-amber-400"
    >
      <TriangleExclamation className="size-2.5" />
      {compact ? null : syncStatus.label}
    </span>
  );
}

function TodayPulseCard({
  days,
  hours,
  loading,
  isDarkSurface,
  syncStatus,
}: {
  days: DailyUsageRow[];
  hours: HourlyUsageRow[];
  loading: boolean;
  isDarkSurface: boolean;
  syncStatus: WidgetSyncStatus;
}) {
  const [mode, setMode] = useState<'cost' | 'tokens'>('cost');
  const todayIso = localDateNow();
  const [yesterdayIso] = buildRecentDateKeys(2, todayIso);

  const { todayRow, yesterdayRow, hourlyTotals, maxHourTokens, currentHour } = useMemo(() => {
    const map = new Map(days.map((row) => [row.date, row]));
    const totals = Array.from({ length: 24 }, () => 0);
    for (const item of hours) {
      if (item.date === todayIso && item.hour >= 0 && item.hour < 24) {
        totals[item.hour] = (totals[item.hour] ?? 0) + item.tokens;
      }
    }
    return {
      todayRow: map.get(todayIso),
      yesterdayRow: yesterdayIso ? map.get(yesterdayIso) : undefined,
      hourlyTotals: totals,
      maxHourTokens: Math.max(...totals, 1),
      currentHour: new Date().getHours(),
    };
  }, [days, hours, todayIso, yesterdayIso]);

  const todayTokens = todayRow?.tokens ?? 0;
  const todayCost = todayRow?.costUsd ?? 0;
  const prevValue = mode === 'cost' ? (yesterdayRow?.costUsd ?? 0) : (yesterdayRow?.tokens ?? 0);
  const currValue = mode === 'cost' ? todayCost : todayTokens;
  const deltaPct =
    prevValue > 0 ? Math.round(((currValue - prevValue) / prevValue) * 100) : null;

  const mutedText = isDarkSurface ? 'text-white/55' : 'text-black/50 dark:text-white/55';
  const pillBg = isDarkSurface
    ? 'bg-white/10 text-white/80'
    : 'bg-black/5 text-black/70 dark:bg-white/10 dark:text-white/80';

  return (
    <div className="flex h-full flex-col justify-between">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-1.5">
          <span className="widget-live-dot" />
          <span className={cn('text-[10px] font-semibold tracking-[0.08em] uppercase', mutedText)}>
            TODAY
          </span>
        </div>
        {syncStatus.failed ? (
          <WidgetSyncChip syncStatus={syncStatus} />
        ) : deltaPct !== null ? (
          <span
            className={cn(
              'rounded-full px-1.5 py-0.5 text-[10px] font-semibold leading-none',
              deltaPct >= 0
                ? 'bg-emerald-500/18 text-emerald-500 dark:text-emerald-400'
                : 'bg-sky-500/18 text-sky-500 dark:text-sky-400',
            )}
          >
            {deltaPct >= 0 ? `+${deltaPct}%` : `${deltaPct}%`}
          </span>
        ) : (
          <span className={cn('rounded-full px-1.5 py-0.5 text-[10px] leading-none', pillBg)}>
            LIVE
          </span>
        )}
      </div>

      <button
        type="button"
        onMouseDown={(e) => e.stopPropagation()}
        onClick={(e) => {
          e.stopPropagation();
          setMode((m) => (m === 'cost' ? 'tokens' : 'cost'));
        }}
        title="点击切换主指标（费用 / Token）"
        className="group my-1 flex flex-col items-start border-0 bg-transparent p-0 text-left outline-none cursor-pointer"
      >
        <span className="text-[28px] font-bold leading-none tracking-tight">
          {loading
            ? '—'
            : mode === 'cost'
              ? formatDisplayCost(todayCost)
              : formatTokens(todayTokens)}
        </span>
        <span className={cn('mt-1.5 text-[11px] font-medium transition-opacity group-hover:opacity-100', mutedText)}>
          {mode === 'cost'
            ? `${formatTokens(todayTokens)} tokens`
            : `${formatDisplayCost(todayCost)} est.`}
        </span>
      </button>

      <div className="flex h-[34px] items-end gap-[2.5px] pt-1" aria-label="今日 24 小时脉冲">
        {hourlyTotals.map((val, hour) => {
          const ratio = val > 0 ? Math.max(0.16, val / maxHourTokens) : 0.08;
          const isNow = hour === currentHour;
          return (
            <div
              key={hour}
              className="flex-1 rounded-t-[2px] transition-all duration-300"
              style={{
                height: `${Math.round(ratio * 100)}%`,
                background: isNow
                  ? '#1f80ff'
                  : val > 0
                    ? isDarkSurface
                      ? 'rgba(96, 165, 250, 0.72)'
                      : 'rgba(31, 128, 255, 0.62)'
                    : isDarkSurface
                      ? 'rgba(255, 255, 255, 0.12)'
                      : 'rgba(128, 128, 140, 0.18)',
              }}
              title={`${String(hour).padStart(2, '0')}:00 · ${formatTokens(val)}`}
            />
          );
        })}
      </div>
    </div>
  );
}

function TokenMixCard({
  days,
  loading,
  isDarkSurface,
  syncStatus,
}: {
  days: DailyUsageRow[];
  loading: boolean;
  isDarkSurface: boolean;
  syncStatus: WidgetSyncStatus;
}) {
  const [windowDays, setWindowDays] = useState<1 | 7>(7);
  const todayIso = localDateNow();

  const summary = useMemo(() => {
    const keys = new Set(buildRecentDateKeys(windowDays, todayIso));
    let totalTokens = 0;
    let totalCost = 0;
    let totalInput = 0;
    let cachedInput = 0;
    const bySource = new Map<string, number>();

    for (const row of days) {
      if (!keys.has(row.date)) continue;
      totalTokens += row.tokens;
      totalCost += row.costUsd;
      totalInput += (row.inputTokens ?? 0) + (row.cachedInputTokens ?? 0);
      cachedInput += row.cachedInputTokens ?? 0;
      if (row.sources && row.sources.length > 0) {
        for (const src of row.sources) {
          bySource.set(src.source, (bySource.get(src.source) ?? 0) + src.tokens);
        }
      }
    }

    const sorted = Array.from(bySource.entries())
      .filter(([, tokens]) => tokens > 0)
      .sort((a, b) => b[1] - a[1]);

    const top = sorted.slice(0, 3).map(([source, tokens]) => ({
      source,
      label: sourceLabel(source),
      color: sourceColor(source),
      tokens,
      pct: totalTokens > 0 ? Math.round((tokens / totalTokens) * 100) : 0,
    }));

    const cacheHitPct = totalInput > 0 ? Math.round((cachedInput / totalInput) * 100) : null;
    return { totalTokens, totalCost, top, cacheHitPct };
  }, [days, windowDays, todayIso]);

  const mutedText = isDarkSurface ? 'text-white/55' : 'text-black/50 dark:text-white/55';
  const trackBg = isDarkSurface ? 'bg-white/10' : 'bg-black/8 dark:bg-white/10';

  return (
    <div className="flex h-full flex-col justify-between">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <span className={cn('text-[10px] font-semibold tracking-[0.08em] uppercase', mutedText)}>
            TOKEN MIX
          </span>
          {summary.cacheHitPct !== null ? (
            <span className="rounded-full bg-emerald-500/16 px-1.5 py-0.5 text-[10px] font-semibold leading-none text-emerald-500 dark:text-emerald-400">
              Cache {summary.cacheHitPct}%
            </span>
          ) : null}
          {syncStatus.failed ? <WidgetSyncChip syncStatus={syncStatus} /> : null}
        </div>
        <button
          type="button"
          onMouseDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            setWindowDays((d) => (d === 7 ? 1 : 7));
          }}
          className={cn(
            'rounded-full border-0 px-2 py-0.5 text-[10px] font-semibold cursor-pointer transition-colors',
            isDarkSurface
              ? 'bg-white/10 text-white/80 hover:bg-white/18'
              : 'bg-black/6 text-black/70 hover:bg-black/12 dark:bg-white/10 dark:text-white/80',
          )}
        >
          {windowDays === 7 ? '近 7 日' : '今日'}
        </button>
      </div>

      <div className="grid grid-cols-[122px_1fr] items-center gap-3.5 py-1">
        <div className="flex flex-col">
          <span className="text-[24px] font-bold leading-none tracking-tight">
            {loading ? '—' : formatTokens(summary.totalTokens)}
          </span>
          <span className={cn('mt-1.5 text-[11px] font-medium', mutedText)}>
            {formatDisplayCost(summary.totalCost)}
          </span>
        </div>

        <div className="flex flex-col gap-1.5">
          {summary.top.length === 0 ? (
            <span className={cn('text-[11px]', mutedText)}>
              {loading ? '加载中…' : '暂无用量记录'}
            </span>
          ) : (
            summary.top.map((item) => (
              <div key={item.source} className="flex items-center justify-between gap-2 text-[11px]">
                <div className="flex min-w-0 items-center gap-1.5">
                  <span
                    className="size-2 shrink-0 rounded-full"
                    style={{ backgroundColor: item.color }}
                  />
                  <span className="truncate font-medium">{item.label}</span>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  <span className={cn('text-[10px]', mutedText)}>{formatTokens(item.tokens)}</span>
                  <span className="w-7 text-right font-semibold">{item.pct}%</span>
                </div>
              </div>
            ))
          )}
        </div>
      </div>

      <div className={cn('flex h-2 w-full overflow-hidden rounded-full', trackBg)}>
        {summary.top.map((item) => (
          <div
            key={item.source}
            style={{
              width: `${Math.max(item.pct, 4)}%`,
              backgroundColor: item.color,
            }}
            className="h-full first:rounded-l-full last:rounded-r-full transition-all duration-300"
          />
        ))}
      </div>
    </div>
  );
}

function UsageHeatmapCard({
  days,
  loading,
  isDarkSurface,
  syncStatus,
}: {
  days: DailyUsageRow[];
  loading: boolean;
  isDarkSurface: boolean;
  syncStatus: WidgetSyncStatus;
}) {
  const todayIso = localDateNow();
  const [hovered, setHovered] = useState<{ date: string; tokens: number; costUsd: number } | null>(
    null,
  );

  const { weeks, totalTokens, streak, maxTokens } = useMemo(() => {
    const map = new Map(days.map((row) => [row.date, row]));
    const keys = buildRecentDateKeys(84, todayIso);
    let total = 0;
    let maxVal = 0;
    const cells = keys.map((date) => {
      const row = map.get(date);
      const tokens = row?.tokens ?? 0;
      const costUsd = row?.costUsd ?? 0;
      total += tokens;
      if (tokens > maxVal) maxVal = tokens;
      return { date, tokens, costUsd };
    });
    const cols: Array<typeof cells> = [];
    for (let i = 0; i < cells.length; i += 7) {
      cols.push(cells.slice(i, i + 7));
    }
    return {
      weeks: cols,
      totalTokens: total,
      streak: computeStreak(map, todayIso),
      maxTokens: Math.max(maxVal, 1),
    };
  }, [days, todayIso]);

  const mutedText = isDarkSurface ? 'text-white/55' : 'text-black/50 dark:text-white/55';

  const cellColor = (tokens: number) => {
    if (tokens <= 0) {
      return isDarkSurface ? 'rgba(255,255,255,0.09)' : 'rgba(120,125,140,0.14)';
    }
    const ratio = tokens / maxTokens;
    if (ratio < 0.25) return 'rgba(34, 197, 94, 0.34)';
    if (ratio < 0.5) return 'rgba(34, 197, 94, 0.58)';
    if (ratio < 0.78) return 'rgba(34, 197, 94, 0.82)';
    return '#22c55e';
  };

  return (
    <div className="flex h-full flex-col justify-between">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <span className={cn('text-[10px] font-semibold tracking-[0.08em] uppercase', mutedText)}>
            ACTIVITY · 12W
          </span>
          <span className="rounded-full bg-amber-500/16 px-1.5 py-0.5 text-[10px] font-semibold leading-none text-amber-500 dark:text-amber-400">
            {streak} 天连击
          </span>
          {syncStatus.failed ? <WidgetSyncChip syncStatus={syncStatus} /> : null}
        </div>
        <span className={cn('text-[11px] font-semibold', hovered ? '' : mutedText)}>
          {hovered
            ? `${shortDayLabel(hovered.date)} · ${formatTokens(hovered.tokens)}`
            : loading
              ? '—'
              : formatTokens(totalTokens)}
        </span>
      </div>

      <div
        className="grid flex-1 grid-cols-12 gap-[4px] py-2"
        onMouseLeave={() => setHovered(null)}
      >
        {weeks.map((week, colIdx) => (
          <div key={colIdx} className="grid grid-rows-7 gap-[4px]">
            {week.map((cell) => (
              <div
                key={cell.date}
                onMouseEnter={() => setHovered(cell)}
                className="rounded-[3px] transition-transform duration-150 hover:scale-115"
                style={{ backgroundColor: cellColor(cell.tokens) }}
                title={`${cell.date} · ${formatTokens(cell.tokens)}`}
              />
            ))}
          </div>
        ))}
      </div>

      <div className="flex items-center justify-between text-[10px]">
        <span className={mutedText}>过去 84 天 AI 编程活跃度</span>
        <div className="flex items-center gap-1">
          <span className={mutedText}>少</span>
          {[0, 0.2, 0.45, 0.72, 1].map((lvl, idx) => (
            <span
              key={idx}
              className="size-2 rounded-[2px]"
              style={{ backgroundColor: cellColor(lvl * maxTokens) }}
            />
          ))}
          <span className={mutedText}>多</span>
        </div>
      </div>
    </div>
  );
}

function CostTickerCard({
  days,
  loading,
  isDarkSurface,
  syncStatus,
}: {
  days: DailyUsageRow[];
  loading: boolean;
  isDarkSurface: boolean;
  syncStatus: WidgetSyncStatus;
}) {
  const todayIso = localDateNow();
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);

  const { series, totalCost, avgCost, maxCost } = useMemo(() => {
    const map = new Map(days.map((row) => [row.date, row]));
    const keys = buildRecentDateKeys(7, todayIso);
    const items = keys.map((date) => {
      const row = map.get(date);
      return {
        date,
        label: shortDayLabel(date),
        costUsd: row?.costUsd ?? 0,
        tokens: row?.tokens ?? 0,
        isToday: date === todayIso,
      };
    });
    const total = items.reduce((acc, item) => acc + item.costUsd, 0);
    const peak = Math.max(...items.map((item) => item.costUsd), 0.0001);
    return {
      series: items,
      totalCost: total,
      avgCost: total / 7,
      maxCost: peak,
    };
  }, [days, todayIso]);

  const activeItem = hoveredIdx !== null ? series[hoveredIdx] : null;
  const mutedText = isDarkSurface ? 'text-white/55' : 'text-black/50 dark:text-white/55';

  return (
    <div className="flex h-full flex-col justify-between">
      <div className="flex items-start justify-between">
        <div>
          <div className="flex items-center gap-1.5">
            <span className={cn('text-[10px] font-semibold tracking-[0.08em] uppercase', mutedText)}>
              7D COST TREND
            </span>
            {syncStatus.failed ? <WidgetSyncChip syncStatus={syncStatus} /> : null}
          </div>
          <div className="mt-0.5 flex items-baseline gap-2">
            <span className="text-[22px] font-bold leading-none tracking-tight">
              {loading
                ? '—'
                : formatDisplayCost(activeItem ? activeItem.costUsd : totalCost)}
            </span>
            <span className={cn('text-[11px] font-medium', mutedText)}>
              {activeItem
                ? `${activeItem.label} · ${formatTokens(activeItem.tokens)}`
                : `日均 ${formatDisplayCost(avgCost)}`}
            </span>
          </div>
        </div>
      </div>

      <div
        className="grid h-[76px] grid-cols-7 items-end gap-2 pt-2"
        onMouseLeave={() => setHoveredIdx(null)}
      >
        {series.map((item, idx) => {
          const pct = item.costUsd > 0 ? Math.max(12, Math.round((item.costUsd / maxCost) * 100)) : 6;
          const highlighted = hoveredIdx === idx || (hoveredIdx === null && item.isToday);
          return (
            <div
              key={item.date}
              onMouseEnter={() => setHoveredIdx(idx)}
              className="flex h-full flex-col items-center justify-end gap-1.5"
            >
              <div className="flex w-full flex-1 items-end">
                <div
                  className="w-full rounded-t-[6px] rounded-b-[2px] transition-all duration-200"
                  style={{
                    height: `${pct}%`,
                    background: highlighted
                      ? 'linear-gradient(180deg, #3b95ff 0%, #1f80ff 100%)'
                      : item.costUsd > 0
                        ? isDarkSurface
                          ? 'rgba(255, 255, 255, 0.24)'
                          : 'rgba(31, 128, 255, 0.28)'
                        : isDarkSurface
                          ? 'rgba(255, 255, 255, 0.08)'
                          : 'rgba(128, 128, 140, 0.14)',
                  }}
                />
              </div>
              <span
                className={cn(
                  'text-[10px] leading-none',
                  highlighted ? 'font-semibold text-[#1f80ff] dark:text-[#60a5fa]' : mutedText,
                )}
              >
                {item.isToday ? '今' : item.label}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

export function DesktopWidgetView() {
  useCurrency();
  const bridge = getTauriDesktopBridge();
  const widgetId = useMemo(resolveWidgetId, []);
  const [editing, setEditing] = useState(false);
  const [prefs, setPrefs] = useState<Pick<TauriWidgetPreferences, 'layer' | 'material' | 'locked'>>({
    layer: 'desktop',
    material: 'glass',
    locked: false,
  });
  const [collapsed, setCollapsed] = useState(false);
  const [syncFailure, setSyncFailure] = useState<WidgetSyncFailure | null>(null);
  const { days, hours, loading, error, lastUpdatedAt, reload } = useWidgetDataset(widgetId);

  useEffect(() => {
    let active = true;
    const apply = (next: TauriWidgetPreferences) => {
      setPrefs({ layer: next.layer, material: next.material, locked: next.locked });
      setCollapsed(Boolean(next.widgets?.[widgetId]?.collapsed));
    };
    bridge
      ?.getWidgetPreferences?.()
      .then((next) => {
        if (active) apply(next);
      })
      .catch(() => {});
    const stop = bridge?.onWidgetPreferences?.((next) => {
      if (active) apply(next);
    });
    return () => {
      active = false;
      stop?.();
    };
  }, [bridge, widgetId]);

  // Sync failure state: keep the last dataset rendered, mark the cards stale.
  useEffect(() => {
    let epoch = 0;
    const onSyncResult = (event: Event) => {
      const detail = (event as CustomEvent<{ ok: boolean; message?: string | null }>).detail;
      if (!detail || detail.ok) return;
      epoch += 1;
      setSyncFailure({ source: 'sync', message: detail.message ?? null, occurredAt: Date.now() });
    };
    const onSyncFailed = (payload: { message?: string | null } | null) => {
      epoch += 1;
      setSyncFailure({ source: 'sync', message: payload?.message ?? null, occurredAt: Date.now() });
    };
    const onSyncOk = () => {
      epoch += 1;
      setSyncFailure(null);
    };
    const started = epoch;
    void bridge?.getWidgetSyncState?.()
      .then((state) => {
        if (epoch !== started || !state?.failed) return;
        setSyncFailure({ source: 'sync', message: state.message ?? null, occurredAt: Date.now() });
      })
      .catch(() => {});
    window.addEventListener('tud:desktop-sync-result', onSyncResult);
    const stopSyncFailed = bridge?.onSyncFailed?.(onSyncFailed);
    const stopSyncOk = bridge?.onSyncOk?.(onSyncOk);
    return () => {
      epoch += 1;
      window.removeEventListener('tud:desktop-sync-result', onSyncResult);
      stopSyncFailed?.();
      stopSyncOk?.();
    };
  }, [bridge]);

  const updatePrefs = (changes: {
    layer?: TauriWidgetLayer;
    material?: TauriWidgetMaterial;
    locked?: boolean;
  }) => {
    setPrefs((prev) => ({ ...prev, ...changes }));
    void bridge?.setWidgetPreferences?.(changes);
  };

  const setCollapsedPreference = (next: boolean) => {
    setCollapsed(next);
    void bridge?.setWidgetPreferences?.({ toggleCollapse: [widgetId, next] });
  };

  const enterEditing = () => {
    if (collapsed) setCollapsedPreference(false);
    setEditing(true);
  };

  const handleMouseDown = (event: MouseEvent<HTMLDivElement>) => {
    if (event.button !== 0 || prefs.locked || editing) return;
    const target = event.target as HTMLElement | null;
    if (target?.closest('button, a, input, [role="button"]')) return;
    void bridge?.dragWidget?.();
  };

  const material: TauriWidgetMaterial = prefs.material;
  const isDarkSurface = material === 'dark-glass';
  const failure: WidgetSyncFailure | null = error
    ? { source: 'load', message: error, occurredAt: Date.now() }
    : syncFailure;
  const syncStatus = describeWidgetSyncStatus(failure, lastUpdatedAt);
  const collapsedMetric = collapsedWidgetMetric(widgetId as DesktopWidgetId, days, localDateNow());

  return (
    <div
      className="desktop-widget-root"
      data-widget={widgetId}
      data-material={material}
      data-collapsed={collapsed ? 'true' : 'false'}
      data-sync-failed={syncStatus.failed ? 'true' : 'false'}
      data-draggable={prefs.locked || editing ? 'false' : 'true'}
      onMouseDown={handleMouseDown}
      onContextMenu={(e) => {
        e.preventDefault();
        enterEditing();
      }}
    >
      {!collapsed ? (
        <div className="desktop-widget-actions" onMouseDown={(e) => e.stopPropagation()}>
          <button
            type="button"
            className="desktop-widget-action-btn"
            title="编辑小组件"
            onClick={(e) => {
              e.stopPropagation();
              enterEditing();
            }}
          >
            <Gear className="size-3" />
          </button>
          <button
            type="button"
            className="desktop-widget-action-btn"
            title="刷新数据"
            onClick={(e) => {
              e.stopPropagation();
              void reload();
            }}
          >
            <ArrowsRotateRight className="size-3" />
          </button>
          <button
            type="button"
            className="desktop-widget-action-btn"
            title="打开主面板"
            onClick={(e) => {
              e.stopPropagation();
              void bridge?.showMainWindow();
            }}
          >
            <ArrowUpRightFromSquare className="size-3" />
          </button>
          <button
            type="button"
            className="desktop-widget-action-btn"
            title="收起为紧凑条"
            aria-label="收起为紧凑条"
            onClick={(e) => {
              e.stopPropagation();
              setCollapsedPreference(true);
            }}
          >
            <ChevronUp className="size-3" />
          </button>
          <button
            type="button"
            className="desktop-widget-action-btn"
            title="隐藏小卡片"
            onClick={(e) => {
              e.stopPropagation();
              void bridge?.hideWidget?.();
            }}
          >
            <Xmark className="size-3" />
          </button>
        </div>
      ) : null}

      {editing ? (
        <div
          className="flex h-full flex-col justify-between gap-2 text-[11px]"
          onMouseDown={(e) => e.stopPropagation()}
        >
          <div className="flex items-center justify-between pr-20">
            <span className="font-semibold">编辑小组件</span>
            <button
              type="button"
              onClick={() => setEditing(false)}
              className="rounded-full border-0 bg-[#1f80ff] px-2.5 py-0.5 text-[10px] font-semibold text-white cursor-pointer"
            >
              完成
            </button>
          </div>

          <div className="flex flex-col gap-2">
            <div className="flex items-center justify-between gap-2">
              <span className="opacity-65">材质</span>
              <div className="flex gap-1">
                {(
                  [
                    ['glass', '毛玻璃'],
                    ['dark-glass', 'HUD'],
                    ['solid', '纯色'],
                  ] as const
                ).map(([value, label]) => (
                  <button
                    key={value}
                    type="button"
                    onClick={() => updatePrefs({ material: value })}
                    className={cn(
                      'rounded-md border-0 px-2 py-0.5 text-[10px] font-medium cursor-pointer',
                      prefs.material === value
                        ? 'bg-[#1f80ff] text-white'
                        : isDarkSurface
                          ? 'bg-white/12 text-white/80'
                          : 'bg-black/8 text-black/75 dark:bg-white/12 dark:text-white/80',
                    )}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex items-center justify-between gap-2">
              <span className="opacity-65">层级</span>
              <div className="flex gap-1">
                {(
                  [
                    ['desktop', '贴桌面'],
                    ['floating', '置顶'],
                  ] as const
                ).map(([value, label]) => (
                  <button
                    key={value}
                    type="button"
                    onClick={() => updatePrefs({ layer: value })}
                    className={cn(
                      'rounded-md border-0 px-2 py-0.5 text-[10px] font-medium cursor-pointer',
                      prefs.layer === value
                        ? 'bg-[#1f80ff] text-white'
                        : isDarkSurface
                          ? 'bg-white/12 text-white/80'
                          : 'bg-black/8 text-black/75 dark:bg-white/12 dark:text-white/80',
                    )}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex items-center justify-between gap-2">
              <span className="opacity-65">位置</span>
              <button
                type="button"
                onClick={() => updatePrefs({ locked: !prefs.locked })}
                className={cn(
                  'rounded-md border-0 px-2 py-0.5 text-[10px] font-medium cursor-pointer',
                  prefs.locked
                    ? 'bg-amber-500/20 text-amber-500'
                    : isDarkSurface
                      ? 'bg-white/12 text-white/80'
                      : 'bg-black/8 text-black/75 dark:bg-white/12 dark:text-white/80',
                )}
              >
                {prefs.locked ? '已锁定（点此解锁）' : '可拖动（点此锁定）'}
              </button>
            </div>
          </div>
        </div>
      ) : collapsed ? (
        <div className="desktop-widget-collapsed">
          <span className="widget-live-dot shrink-0" />
          <span className="desktop-widget-collapsed-title truncate text-[11px] font-semibold">{collapsedMetric.title}</span>
          {syncStatus.failed ? <WidgetSyncChip syncStatus={syncStatus} compact={widgetId === 'today-pulse'} /> : null}
          <span className="desktop-widget-collapsed-metric ml-auto shrink-0 text-[13px] font-bold leading-none tracking-tight">
            {loading
              ? '—'
              : collapsedMetric.kind === 'cost'
                ? formatDisplayCost(collapsedMetric.value)
                : formatTokens(collapsedMetric.value)}
          </span>
          <button
            type="button"
            className="desktop-widget-action-btn desktop-widget-action-btn--on-surface"
            title="展开小卡片"
            aria-label="展开小卡片"
            onClick={(e) => {
              e.stopPropagation();
              setCollapsedPreference(false);
            }}
          >
            <ChevronDown className="size-3" />
          </button>
          <button
            type="button"
            className="desktop-widget-action-btn desktop-widget-action-btn--on-surface"
            title="隐藏小卡片"
            aria-label="隐藏小卡片"
            onClick={(e) => {
              e.stopPropagation();
              void bridge?.hideWidget?.();
            }}
          >
            <Xmark className="size-3" />
          </button>
        </div>
      ) : widgetId === 'today-pulse' ? (
        <TodayPulseCard
          days={days}
          hours={hours}
          loading={loading}
          isDarkSurface={isDarkSurface}
          syncStatus={syncStatus}
        />
      ) : widgetId === 'token-mix' ? (
        <TokenMixCard
          days={days}
          loading={loading}
          isDarkSurface={isDarkSurface}
          syncStatus={syncStatus}
        />
      ) : widgetId === 'usage-heatmap' ? (
        <UsageHeatmapCard
          days={days}
          loading={loading}
          isDarkSurface={isDarkSurface}
          syncStatus={syncStatus}
        />
      ) : (
        <CostTickerCard
          days={days}
          loading={loading}
          isDarkSurface={isDarkSurface}
          syncStatus={syncStatus}
        />
      )}
    </div>
  );
}
