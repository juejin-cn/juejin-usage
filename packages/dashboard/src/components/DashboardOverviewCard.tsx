import { HeatmapTooltip } from './HeatmapTooltip';
import { MetricSparkline } from './MetricSparkline';
import { TokenBreakdownPanel } from './TokenBreakdownPanel';
import { TrendIcon } from './TrendIcon';
import NumberFlow, {
  NumberFlowGroup,
  useCanAnimate,
  type Format,
} from '@number-flow/react';
import { memo, useEffect, useMemo, useState, type ReactNode } from 'react';
import { CircleHelp } from 'lucide-react';
import { Card } from '@/components/UsageCard';
import { Button, Chip, Tooltip } from '@heroui/react';
import { ActivityHeatmap } from '@/components/ActivityHeatmap';
import {
  buildUsageMetricTrendValues,
  type UsageMetricTrendPoint,
} from '@juejin-opensource/jusage-core/dashboard-trend';
import type { DailyUsageRow, ModelBreakdownRow } from '@/lib/api';
import type {
  DashboardMetricTrend,
  DashboardMetricTrends,
  DashboardUsageSummary,
} from '@/lib/dashboard-mock-data';
import { formatTokens, formatTokensExact } from '@/lib/format';
import {
  displayCostAmount,
  formatCostCaption,
  formatDisplayCost,
} from '@/lib/currency';
import { useCurrency } from '@/hooks/useCurrency';
import { cn } from '@/lib/utils';
import { shouldRollMetricDigits } from '@/lib/metric-digit-motion';
import { getTauriDesktopBridge } from '@/lib/tauri-desktop';

const MemoHeatmapSection = memo(HeatmapSection);

interface DashboardOverviewCardProps {
  /** Ordered hourly or daily buckets for the selected dashboard range. */
  metricTrendRows: readonly UsageMetricTrendPoint[];
  metricTrendPeriodLabel: string;
  heatmapDays: DailyUsageRow[];
  modelRows?: ModelBreakdownRow[];
  metricTrends: DashboardMetricTrends;
  summary: DashboardUsageSummary;
  selectedDate?: string | null;
  onSelectDate?: (date: string) => void;
  /** Local CLI/Desktop only: show request count + cache hit captions. */
  showLocalMetrics?: boolean;
  /** Subscription cards between overview metrics and heatmap. */
  belowMetrics?: ReactNode;
}

/** Four inline metrics and the daily heatmap, styled to match the tray overview. */
export function DashboardOverviewCard({
  metricTrendRows,
  metricTrendPeriodLabel,
  heatmapDays,
  modelRows = [],
  metricTrends,
  summary,
  selectedDate = null,
  onSelectDate,
  showLocalMetrics = false,
  belowMetrics,
}: DashboardOverviewCardProps) {
  const desktopBridge = getTauriDesktopBridge();
  const tauriDesktop = Boolean(desktopBridge);
  const rollDigits = shouldRollMetricDigits(desktopBridge?.platform);
  const metricTrendValues = useMemo(
    () => buildUsageMetricTrendValues(metricTrendRows),
    [metricTrendRows],
  );
  const requestCaption = showLocalMetrics
    ? formatRequestCaption(summary)
    : null;
  const cacheHitRate = showLocalMetrics
    ? cacheHitRateFromSummary(summary)
    : null;
  const currency = useCurrency();
  // NumberFlow formats the already-converted amount; only `cny` uses ¥.
  const costCurrencyCode = currency.display === 'cny' ? 'CNY' : 'USD';
  const costCaption = formatCostCaption(summary.totalCostUsd);
  const metrics = [
    {
      id: 'cost',
      label: '预估费用',
      value: displayCostAmount(summary.totalCostUsd),
      exactFormat: formatDisplayCost,
      currencyCode: costCurrencyCode,
      caption: costCaption,
      trend: {
        comparison: metricTrends.totalCostUsd,
        display: 'percent' as const,
        values: metricTrendValues.costUsd,
      },
    },
    {
      id: 'total-tokens',
      label: '总 Token',
      value: summary.totalTokens,
      exactFormat: formatTokensExact,
      caption: requestCaption,
      trend: {
        comparison: metricTrends.totalTokens,
        display: 'percent' as const,
        values: metricTrendValues.totalTokens,
      },
    },
    {
      id: 'input-tokens',
      label: '输入 Token',
      value: summary.inputTokens,
      exactFormat: formatTokensExact,
      caption:
        cacheHitRate == null
          ? null
          : `缓存命中率 ${(cacheHitRate * 100).toFixed(1)}%`,
      trend: {
        comparison: metricTrends.inputTokens,
        display: 'tokens' as const,
        values: metricTrendValues.inputTokens,
      },
    },
    {
      id: 'output-tokens',
      label: '输出 Token',
      value: summary.outputTokens,
      exactFormat: formatTokensExact,
      caption: null as string | null,
      trend: {
        comparison: metricTrends.outputTokens,
        display: 'tokens' as const,
        values: metricTrendValues.outputTokens,
      },
    },
  ] as const;

  return (
    <section aria-label="用量概览" className="w-full">
      <NumberFlowGroup>
      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 md:grid-cols-4">
        {metrics.map((metric) => (
          <Card
            className="h-full min-h-[5.5rem] min-w-0 overflow-hidden rounded-2xl px-3.5 py-2.5 [contain:layout_style]"
            key={metric.id}
          >
            <Card.Content className="flex h-full flex-col gap-1.5 p-0">
              <div className="flex h-5 min-w-0 items-center justify-between gap-2">
                {metric.id === 'total-tokens' ? (
                  <TotalTokenLabel
                    showRequestHelp={showLocalMetrics}
                    summary={summary}
                  />
                ) : metric.id === 'input-tokens' && showLocalMetrics ? (
                  <InputTokenLabel />
                ) : (
                  <p className="min-w-0 truncate text-xs font-medium leading-5 text-muted">
                    {metric.label}
                  </p>
                )}
                <div className="flex h-5 shrink-0 items-center justify-end">
                  {metric.trend.comparison ? (
                    <MetricTrend
                      display={metric.trend.display}
                      trend={metric.trend.comparison}
                    />
                  ) : null}
                </div>
              </div>
              <div className="grid grid-cols-[minmax(0,1fr)_3.25rem] items-end gap-1.5 lg:grid-cols-[minmax(0,1fr)_4.5rem] lg:gap-2">
                <div className="flex min-w-0 flex-col gap-0.5">
                  <MetricValue
                    animated={rollDigits}
                    currency={metric.id === 'cost'}
                    currencyCode={
                      metric.id === 'cost' ? metric.currencyCode : undefined
                    }
                    exactFormat={metric.exactFormat}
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
                    'w-[3.25rem] justify-self-end lg:w-[4.5rem]',
                    metric.caption ? 'h-7' : 'h-6',
                  )}
                  label={`${metricTrendPeriodLabel}${metric.label}趋势`}
                  smooth
                  stroke={(metric.trend.comparison?.changeValue ?? 0) >= 0 ? 'var(--chart-2)' : 'var(--chart-5)'}
                  values={metric.trend.values}
                />
              </div>
            </Card.Content>
          </Card>
        ))}
      </div>
      </NumberFlowGroup>

      {belowMetrics}

      <Card className="mt-4 rounded-2xl [contain:layout_style]">
        <Card.Content>
          <MemoHeatmapSection days={heatmapDays} modelRows={modelRows}
            onSelectDate={onSelectDate} selectedDate={selectedDate} hidePlatformFilter={tauriDesktop} />
        </Card.Content>
      </Card>
    </section>
  );
}

/** Prefer complete count; fall back to known evidence without "至少" wording. */
function formatRequestCaption(summary: DashboardUsageSummary): string | null {
  const count = summary.requestCount ?? summary.knownRequestCount;
  if (count == null) return null;
  return `${count.toLocaleString('zh-CN')} 次请求`;
}

/** OpenUsage / Anthropic-style: cache_read / (input + cache_read + cache_write). */
function cacheHitRateFromSummary(summary: DashboardUsageSummary): number | null {
  const denom =
    summary.inputTokens +
    summary.cachedInputTokens +
    summary.cacheCreationInputTokens;
  return denom > 0 ? summary.cachedInputTokens / denom : null;
}

function MetricHelpLabel({
  ariaLabel,
  label,
  panel,
}: {
  ariaLabel: string;
  heading: string;
  label: string;
  panel: ReactNode;
}) {
  return (
    <div className="flex min-w-0 items-center gap-1">
      <p className="min-w-0 truncate text-xs font-medium leading-5 text-muted">
        {label}
      </p>
      <Tooltip closeDelay={120} delay={80}>
        <Button
          aria-label={ariaLabel}
          className="size-4 min-h-4 min-w-4 shrink-0 cursor-pointer p-0 text-muted data-[hovered]:bg-transparent data-[hovered]:text-foreground"
          isIconOnly
          size="sm"
          variant="ghost"
        >
          <CircleHelp aria-hidden className="size-3.5" />
        </Button>
        <Tooltip.Content
          className="max-w-none rounded-xl border-0 bg-overlay p-4 text-overlay-foreground shadow-surface"
          placement="bottom"
        >
          {panel}
        </Tooltip.Content>
      </Tooltip>
    </div>
  );
}

function TotalTokenLabel({
  showRequestHelp,
  summary,
}: {
  showRequestHelp: boolean;
  summary: DashboardUsageSummary;
}) {
  return (
    <MetricHelpLabel
      ariaLabel="总 Token 构成说明"
      heading="总 Token 构成"
      label="总 Token"
      panel={
        <TokenBreakdownPanel
          showRequestHelp={showRequestHelp}
          summary={summary}
        />
      }
    />
  );
}

function InputTokenLabel() {
  return (
    <MetricHelpLabel
      ariaLabel="缓存命中率说明"
      heading="缓存命中率"
      label="输入 Token"
      panel={<CacheHitRateHelpPanel />}
    />
  );
}

function CacheHitRateHelpPanel() {
  return (
    <div className="grid max-w-56 gap-1.5 text-xs">
      <p className="font-medium text-foreground">缓存命中率</p>
      <p className="leading-4 text-muted">
        缓存读 ÷（输入 + 缓存读 + 缓存写）
      </p>
    </div>
  );
}

function HeatmapSection({
  days,
  modelRows,
  selectedDate,
  onSelectDate,
  hidePlatformFilter = false,
}: {
  days: DailyUsageRow[];
  modelRows: ModelBreakdownRow[];
  selectedDate: string | null;
  onSelectDate?: (date: string) => void;
  hidePlatformFilter?: boolean;
}) {
  return (
    <ActivityHeatmap
      animated
      days={days}
      edgePadding={0}
      embedded
      hidePlatformFilter={hidePlatformFilter}
      models={modelRows}
      onSelectDate={onSelectDate}
      renderTooltip={(props) => <HeatmapTooltip {...props} />}
      selectedDate={selectedDate}
      showViewToggle
      tooltipClassName="z-110 w-96 max-w-[calc(100vw-32px)]"
      tooltipFlipThreshold={380}
      tooltipHalfWidth={208}
      tooltipSurfaceClassName="rounded-xl border-0 bg-overlay p-4 text-overlay-foreground shadow-surface"
    />
  );
}

/** Metric value: rolling digits where the host renders them correctly, static text otherwise. */
function MetricValue({
  animated,
  currency,
  currencyCode = 'USD',
  exactFormat,
  label,
  value,
}: {
  animated: boolean;
  currency: boolean;
  currencyCode?: string;
  exactFormat: (value: number) => string;
  label: string;
  value: number;
}) {
  const canAnimate = useCanAnimate();
  const [ready, setReady] = useState(false);

  useEffect(() => {
    if (!animated) return;
    const frame = requestAnimationFrame(() => setReady(true));
    return () => cancelAnimationFrame(frame);
  }, [animated]);

  const finiteValue = Number.isFinite(value) ? value : 0;
  const exactValue = exactFormat(finiteValue);
  const costFormat = currency ? costNumberFlowFormat(currencyCode) : null;
  const shared = {
    'aria-label': `${label} ${exactValue}`,
    'data-slot': 'metric-value',
    className:
      'block min-w-0 truncate font-[family-name:var(--font-dashboard-din)] text-[20px]/5 font-bold tracking-tight text-foreground tabular-nums',
    title: exactValue,
  };

  if (!animated) {
    const formatter = costFormat
      ? new Intl.NumberFormat('en-US', costFormat)
      : TOKEN_VALUE_FORMAT;
    return <span {...shared}>{formatter.format(finiteValue)}</span>;
  }

  return (
    <NumberFlow
      {...shared}
      format={costFormat ?? TOKEN_FORMAT}
      locales="en-US"
      transformTiming={METRIC_TIMING}
      spinTiming={METRIC_TIMING}
      willChange
      value={ready || !canAnimate ? finiteValue : 0}
    />
  );
}

function costNumberFlowFormat(currencyCode: string): Format {
  return {
    currency: currencyCode,
    // en-US + CNY defaults to "CN¥…"; narrowSymbol keeps a plain "¥".
    currencyDisplay: currencyCode === 'CNY' ? 'narrowSymbol' : 'symbol',
    style: 'currency',
    useGrouping: false,
  };
}

const TOKEN_FORMAT: Format = {
  maximumFractionDigits: 1,
  notation: 'compact',
};
const TOKEN_VALUE_FORMAT = new Intl.NumberFormat('en-US', TOKEN_FORMAT);
const METRIC_TIMING = { duration: 420, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' };

function MetricTrend({
  display,
  trend,
}: {
  display: 'percent' | 'tokens';
  trend: DashboardMetricTrend;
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
