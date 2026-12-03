import { SubscriptionUsageGrid } from '@/components/SubscriptionUsageGrid';
import { type ComponentType, startTransition, useEffect, useMemo, useState } from 'react';
import { Xmark } from '@gravity-ui/icons';
import { Button, Chip } from '@heroui/react';
import {
  DashboardFilter,
  type DashboardRange,
  type DashboardRangeControlProps,
} from '@/components/DashboardFilter';
import { DashboardLoadingSkeleton } from '@/components/DashboardLoadingSkeleton';
import { DashboardOverviewCard } from '@/components/DashboardOverviewCard';
import { DashboardRangeSyncOverlay } from '@/components/DashboardRangeSyncOverlay';
import { DailyUsageTrendCard } from '@/components/DailyUsageTrendCard';
import { TokenUsageTrendCard } from '@/components/TokenUsageTrendCard';
// 分时热力图：暂时注释，保留组件便于以后恢复
// import { HourlyActivityHeatmap } from '@/components/HourlyActivityHeatmap';
import { StatusBanner } from '@/components/StatusBanner';
import { ProjectUsagePanel } from '@/components/ProjectUsagePanel';
import { ToolModelUsagePanel } from '@/components/ToolModelUsagePanel';
import { UsageDistributionCard } from '@/components/UsageDistributionCard';
import { useDashboardData } from '@/hooks/useDashboardData';
import { useLocalStorage } from '@/hooks/useLocalStorage';
import { useShareSnapshot } from '@/hooks/ShareSnapshotContext';
import { isCliBackend } from '@/lib/api';
import { projectDashboardForDate } from '@/lib/dashboard-data';
import {
  MAX_LOOKBACK_DAYS,
  WEB_MAX_LOOKBACK_DAYS,
  formatDashboardRangeLabel,
  isDashboardRange,
  isValidDashboardDateRange,
  minDashboardDate,
  resolveDashboardQueryWindow,
  type DashboardDateRange,
  type DashboardQueryWindow,
} from '@/lib/dashboard-range';
import { scheduleAfterPaint } from '@/lib/schedule-after-paint';
import { DATA_SYNCED_EVENT } from '@/lib/shell-events';
import { localDateNow } from '@/lib/stats-timezone';
import { sourceLabel } from '@/lib/tokens';
import {
  buildVisibleMetricTrends,
  buildToolModelDistributions,
  filterHeatmapDaysBySources,
  filterModelRowsBySources,
  filterProjectRowsBySources,
  filterTrendRowsBySources,
  summarizeTrendRows,
} from '@/lib/usage-filter';

/**
 * Tabs `range` updates immediately; data fetch waits until after paint so
 * selected background + label colors can commit without contending with I/O.
 */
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
      startTransition(() => setDataWindow(nextWindow));
    });
  }, [dataWindow.from, dataWindow.range, dataWindow.to, nextWindow]);

  return dataWindow;
}

/** HeroUI dashboard backed by the same usage dataset as the root route. */
export function DashboardPage({ RangeControl }: { RangeControl?: ComponentType<DashboardRangeControlProps> } = {}) {
  const [range, setRange] = useLocalStorage<DashboardRange>(
    'tud.dashboardRange',
    'last-7-days',
    isDashboardRange,
  );
  const [customRange, setCustomRange] = useLocalStorage<DashboardDateRange | null>(
    'tud.dashboardCustomRange',
    null,
    (value): value is DashboardDateRange | null =>
      value === null || isValidDashboardDateRange(value),
  );
  const [selectedDate, setSelectedDate] = useState<string | null>(null);
  const [selectedTools, setSelectedTools] = useState<string[]>([]);
  const { publishSnapshot } = useShareSnapshot();
  const maxLookbackDays = isCliBackend()
    ? MAX_LOOKBACK_DAYS
    : WEB_MAX_LOOKBACK_DAYS;
  const today = localDateNow();
  const rangeWindow = useMemo(
    () =>
      resolveDashboardQueryWindow(range, customRange, undefined, {
        maxLookbackDays,
      }),
    [customRange, maxLookbackDays, range, today],
  );
  const dataWindow = useDeferredDashboardRange(rangeWindow);
  const {
    data,
    error,
    loading,
    refreshing,
    reload,
    source,
    rangeWindow: activeWindow,
  } = useDashboardData(dataWindow, selectedDate);
  const rangeDays = activeWindow.days;
  const view = useMemo(
    () => (selectedDate ? projectDashboardForDate(data, selectedDate) : data),
    [data, selectedDate],
  );
  const dayScoped = selectedDate != null;
  const isHourly = dayScoped || activeWindow.days === 1;
  const currentRangeLabel = formatDashboardRangeLabel(range, customRange);
  const shareRangeLabel = selectedDate
    ? formatFilterDayLabel(selectedDate)
    : currentRangeLabel;
  const shareToolLabel = selectedTools.length > 0
    ? selectedTools.map(sourceLabel).join('、')
    : '全部工具';
  const showProjectDistribution = isCliBackend();
  const minDate = minDashboardDate(maxLookbackDays);
  const maxDate = today;
  const hourlyDayScoped =
    dayScoped || (isHourly && activeWindow.to !== maxDate);

  useEffect(() => {
    const available = new Set(view.toolModelUsage.map((row) => row.source));
    setSelectedTools((current) => {
      const next = current.filter((source) => available.has(source));
      return next.length === current.length ? current : next;
    });
  }, [view.toolModelUsage]);

  useEffect(() => {
    const onSynced = () => {
      void reload();
    };
    window.addEventListener(DATA_SYNCED_EVENT, onSynced);
    return () => window.removeEventListener(DATA_SYNCED_EVENT, onSynced);
  }, [reload]);

  const handleRangeChange = (next: DashboardRange) => {
    if (next === range) return;
    setSelectedDate(null);
    setRange(next);
  };

  const handleCustomRangeApply = (next: DashboardDateRange) => {
    setCustomRange(next);
    setSelectedDate(null);
    if (range !== 'custom') setRange('custom');
  };

  const visibleToolRows = useMemo(
    () => {
      if (selectedTools.length === 0) return view.toolModelUsage;
      const selected = new Set(selectedTools);
      return view.toolModelUsage.filter((row) => selected.has(row.source));
    },
    [selectedTools, view.toolModelUsage],
  );
  const visibleDistributions = useMemo(
    () => buildToolModelDistributions(visibleToolRows),
    [visibleToolRows],
  );
  const visibleTrendRows = useMemo(
    () =>
      filterTrendRowsBySources({
        dailyRows: view.rangeDailyUsage,
        hourlyRows: view.todayHourlyUsage,
        hourlyApiRows: data.hourlyApiRows,
        hourlyDate: selectedDate ?? (isHourly ? activeWindow.to : undefined),
        heatmapDays: data.heatmapDays,
        modelRows: view.modelRows,
        toolRows: view.toolModelUsage,
        selectedSources: selectedTools,
      }),
    [
      data.heatmapDays,
      data.hourlyApiRows,
      isHourly,
      selectedDate,
      selectedTools,
      view.modelRows,
      view.rangeDailyUsage,
      view.todayHourlyUsage,
      view.toolModelUsage,
    ],
  );
  const metricTrendRows = isHourly
    ? visibleTrendRows.hourlyRows
    : visibleTrendRows.dailyRows;
  const metricTrendPeriodLabel = isHourly
    ? dayScoped || activeWindow.range === 'custom'
      ? '当日小时'
      : '今日小时'
    : currentRangeLabel;
  const visibleProjectRows = useMemo(
    () => filterProjectRowsBySources(view.projectModelUsage, selectedTools),
    [selectedTools, view.projectModelUsage],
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
        toolRows: view.toolModelUsage,
        selectedSources: selectedTools,
        rangeDays: dayScoped ? 1 : rangeDays,
        hourly: isHourly,
        currentDate: selectedDate ?? undefined,
        fromDate: dayScoped ? undefined : activeWindow.from,
        toDate: dayScoped ? undefined : activeWindow.to,
      }),
    [
      data.heatmapDailyUsage,
      data.heatmapDays,
      data.hourlyApiRows,
      data.modelRows,
      activeWindow.from,
      activeWindow.to,
      dayScoped,
      isHourly,
      rangeDays,
      selectedDate,
      selectedTools,
      view.toolModelUsage,
      visibleTrendRows,
    ],
  );
  const visibleHeatmapDays = useMemo(
    () =>
      filterHeatmapDaysBySources(
        data.heatmapDays,
        selectedTools,
        data.modelRows,
      ),
    [data.heatmapDays, data.modelRows, selectedTools],
  );
  const visibleModelRows = useMemo(
    () => filterModelRowsBySources(data.modelRows, selectedTools),
    [data.modelRows, selectedTools],
  );

  useEffect(() => {
    if (loading || refreshing) return;
    publishSnapshot({
      rangeLabel: shareRangeLabel,
      summary: visibleSummary,
      toolLabel: shareToolLabel,
    });
  }, [
    loading,
    publishSnapshot,
    refreshing,
    shareRangeLabel,
    shareToolLabel,
    visibleSummary,
  ]);
  const handleSelectDate = (date: string) => {
    setSelectedDate((current) => (current === date ? null : date));
  };

  return (
    <div
      aria-busy={loading || refreshing}
      className="dashboard-page flex w-full min-w-0 flex-col"
    >
      <DashboardFilter
        RangeControl={RangeControl}
        customRange={customRange}
        maxDate={maxDate}
        minDate={minDate}
        selectedTools={selectedTools}
        tools={view.toolModelUsage}
        value={range}
        onChange={handleRangeChange}
        onCustomRangeApply={handleCustomRangeApply}
        onToolsChange={setSelectedTools}
      />

      {selectedDate && (
        <div className="mb-4">
          <Chip className="gap-1.5" size="sm" variant="soft">
            <Chip.Label>当前筛选：{formatFilterDayLabel(selectedDate)}</Chip.Label>
            <Button
              aria-label="清除日期筛选"
              className="h-5 min-w-0 gap-0.5 px-1.5 text-xs"
              size="sm"
              variant="ghost"
              onPress={() => setSelectedDate(null)}
            >
              <Xmark className="size-3.5" />
              清除
            </Button>
          </Chip>
        </div>
      )}

      {source === 'api' && error && !loading && (
        <div className="mb-4">
          <StatusBanner description={error} title="暂无用量数据" tone="warn" />
        </div>
      )}

      {loading ? (
        <div className="relative isolate min-h-48">
          <DashboardRangeSyncOverlay visible />
          <DashboardLoadingSkeleton />
        </div>
      ) : (
        <div className="relative isolate min-h-48">
          <DashboardRangeSyncOverlay visible={refreshing} />
          <DashboardOverviewCard
            belowMetrics={<>
              {isCliBackend() ? <SubscriptionUsageGrid className="mt-4 grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3 [&>*]:order-3 [&>*]:self-stretch [&>[data-metric-count='3']]:order-1 [&>[data-metric-count='2']]:order-2" />
              : null}
            </>}
            heatmapDays={visibleHeatmapDays}
            metricTrendPeriodLabel={metricTrendPeriodLabel}
            metricTrendRows={metricTrendRows}
            metricTrends={visibleMetricTrends}
            modelRows={visibleModelRows}
            onSelectDate={handleSelectDate}
            selectedDate={selectedDate}
            showLocalMetrics={isCliBackend()}
            summary={visibleSummary}
          />

          <section
            aria-label="用量图表"
            className="mt-4 grid min-w-0 grid-cols-1 gap-4 lg:grid-cols-2"
          >
            <TokenUsageTrendCard
              dailyRows={visibleTrendRows.dailyRows}
              dayScoped={hourlyDayScoped}
              hourly={isHourly}
              hourlyRows={visibleTrendRows.hourlyRows}
            />
            <DailyUsageTrendCard
              dayScoped={hourlyDayScoped}
              hourly={isHourly}
              hourlyRows={visibleTrendRows.hourlyRows}
              rangeDays={rangeDays}
              rangeLabel={currentRangeLabel}
              rows={visibleTrendRows.dailyRows}
            />
            {/* 分时活跃热力图：按天热力图已并入概览大卡片，此处注释便于以后恢复
            <HourlyActivityHeatmap rows={data.hourlyUsage} />
            */}
            <ToolModelUsagePanel rows={visibleToolRows} />
            {showProjectDistribution && (
              <ProjectUsagePanel rows={visibleProjectRows} />
            )}
            {/* 终端分布：暂无真实 API，先隐藏 mock 占位
            <UsageDistributionCard
              description="按编辑器与终端来源查看用量占比"
              rows={distributions.terminals}
              title="终端分布"
            />
            */}
            <UsageDistributionCard
              description="按编程工具与 Agent 查看用量占比"
              rows={visibleDistributions.tools}
              title="工具分布"
            />
            <UsageDistributionCard
              description="按模型查看 Token 与费用占比"
              rows={visibleDistributions.models}
              title="模型分布"
            />
          </section>
        </div>
      )}
    </div>
  );
}

/** `YYYY-MM-DD` → `X月X日` (UTC calendar parts, same as heatmap cells). */
function formatFilterDayLabel(date: string): string {
  const [, month = '1', day = '1'] = date.slice(0, 10).split('-');
  return `${Number(month)}月${Number(day)}日`;
}
