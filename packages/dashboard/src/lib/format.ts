import { getCurrencyState, usdToCny, DEFAULT_USD_CNY_RATE } from './currency';

export { formatCompactTokenCount as formatTokens } from './utils';

export function formatTokensExact(n: number): string {
  if (!Number.isFinite(n)) return '0';
  return Math.round(n).toLocaleString();
}

/** @deprecated Prefer the rate from `@/lib/currency`; kept for older imports. */
export const USD_TO_RMB_RATE = DEFAULT_USD_CNY_RATE;

/**
 * Raw USD formatting — billing / leaderboard figures that must stay on the
 * original USD basis. Usage surfaces use `formatCost` from `@/lib/currency`.
 */
export function formatUsd(n: number): string {
  if (!Number.isFinite(n)) return '$0.00';
  return `$${n.toFixed(2)}`;
}

/** @deprecated Use `formatCost` from `@/lib/currency` (honours the preference). */
export function formatRmb(usd: number): string {
  if (!Number.isFinite(usd)) return '0.00 RMB';
  const rmb = usdToCny(usd, getCurrencyState().rate);
  return `${rmb.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} RMB`;
}

export function formatPct(n: number): string {
  if (!Number.isFinite(n)) return '0.0%';
  return `${n.toFixed(1)}%`;
}
