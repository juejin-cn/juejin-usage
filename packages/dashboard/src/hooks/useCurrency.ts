import { useSyncExternalStore } from 'react';
import {
  getCurrencyState,
  getCurrencyStateSnapshot,
  invalidateCurrencyCache,
  subscribeCurrency,
  type CurrencyState,
} from '../lib/currency';

/**
 * Subscribe to the display-currency preference.
 *
 * Cost surfaces call this so toggling the currency (this window or another
 * Tauri window) re-renders them with the new symbol/rate.
 */
export function useCurrency(): CurrencyState {
  return useSyncExternalStore(
    subscribeCurrency,
    getCurrencyStateSnapshot,
    getCurrencyState,
  );
}

let storageListening = false;

/**
 * Keep the module cache honest when another window (or another tab) writes the
 * preference. Safe to call repeatedly; installed once per page.
 */
export function ensureCurrencyStorageSync(): void {
  if (storageListening || typeof window === 'undefined') return;
  storageListening = true;
  const reload = (event: Event) => {
    const key =
      event instanceof StorageEvent
        ? event.key
        : (event as CustomEvent<{ key?: string }>).detail?.key;
    if (
      key == null ||
      key === 'tud.currencyDisplay' ||
      key === 'tud.currencyRate' ||
      key === 'tud.currencyRateOverride'
    ) {
      invalidateCurrencyCache();
    }
  };
  window.addEventListener('storage', reload);
  window.addEventListener('tud:storage-updated', reload);
}
