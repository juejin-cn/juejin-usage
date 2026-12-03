import { PageCardHeading } from '@web/components/PageCardHeading';
import { useEffect, useMemo, useState } from 'react';
import { createFileRoute } from '@tanstack/react-router';
import { IconCalendar } from '@tabler/icons-react';
import { UsageActions } from '../components/UsageActions';
import { UsageFilters } from '../components/UsageFilters';
import {
  type DashboardRange,
  DASHBOARD_RANGE_OPTIONS,
  WEB_MAX_LOOKBACK_DAYS,
  formatDashboardRangeLabel,
  isDashboardRange,
  isValidDashboardDateRange,
  minDashboardDate,
  resolveDashboardQueryWindow,
  type DashboardDateRange,
} from '@/lib/dashboard-range';
import { DashboardDateRangePicker } from '@/components/DashboardDateRangePicker';
import { useJuejinAuth } from '@/hooks/JuejinAuthContext';
import { useDashboardData } from '@/hooks/useDashboardData';
import { useLocalStorage } from '@/hooks/useLocalStorage';
import { localDateNow } from '@/lib/stats-timezone';
import { Popover, PopoverContent, PopoverTrigger } from '@web/components/ui/popover';
import { cn } from '@web/lib/utils';
import { UsageOverview, UsageSkeleton } from '../components/UsageOverview';
import { Segmented } from '../components/Segmented';
import { UsageLoginGate } from '../UsageLoginGate';

const ranges: readonly { id: DashboardRange; label: string }[] =
  DASHBOARD_RANGE_OPTIONS.map((option) => ({
    ...option,
    label: option.id === 'today' ? '24H' : option.label,
  }));

function MyUsagePage() {
  const { authStatus } = useJuejinAuth();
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
  const [customOpen, setCustomOpen] = useState(false);
  const [selectedTools, setSelectedTools] = useState<string[]>([]);
  const [selectedModels, setSelectedModels] = useState<string[]>([]);
  const today = localDateNow();
  const rangeWindow = useMemo(
    () =>
      resolveDashboardQueryWindow(range, customRange, undefined, {
        maxLookbackDays: WEB_MAX_LOOKBACK_DAYS,
      }),
    [customRange, range, today],
  );
  const rangeLabel = formatDashboardRangeLabel(range, customRange);
  const minDate = minDashboardDate(WEB_MAX_LOOKBACK_DAYS);
  const maxDate = today;
  const {
    data,
    error,
    loading,
    refreshing,
    reload,
    source,
    rangeWindow: activeWindow,
  } = useDashboardData(rangeWindow);
  const days = activeWindow.days;
  const receiptDisabled = loading || refreshing || Boolean(error && source === 'api');
  const customActive = range === 'custom';
  const customClipped =
    customActive &&
    customRange != null &&
    (activeWindow.from !== customRange.from || activeWindow.to !== customRange.to);

  useEffect(() => {
    const availableTools = new Set(
      data.toolModelUsage.filter((row) => row.tokens > 0).map((row) => row.source),
    );
    setSelectedTools((current) => {
      const next = current.filter((item) => availableTools.has(item));
      return next.length === current.length ? current : next;
    });
  }, [data.toolModelUsage]);

  useEffect(() => {
    const activeToolSet = selectedTools.length > 0 ? new Set(selectedTools) : null;
    const availableModels = new Set<string>();
    for (const tool of data.toolModelUsage) {
      if (tool.tokens <= 0) continue;
      if (activeToolSet && !activeToolSet.has(tool.source)) continue;
      for (const model of tool.models) {
        if (model.model && model.tokens > 0) availableModels.add(model.model);
      }
    }
    setSelectedModels((current) => {
      const next = current.filter((item) => availableModels.has(item));
      return next.length === current.length ? current : next;
    });
  }, [data.toolModelUsage, selectedTools]);

  const applyCustomRange = (next: DashboardDateRange) => {
    setCustomRange(next);
    if (range !== 'custom') setRange('custom');
    setCustomOpen(false);
  };

  return (
    <section aria-labelledby="my-usage-heading">
      <header className="border-b border-black/6 px-4 py-4 sm:px-5 sm:pt-6 sm:pb-5 sm:[&_h1+p]:mt-3 dark:border-white/6">
        <PageCardHeading
          id="my-usage-heading"
          title="我的用量"
          description="按工具和模型查看 Token 消耗、费用与使用趋势。"
          action={authStatus === 'authenticated' ? (
            <UsageActions receiptDisabled={receiptDisabled} />
          ) : undefined}
        />
        <div className="mt-3.5 flex flex-wrap items-center gap-2 sm:mt-5">
          <Segmented
            label="时间范围"
            options={ranges}
            value={range === 'custom' ? '' : range}
            onChange={setRange}
            endContent={
              <Popover open={customOpen} onOpenChange={setCustomOpen}>
                <PopoverTrigger
                  render={<button type="button" />}
                  aria-label="自定义时间范围"
                  className={cn(
                    'relative z-1 inline-flex h-full cursor-pointer items-center justify-center gap-1 rounded-[inherit] px-2.5 text-sm font-medium whitespace-nowrap text-muted transition-colors hover:text-foreground focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring',
                    customActive && 'bg-white text-neutral-900 shadow-web-card dark:bg-surface dark:text-foreground',
                  )}
                >
                  <IconCalendar aria-hidden="true" className="size-3.5" />
                  自定义
                </PopoverTrigger>
                <PopoverContent
                  align="start"
                  sideOffset={8}
                  aria-label="自定义时间范围"
                  className="max-h-[calc(100vh-2rem)] w-[min(38rem,calc(100vw-2rem))] overflow-y-auto p-4"
                >
                  {customOpen ? (
                    <DashboardDateRangePicker
                      initialRange={customRange}
                      maxDate={maxDate}
                      minDate={minDate}
                      onApply={applyCustomRange}
                      onCancel={() => setCustomOpen(false)}
                    />
                  ) : null}
                </PopoverContent>
              </Popover>
            }
          />
          {authStatus === 'authenticated' && (
            <UsageFilters
              tools={data.toolModelUsage}
              selectedTools={selectedTools}
              onToolsChange={setSelectedTools}
              selectedModels={selectedModels}
              onModelsChange={setSelectedModels}
              disabled={loading || refreshing}
            />
          )}
        </div>
        {customActive && (
          <p className="mt-2 text-xs text-muted">
            当前区间：{rangeLabel}
            {activeWindow.to < maxDate
              ? `（数据截至 ${activeWindow.to}）`
              : ''}
            {customClipped
              ? `；已按云端范围截取为 ${formatDashboardRangeLabel('custom', {
                  from: activeWindow.from,
                  to: activeWindow.to,
                })}`
              : ''}
            ；仅统计云端已入库的数据。
          </p>
        )}
        {range === 'all' && (
          <p className="mt-2 text-xs text-muted">
            总计基于云端已入库的数据；线上最多可查询近一年，更早的本地记录请在桌面端查看。
          </p>
        )}
      </header>
      {authStatus === 'authenticated' ? (
        <UsageOverview
          days={days}
          fromDate={activeWindow.from}
          rangeLabel={rangeLabel}
          toDate={activeWindow.to}
          data={data}
          error={error}
          loading={loading}
          refreshing={refreshing}
          reload={reload}
          source={source}
          selectedTools={selectedTools}
          selectedModels={selectedModels}
        />
      ) : authStatus === 'loading' ? <UsageSkeleton /> : <UsageLoginGate />}
    </section>
  );
}

export const Route = createFileRoute('/dashboard')({ component: MyUsagePage });
