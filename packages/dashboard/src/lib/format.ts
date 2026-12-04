export { formatCompactTokenCount as formatTokens } from './utils';

export function formatTokensExact(n: number): string {
  if (!Number.isFinite(n)) return '0';
  return Math.round(n).toLocaleString();
}

export const USD_TO_RMB_RATE = 7;

export function formatUsd(n: number): string {
  if (!Number.isFinite(n)) return '$0.00';
  return `$${n.toFixed(2)}`;
}

export function formatRmb(usd: number): string {
  if (!Number.isFinite(usd)) return '0.00 RMB';
  const rmb = usd * USD_TO_RMB_RATE;
  return `${rmb.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} RMB`;
}

export function formatPct(n: number): string {
  if (!Number.isFinite(n)) return '0.0%';
  return `${n.toFixed(1)}%`;
}
