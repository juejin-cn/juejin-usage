import {
  getCurrencyPreference,
  type CurrencyPreference,
} from './currency.ts';

export { formatCompactTokenCount as formatTokens } from './utils.ts';

export function formatTokensExact(n: number): string {
  if (!Number.isFinite(n)) return '0';
  return Math.round(n).toLocaleString();
}

function currencySymbol(currency: CurrencyPreference['currency']): string {
  return currency === 'CNY' ? '¥' : '$';
}

function convertCost(preference: CurrencyPreference, usd: number): number {
  if (!Number.isFinite(usd)) return 0;
  return preference.currency === 'CNY' ? usd * preference.usdToCny : usd;
}

/** Formats a USD-priced estimate using the current display-currency preference. */
export function formatCost(usd: number): string {
  return formatCostWith(getCurrencyPreference(), usd);
}

/** Same as {@link formatCost}, but with an explicit preference snapshot. */
export function formatCostWith(
  preference: CurrencyPreference,
  usd: number,
): string {
  return `${currencySymbol(preference.currency)}${convertCost(preference, usd).toFixed(2)}`;
}

/** Axis-tick friendly cost: whole units above 10, one decimal below. */
export function formatCostCompact(usd: number): string {
  return formatCostCompactWith(getCurrencyPreference(), usd);
}

export function formatCostCompactWith(
  preference: CurrencyPreference,
  usd: number,
): string {
  const amount = convertCost(preference, usd);
  return `${currencySymbol(preference.currency)}${amount >= 10 ? amount.toFixed(0) : amount.toFixed(1)}`;
}

/** Raw USD formatter, kept for surfaces that intentionally quote USD amounts. */
export function formatUsd(n: number): string {
  if (!Number.isFinite(n)) return '$0.00';
  return `$${n.toFixed(2)}`;
}

export function formatPct(n: number): string {
  if (!Number.isFinite(n)) return '0.0%';
  return `${n.toFixed(1)}%`;
}
