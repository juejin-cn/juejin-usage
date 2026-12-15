/**
 * Display-only currency preference for cost figures.
 *
 * Billing, ranking and every stored value stay in USD (`costUsd`). This module
 * only decides how that USD number is rendered: as-is, converted to CNY, or
 * both. Conversion therefore never changes the underlying usage data.
 */

export type CurrencyDisplay = 'usd' | 'cny' | 'both';

export const CURRENCY_DISPLAY_STORAGE_KEY = 'tud.currencyDisplay';
export const CURRENCY_RATE_STORAGE_KEY = 'tud.currencyRate';
export const CURRENCY_RATE_OVERRIDE_STORAGE_KEY = 'tud.currencyRateOverride';

/** Fallback when no live rate has ever been fetched. */
export const DEFAULT_USD_CNY_RATE = 7;

/** Refresh the public rate at most once per half day. */
export const EXCHANGE_RATE_MAX_AGE_MS = 12 * 60 * 60 * 1000;

/**
 * Public, key-less FX endpoint. Request volume is tiny (one call per half day)
 * and carries no user data.
 */
export const EXCHANGE_RATE_ENDPOINT =
  'https://open.er-api.com/v6/latest/USD';

export type CurrencyRateSource = 'default' | 'remote' | 'manual';

export interface CurrencyState {
  display: CurrencyDisplay;
  /** CNY per 1 USD. */
  rate: number;
  rateSource: CurrencyRateSource;
  /** ISO timestamp of the last successful remote rate, if any. */
  rateUpdatedAt: string | null;
}

interface StoredRate {
  rate: number;
  updatedAt: string;
  source: 'remote';
}

export type CurrencyStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

function browserStorage(): CurrencyStorage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

function isCurrencyDisplay(value: unknown): value is CurrencyDisplay {
  return value === 'usd' || value === 'cny' || value === 'both';
}

export function isUsdCnyRate(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

export function readCurrencyDisplay(
  storage: CurrencyStorage | null = browserStorage(),
): CurrencyDisplay {
  try {
    const raw = storage?.getItem(CURRENCY_DISPLAY_STORAGE_KEY);
    return isCurrencyDisplay(raw) ? raw : 'usd';
  } catch {
    return 'usd';
  }
}

function readStoredRate(storage: CurrencyStorage | null): StoredRate | null {
  try {
    const raw = storage?.getItem(CURRENCY_RATE_STORAGE_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) return null;
    const { rate, updatedAt } = parsed as Partial<StoredRate>;
    if (!isUsdCnyRate(rate) || typeof updatedAt !== 'string') return null;
    return { rate, updatedAt, source: 'remote' };
  } catch {
    return null;
  }
}

function readRateOverride(storage: CurrencyStorage | null): number | null {
  try {
    const raw = storage?.getItem(CURRENCY_RATE_OVERRIDE_STORAGE_KEY);
    if (!raw) return null;
    const value = Number(raw);
    return isUsdCnyRate(value) ? value : null;
  } catch {
    return null;
  }
}

export function resolveCurrencyState(
  storage: CurrencyStorage | null,
): CurrencyState {
  const display = readCurrencyDisplay(storage);
  const override = readRateOverride(storage);
  if (override != null) {
    return {
      display,
      rate: override,
      rateSource: 'manual',
      rateUpdatedAt: null,
    };
  }
  const stored = readStoredRate(storage);
  if (stored) {
    return {
      display,
      rate: stored.rate,
      rateSource: 'remote',
      rateUpdatedAt: stored.updatedAt,
    };
  }
  return {
    display,
    rate: DEFAULT_USD_CNY_RATE,
    rateSource: 'default',
    rateUpdatedAt: null,
  };
}

let cachedState: CurrencyState | null = null;
const listeners = new Set<() => void>();

function invalidate(): void {
  cachedState = null;
  for (const listener of listeners) listener();
}

/** Drop the cached snapshot and notify subscribers (cross-window storage sync). */
export function invalidateCurrencyCache(): void {
  invalidate();
}

export function getCurrencyState(): CurrencyState {
  cachedState ??= resolveCurrencyState(browserStorage());
  return cachedState;
}

/** Stable getSnapshot for useSyncExternalStore. */
export function getCurrencyStateSnapshot(): CurrencyState {
  return getCurrencyState();
}

export function subscribeCurrency(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function setCurrencyDisplay(display: CurrencyDisplay): void {
  const storage = browserStorage();
  try {
    storage?.setItem(CURRENCY_DISPLAY_STORAGE_KEY, display);
  } catch {
    // private mode → keep the in-memory choice for this session
  }
  invalidate();
}

/** Pass `null` to fall back to the fetched/baked rate. */
export function setCurrencyRateOverride(rate: number | null): void {
  const storage = browserStorage();
  try {
    if (rate == null) {
      storage?.removeItem(CURRENCY_RATE_OVERRIDE_STORAGE_KEY);
    } else if (isUsdCnyRate(rate)) {
      storage?.setItem(CURRENCY_RATE_OVERRIDE_STORAGE_KEY, String(rate));
    }
  } catch {
    // ignore quota / private mode
  }
  invalidate();
}

export function currencyRateOverride(
  storage: CurrencyStorage | null = browserStorage(),
): number | null {
  return readRateOverride(storage);
}

function rateIsFresh(state: CurrencyState, nowMs = Date.now()): boolean {
  if (state.rateSource !== 'remote' || !state.rateUpdatedAt) return false;
  const updatedMs = Date.parse(state.rateUpdatedAt);
  return (
    Number.isFinite(updatedMs) && nowMs - updatedMs < EXCHANGE_RATE_MAX_AGE_MS
  );
}

/**
 * Fetch the current USD→CNY rate and cache it. Never throws: on any failure
 * the previous (or baked) rate keeps rendering.
 *
 * Skips the network when a manual override is set or the cached rate is fresh,
 * unless `force` is passed (the settings page uses that button).
 */
export async function refreshExchangeRate(
  options: {
    force?: boolean;
    nowMs?: number;
    fetchImpl?: typeof fetch;
    /** Test seam; defaults to the page's localStorage. */
    storage?: CurrencyStorage | null;
  } = {},
): Promise<boolean> {
  const storage =
    options.storage === undefined ? browserStorage() : options.storage;
  if (readRateOverride(storage) != null) return false;
  if (!options.force && rateIsFresh(getCurrencyState(), options.nowMs)) {
    return false;
  }
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  if (typeof fetchImpl !== 'function') return false;
  try {
    const response = await fetchImpl(EXCHANGE_RATE_ENDPOINT, {
      headers: { accept: 'application/json' },
    });
    if (!response.ok) return false;
    const payload: unknown = await response.json();
    const rate = readUsdCnyRateFromPayload(payload);
    if (!isUsdCnyRate(rate)) return false;
    const stored: StoredRate = {
      rate,
      updatedAt: new Date(options.nowMs ?? Date.now()).toISOString(),
      source: 'remote',
    };
    try {
      storage?.setItem(CURRENCY_RATE_STORAGE_KEY, JSON.stringify(stored));
    } catch {
      // keep the fetched rate for this session even if persistence fails
    }
    cachedState = null;
    invalidate();
    return true;
  } catch {
    return false;
  }
}

function readUsdCnyRateFromPayload(payload: unknown): number | null {
  if (typeof payload !== 'object' || payload === null) return null;
  const rates = (payload as { rates?: unknown }).rates;
  if (typeof rates !== 'object' || rates === null) return null;
  const cny = (rates as { CNY?: unknown }).CNY;
  return isUsdCnyRate(cny) ? cny : null;
}

/** Localized money string. `symbol` lets callers render a specific currency. */
export function formatUsdAmount(amount: number): string {
  if (!Number.isFinite(amount)) return '$0.00';
  return `$${amount.toFixed(2)}`;
}

export function formatCnyAmount(amount: number): string {
  if (!Number.isFinite(amount)) return '¥0.00';
  return `¥${amount.toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

export function usdToCny(usd: number, rate = getCurrencyState().rate): number {
  if (!Number.isFinite(usd)) return 0;
  return usd * rate;
}

/**
 * Value a primary metric should animate/display in, expressed in the active
 * currency (USD in `both` mode, where CNY becomes the caption).
 */
export function displayCostAmount(usd: number): number {
  const state = getCurrencyState();
  return state.display === 'cny' ? usdToCny(usd, state.rate) : usd;
}

/** Primary-currency formatter for a value already converted by {@link displayCostAmount}. */
export function formatDisplayCost(value: number): string {
  return getCurrencyState().display === 'cny'
    ? formatCnyAmount(value)
    : formatUsdAmount(value);
}

/** Compact primary-currency label for chart axes (e.g. `$12`, `¥86`). */
export function formatDisplayCostCompact(value: number): string {
  if (!Number.isFinite(value)) return '¥0';
  const symbol = getCurrencyState().display === 'cny' ? '¥' : '$';
  return value >= 10 ? `${symbol}${value.toFixed(0)}` : `${symbol}${value.toFixed(1)}`;
}

/**
 * Secondary caption for dual-currency display, or null.
 * Only `both` shows a second line (`≈ ¥…`); `usd` / `cny` stay single-currency.
 */
export function formatCostCaption(usd: number): string | null {
  const state = getCurrencyState();
  if (state.display === 'both') {
    return `≈ ${formatCnyAmount(usdToCny(usd, state.rate))}`;
  }
  return null;
}

/**
 * Inline formatter for arbitrary cost surfaces (tables, tooltips, axes).
 * `both` keeps USD first because that is the billing currency.
 */
export function formatCost(usd: number): string {
  const state = getCurrencyState();
  if (state.display === 'cny') return formatCnyAmount(usdToCny(usd, state.rate));
  if (state.display === 'both') {
    return `${formatUsdAmount(usd)} ≈ ${formatCnyAmount(usdToCny(usd, state.rate))}`;
  }
  return formatUsdAmount(usd);
}
