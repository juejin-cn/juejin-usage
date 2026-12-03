/**
 * Display-currency preference for estimated costs.
 *
 * Usage rows are always priced in USD. Switching to CNY only changes how the
 * numbers are rendered: values are multiplied by `usdToCny` at display time and
 * nothing converted is persisted back to the API or local storage.
 */

export type CurrencyCode = 'USD' | 'CNY';

export interface CurrencyPreference {
  currency: CurrencyCode;
  /** CNY per USD; only meaningful when `currency` is `CNY`. */
  usdToCny: number;
}

export type CurrencyStorage = Pick<Storage, 'getItem' | 'setItem'>;

export const CURRENCY_STORAGE_KEY = 'jusage:currency';
/** Rough reference rate used until the user adjusts it in settings. */
export const DEFAULT_USD_TO_CNY = 7.2;
export const MIN_USD_TO_CNY = 0.01;
export const MAX_USD_TO_CNY = 100;

export function defaultCurrencyPreference(): CurrencyPreference {
  return { currency: 'USD', usdToCny: DEFAULT_USD_TO_CNY };
}

export function isCurrencyCode(value: unknown): value is CurrencyCode {
  return value === 'USD' || value === 'CNY';
}

export function isValidUsdToCny(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isFinite(value) &&
    value >= MIN_USD_TO_CNY &&
    value <= MAX_USD_TO_CNY
  );
}

function localStorageOrNull(): CurrencyStorage | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null;
  }
}

/** Corrupt or unavailable storage falls back to USD without throwing. */
export function readCurrencyPreference(
  storage: CurrencyStorage | null = localStorageOrNull(),
): CurrencyPreference {
  const fallback = defaultCurrencyPreference();
  try {
    const raw = storage?.getItem(CURRENCY_STORAGE_KEY);
    if (!raw) return fallback;
    const saved: unknown = JSON.parse(raw);
    if (typeof saved !== 'object' || saved === null || Array.isArray(saved)) {
      return fallback;
    }
    const record = saved as Record<string, unknown>;
    return {
      currency: isCurrencyCode(record.currency)
        ? record.currency
        : fallback.currency,
      usdToCny: isValidUsdToCny(record.usdToCny)
        ? record.usdToCny
        : fallback.usdToCny,
    };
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
        version: 1,
        currency: preference.currency,
        usdToCny: preference.usdToCny,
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
  const usdToCny = isValidUsdToCny(patch.usdToCny)
    ? Math.round(patch.usdToCny * 10_000) / 10_000
    : previous.usdToCny;

  if (previous.currency === currency && previous.usdToCny === usdToCny) {
    return previous;
  }

  current = { currency, usdToCny };
  writeCurrencyPreference(current);
  emit();
  return current;
}

export function resetCurrencyPreference(): CurrencyPreference {
  return setCurrencyPreference(defaultCurrencyPreference());
}
