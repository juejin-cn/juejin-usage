import { useId, useMemo, useState } from 'react';
import { Card } from '@/components/UsageCard';
import {
  Area,
  Bar,
  CartesianGrid,
  ComposedChart,
  Line,
  XAxis,
  YAxis,
} from 'recharts';
import {
  CHART_TOOLTIP_SURFACE_CLASSNAME,
  ChartContainer,
  ChartTooltip,
  type ChartConfig,
} from '@/components/ChartPrimitives';
import { DashboardMetricTabs } from '@/components/DashboardMetricTabs';
import { CompositionBar, CompositionTable } from '@/components/UsageComposition';
import {
  buildUsageTrendChartRows,
  type UsageTrendChartPoint,
} from '@juejin-opensource/jusage-core/dashboard-trend';
import type {
  DashboardDailyUsageRow,
  DashboardHourlyUsageRow,
} from '@/lib/dashboard-mock-data';
import { formatDashboardMetricCompact } from '@/lib/dashboard-metric-format';
import { ALL_RANGE_DAYS } from '@/components/DashboardFilter';
import { formatTokens, formatTokensExact } from '@/lib/format';
import {
  displayCostAmount,
  formatCost,
  formatCostCaption,
  formatDisplayCost,
} from '@/lib/currency';
import { useCurrency } from '@/hooks/useCurrency';
import { cn } from '@/lib/utils';

const METRICS = ['tokens', 'cost'] as const;
type TrendMetric = (typeof METRICS)[number];

const CHART_CONFIG = {
  inputTokens: {
    label: '输入',
    color: 'var(--chart-1)',
  },
  cachedInputTokens: {
    label: '缓存输入',
    color: 'var(--chart-3)',
  },
  outputTokens: {
    label: '输出',
    color: 'var(--chart-2)',
  },
  otherTokens: {
    label: '其他',
    color: 'var(--chart-6)',
  },
  totalTokens: {
    label: '总 Token',
    color: 'var(--chart-4)',
  },
  costUsd: {
    label: '费用',
    color: 'var(--chart-5)',
  },
} satisfies ChartConfig;

export function DailyUsageTrendCard({
  className = '',
  compact = false,
  hourly = false,
  hourlyRows = [],
  rows,
  dayScoped = false,
  hideDescription = false,
  rangeDays = 7,
}: {
  className?: string;
  /** Compact tray layout; data, metrics and interactions remain unchanged. */
  compact?: boolean;
  hourly?: boolean;
  hourlyRows?: DashboardHourlyUsageRow[];
  rows: DashboardDailyUsageRow[];
  /** Heatmap day filter — use 「当日」 copy instead of 「今日」. */
  dayScoped?: boolean;
  hideDescription?: boolean;
  /** Selected multi-day window; ignored in hourly / today mode. */
  rangeDays?: number;
}) {
  useCurrency();
  const gradientId = useId().replace(/:/g, '');
  const [metric, setMetric] = useState<TrendMetric>('tokens');

  const chartRows = useMemo(
    () => buildUsageTrendChartRows({ dailyRows: rows, hourly, hourlyRows }),
    [hourly, hourlyRows, rows],
  );
  const xAxisInterval = hourly
    ? 2
    : Math.max(0, Math.ceil(chartRows.length / (compact ? 5 : 8)) - 1);

  const title = hourly
    ? dayScoped
      ? '当日趋势'
      : '今日趋势'
    : '每日趋势';
  const description = hourly
    ? dayScoped
      ? '当日按小时的 Token 与费用趋势'
      : '今日按小时的 Token 与费用趋势'
    : rangeDays >= ALL_RANGE_DAYS
      ? '全部时间的 Token 与费用趋势'
      : `最近 ${rangeDays} 天的 Token 与费用趋势`;

  return (
    <Card className={`${compact ? 'min-w-0 p-3' : 'h-full min-w-0'} overflow-hidden rounded-2xl ${className}`}>
      <Card.Header className={`flex-row flex-nowrap items-start justify-between gap-3 ${compact ? 'p-0' : 'pb-0'}`}>
        <div className="min-w-0 flex-1">
          <Card.Title className={compact ? 'text-sm' : undefined}>{title}</Card.Title>
          {!hideDescription && (<Card.Description className={compact ? 'sr-only' : 'mt-1'}>
            {description}
          </Card.Description>)}
        </div>
        <DashboardMetricTabs
          ariaLabel={hourly ? '今日趋势指标' : '每日趋势指标'}
          metrics={METRICS}
          selectedMetric={metric}
          onMetricChange={setMetric}
        />
      </Card.Header>

      <Card.Content className={compact ? 'px-0 pt-2 pb-0' : 'pt-3'}>
        {chartRows.length === 0 ? (
          <p className="py-12 text-center text-sm text-muted">
            暂无数据
          </p>
        ) : (
          <ChartContainer
            className={`${compact ? 'h-40' : 'h-[260px]'} w-full`}
            config={CHART_CONFIG}
            initialDimension={{ width: 720, height: 260 }}
          >
            <ComposedChart
              accessibilityLayer
              data={chartRows}
                margin={compact
                  ? { top: 8, right: 12, bottom: 0, left: 12 }
                  : { top: 8, right: 8, bottom: 0, left: 0 }}
            >
              <defs>
                <linearGradient id={`${gradientId}-cost`} x1="0" x2="0" y1="0" y2="1">
                  <stop offset="0%" stopColor="var(--color-costUsd)" stopOpacity={0.48} />
                  <stop offset="68%" stopColor="var(--color-costUsd)" stopOpacity={0.18} />
                  <stop offset="100%" stopColor="var(--color-costUsd)" stopOpacity={0} />
                </linearGradient>
              </defs>
              <CartesianGrid strokeDasharray="3 3" vertical={false} />
              <XAxis
                axisLine={false}
                dataKey="dateLabel"
                interval={xAxisInterval}
                minTickGap={16}
                tick={{ fontSize: 12 }}
                tickLine={false}
                tickMargin={10}
              />
              {compact ? (
                <YAxis hide />
              ) : metric === 'tokens' ? (
                <YAxis
                  axisLine={false}
                  tickFormatter={(value: number) =>
                    formatDashboardMetricCompact('tokens', value)
                  }
                  tickLine={false}
                  tickMargin={8}
                  width={52}
                />
              ) : (
                <YAxis
                  axisLine={false}
                  tickFormatter={(value: number) => formatCost(value)}
                  tickLine={false}
                  tickMargin={8}
                  width="auto"
                />
              )}
              <ChartTooltip
                content={<DailyTrendTooltip metric={metric} />}
                cursor={{ fill: 'var(--surface-secondary)' }}
              />
              {metric === 'tokens' ? (
                <>
                  <Bar
                    animationDuration={260}
                    animationEasing="ease-out"
                    dataKey="inputTokens"
                    fill="var(--color-inputTokens)"
                    isAnimationActive={rangeDays <= 31 ? 'auto' : false}
                    maxBarSize={hourly ? 20 : 32}
                    stackId="tokens"
                  />
                  <Bar
                    animationDuration={260}
                    animationEasing="ease-out"
                    dataKey="cachedInputTokens"
                    fill="var(--color-cachedInputTokens)"
                    isAnimationActive={rangeDays <= 31 ? 'auto' : false}
                    maxBarSize={hourly ? 20 : 32}
                    stackId="tokens"
                  />
                  <Bar
                    animationDuration={260}
                    animationEasing="ease-out"
                    dataKey="outputTokens"
                    fill="var(--color-outputTokens)"
                    isAnimationActive={rangeDays <= 31 ? 'auto' : false}
                    maxBarSize={hourly ? 20 : 32}
                    radius={[4, 4, 0, 0]}
                    stackId="tokens"
                  />
                  <Bar
                    animationDuration={260}
                    animationEasing="ease-out"
                    dataKey="otherTokens"
                    fill="var(--color-otherTokens)"
                    isAnimationActive={rangeDays <= 31 ? 'auto' : false}
                    maxBarSize={hourly ? 20 : 32}
                    radius={[4, 4, 0, 0]}
                    stackId="tokens"
                  />
                </>
              ) : (
                <>
                  <Area
                    animationDuration={260}
                    animationEasing="ease-out"
                    dataKey="costUsd"
                    fill={`url(#${gradientId}-cost)`}
                    fillOpacity={1}
                    isAnimationActive={rangeDays <= 31 ? 'auto' : false}
                    stroke="none"
                    type="monotone"
                  />
                  <Line
                    animationDuration={260}
                    animationEasing="ease-out"
                    dataKey="costUsd"
                    dot={false}
                    isAnimationActive={rangeDays <= 31 ? 'auto' : false}
                    stroke="var(--color-costUsd)"
                    strokeLinecap="round"
                    strokeWidth={2}
                    type="monotone"
                  />
                </>
              )}
            </ComposedChart>
          </ChartContainer>
        )}
      </Card.Content>
    </Card>
  );
}

const TOOLTIP_BREAKDOWN = [
  'inputTokens',
  'outputTokens',
  'cachedInputTokens',
  'otherTokens',
] as const;

function DailyTrendTooltip({
  active,
  metric,
  payload,
}: {
  active?: boolean;
  metric: TrendMetric;
  payload?: Array<{ payload?: UsageTrendChartPoint }>;
}) {
  const point = payload?.[0]?.payload;
  if (!active || !point) return null;

  const cost = metric === 'cost';
  const breakdownRows = TOOLTIP_BREAKDOWN.map((key) => ({
    key,
    label: CHART_CONFIG[key].label,
    color: CHART_CONFIG[key].color,
    count: point[key],
  }));
  const hasShares =
    point.totalTokens > 0 &&
    breakdownRows.reduce((sum, item) => sum + item.count, 0) <= point.totalTokens;
  const tokens = formatTokens(point.totalTokens);
  const amount = formatDisplayCost(displayCostAmount(point.costUsd));
  const amountCaption = formatCostCaption(point.costUsd);

  return (
    <div
      className={cn(
        'w-72 max-w-[90vw] p-3 text-left',
        CHART_TOOLTIP_SURFACE_CLASSNAME,
      )}
    >
      <p className="text-sm font-semibold tabular-nums">{point.label}</p>
      <p className="mt-2 flex flex-wrap items-baseline gap-x-2">
        <strong
          className="font-[family-name:var(--font-dashboard-din)] text-2xl/7 font-bold tabular-nums"
          title={cost ? amount : formatTokensExact(point.totalTokens)}
        >
          {cost ? amount : tokens}
        </strong>
        <span className="text-sm text-muted">
          {cost ? '预估费用' : '总 Token'}
        </span>
        <span className="ml-auto text-sm text-muted tabular-nums">
          {cost
            ? `${tokens} Token${amountCaption ? ` · ${amountCaption}` : ''}`
            : formatCost(point.costUsd)}
        </span>
      </p>
      <CompositionBar
        total={point.totalTokens}
        segments={breakdownRows}
        hasShares={hasShares}
      />
      <CompositionTable
        ariaLabel="图表 Token 构成明细"
        categoryLabel="Token 类别"
        rows={breakdownRows}
        total={point.totalTokens}
        hasShares={hasShares}
      />
    </div>
  );
}
