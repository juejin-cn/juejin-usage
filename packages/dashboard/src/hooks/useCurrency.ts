import { useCallback, useSyncExternalStore } from 'react';
import {
  getCurrencyPreference,
  setCurrencyPreference,
  subscribeCurrency,
  type CurrencyCode,
} from '@/lib/currency';
import {
  formatCostCompactWith,
  formatCostWith,
} from '@/lib/format';

/**
 * Subscribes the calling component to the display-currency preference.
 *
 * The returned formatters are bound to the current snapshot, so chart ticks and
 * tooltips created during render use the same rate as the surrounding text.
 */
export function useCurrency() {
  const preference = useSyncExternalStore(
    subscribeCurrency,
    getCurrencyPreference,
    getCurrencyPreference,
  );

  const formatCost = useCallback(
    (value: number) => formatCostWith(preference, value),
    [preference],
  );
  const formatCostCompact = useCallback(
    (value: number) => formatCostCompactWith(preference, value),
    [preference],
  );
  const setCurrency = useCallback((currency: CurrencyCode) => {
    setCurrencyPreference({ currency });
  }, []);
  const setUsdToCny = useCallback((usdToCny: number) => {
    setCurrencyPreference({ usdToCny });
  }, []);

  return {
    currency: preference.currency,
    usdToCny: preference.usdToCny,
    setCurrency,
    setUsdToCny,
    formatCost,
    formatCostCompact,
  };
}
