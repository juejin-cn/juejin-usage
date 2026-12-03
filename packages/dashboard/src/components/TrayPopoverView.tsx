import {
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
  ProgressBar,
  Skeleton,
  Tabs,
  Tooltip,
} from '@heroui/react';
import { buildUsageMetricTrendValues } from '@juejin-opensource/jusage-core/dashboard-trend';
import {
  ToolChannelSelect,
  type DashboardRange,
} from './DashboardFilter';
import { DashboardRangeSyncOverlay } from './DashboardRangeSyncOverlay';
import { DailyUsageTrendCard } from './DailyUsageTrendCard';
import { useAnimatedNumber } from '@/hooks/useAnimatedNumber';
import { useDashboardData } from '@/hooks/useDashboardData';
import { fetchSyncStatus } from '@/lib/api';
import {
  DASHBOARD_RANGE_OPTIONS,
  formatDashboardRangeLabel,
  isDashboardRange,
  isValidDashboardDateRange,
  resolveDashboardQueryWindow,
  type DashboardDateRange,
  type DashboardQueryWindow,
} from '@/lib/dashboard-range';
import { formatTokens, formatTokensExact, formatUsd } from '@/lib/format';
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
import { AlmostEqual, Check, Globe } from '@gravity-ui/icons';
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

/** Tabs update immediately; data fetch waits until after paint. */
function useDeferredDashboardRange(
  nextWindow: DashboardQueryWindow,
): DashboardQueryWindow {
  const [dataWindow, setDataWindow] = useState(nextWindow);

  useEffect(() => {
    if (
      dataWindow.range === nextWindow.range &&
      dataWindow.from === nextWindow.from &&
      dataWindow.to === nextWindow.to
    ) {
      return;
    }
    return scheduleAfterPaint(() => {
      setDataWindow(nextWindow);
    });
  }, [dataWindow.from, dataWindow.range, dataWindow.to, nextWindow]);

  return dataWindow;
}

/** Dedicated React surface loaded inside the macOS tray popover window. */
export function TrayPopoverView() {
  const [panel, setPanel] = useState('dashboard');
  const [addRuntimeOpen, setAddRuntimeOpen] = useState(false);
  const [initialRuntime, setInitialRuntime] = useState<IntegrationTool | null>(null);
  const [modelPickerOpen, setModelPickerOpen] = useState(false);
  const [gatewayStatus, setGatewayStatus] = useState<TrayGatewayStatus>('loading');
  const gatewayAvailable = hasAgentRouter();
  const UsagePanel = gatewayAvailable ? Tabs.Panel : 'div';
  const [range, setRange] = useLocalStorage<DashboardRange>('tud.dashboardRange', DEFAULT_DASHBOARD_RANGE, isDashboardRange);
  const [customRange] = useLocalStorage<DashboardDateRange | null>(
    'tud.dashboardCustomRange',
    null,
    (value): value is DashboardDateRange | null =>
      value === null || isValidDashboardDateRange(value),
  );
  const today = localDateNow();
  const rangeWindow = useMemo(
    () => resolveDashboardQueryWindow(range, customRange),
    [customRange, range, today],
  );
  const dataWindow = useDeferredDashboardRange(rangeWindow);
  const rangeLabel = formatDashboardRangeLabel(range, customRange);
  const {
    data,
    error,
    loading,
    refreshing,
    reload,
    rangeWindow: activeWindow,
  } = useDashboardData(dataWindow);
  const rangeDays = activeWindow.days;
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
  const [lastSyncAt, setLastSyncAt] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [selectedTools, setSelectedTools] = useState<string[]>([]);

  const reloadSyncStatus = useCallback(async () => {
    try {
      const status = await fetchSyncStatus();
      setLastSyncAt(status.lastSyncAt);
      setNow(Date.now());
    } catch {
      // Keep the last known timestamp. A transient IPC/API failure must not
      // make a previously synced tray look as though it has never synced.
      setNow(Date.now());
    }
  }, []);

  useEffect(() => {
    void reloadSyncStatus();
    let timer = 0;
    const onSynced = () => {
      // Hidden tray popover: skip — the data hook's visibility handler
      // refreshes when the popover is shown again.
      if (document.visibilityState === 'hidden') return;
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        void reload();
        void reloadSyncStatus();
      }, 250);
    };
    // The native popover stays mounted while hidden, so mount-only status
    // loading leaves this footer stale after an empty background sync.
    const onFocus = () => {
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
      setNow(Date.now());
      if (document.visibilityState !== 'hidden') {
        void reloadSyncStatus();
      }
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

  const isHourly = activeWindow.days === 1;

  const visibleTrendRows = useMemo(
    () =>
      filterTrendRowsBySources({
        dailyRows: rangeDailyUsage,
        hourlyRows: todayHourlyUsage,
        hourlyApiRows: data.hourlyApiRows,
        hourlyDate: isHourly ? activeWindow.to : undefined,
        heatmapDays: data.heatmapDays,
        modelRows: data.modelRows,
        toolRows: toolModelUsage,
        selectedSources: selectedTools,
      }),
    [
      data.heatmapDays,
      data.hourlyApiRows,
      data.modelRows,
      activeWindow.to,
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
        fromDate: isHourly ? undefined : activeWindow.from,
        toDate: activeWindow.to,
      }),
    [
      data.heatmapDailyUsage,
      data.heatmapDays,
      data.hourlyApiRows,
      data.modelRows,
      activeWindow.from,
      activeWindow.to,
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
      const trendPeriodLabel = isHourly
        ? activeWindow.range === 'custom'
          ? '当日小时'
          : '今日小时'
        : rangeLabel;

      return [
        {
          id: 'cost' as const,
          label: '预估费用',
          value: visibleSummary.totalCostUsd,
          trend: visibleMetricTrends.totalCostUsd,
          trendDisplay: 'percent' as const,
          format: formatUsd,
          exactFormat: formatUsd,
          trendValues: trendValues.costUsd,
          trendLabel: `${trendPeriodLabel}预估费用趋势`,
        },
        {
          id: 'totalTokens' as const,
          label: '总 Token',
          value: visibleSummary.totalTokens,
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
      activeWindow.range,
      isHourly,
      rangeLabel,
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
          {gatewayAvailable ? <Tabs.ListContainer className="w-fit">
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
            {panel === 'dashboard' ? <Tooltip closeDelay={80} delay={100}>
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
            </Tooltip> : null}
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
                    {DASHBOARD_RANGE_OPTIONS.map((option) => (
                      <Tabs.Tab
                        className="transition-none!"
                        id={option.id}
                        key={option.id}
                      >
                        <span className="text-xs font-normal">{option.label}</span>
                        <Tabs.Indicator className="bg-accent transition-none!" />
                      </Tabs.Tab>
                    ))}
                    {range === 'custom' ? (
                      <Tabs.Tab className="transition-none!" id="custom">
                        <span className="text-xs font-normal">自定义</span>
                        <Tabs.Indicator className="bg-accent transition-none!" />
                      </Tabs.Tab>
                    ) : null}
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
              <div className="relative isolate">
                <DashboardRangeSyncOverlay visible />
                <TrayLoadingSkeleton visibility={visibility} />
              </div>
            ) : error ? (
              <div className="flex items-center justify-center px-2 py-6 text-center text-xs text-muted">
                {error}
              </div>
            ) : (
              <div className="relative isolate grid gap-3.5">
                <DashboardRangeSyncOverlay visible={refreshing} />
                {metrics.some((metric) => visibility[metric.id]) && (
                  <section aria-label="用量指标" className="grid grid-cols-2 gap-2.5">
                    {metrics
                      .filter((metric) => visibility[metric.id])
                      .map((metric) => (
                        <Card
                          key={metric.label}
                          className="h-[5.5rem] min-h-[5.5rem] min-w-0 overflow-hidden rounded-2xl p-3"
                        >
                          <Card.Content className="grid h-full grid-rows-[1.25rem_1fr] content-start gap-3 p-0">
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
                            <div className="grid grid-cols-[minmax(0,1fr)_64px] items-end gap-2">
                              <AnimatedMetricValue
                                exactFormat={metric.exactFormat}
                                format={metric.format}
                                label={metric.label}
                                value={metric.value}
                              />
                              <MetricSparkline
                                isIncrease={(metric.trend?.changeValue ?? 0) >= 0}
                                label={metric.trendLabel}
                                values={metric.trendValues}
                              />
                            </div>
                          </Card.Content>
                        </Card>
                      ))}
                  </section>
                )}

                {visibility.trend && (
                  <DailyUsageTrendCard
                    compact
                    dayScoped={isHourly && activeWindow.to !== today}
                    hourly={isHourly}
                    hourlyRows={visibleTrendRows.hourlyRows}
                    rangeDays={rangeDays}
                    rangeLabel={rangeLabel}
                    rows={visibleTrendRows.dailyRows}
                  />
                )}

                {visibility.tools && topTools.length > 0 && (
                  <DistributionMiniCard
                    rows={topTools}
                    title={`工具分布 Top ${topTools.length}`}
                    totalTokens={visibleSummary.totalTokens}
                  />
                )}

                {visibility.models && topModels.length > 0 && (
                  <DistributionMiniCard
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
  return (
    <div aria-label="用量数据加载中" className="grid gap-3.5" role="status">
      {metricCount > 0 && (
        <section aria-hidden="true" className="grid grid-cols-2 gap-2.5">
          {Array.from({ length: metricCount }, (_, index) => (
            <Card
              className="h-[5.5rem] min-h-[5.5rem] min-w-0 overflow-hidden rounded-2xl p-3"
              key={index}
            >
              <Card.Content className="grid grid-rows-[auto_auto] content-start gap-4 p-0">
                <div className="flex items-center justify-between gap-2">
                  <Skeleton className="h-3 w-14 rounded-md" />
                  <Skeleton className="h-5 w-12 rounded-full" />
                </div>
                <div className="grid grid-cols-[minmax(0,1fr)_64px] items-end gap-2">
                  <Skeleton className="h-6 w-20 rounded-md" />
                  <Skeleton className="h-6 w-16 justify-self-end rounded-md" />
                </div>
              </Card.Content>
            </Card>
          ))}
        </section>
      )}

      {visibility.trend && (
        <Card aria-hidden="true" className="overflow-hidden rounded-2xl p-3">
          <Card.Header className="flex-row items-center justify-between">
            <Skeleton className="h-4 w-20 rounded-md" />
            <Skeleton className="h-6 w-24 rounded-lg" />
          </Card.Header>
          <Card.Content>
            <Skeleton className="h-40 w-full rounded-xl" />
          </Card.Content>
        </Card>
      )}

      {Array.from(
        { length: Number(visibility.tools) + Number(visibility.models) },
        (_, index) => (
          <Card aria-hidden="true" className="rounded-2xl" key={index}>
            <Card.Header className="pb-0">
              <Skeleton className="h-4 w-28 rounded-md" />
            </Card.Header>
            <Card.Content className="space-y-3 pt-4">
              {Array.from({ length: 3 }, (_, row) => (
                <div
                  className="grid grid-cols-[1fr_5rem] items-center gap-3"
                  key={row}
                >
                  <Skeleton className="h-4 w-28 rounded-md" />
                  <Skeleton className="h-4 w-16 justify-self-end rounded-md" />
                </div>
              ))}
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
      ? `${isIncrease ? '+' : '−'}${formatTokens(Math.abs(trend.changeValue))}`
      : `${Math.abs(trend.changePct).toFixed(1)}%`;

  return (
    <Chip
      aria-label={`${direction} ${label}`}
      className="shrink-0"
      color={isIncrease ? 'success' : 'danger'}
      size="sm"
      variant="soft"
    >
      <span aria-hidden="true">{isIncrease ? '↑' : '↓'}</span>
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
  const animatedValue = useAnimatedNumber(value);

  return (
    <span
      aria-label={`${label} ${exactFormat(value)}`}
      className="min-w-0 truncate text-lg font-semibold leading-7 tracking-tight text-foreground tabular-nums"
      title={exactFormat(value)}
    >
      {format(animatedValue)}
    </span>
  );
}

/** Compact, non-interactive trend cue for metric cards. */
function MetricSparkline({
  isIncrease,
  label,
  values,
}: {
  isIncrease: boolean;
  label: string;
  values: number[];
}) {
  const gradientId = useId().replace(/:/g, '');
  const points = useMemo(
    () => values.filter((value) => Number.isFinite(value)),
    [values],
  );

  if (points.length < 2) {
    return (
      <div
        aria-hidden="true"
        className="h-6 w-16 justify-self-end"
      />
    );
  }

  const width = 64;
  const height = 24;
  const padding = 2;
  const min = Math.min(...points);
  const max = Math.max(...points);
  const span = max - min || 1;
  const stroke = isIncrease ? 'var(--chart-2)' : 'var(--chart-5)';
  const path = points
    .map((value, index) => {
      const x =
        padding +
        (index / Math.max(points.length - 1, 1)) * (width - padding * 2);
      const y =
        height -
        padding -
        ((value - min) / span) * (height - padding * 2);
      return `${index === 0 ? 'M' : 'L'} ${x.toFixed(2)} ${y.toFixed(2)}`;
    })
    .join(' ');

  return (
    <div
      aria-label={label}
      className="pointer-events-none h-6 w-16 justify-self-end"
      role="img"
    >
      <svg
        aria-hidden="true"
        className="h-full w-full overflow-visible"
        viewBox={`0 0 ${width} ${height}`}
      >
        <defs>
          <linearGradient id={gradientId} x1="0" x2="0" y1="0" y2="1">
            <stop offset="0%" stopColor={stroke} stopOpacity={0.24} />
            <stop offset="100%" stopColor={stroke} stopOpacity={0} />
          </linearGradient>
        </defs>
        <path
          d={`${path} L ${width - padding} ${height} L ${padding} ${height} Z`}
          fill={`url(#${gradientId})`}
        />
        <path
          d={path}
          fill="none"
          stroke={stroke}
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeWidth="1.5"
        />
      </svg>
    </div>
  );
}

function DistributionMiniCard({
  title,
  rows,
  totalTokens,
}: {
  title: string;
  rows: Array<{ id: string; label: string; color: string; tokens: number; costUsd: number }>;
  totalTokens: number;
}) {
  return (
    <Card className="h-fit min-w-0 self-start rounded-2xl p-3">
      {/* Override Card.Content flex-1 so a stretched grid cell cannot inflate empty rows. */}
      <Card.Content className="grid flex-none! gap-2.5 p-0">
        <p className="text-xs font-medium text-muted">{title}</p>
        {rows.map((row) => {
          const pct = totalTokens > 0 ? (row.tokens / totalTokens) * 100 : 0;
          return (
            <div
              className="grid grid-cols-[minmax(0,132px)_minmax(0,1fr)_auto] items-center gap-x-2"
              key={row.id}
            >
              <span className="truncate text-xs font-medium text-foreground">
                {row.label}
              </span>
              <ProgressBar
                aria-label={`${row.label} 占比 ${pct.toFixed(1)}%`}
                className="w-full"
                maxValue={100}
                size="sm"
                value={pct}
              >
                <ProgressBar.Track className="h-2 rounded-full bg-surface-secondary">
                  <ProgressBar.Fill
                    className="rounded-full"
                    style={{ backgroundColor: row.color }}
                  />
                </ProgressBar.Track>
              </ProgressBar>
              <span className="text-right text-xs font-semibold tabular-nums text-foreground">
                {formatTokens(row.tokens)}
              </span>
            </div>
          );
        })}
      </Card.Content>
    </Card>
  );
}
