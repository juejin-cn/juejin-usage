import { Card } from '@/components/UsageCard';
import { ProviderIcon } from '@/components/ProviderIcon';
import { formatTokens } from '@/lib/format';
import {
  formatTokensPerSecond,
  type ModelSpeedRow,
} from '@/lib/model-speed';
import { sourceLabel } from '@/lib/tokens';
import { cn } from '@/lib/utils';

const MAX_VISIBLE_ROWS = 8;

export function ModelSpeedCard({
  rows,
  className,
  emptyHint = '当前范围暂无本地测速数据',
}: {
  rows: ModelSpeedRow[];
  className?: string;
  emptyHint?: string;
}) {
  const visible = rows.slice(0, MAX_VISIBLE_ROWS);
  const overflow = rows.length - visible.length;

  return (
    <Card
      className={cn(
        'h-full min-w-0 gap-3.5 overflow-hidden rounded-2xl',
        className,
      )}
    >
      <Card.Header className="flex-row flex-nowrap items-start justify-between gap-2 pb-0">
        <div className="min-w-0">
          <Card.Title>模型输出速度</Card.Title>
          <Card.Description className="mt-1">
            按模型查看本地实测 TPS（输出 Token / 秒）
          </Card.Description>
        </div>
      </Card.Header>

      <Card.Content className="pt-0">
        {visible.length === 0 ? (
          <p className="w-full py-10 text-center text-sm text-muted">
            {emptyHint}
          </p>
        ) : (
          <>
            <table
              aria-label="模型输出速度"
              className="w-full table-fixed text-sm/5 tabular-nums"
            >
              <colgroup>
                <col />
                <col className="w-[10ch]" />
                <col className="w-[9ch]" />
              </colgroup>
              <thead className="text-muted">
                <tr>
                  <th scope="col" className="pb-1.5 text-left font-normal">
                    模型
                  </th>
                  <th scope="col" className="pb-1.5 text-right font-normal">
                    速度
                  </th>
                  <th scope="col" className="pb-1.5 text-right font-normal">
                    实测请求
                  </th>
                </tr>
              </thead>
              <tbody>
                {visible.map((row, index) => (
                  <tr key={row.key}>
                    <th
                      scope="row"
                      className={cn(
                        'pr-2 text-left font-normal',
                        index === 0 ? 'pt-2 pb-1' : 'py-1',
                      )}
                    >
                      <span
                        className="flex min-w-0 items-center gap-1.5"
                        title={`${row.model} · ${sourceLabel(row.source)}`}
                      >
                        <ProviderIcon provider={row.source} size={16} />
                        <span className="min-w-0">
                          <span className="block truncate">{row.model}</span>
                          <span className="block truncate text-xs text-muted">
                            {sourceLabel(row.source)}
                          </span>
                        </span>
                      </span>
                    </th>
                    <td
                      className={cn(
                        'whitespace-nowrap text-right font-semibold text-foreground',
                        index === 0 ? 'pt-2 pb-1' : 'py-1',
                      )}
                    >
                      {formatTokensPerSecond(row.outputTokensPerSecond)}
                    </td>
                    <td
                      className={cn(
                        'whitespace-nowrap text-right text-muted',
                        index === 0 ? 'pt-2 pb-1' : 'py-1',
                      )}
                      title={`${formatTokens(row.measuredOutputTokens)} 输出 Token / ${(row.measuredDurationMs / 1000).toFixed(1)} 秒`}
                    >
                      {row.measuredRequestCount.toLocaleString('zh-CN')} 次
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {overflow > 0 ? (
              <p className="mt-2 text-xs text-muted">
                另有 {overflow} 个模型未显示
              </p>
            ) : null}
            <p className="mt-3 text-xs/4 text-muted">
              TPS = 实测输出 Token ÷ 生成耗时，仅统计本机可测得耗时的请求（Claude
              Code / Codex / OpenCode），仅本地展示。
            </p>
          </>
        )}
      </Card.Content>
    </Card>
  );
}
