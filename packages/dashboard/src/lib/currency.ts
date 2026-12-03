/**
 * Display-currency preference for estimated costs.
 *
 * Usage rows are always priced in USD. Switching currency only changes how the
 * numbers are rendered: values are multiplied by the selected per-USD rate at
 * display time, and nothing converted is persisted back to the API.
 */

export type CurrencyCode = 'USD' | 'EUR' | 'GBP' | 'CNY' | 'JPY' | 'HKD';

export interface CurrencyOption {
  code: CurrencyCode;
  label: string;
  symbol: string;
  /** Reference units per USD. */
  perUsd: number;
  /** Fraction digits used when formatting totals. */
  fractionDigits: number;
}

export const CURRENCIES: readonly CurrencyOption[] = [
  { code: 'USD', label: '美元', symbol: '$', perUsd: 1, fractionDigits: 2 },
  { code: 'EUR', label: '欧元', symbol: '€', perUsd: 0.92, fractionDigits: 2 },
  { code: 'GBP', label: '英镑', symbol: '£', perUsd: 0.79, fractionDigits: 2 },
  { code: 'CNY', label: '人民币', symbol: '¥', perUsd: 7.2, fractionDigits: 2 },
  { code: 'JPY', label: '日元', symbol: '¥', perUsd: 150, fractionDigits: 0 },
  { code: 'HKD', label: '港币', symbol: 'HK$', perUsd: 7.8, fractionDigits: 2 },
];

export const CURRENCY_CODES = CURRENCIES.map(({ code }) => code);

export interface CurrencyPreference {
  currency: CurrencyCode;
  /** Per-USD overrides; currencies without an entry use the reference rate. */
  rates: Partial<Record<CurrencyCode, number>>;
}

export type CurrencyStorage = Pick<Storage, 'getItem' | 'setItem'>;

export const CURRENCY_STORAGE_KEY = 'jusage:currency';
export const MIN_RATE = 0.0001;
export const MAX_RATE = 10_000;

export function defaultCurrencyPreference(): CurrencyPreference {
  return { currency: 'USD', rates: {} };
}

export function isCurrencyCode(value: unknown): value is CurrencyCode {
  return typeof value === 'string' && CURRENCIES.some(({ code }) => code === value);
}

export function isValidRate(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isFinite(value) &&
    value >= MIN_RATE &&
    value <= MAX_RATE
  );
}

export function getCurrencyOption(code: CurrencyCode): CurrencyOption {
  return CURRENCIES.find((option) => option.code === code) ?? CURRENCIES[0];
}

/** Units of `code` per USD, preferring the user's override. */
export function getCurrencyRate(
  preference: CurrencyPreference,
  code: CurrencyCode = preference.currency,
): number {
  return preference.rates[code] ?? getCurrencyOption(code).perUsd;
}

/** `1 USD = 7.2000 CNY` style rate label; large rates keep two decimals. */
export function formatCurrencyRate(rate: number): string {
  if (!Number.isFinite(rate)) return '0.0000';
  const digits = rate < 100 ? 4 : 2;
  return rate.toLocaleString('en-US', {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
}

function localStorageOrNull(): CurrencyStorage | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function normalizeRates(value: unknown): Partial<Record<CurrencyCode, number>> {
  if (!isRecord(value)) return {};
  const rates: Partial<Record<CurrencyCode, number>> = {};
  for (const code of CURRENCY_CODES) {
    if (isValidRate(value[code])) rates[code] = value[code];
  }
  return rates;
}

/**
 * Corrupt or unavailable storage falls back to USD. Version 1 stored a single
 * `usdToCny`; migrate it into the CNY override instead of dropping it.
 */
export function readCurrencyPreference(
  storage: CurrencyStorage | null = localStorageOrNull(),
): CurrencyPreference {
  const fallback = defaultCurrencyPreference();
  try {
    const raw = storage?.getItem(CURRENCY_STORAGE_KEY);
    if (!raw) return fallback;
    const saved: unknown = JSON.parse(raw);
    if (!isRecord(saved)) return fallback;

    const currency = isCurrencyCode(saved.currency)
      ? saved.currency
      : fallback.currency;
    const rates = normalizeRates(saved.rates);
    if (saved.version === 1 && isValidRate(saved.usdToCny)) {
      rates.CNY = saved.usdToCny;
    }
    return { currency, rates };
  } catch {
    return fallback;
  }
}

export function writeCurrencyPreference(
  preference: CurrencyPreference,
  storage: CurrencyStorage | null = localStorageOrNull(),
): boolean {
  if (!storage) return false;
  try {
    storage.setItem(
      CURRENCY_STORAGE_KEY,
      JSON.stringify({
        version: 2,
        currency: preference.currency,
        rates: preference.rates,
      }),
    );
    return true;
  } catch {
    return false;
  }
}

/**
 * Module-level snapshot shared by every display surface (including non-React
 * renderers such as the desktop pet). React consumers subscribe through
 * `useCurrency` and re-render when the preference changes.
 */
let current: CurrencyPreference | null = null;
const listeners = new Set<() => void>();
let listeningForStorage = false;

function snapshot(): CurrencyPreference {
  current ??= readCurrencyPreference();
  return current;
}

function emit() {
  for (const listener of listeners) listener();
}

function listenForStorageChanges() {
  if (listeningForStorage || typeof window === 'undefined') return;
  listeningForStorage = true;
  const reload = (event: Event) => {
    const key = event instanceof StorageEvent
      ? event.key
      : (event as CustomEvent<{ key?: string }>).detail?.key;
    // A null key means storage was cleared; refresh in that case too.
    if (key && key !== CURRENCY_STORAGE_KEY) return;
    current = readCurrencyPreference();
    emit();
  };
  window.addEventListener('storage', reload);
  // Tauri windows share the same app origin but may not emit `storage`.
  window.addEventListener('tud:storage-updated', reload);
}

export function getCurrencyPreference(): CurrencyPreference {
  return snapshot();
}

export function subscribeCurrency(listener: () => void): () => void {
  listenForStorageChanges();
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function setCurrencyPreference(
  patch: Partial<CurrencyPreference>,
): CurrencyPreference {
  const previous = snapshot();
  const currency = isCurrencyCode(patch.currency)
    ? patch.currency
    : previous.currency;
  const rates = patch.rates === undefined
    ? previous.rates
    : normalizeRates(patch.rates);

  if (
    previous.currency === currency &&
    JSON.stringify(previous.rates) === JSON.stringify(rates)
  ) {
    return previous;
  }

  current = { currency, rates };
  writeCurrencyPreference(current);
  emit();
  return current;
}

export function resetCurrencyPreference(): CurrencyPreference {
  return setCurrencyPreference(defaultCurrencyPreference());
}
