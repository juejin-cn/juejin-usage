import {
  memo,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react';
import { format, formatDistanceToNow } from 'date-fns';
import { zhCN } from 'date-fns/locale';
import {
  Button,
  Card,
  Chip,
  Tabs,
  Tooltip,
} from '@heroui/react';
import { ProviderIcon } from '@/components/ProviderIcon';
import { CompositionBar, CompositionTable } from '@/components/UsageComposition';
import { buildUsageMetricTrendValues } from '@juejin-opensource/jusage-core/dashboard-trend';
import {
  ALL_RANGE_DAYS,
  DASHBOARD_RANGE_DAYS,
  ToolChannelSelect,
  type DashboardRange,
} from './DashboardFilter';
import { DailyUsageTrendCard } from './DailyUsageTrendCard';
import { MetricSparkline } from './MetricSparkline';
import { TrendIcon } from './TrendIcon';
import { useAnimatedNumber } from '@/hooks/useAnimatedNumber';
import { useDashboardData } from '@/hooks/useDashboardData';
import { fetchSyncStatus } from '@/lib/api';
import { formatTokens, formatTokensExact } from '@/lib/format';
import {
  displayCostAmount,
  formatCostCaption,
  formatDisplayCost,
} from '@/lib/currency';
import { useCurrency } from '@/hooks/useCurrency';
import { cn } from '@/lib/utils';
import { scheduleAfterPaint } from '@/lib/schedule-after-paint';
import { DATA_SYNCED_EVENT } from '@/lib/shell-events';
import { localDateNow } from '@/lib/stats-timezone';
import { sourceColor, sourceLabel } from '@/lib/tokens';
import {
  buildVisibleMetricTrends,
  filterTrendRowsBySources,
  summarizeTrendRows,
} from '@/lib/usage-filter';
import type { IntegrationTool } from '@juejin-opensource/jusage-core/agent-router';
import { AlmostEqual, Check, Globe, Printer } from '@gravity-ui/icons';
import { Pencil } from 'lucide-react';
import { hasAgentRouter } from '@/lib/agent-router';
import { TrayGatewayRuntimes, type TrayGatewayStatus } from './TrayGatewayRuntimes';
import { ThemeToggle } from './ThemeToggle';
import { SubscriptionUsageGrid } from './SubscriptionUsageGrid';
import { useLocalStorage } from '@/hooks/useLocalStorage';
import { useTrayOverviewVisibility } from '@/hooks/useTrayOverviewVisibility';
import {
  TRAY_OVERVIEW_MODULES,
  type TrayOverviewVisibility,
} from '@/lib/tray-overview-preferences';
import { getTauriDesktopBridge } from '@/lib/tauri-desktop';
const DEFAULT_DASHBOARD_RANGE: DashboardRange = 'last-7-days';
import './TrayPopoverView.css';
const native = () => getTauriDesktopBridge()!;

const POPOVER_MAX_HEIGHT = 700;
const POPOVER_MIN_HEIGHT = 200;
const MemoDailyUsageTrendCard = memo(DailyUsageTrendCard);

/** Tabs update immediately; data fetch waits until after paint. */
function useDeferredDashboardRange(range: DashboardRange): DashboardRange {
  const [dataRange, setDataRange] = useState(range);

  useEffect(() => {
    if (dataRange === range) return;
    return scheduleAfterPaint(() => {
      setDataRange(range);
    });
  }, [range, dataRange]);

  return dataRange;
}

/** Dedicated React surface loaded inside the macOS tray popover window. */
export function TrayPopoverView() {
  useCurrency();
  const [panel, setPanel] = useState('dashboard');
  const [addRuntimeOpen, setAddRuntimeOpen] = useState(false);
  const [initialRuntime, setInitialRuntime] = useState<IntegrationTool | null>(null);
  const [modelPickerOpen, setModelPickerOpen] = useState(false);
  const [gatewayStatus, setGatewayStatus] = useState<TrayGatewayStatus>('loading');
  const gatewayAvailable = hasAgentRouter();
  const UsagePanel = gatewayAvailable ? Tabs.Panel : 'div';
  const [range, setRange] = useLocalStorage<DashboardRange>('tud.dashboardRange', DEFAULT_DASHBOARD_RANGE, (value): value is DashboardRange => typeof value === 'string' && Object.hasOwn(DASHBOARD_RANGE_DAYS,value));
  const dataRange = useDeferredDashboardRange(range);
  const { data, dataRangeDays: rangeDays, error, loading, reload } =
    useDashboardData(DASHBOARD_RANGE_DAYS[dataRange]);
  const isHourly = rangeDays === 1;
  const {
    distributions,
    rangeDailyUsage,
    todayHourlyUsage,
    toolModelUsage,
  } = data;
  const { visibility, setEnabled, reset, saveFailed } = useTrayOverviewVisibility();
  const [customizing, setCustomizing] = useState(false);
  const customizationId = useId();
  const hasUsage = Object.entries(visibility).some(
    ([id, enabled]) => id !== 'subscriptions' && enabled,
  );
  const headerRef = useRef<HTMLElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const footerRef = useRef<HTMLElement>(null);
  const lastSentHeight = useRef(0);
  const syncStatusInFlightRef = useRef(false);
  const lastSyncStatusFetchRef = useRef(0);
  const [lastSyncAt, setLastSyncAt] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [selectedTools, setSelectedTools] = useState<string[]>([]);

  const reloadSyncStatus = useCallback(async (force = false) => {
    if (syncStatusInFlightRef.current) return;
    const startedAt = Date.now();
    if (!force && startedAt - lastSyncStatusFetchRef.current < 500) return;
    syncStatusInFlightRef.current = true;
    lastSyncStatusFetchRef.current = startedAt;
    try {
      const status = await fetchSyncStatus();
      setLastSyncAt(status.lastSyncAt);
      setNow(Date.now());
    } catch {
      // Keep the last known timestamp. A transient IPC/API failure must not
      // make a previously synced tray look as though it has never synced.
      setNow(Date.now());
    } finally {
      syncStatusInFlightRef.current = false;
    }
  }, []);

  useEffect(() => {
    void reloadSyncStatus(true);
    let timer = 0;
    const onSynced = () => {
      // Hidden tray popover: skip — the data hook's visibility handler
      // refreshes when the popover is shown again.
      if (document.visibilityState === 'hidden') return;
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        void reload();
        void reloadSyncStatus(true);
      }, 250);
    };
    // The native popover stays mounted while hidden, so mount-only status
    // loading leaves this footer stale after an empty background sync.
    const onFocus = () => {
      if (document.visibilityState === 'hidden') return;
      void reloadSyncStatus();
    };
    window.addEventListener(DATA_SYNCED_EVENT, onSynced);
    window.addEventListener('focus', onFocus);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener(DATA_SYNCED_EVENT, onSynced);
      window.removeEventListener('focus', onFocus);
    };
  }, [reload, reloadSyncStatus]);

  useEffect(() => {
    const tick = () => {
      if (document.visibilityState === 'hidden') return;
      setNow(Date.now());
      void reloadSyncStatus();
    };
    const timer = window.setInterval(tick, 5 * 60_000);
    return () => window.clearInterval(timer);
  }, [reloadSyncStatus]);

  const availableTools = useMemo(
    () => toolModelUsage.filter((row) => row.tokens > 0),
    [toolModelUsage],
  );

  useEffect(() => {
    const availableSources = new Set(availableTools.map((tool) => tool.source));
    setSelectedTools((current) => {
      const next = current.filter((source) => availableSources.has(source));
      return next.length === current.length ? current : next;
    });
  }, [availableTools]);

  const visibleTrendRows = useMemo(
    () =>
      filterTrendRowsBySources({
        dailyRows: rangeDailyUsage,
        hourlyRows: todayHourlyUsage,
        hourlyApiRows: data.hourlyApiRows,
        hourlyDate: isHourly ? localDateNow() : undefined,
        heatmapDays: data.heatmapDays,
        modelRows: data.modelRows,
        toolRows: toolModelUsage,
        selectedSources: selectedTools,
      }),
    [
      data.heatmapDays,
      data.hourlyApiRows,
      data.modelRows,
      isHourly,
      rangeDailyUsage,
      selectedTools,
      todayHourlyUsage,
      toolModelUsage,
    ],
  );
  const visibleSummary = useMemo(
    () =>
      summarizeTrendRows({
        dailyRows: visibleTrendRows.dailyRows,
        hourlyRows: visibleTrendRows.hourlyRows,
        hourly: isHourly,
      }),
    [isHourly, visibleTrendRows],
  );
  const visibleMetricTrends = useMemo(
    () =>
      buildVisibleMetricTrends({
        currentDailyRows: visibleTrendRows.dailyRows,
        currentHourlyRows: visibleTrendRows.hourlyRows,
        heatmapDailyRows: data.heatmapDailyUsage,
        heatmapDays: data.heatmapDays,
        hourlyApiRows: data.hourlyApiRows,
        modelRows: data.modelRows,
        toolRows: toolModelUsage,
        selectedSources: selectedTools,
        rangeDays,
        hourly: isHourly,
      }),
    [
      data.heatmapDailyUsage,
      data.heatmapDays,
      data.hourlyApiRows,
      data.modelRows,
      isHourly,
      rangeDays,
      selectedTools,
      toolModelUsage,
      visibleTrendRows,
    ],
  );

  /** Keep the native tray window fitted to content; only the body scrolls at the cap. */
  useEffect(() => {
    const contentEl = contentRef.current;
    if (!contentEl) return;

    const measure = () => {
      const header = headerRef.current?.offsetHeight ?? 0;
      const footer = footerRef.current?.offsetHeight ?? 0;
      // scrollHeight covers children that still overflow the body viewport.
      const content = Math.max(contentEl.offsetHeight, contentEl.scrollHeight);
      const natural = header + content + footer;
      const clamped = Math.ceil(
        Math.min(Math.max(natural, panel === 'gateway' && addRuntimeOpen ? 600 : panel === 'gateway' && modelPickerOpen ? 420 : POPOVER_MIN_HEIGHT), POPOVER_MAX_HEIGHT),
      );
      if (clamped === lastSentHeight.current) return;
      lastSentHeight.current = clamped;
      void native().resizeTrayPopover(clamped).catch(() => {});
    };

    let frame = 0;
    let resizeTimer: ReturnType<typeof setTimeout> | undefined;
    const schedule = () => {
      cancelAnimationFrame(frame);
      clearTimeout(resizeTimer);
      // Settle disclosure/content layout before resizing the native window.
      if (panel === 'gateway') resizeTimer = setTimeout(() => { frame = requestAnimationFrame(measure); }, 120);
      else frame = requestAnimationFrame(() => { frame = requestAnimationFrame(measure); });
    };

    const resizeObserver = new ResizeObserver(schedule);
    resizeObserver.observe(contentEl);
    if (headerRef.current) resizeObserver.observe(headerRef.current);
    if (footerRef.current) resizeObserver.observe(footerRef.current);
    schedule();

    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(resizeTimer);
      resizeObserver.disconnect();
    };
  }, [customizing, loading, error, visibility, panel, modelPickerOpen, addRuntimeOpen]);

  const metrics = useMemo(
    () => {
      const trendRows = isHourly
        ? visibleTrendRows.hourlyRows
        : visibleTrendRows.dailyRows;
      const trendValues = buildUsageMetricTrendValues(trendRows);
      const trendPeriodLabel =
        isHourly
          ? '今日小时'
          : rangeDays >= ALL_RANGE_DAYS
            ? '全部时间'
            : `近 ${rangeDays} 日`;
      const requestCount =
        visibleSummary.requestCount ?? visibleSummary.knownRequestCount;
      const requestCaption =
        requestCount == null
          ? null
          : `${requestCount.toLocaleString('zh-CN')} 次请求`;
      const cacheDenom =
        visibleSummary.inputTokens +
        visibleSummary.cachedInputTokens +
        visibleSummary.cacheCreationInputTokens;
      const cacheHitCaption =
        cacheDenom > 0
          ? `缓存命中率 ${((visibleSummary.cachedInputTokens / cacheDenom) * 100).toFixed(1)}%`
          : null;

      return [
        {
          id: 'cost' as const,
          label: '预估费用',
          value: displayCostAmount(visibleSummary.totalCostUsd),
          caption: formatCostCaption(visibleSummary.totalCostUsd),
          trend: visibleMetricTrends.totalCostUsd,
          trendDisplay: 'percent' as const,
          format: formatDisplayCost,
          exactFormat: formatDisplayCost,
          trendValues: trendValues.costUsd,
          trendLabel: `${trendPeriodLabel}预估费用趋势`,
        },
        {
          id: 'totalTokens' as const,
          label: '总 Token',
          value: visibleSummary.totalTokens,
          caption: requestCaption,
          trend: visibleMetricTrends.totalTokens,
          trendDisplay: 'percent' as const,
          format: formatTokens,
          exactFormat: formatTokensExact,
          trendValues: trendValues.totalTokens,
          trendLabel: `${trendPeriodLabel}总 Token 趋势`,
        },
        {
          id: 'inputTokens' as const,
          label: '输入 Token',
          value: visibleSummary.inputTokens,
          caption: cacheHitCaption,
          trend: visibleMetricTrends.inputTokens,
          trendDisplay: 'tokens' as const,
          format: formatTokens,
          exactFormat: formatTokensExact,
          trendValues: trendValues.inputTokens,
          trendLabel: `${trendPeriodLabel}输入 Token 趋势`,
        },
        {
          id: 'outputTokens' as const,
          label: '输出 Token',
          value: visibleSummary.outputTokens,
          caption: null as string | null,
          trend: visibleMetricTrends.outputTokens,
          trendDisplay: 'tokens' as const,
          format: formatTokens,
          exactFormat: formatTokensExact,
          trendValues: trendValues.outputTokens,
          trendLabel: `${trendPeriodLabel}输出 Token 趋势`,
        },
      ] as const;
    },
    [
      isHourly,
      rangeDays,
      visibleMetricTrends,
      visibleSummary,
      visibleTrendRows,
    ],
  );

  const topTools = useMemo(
    () => availableTools
      .filter(
        (tool) =>
          selectedTools.length === 0 || selectedTools.includes(tool.source),
      )
      .slice(0, 3)
      .map((tool) => ({
        id: tool.source,
        label: sourceLabel(tool.source),
        color: sourceColor(tool.source),
        tokens: tool.tokens,
        costUsd: tool.costUsd,
      })),
    [availableTools, selectedTools],
  );

  const topModels = useMemo(
    () => {
      if (selectedTools.length === 0) return distributions.models.slice(0, 3);

      const selected = new Set(selectedTools);
      const models = new Map<
        string,
        { tokens: number; costUsd: number; bySource: Map<string, number> }
      >();
      for (const tool of availableTools) {
        if (!selected.has(tool.source)) continue;
        for (const model of tool.models) {
          const entry = models.get(model.model) ?? {
            tokens: 0,
            costUsd: 0,
            bySource: new Map<string, number>(),
          };
          entry.tokens += model.tokens;
          entry.costUsd += model.costUsd;
          entry.bySource.set(
            tool.source,
            (entry.bySource.get(tool.source) ?? 0) + model.tokens,
          );
          models.set(model.model, entry);
        }
      }

      return [...models.entries()]
        .map(([model, usage]) => {
          const dominantSource = [...usage.bySource.entries()].sort(
            (a, b) => b[1] - a[1],
          )[0]?.[0] ?? 'unknown';
          return {
            id: model,
            label: model,
            color: sourceColor(dominantSource),
            tokens: usage.tokens,
            costUsd: usage.costUsd,
          };
        })
        .sort((a, b) => b.tokens - a.tokens)
        .slice(0, 3);
    },
    [availableTools, distributions.models, selectedTools],
  );

  const modelProgressTotal = useMemo(() => {
    if (selectedTools.length === 0) return visibleSummary.totalTokens;
    const selected = new Set(selectedTools);
    return availableTools.reduce(
      (total, tool) => total + (selected.has(tool.source) ? tool.tokens : 0),
      0,
    );
  }, [availableTools, selectedTools, visibleSummary.totalTokens]);

  return (
    <Tabs selectedKey={panel} onSelectionChange={key => setPanel(String(key))} className="tray-popover bg-background font-sans text-foreground">
      <header
        ref={headerRef}
        className="tray-popover__header flex flex-col gap-2.5 px-4 py-3"
      >
        <div className="flex items-center justify-between">
          {gatewayAvailable ? <Tabs.ListContainer className="panel-tabs-fixed w-fit">
            <Tabs.List aria-label="面板切换" className="!h-8 !min-h-8 !gap-1 !p-1">
              <Tabs.Tab id="dashboard" aria-label="用量" className="!h-6 !min-h-6 !w-10 !min-w-10 !px-0 !py-0">
                <AlmostEqual className="size-4" aria-hidden="true" /><Tabs.Indicator />
              </Tabs.Tab>
              <Tabs.Tab id="gateway" aria-label="网关" className="!h-6 !min-h-6 !w-10 !min-w-10 !px-0 !py-0">
                <Globe className="size-4" aria-hidden="true" /><Tabs.Indicator />
              </Tabs.Tab>
            </Tabs.List>
          </Tabs.ListContainer> : <h1 className="text-md text-foreground">用量概览</h1>}
          <div className="flex items-center gap-2">
            {panel === 'dashboard' ? (
              <>
                <Tooltip closeDelay={80} delay={100}>
                  <Button
                    aria-label="打印刘海小票"
                    className="size-8 min-h-8 min-w-8 shrink-0 p-0"
                    isIconOnly
                    onPress={() => {
                      void native().openNotchReceipt?.({ range, tools: selectedTools });
                    }}
                    size="sm"
                    variant="tertiary"
                  >
                    <Printer className="size-4" aria-hidden="true" />
                  </Button>
                  <Tooltip.Content placement="bottom"><p>打印小票</p></Tooltip.Content>
                </Tooltip>
                <Tooltip closeDelay={80} delay={100}>
                  <Button
                    aria-label={customizing ? '保存用量概览' : '编辑用量概览'}
                    aria-expanded={customizing}
                    aria-controls={customizationId}
                    className="size-8 min-h-8 min-w-8 shrink-0 p-0"
                    isIconOnly
                    onPress={() => setCustomizing(open => !open)}
                    size="sm"
                    variant="tertiary"
                  >
                    {customizing ? <Check className="size-4" aria-hidden="true" /> : <Pencil className="size-4" aria-hidden="true" />}
                  </Button>
                  <Tooltip.Content placement="bottom"><p>{customizing ? '保存' : '编辑'}</p></Tooltip.Content>
                </Tooltip>
              </>
            ) : null}
            <ThemeToggle />
          </div>
        </div>
      </header>

      <div className="tray-popover__body">
        <div ref={contentRef} className="flex flex-col gap-2.5 px-4 pb-4">
          <UsagePanel id="dashboard" className="flex flex-col gap-2.5 p-0">
          {customizing && (
            <section
              id={customizationId}
              aria-label="自定义用量概览"
              className="rounded-2xl bg-surface p-3"
            >
              <div className="mb-2 flex items-center justify-between">
                <h2 className="text-sm font-medium">显示内容</h2>
                <button
                  type="button"
                  className="tray-overview-button text-xs text-accent-soft-foreground"
                  onClick={reset}
                >
                  恢复默认
                </button>
              </div>
              <div className="grid grid-cols-2 gap-x-3 gap-y-1">
                {TRAY_OVERVIEW_MODULES.map(({ id, label }) => (
                  <label
                    key={id}
                    className="flex cursor-pointer items-center gap-2 py-1.5 text-xs"
                  >
                    <input
                      type="checkbox"
                      checked={visibility[id]}
                      onChange={(event) => setEnabled(id, event.target.checked)}
                    />
                    {label}
                  </label>
                ))}
              </div>
              {saveFailed && (
                <p role="status" className="mt-2 text-xs text-danger">
                  设置暂时无法保存，关闭应用后可能恢复默认。
                </p>
              )}
            </section>
          )}

          {visibility.subscriptions && (
            <SubscriptionUsageGrid className="grid-cols-1 gap-2.5" />
          )}
          {hasUsage && (
            <div className="flex min-w-0 items-center gap-2">
              <Tabs
                className="w-fit shrink-0 text-center"
                selectedKey={range}
                onSelectionChange={(key) => {
                  const next = String(key) as DashboardRange;
                  if (next === range) return;
                  setRange(next);
                }}
              >
                <Tabs.ListContainer>
                  <Tabs.List
                    aria-label="时间范围"
                    className="w-fit *:h-6 *:w-fit *:px-3 *:text-sm *:font-normal *:transition-none! *:data-[selected=true]:text-accent-foreground"
                  >
                    <Tabs.Tab id="today">
                      <span className="text-xs font-normal">今天</span>
                      <Tabs.Indicator className="bg-accent" />
                    </Tabs.Tab>
                    <Tabs.Tab id="last-7-days">
                      <span className="text-xs font-normal">7D</span>
                      <Tabs.Indicator className="bg-accent" />
                    </Tabs.Tab>
                    <Tabs.Tab id="last-30-days">
                      <span className="text-xs font-normal">30D</span>
                      <Tabs.Indicator className="bg-accent" />
                    </Tabs.Tab>
                    <Tabs.Tab id="last-90-days">
                      <span className="text-xs font-normal">90D</span>
                      <Tabs.Indicator className="bg-accent" />
                    </Tabs.Tab>
                    <Tabs.Tab id="all">
                      <span className="text-xs font-normal">全部</span>
                      <Tabs.Indicator className="bg-accent" />
                    </Tabs.Tab>
                  </Tabs.List>
                </Tabs.ListContainer>
              </Tabs>

              <div className="flex min-h-8 min-w-0 shrink-0 items-center">
                {availableTools.length > 0 ? (
                  <ToolChannelSelect
                    selectedTools={selectedTools}
                    tools={availableTools}
                    onChange={setSelectedTools}
                  />
                ) : null}
              </div>
            </div>
          )}

          <div>
            {!hasUsage ? (
              <div className="py-4 text-center text-xs text-muted">
                <p>用量统计模块已隐藏</p>
                <button
                  type="button"
                  className="tray-overview-button mt-2 text-accent-soft-foreground"
                  onClick={reset}
                >
                  恢复默认显示
                </button>
              </div>
            ) : loading ? (
              <TrayLoadingSkeleton visibility={visibility} />
            ) : error ? (
              <div className="flex items-center justify-center px-2 py-6 text-center text-xs text-muted">
                {error}
              </div>
            ) : (
              <div className="panel-fade-in relative isolate grid gap-3.5">
                {metrics.some((metric) => visibility[metric.id]) && (() => {
                  const visibleMetrics = metrics.filter(
                    (metric) => visibility[metric.id],
                  );
                  const reserveCaption = visibleMetrics.some(
                    (metric) => metric.caption != null,
                  );

                  return (
                    <section aria-label="用量指标" className="grid grid-cols-2 gap-2.5">
                      {visibleMetrics.map((metric) => (
                        <Card
                          key={metric.label}
                          className={cn(
                            'h-full min-w-0 overflow-hidden rounded-2xl px-3.5 py-2.5',
                            reserveCaption ? 'min-h-[5.5rem]' : 'min-h-[4.5rem]',
                          )}
                        >
                          <Card.Content className="flex h-full flex-col gap-1.5 p-0">
                            <div className="flex h-5 min-w-0 items-center justify-between gap-2">
                              <p className="min-w-0 truncate text-xs font-medium leading-5 text-muted">
                                {metric.label}
                              </p>
                              <div className="flex h-5 shrink-0 items-center justify-end">
                                {metric.trend ? (
                                  <MetricTrend
                                    display={metric.trendDisplay}
                                    trend={metric.trend}
                                  />
                                ) : null}
                              </div>
                            </div>
                            <div className="grid grid-cols-[minmax(0,1fr)_4rem] items-end gap-2">
                              <div className="flex min-w-0 flex-col gap-0.5">
                                <AnimatedMetricValue
                                  exactFormat={metric.exactFormat}
                                  format={metric.format}
                                  label={metric.label}
                                  value={metric.value}
                                />
                                {metric.caption ? (
                                  <p className="truncate text-xs/4 text-muted tabular-nums">
                                    {metric.caption}
                                  </p>
                                ) : null}
                              </div>
                              <MetricSparkline
                                className={cn(
                                  'pointer-events-none w-16 justify-self-end',
                                  metric.caption ? 'h-7' : 'h-6',
                                )}
                                label={metric.trendLabel}
                                smooth
                                stroke={
                                  (metric.trend?.changeValue ?? 0) >= 0
                                    ? 'var(--chart-2)'
                                    : 'var(--chart-5)'
                                }
                                values={metric.trendValues}
                              />
                            </div>
                          </Card.Content>
                        </Card>
                      ))}
                    </section>
                  );
                })()}

                {visibility.trend && (
                  <MemoDailyUsageTrendCard
                    compact
                    hourly={isHourly}
                    hourlyRows={visibleTrendRows.hourlyRows}
                    rangeDays={rangeDays}
                    rows={visibleTrendRows.dailyRows}
                  />
                )}

                {visibility.tools && topTools.length > 0 && (
                  <DistributionMiniCard
                    category="工具"
                    rows={topTools}
                    title={`工具分布 Top ${topTools.length}`}
                    totalTokens={visibleSummary.totalTokens}
                  />
                )}

                {visibility.models && topModels.length > 0 && (
                  <DistributionMiniCard
                    category="模型"
                    rows={topModels}
                    title={`模型分布 Top ${topModels.length}`}
                    totalTokens={modelProgressTotal}
                  />
                )}
              </div>
            )}
          </div>
          </UsagePanel>
          {gatewayAvailable ? <Tabs.Panel id="gateway" className="p-0"><TrayGatewayRuntimes onConnectTool={id => { setInitialRuntime(id); setAddRuntimeOpen(true); }} initialTool={initialRuntime} addOpen={addRuntimeOpen} onAddOpenChange={setAddRuntimeOpen} onStatusChange={setGatewayStatus} onPickerOpenChange={setModelPickerOpen} /></Tabs.Panel> : null}
        </div>
      </div>

      <footer
        ref={footerRef}
        className="tray-popover__footer flex items-center px-4 py-2.5"
      >
        {panel === 'gateway' ? <span role="status" className={`flex items-center gap-1.5 text-xs leading-none ${gatewayStatus === 'running' ? 'text-success' : 'text-muted'}`}>
          <span aria-hidden="true" className={`size-2 rounded-full ${gatewayStatus === 'running' ? 'bg-success' : gatewayStatus === 'error' ? 'bg-warning' : 'bg-muted'}`} />
          {gatewayStatus === 'running' ? '网关运行中' : gatewayStatus === 'stopped' ? '网关未启动' : gatewayStatus === 'error' ? '网关状态读取失败' : '正在连接网关…'}
        </span> : <>
          <span aria-hidden="true" className="flex size-4 shrink-0 items-center justify-center rounded-full bg-success text-success-foreground">
            <Check className="size-3" />
          </span>
          <span className="ml-1.5 text-xs leading-none text-muted" title={lastSyncAt ? new Date(lastSyncAt).toLocaleString() : undefined}>
            最近同步：{formatLastSyncTime(lastSyncAt, now)}
          </span>
        </>}
        <button
          type="button"
          className="ml-auto text-xs leading-none text-accent-soft-foreground transition-colors hover:text-foreground"
          onClick={() => native().showMainWindow()}
        >
          打开主窗口
        </button>
      </footer>
    </Tabs>
  );
}

/** Preserve the tray's final content rhythm while the first dataset loads. */
function TrayLoadingSkeleton({
  visibility,
}: {
  visibility: TrayOverviewVisibility;
}) {
  const metricCount = [
    visibility.cost,
    visibility.totalTokens,
    visibility.inputTokens,
    visibility.outputTokens,
  ].filter(Boolean).length;
  const placeholder = 'rounded bg-surface-secondary';
  return (
    <div
      aria-label="用量数据加载中"
      className="panel-fade-in grid gap-3.5 motion-safe:animate-pulse"
      role="status"
    >
      {metricCount > 0 && (
        <section aria-hidden="true" className="grid grid-cols-2 gap-2.5">
          {Array.from({ length: metricCount }, (_, index) => (
            <Card
              className={cn(
                'min-w-0 overflow-hidden rounded-2xl px-3.5 py-2.5',
                visibility.totalTokens || visibility.inputTokens
                  ? 'min-h-[5.5rem]'
                  : 'min-h-[4.5rem]',
              )}
              key={index}
            >
              <Card.Content className="flex h-full flex-col gap-1.5 p-0">
                <div className="flex h-5 items-center justify-between gap-2">
                  <div className={`${placeholder} h-3.5 w-14`} />
                  <div className={`${placeholder} h-5 w-12 rounded-full`} />
                </div>
                <div className="grid grid-cols-[minmax(0,1fr)_4rem] items-end gap-2">
                  <div className="flex flex-col gap-1">
                    <div className={`${placeholder} h-6 w-20`} />
                    {visibility.totalTokens || visibility.inputTokens ? (
                      <div className={`${placeholder} h-3.5 w-20`} />
                    ) : null}
                  </div>
                  <div className={`${placeholder} h-6 w-16 justify-self-end`} />
                </div>
              </Card.Content>
            </Card>
          ))}
        </section>
      )}

      {visibility.trend && (
        <Card aria-hidden="true" className="overflow-hidden rounded-2xl p-3">
          <Card.Header className="flex-row items-center justify-between">
            <div className={`${placeholder} h-4 w-20`} />
            <div className={`${placeholder} h-6 w-24 rounded-lg`} />
          </Card.Header>
          <Card.Content>
            <div className={`${placeholder} h-40 w-full rounded-xl`} />
          </Card.Content>
        </Card>
      )}

      {Array.from(
        { length: Number(visibility.tools) + Number(visibility.models) },
        (_, index) => (
          <Card aria-hidden="true" className="rounded-2xl p-3.5" key={index}>
            <Card.Content className="grid gap-3 p-0">
              <div className={`${placeholder} h-4 w-24`} />
              <div className={`${placeholder} h-2.5 w-full rounded-full`} />
              <div className="space-y-2">
                {Array.from({ length: 3 }, (_, row) => (
                  <div
                    className="flex items-center justify-between gap-3"
                    key={row}
                  >
                    <div className={`${placeholder} h-4 w-28`} />
                    <div className={`${placeholder} h-4 w-20`} />
                  </div>
                ))}
              </div>
            </Card.Content>
          </Card>
        ),
      )}
    </div>
  );
}

function formatLastSyncTime(lastSyncAt: string | null, now: number): string {
  if (!lastSyncAt) return '从未';
  const date = new Date(lastSyncAt);
  const timestamp = date.getTime();
  if (Number.isNaN(timestamp)) return '未知';

  const elapsedSeconds = Math.max(0, Math.floor((now - timestamp) / 1_000));
  if (elapsedSeconds < 60) return '刚刚';

  if (elapsedSeconds < 7 * 24 * 60 * 60) {
    return formatDistanceToNow(date, { addSuffix: true, locale: zhCN });
  }

  return format(date, 'M/d HH:mm', { locale: zhCN });
}

function MetricTrend({
  display,
  trend,
}: {
  display: 'percent' | 'tokens';
  trend: { changePct: number; changeValue: number };
}) {
  const isIncrease = trend.changeValue >= 0;
  const direction = isIncrease ? '上涨' : '下降';
  const label =
    display === 'tokens'
      ? formatTokens(Math.abs(trend.changeValue))
      : `${Math.abs(trend.changePct).toFixed(1)}%`;

  return (
    <Chip
      aria-label={`${direction} ${label}`}
      className="h-5 shrink-0 gap-1 px-1.5 text-xs font-medium leading-4"
      color={isIncrease ? 'success' : 'danger'}
      size="sm"
      variant="soft"
    >
      <TrendIcon direction={isIncrease ? 'up' : 'down'} />
      <Chip.Label className="tabular-nums">{label}</Chip.Label>
    </Chip>
  );
}

function AnimatedMetricValue({
  exactFormat,
  format,
  label,
  value,
}: {
  exactFormat: (value: number) => string;
  format: (value: number) => string;
  label: string;
  value: number;
}) {
  const animatedValue = useAnimatedNumber(value, 420, value);

  return (
    <span
      aria-label={`${label} ${exactFormat(value)}`}
      className="block min-w-0 truncate font-[family-name:var(--font-dashboard-din)] text-[20px]/5 font-bold tracking-tight text-foreground tabular-nums"
      title={exactFormat(value)}
    >
      {format(animatedValue)}
    </span>
  );
}

function DistributionMiniCard({
  category,
  title,
  rows,
  totalTokens,
}: {
  category: '工具' | '模型';
  title: string;
  rows: Array<{ id: string; label: string; color: string; tokens: number; costUsd: number }>;
  totalTokens: number;
}) {
  const isTool = category === '工具';
  const sumTokens = rows.reduce((sum, row) => sum + row.tokens, 0);
  const shareTotal = Math.max(totalTokens, sumTokens);
  const compositionRows = rows
    .filter((row) => row.tokens > 0)
    .map((row) => ({
      key: row.id,
      label: row.label,
      count: row.tokens,
      color: row.color,
      icon:
        isTool && row.label !== '其他' ? (
          <ProviderIcon className="shrink-0" provider={row.id} size={15} />
        ) : undefined,
    }));

  return (
    <Card className="h-fit min-w-0 self-start rounded-2xl p-3.5">
      {/* Override Card.Content flex-1 so a stretched grid cell cannot inflate empty rows. */}
      <Card.Content className="grid flex-none! gap-3 p-0">
        <p className="text-sm font-medium text-foreground">{title}</p>
        <CompositionBar
          className="my-0"
          hasShares={shareTotal > 0}
          segments={compositionRows}
          total={shareTotal}
        />
        <CompositionTable
          ariaLabel={title}
          categoryLabel={category}
          hasShares={shareTotal > 0}
          quantityLabel="Token"
          rows={compositionRows}
          total={shareTotal}
        />
      </Card.Content>
    </Card>
  );
}
