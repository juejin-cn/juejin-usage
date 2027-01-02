import { SubscriptionUsageGrid } from '@/components/SubscriptionUsageGrid';
import { type ComponentType, memo, startTransition, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Xmark } from '@gravity-ui/icons';
import { Button, Chip } from '@heroui/react';
import {
  ALL_RANGE_DAYS,
  DASHBOARD_RANGE_DAYS,
  DashboardFilter,
  type DashboardRange,
  type DashboardRangeControlProps,
} from '@/components/DashboardFilter';
import { DashboardLoadError } from '@/components/DashboardLoadError';
import { DashboardLoadingSkeleton } from '@/components/DashboardLoadingSkeleton';
import { DashboardOverviewCard } from '@/components/DashboardOverviewCard';
import { DailyUsageTrendCard } from '@/components/DailyUsageTrendCard';
import { ModelSpeedCard } from '@/components/ModelSpeedCard';
import { TokenUsageTrendCard } from '@/components/TokenUsageTrendCard';
// 分时热力图：暂时注释，保留组件便于以后恢复
// import { HourlyActivityHeatmap } from '@/components/HourlyActivityHeatmap';
import { StatusBanner } from '@/components/StatusBanner';
import { ProjectUsagePanel } from '@/components/ProjectUsagePanel';
import { UsageDistributionCard } from '@/components/UsageDistributionCard';
import { EMPTY_RANGE_MESSAGE, useDashboardData } from '@/hooks/useDashboardData';
import { useSyncProgress } from '@/hooks/useSyncProgress';
import { useLocalStorage } from '@/hooks/useLocalStorage';
import { useShareSnapshot } from '@/hooks/ShareSnapshotContext';
import { isCliBackend } from '@/lib/api';
import { projectDashboardForDate } from '@/lib/dashboard-data';
import { buildModelSpeedRows } from '@/lib/model-speed';
import { scheduleAfterPaint } from '@/lib/schedule-after-paint';
import { DATA_SYNCED_EVENT } from '@/lib/shell-events';
import { localDateNow } from '@/lib/stats-timezone';
import { sourceLabel } from '@/lib/tokens';
import {
  buildVisibleMetricTrends,
  buildToolModelDistributions,
  buildToolRowsFromProject,
  filterHeatmapDaysBySources,
  filterModelRowsBySources,
  filterProjectRowsBySources,
  filterTrendRowsBySources,
  summarizeTrendRows,
} from '@/lib/usage-filter';

const SHARE_RANGE_LABELS: Record<DashboardRange, string> = {
  today: '今天',
  'last-7-days': '近 7 天',
  'last-30-days': '近 30 天',
  'last-90-days': '近 90 天',
  all: '全部时间',
};

const MemoDashboardOverviewCard = memo(DashboardOverviewCard);
const MemoTokenUsageTrendCard = memo(TokenUsageTrendCard);
const MemoDailyUsageTrendCard = memo(DailyUsageTrendCard);
const MemoProjectUsagePanel = memo(ProjectUsagePanel);
const MemoUsageDistributionCard = memo(UsageDistributionCard);

/**
 * Stagger heavy below-the-fold modules after range/filter switches so top KPI
 * NumberFlow animations get uninterrupted frame budget. Initial load commits immediately.
 */
function useStagedValue<T>(value: T, delayMs: number, immediate: boolean): T {
  const [staged, setStaged] = useState(value);
  const initializedRef = useRef(false);

  useEffect(() => {
    if (immediate || !initializedRef.current) {
      if (!immediate) initializedRef.current = true;
      setStaged(value);
      return;
    }
    const timer = window.setTimeout(() => {
      startTransition(() => setStaged(value));
    }, delayMs);
    return () => window.clearTimeout(timer);
  }, [value, delayMs, immediate]);

  return staged;
}

/**
 * Tabs `range` updates immediately; data fetch waits until after paint so
 * selected background + label colors can commit without contending with I/O.
 */
function useDeferredDashboardRange(range: DashboardRange): DashboardRange {
  const [dataRange, setDataRange] = useState(range);

  useEffect(() => {
    if (dataRange === range) return;
    return scheduleAfterPaint(() => {
      startTransition(() => setDataRange(range));
    });
  }, [range, dataRange]);

  return dataRange;
}

/** HeroUI dashboard backed by the same usage dataset as the root route. */
export function DashboardPage({
  RangeControl,
  active = true,
}: {
  RangeControl?: ComponentType<DashboardRangeControlProps>;
  active?: boolean;
} = {}) {
  const [range, setRange] = useLocalStorage<DashboardRange>(
    'tud.dashboardRange',
    'last-7-days',
    (value): value is DashboardRange =>
      typeof value === 'string' && value in DASHBOARD_RANGE_DAYS,
  );
  const [selectedDate, setSelectedDate] = useState<string | null>(null);
  const [selectedTools, setSelectedTools] = useState<string[]>([]);
  const [selectedProject, setSelectedProject] = useState<string | null>(null);
  const { publishSnapshot } = useShareSnapshot();
  const dataRange = useDeferredDashboardRange(range);
  const requestedDays = DASHBOARD_RANGE_DAYS[dataRange];
  const { data, dataRangeDays: rangeDays, error, loading, refreshing, reload, source } =
    useDashboardData(requestedDays, selectedDate, active);
  // Phase / channel caption while the first screen waits on local sync.
  const { status: loadingStatus } = useSyncProgress(loading);
  // A real failure must show an error state; only "no usage in this range" is a banner.
  const loadFailed =
    source === 'api' &&
    !loading &&
    Boolean(error) &&
    error !== EMPTY_RANGE_MESSAGE;
  const view = useMemo(
    () => (selectedDate ? projectDashboardForDate(data, selectedDate) : data),
    [data, selectedDate],
  );
  const dayScoped = selectedDate != null;
  const isHourly = dayScoped || rangeDays === 1;
  const shareRangeLabel = selectedDate
    ? formatFilterDayLabel(selectedDate)
    : SHARE_RANGE_LABELS[range];
  const shareToolLabel = selectedTools.length > 0
    ? selectedTools.map(sourceLabel).join('、')
    : '全部工具';
  const showProjectDistribution = isCliBackend();
  const belowMetricsNode = useMemo(
    () =>
      isCliBackend() ? (
        <SubscriptionUsageGrid className="mt-4 grid-cols-1 gap-2.5 sm:grid-cols-2 md:grid-cols-3 [&>*]:order-3 [&>*]:self-stretch [&>[data-metric-count='3']]:order-1 [&>[data-metric-count='2']]:order-2" />
      ) : null,
    [],
  );

  useEffect(() => {
    const available = new Set(view.toolModelUsage.map((row) => row.source));
    setSelectedTools((current) => {
      const next = current.filter((source) => available.has(source));
      return next.length === current.length ? current : next;
    });
  }, [view.toolModelUsage]);

  useEffect(() => {
    if (!active) return;
    const onSynced = () => {
      void reload();
    };
    window.addEventListener(DATA_SYNCED_EVENT, onSynced);
    return () => window.removeEventListener(DATA_SYNCED_EVENT, onSynced);
  }, [active, reload]);

  const handleRangeChange = (next: DashboardRange) => {
    if (next === range) return;
    setSelectedDate(null);
    setSelectedProject(null);
    setRange(next);
  };

  const handleSelectProject = useCallback((project: string | null) => {
    setSelectedProject(project);
  }, []);

  const visibleToolRows = useMemo(
    () => {
      if (selectedTools.length === 0) return view.toolModelUsage;
      const selected = new Set(selectedTools);
      return view.toolModelUsage.filter((row) => selected.has(row.source));
    },
    [selectedTools, view.toolModelUsage],
  );
  const visibleTrendRows = useMemo(
    () =>
      filterTrendRowsBySources({
        dailyRows: view.rangeDailyUsage,
        hourlyRows: view.todayHourlyUsage,
        hourlyApiRows: data.hourlyApiRows,
        hourlyDate: selectedDate ?? (isHourly ? localDateNow() : undefined),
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
    ? dayScoped
      ? '当日小时'
      : '今日小时'
    : rangeDays >= ALL_RANGE_DAYS
      ? '全部时间'
      : `近 ${rangeDays} 日`;
  const visibleProjectRows = useMemo(
    () => filterProjectRowsBySources(view.projectModelUsage, selectedTools),
    [selectedTools, view.projectModelUsage],
  );

  useEffect(() => {
    if (!selectedProject) return;
    const stillVisible = visibleProjectRows.some(
      (row) => row.project === selectedProject,
    );
    if (!stillVisible) setSelectedProject(null);
  }, [selectedProject, visibleProjectRows]);

  const selectedProjectRow = useMemo(
    () =>
      selectedProject
        ? visibleProjectRows.find((row) => row.project === selectedProject) ??
          null
        : null,
    [selectedProject, visibleProjectRows],
  );

  const visibleDistributions = useMemo(() => {
    if (selectedProjectRow) {
      return buildToolModelDistributions(
        buildToolRowsFromProject(selectedProjectRow),
      );
    }
    return buildToolModelDistributions(visibleToolRows);
  }, [selectedProjectRow, visibleToolRows]);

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
      }),
    [
      data.heatmapDailyUsage,
      data.heatmapDays,
      data.hourlyApiRows,
      data.modelRows,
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
  const visibleSpeedRows = useMemo(
    () => buildModelSpeedRows(visibleModelRows),
    [visibleModelRows],
  );

  // Publish the visible usage so the receipt modal can render the same
  // range, tool selection and totals the dashboard is showing.
  useEffect(() => {
    if (loading || refreshing) return;
    publishSnapshot({
      rangeLabel: shareRangeLabel,
      summary: visibleSummary,
      toolLabel: shareToolLabel,
      tools: visibleToolRows
        .filter((row) => row.tokens > 0 || row.costUsd > 0)
        .map((row) => ({
          source: row.source,
          label: sourceLabel(row.source),
          tokens: row.tokens,
          costUsd: row.costUsd,
        })),
    });
  }, [
    loading,
    publishSnapshot,
    refreshing,
    shareRangeLabel,
    shareToolLabel,
    visibleSummary,
    visibleToolRows,
  ]);

  // Keep heatmap array reference stable across range switches when its content didn't change,
  // so the 364-tile HeatmapSection never re-renders during KPI NumberFlow rolls.
  const stableHeatmapRef = useRef<{ key: string; days: typeof visibleHeatmapDays }>({
    key: '',
    days: visibleHeatmapDays,
  });
  const heatmapFingerprint = useMemo(() => {
    const first = visibleHeatmapDays[0];
    const last = visibleHeatmapDays[visibleHeatmapDays.length - 1];
    let total = 0;
    for (let i = 0; i < visibleHeatmapDays.length; i++) {
      total += visibleHeatmapDays[i]!.tokens;
    }
    return `${visibleHeatmapDays.length}:${first?.date ?? ''}:${last?.date ?? ''}:${total}`;
  }, [visibleHeatmapDays]);
  const stableHeatmapDays = useMemo(() => {
    if (stableHeatmapRef.current.key === heatmapFingerprint) {
      return stableHeatmapRef.current.days;
    }
    stableHeatmapRef.current = { key: heatmapFingerprint, days: visibleHeatmapDays };
    return visibleHeatmapDays;
  }, [heatmapFingerprint, visibleHeatmapDays]);

  const stableModelRowsRef = useRef<{ key: string; rows: typeof visibleModelRows }>({
    key: '',
    rows: visibleModelRows,
  });
  const modelRowsFingerprint = useMemo(
    () =>
      `${visibleModelRows.length}:${visibleModelRows
        .slice(0, 6)
        .map((r) => `${r.source}:${r.model}:${r.tokens}`)
        .join('|')}`,
    [visibleModelRows],
  );
  const stableModelRows = useMemo(() => {
    if (stableModelRowsRef.current.key === modelRowsFingerprint) {
      return stableModelRowsRef.current.rows;
    }
    stableModelRowsRef.current = { key: modelRowsFingerprint, rows: visibleModelRows };
    return visibleModelRows;
  }, [modelRowsFingerprint, visibleModelRows]);

  const projectStage = useStagedValue(visibleProjectRows, 440, loading);
  const distributionStage = useStagedValue(visibleDistributions, 520, loading);

  const handleSelectDate = useCallback((date: string) => {
    setSelectedDate((current) => (current === date ? null : date));
  }, []);

  return (
    <div
      aria-busy={loading || refreshing || rangeDays !== DASHBOARD_RANGE_DAYS[range]}
      className="dashboard-page flex w-full min-w-0 flex-col"
    >
      <DashboardFilter
        RangeControl={RangeControl}
        active={active}
        selectedTools={selectedTools}
        tools={view.toolModelUsage}
        value={range}
        onChange={handleRangeChange}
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

      {source === 'api' && error && !loading && !loadFailed && (
        <div className="mb-4">
          <StatusBanner description={error} title="暂无用量数据" tone="warn" />
        </div>
      )}

      {loading ? (
        <DashboardLoadingSkeleton status={loadingStatus} />
      ) : loadFailed ? (
        <DashboardLoadError message={error!} onRetry={reload} />
      ) : (
        <div className="panel-fade-in relative isolate min-h-48">
          <MemoDashboardOverviewCard
            belowMetrics={belowMetricsNode}
            heatmapDays={stableHeatmapDays}
            metricTrendPeriodLabel={metricTrendPeriodLabel}
            metricTrendRows={metricTrendRows}
            metricTrends={visibleMetricTrends}
            modelRows={stableModelRows}
            onSelectDate={handleSelectDate}
            selectedDate={selectedDate}
            showLocalMetrics={isCliBackend()}
            summary={visibleSummary}
          />

          <section
            aria-label="用量图表"
            className="mt-4 grid min-w-0 grid-cols-1 gap-4 md:grid-cols-2"
          >
            <MemoTokenUsageTrendCard
              dailyRows={visibleTrendRows.dailyRows}
              dayScoped={dayScoped}
              hourly={isHourly}
              hourlyRows={visibleTrendRows.hourlyRows}
            />
            <MemoDailyUsageTrendCard
              dayScoped={dayScoped}
              hourly={isHourly}
              hourlyRows={visibleTrendRows.hourlyRows}
              rangeDays={rangeDays}
              rows={visibleTrendRows.dailyRows}
            />
            {/* 分时活跃热力图：按天热力图已并入概览大卡片，此处注释便于以后恢复
            <HourlyActivityHeatmap rows={data.hourlyUsage} />
            */}
            {showProjectDistribution && (
              <MemoProjectUsagePanel
                className="md:col-span-2"
                rows={projectStage}
                selectedProject={selectedProject}
                onSelectProject={handleSelectProject}
              />
            )}
            {/* 终端分布：暂无真实 API，先隐藏 mock 占位
            <UsageDistributionCard
              description="按编辑器与终端来源查看用量占比"
              rows={distributions.terminals}
              title="终端分布"
            />
            */}
            <MemoUsageDistributionCard
              category="工具"
              description="按编程工具与 Agent 查看用量占比"
              rows={distributionStage.tools}
              title="工具分布"
            />
            <MemoUsageDistributionCard
              category="模型"
              description="按模型查看 Token 与费用占比"
              rows={distributionStage.models}
              title="模型分布"
            />
            <ModelSpeedCard
              className="md:col-span-2"
              emptyHint={
                selectedDate
                  ? '日期下钻暂不支持测速，请切换到今天 / 近 7 天等时间范围查看'
                  : undefined
              }
              rows={visibleSpeedRows}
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
