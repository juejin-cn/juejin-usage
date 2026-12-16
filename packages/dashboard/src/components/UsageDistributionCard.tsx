import { useMemo, useState } from 'react';
import { Card } from '@/components/UsageCard';
import { CostAmount } from '@/components/CostAmount';
import { DashboardMetricTabs } from '@/components/DashboardMetricTabs';
import { ProviderIcon } from '@/components/ProviderIcon';
import type {
  DashboardDistributionMetric,
  DashboardDistributionRow,
} from '@/lib/dashboard-mock-data';
import { formatDashboardMetric } from '@/lib/dashboard-metric-format';
import { formatPct, formatTokens, formatTokensExact } from '@/lib/format';
import { useCurrency } from '@/hooks/useCurrency';
import { cn } from '@/lib/utils';

const METRICS = ['tokens', 'cost'] as const;
const MAX_VISIBLE_ROWS = 6;

interface DistributionDisplayRow {
  id: string;
  label: string;
  color: string;
  value: number;
  isOther?: boolean;
}

export function UsageDistributionCard({
  title,
  description,
  category,
  rows,
  className,
}: {
  title: string;
  description: string;
  category?: '工具' | '模型';
  rows: DashboardDistributionRow[];
  className?: string;
}) {
  const currency = useCurrency();
  const [metric, setMetric] =
    useState<DashboardDistributionMetric>('tokens');

  const categoryLabel = category ?? title.replace(/分布$/, '');
  const isToolCategory = categoryLabel === '工具';
  const dualCost = metric === 'cost' && currency.display === 'both';

  const displayRows = useMemo(
    () => buildDistributionRows(rows, metric),
    [metric, rows],
  );
  const total = useMemo(
    () => displayRows.reduce((sum, row) => sum + row.value, 0),
    [displayRows],
  );
  const barKey = useMemo(
    () => `${metric}:${displayRows.map((row) => `${row.id}:${row.value}`).join('|')}`,
    [displayRows, metric],
  );

  return (
    <Card
      className={cn(
        'h-full min-w-0 gap-3.5 overflow-hidden rounded-2xl',
        className,
      )}
    >
      <Card.Header className="flex-row flex-nowrap items-start justify-between gap-2 pb-0">
        <div className="min-w-0">
          <Card.Title>{title}</Card.Title>
          <Card.Description className="mt-1">
            {description}
          </Card.Description>
        </div>
        <DashboardMetricTabs
          ariaLabel={`${title}指标`}
          metrics={METRICS}
          selectedMetric={metric}
          onMetricChange={setMetric}
        />
      </Card.Header>

      <Card.Content className="pt-0">
        {total <= 0 ? (
          <p className="w-full py-10 text-center text-sm text-muted">
            当前周期暂无{categoryLabel}用量
          </p>
        ) : (
          <>
            <div
              aria-hidden="true"
              className="mt-0 mb-3.5 h-2.5 overflow-hidden rounded-full bg-surface-secondary"
            >
              <div key={barKey} className="composition-bar flex h-full">
                {displayRows.map((row) => (
                  <span
                    key={row.id}
                    className="min-w-[4px] border-surface transition-[width] duration-500 ease-out not-first:border-l"
                    style={{
                      width: `${(row.value / total) * 100}%`,
                      backgroundColor: row.color,
                    }}
                  />
                ))}
              </div>
            </div>

            <table
              aria-label={title}
              className="w-full table-fixed text-sm/5 tabular-nums"
            >
              <colgroup>
                <col />
                <col className={dualCost ? 'w-[12ch]' : 'w-[8ch]'} />
                <col className="w-[7ch]" />
              </colgroup>
              <thead className="text-muted">
                <tr>
                  <th scope="col" className="pb-1.5 text-left font-normal">
                    {categoryLabel}
                  </th>
                  <th scope="col" className="pb-1.5 text-right font-normal">
                    {metric === 'tokens' ? 'Token' : '费用'}
                  </th>
                  <th scope="col" className="pb-1.5 text-right font-normal">
                    占比
                  </th>
                </tr>
              </thead>
              <tbody>
                {displayRows.map((row, index) => (
                  <tr key={row.id}>
                    <th
                      scope="row"
                      className={cn(
                        'pr-2 text-left font-normal',
                        index === 0 ? 'pt-2 pb-1' : 'py-1',
                      )}
                    >
                      <span
                        className="flex min-w-0 items-center gap-1.5"
                        title={row.label}
                      >
                        {isToolCategory && !row.isOther ? (
                          <ProviderIcon provider={row.id} size={16} />
                        ) : (
                          <span
                            aria-hidden="true"
                            className="size-2 shrink-0 rounded-full"
                            style={{ backgroundColor: row.color }}
                          />
                        )}
                        <span
                          className={
                            isToolCategory
                              ? 'min-w-0 wrap-anywhere'
                              : 'truncate'
                          }
                        >
                          {row.label}
                        </span>
                      </span>
                    </th>
                    <td
                      className={cn(
                        'text-right text-muted',
                        metric === 'tokens' && 'whitespace-nowrap',
                        index === 0 ? 'pt-2 pb-1' : 'py-1',
                      )}
                      title={
                        metric === 'tokens'
                          ? formatTokensExact(row.value)
                          : formatDashboardMetric(metric, row.value)
                      }
                    >
                      {metric === 'tokens' ? (
                        formatTokens(row.value)
                      ) : (
                        <CostAmount usd={row.value} />
                      )}
                    </td>
                    <td
                      className={cn(
                        'whitespace-nowrap text-right text-foreground',
                        index === 0 ? 'pt-2 pb-1' : 'py-1',
                      )}
                    >
                      {formatPct((row.value / total) * 100)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </>
        )}
      </Card.Content>
    </Card>
  );
}

function buildDistributionRows(
  rows: DashboardDistributionRow[],
  metric: DashboardDistributionMetric,
): DistributionDisplayRow[] {
  const active = rows
    .map((row) => ({
      id: row.id,
      label: row.label,
      color: row.color,
      value: metric === 'tokens' ? row.tokens : row.costUsd,
      isOther: row.label === '其他',
    }))
    .filter((row) => row.value > 0)
    .sort((a, b) => {
      if (a.isOther !== b.isOther) return a.isOther ? 1 : -1;
      return b.value - a.value;
    });

  const nonOther = active.filter((row) => !row.isOther);
  const existingOther = active.filter((row) => row.isOther);

  if (nonOther.length <= MAX_VISIBLE_ROWS) {
    return [...nonOther, ...existingOther];
  }

  const head = nonOther.slice(0, MAX_VISIBLE_ROWS);
  const tail = [...nonOther.slice(MAX_VISIBLE_ROWS), ...existingOther];
  const otherValue = tail.reduce((sum, row) => sum + row.value, 0);
  const otherColor = tail[0]?.color ?? 'var(--chart-7)';

  return [
    ...head,
    {
      id: '__other__',
      label: '其他',
      color: otherColor,
      value: otherValue,
      isOther: true,
    },
  ];
}
