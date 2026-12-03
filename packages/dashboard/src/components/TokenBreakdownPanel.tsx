import {
  COMPOSITION_COLORS,
  CompositionBar,
  CompositionTable,
  OTHER_COMPOSITION_COLOR,
  type CompositionTableRow,
} from '@/components/UsageComposition';
import type { DashboardUsageSummary } from '@/lib/dashboard-mock-data';
import { formatTokens, formatTokensExact } from '@/lib/format';

export function TokenBreakdownPanel({
  showRequestHelp,
  exact = false,
  summary,
}: {
  showRequestHelp: boolean;
  exact?: boolean;
  summary: DashboardUsageSummary;
}) {
  const {
    totalTokens,
    inputTokens,
    outputTokens,
    cachedInputTokens,
    cacheCreationInputTokens,
  } = summary;
  const knownTokens =
    inputTokens + outputTokens + cachedInputTokens + cacheCreationInputTokens;
  const parts: CompositionTableRow[] = [
    { key: 'input', label: '输入', count: inputTokens, color: COMPOSITION_COLORS[0] },
    { key: 'output', label: '输出', count: outputTokens, color: COMPOSITION_COLORS[1] },
    { key: 'cacheRead', label: '缓存读', count: cachedInputTokens, color: COMPOSITION_COLORS[2] },
    { key: 'cacheWrite', label: '缓存写', count: cacheCreationInputTokens, color: COMPOSITION_COLORS[3] },
    {
      key: 'other',
      label: '其他',
      count: Math.max(0, totalTokens - knownTokens),
      color: OTHER_COMPOSITION_COLOR,
    },
  ];
  const hasShares = totalTokens > 0 && knownTokens <= totalTokens;
  const requestIncomplete =
    showRequestHelp &&
    summary.requestCount == null &&
    (summary.knownRequestCount ?? 0) > 0;

  return (
    <div className="w-[22rem] max-w-[calc(100vw-3rem)] text-left text-sm/5">
      <p className="flex flex-wrap items-baseline gap-x-2">
        <strong
          className="font-[family-name:var(--font-dashboard-din)] text-2xl/7 font-bold tabular-nums text-foreground"
          title={formatTokensExact(totalTokens)}
        >
          {exact ? formatTokensExact(totalTokens) : formatTokens(totalTokens)}
        </strong>
        <span className="text-sm text-muted">总 Token</span>
      </p>
      <CompositionBar total={totalTokens} segments={parts} hasShares={hasShares} />
      <CompositionTable
        roomy
        ariaLabel="Token 构成明细"
        categoryLabel="类别"
        rows={parts}
        total={totalTokens}
        hasShares={hasShares}
        formatValue={exact ? formatTokensExact : formatTokens}
      />
      <p className="mt-3 text-xs/4 text-muted">
        {knownTokens > totalTokens
          ? '上报分项之和超过总量，暂无可用占比。'
          : '总 Token = 输入 + 输出 + 缓存读 + 缓存写 + 其他'}
      </p>
      {showRequestHelp ? (
        <p className="mt-1.5 text-xs/4 text-muted">
          请求数优先用本地请求证据；无证据时按 conversation 累计
          {requestIncomplete ? '，不完整时可能偏低' : ''}
          。
        </p>
      ) : null}
    </div>
  );
}
