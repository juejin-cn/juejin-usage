import { useCallback, useSyncExternalStore } from 'react';
import {
  getCurrencyOption,
  getCurrencyPreference,
  getCurrencyRate,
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

  const option = getCurrencyOption(preference.currency);
  const rate = getCurrencyRate(preference);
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
  const setRate = useCallback((nextRate: number) => {
    setCurrencyPreference({
      rates: { ...preference.rates, [preference.currency]: nextRate },
    });
  }, [preference]);
  const resetRate = useCallback(() => {
    const rates = { ...preference.rates };
    delete rates[preference.currency];
    setCurrencyPreference({ rates });
  }, [preference]);
  const rateFor = useCallback(
    (code: CurrencyCode) => getCurrencyRate(preference, code),
    [preference],
  );

  return {
    currency: preference.currency,
    option,
    rate,
    rates: preference.rates,
    setCurrency,
    setRate,
    resetRate,
    rateFor,
    formatCost,
    formatCostCompact,
  };
}
