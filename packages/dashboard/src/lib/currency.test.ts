import assert from 'node:assert/strict';
import test from 'node:test';
import {
  CURRENCY_STORAGE_KEY,
  defaultCurrencyPreference,
  getCurrencyRate,
  readCurrencyPreference,
  writeCurrencyPreference,
  type CurrencyStorage,
} from './currency.ts';
import { formatCostCompactWith, formatCostWith } from './format.ts';

function memoryStorage(initial: string | null = null): CurrencyStorage {
  let value = initial;
  return {
    getItem(key) {
      assert.equal(key, CURRENCY_STORAGE_KEY);
      return value;
    },
    setItem(key, next) {
      assert.equal(key, CURRENCY_STORAGE_KEY);
      value = next;
    },
  };
}

test('defaults to USD with every currency on its reference rate', () => {
  assert.deepEqual(defaultCurrencyPreference(), { currency: 'USD', rates: {} });
  assert.deepEqual(readCurrencyPreference(memoryStorage()), defaultCurrencyPreference());
  assert.equal(getCurrencyRate(defaultCurrencyPreference()), 1);
  assert.equal(getCurrencyRate(defaultCurrencyPreference(), 'CNY'), 7.2);
  assert.equal(getCurrencyRate(defaultCurrencyPreference(), 'JPY'), 150);
});

test('reads a persisted currency and custom rates', () => {
  const storage = memoryStorage(
    JSON.stringify({
      version: 2,
      currency: 'EUR',
      rates: { EUR: 0.95, CNY: 7.35 },
    }),
  );
  assert.deepEqual(readCurrencyPreference(storage), {
    currency: 'EUR',
    rates: { EUR: 0.95, CNY: 7.35 },
  });
});

test('migrates the version 1 usdToCny field into a CNY override', () => {
  const storage = memoryStorage(
    JSON.stringify({ version: 1, currency: 'CNY', usdToCny: 7.35 }),
  );
  assert.deepEqual(readCurrencyPreference(storage), {
    currency: 'CNY',
    rates: { CNY: 7.35 },
  });
});

test('invalid saved fields fall back individually', () => {
  const invalidRate = readCurrencyPreference(
    memoryStorage(
      JSON.stringify({
        version: 2,
        currency: 'CNY',
        rates: { CNY: -1, EUR: 0.9, GBP: 'x' },
      }),
    ),
  );
  assert.deepEqual(invalidRate, { currency: 'CNY', rates: { EUR: 0.9 } });

  const invalidCurrency = readCurrencyPreference(
    memoryStorage(
      JSON.stringify({ version: 2, currency: 'AUD', rates: { CNY: 7.2 } }),
    ),
  );
  assert.deepEqual(invalidCurrency, {
    currency: 'USD',
    rates: { CNY: 7.2 },
  });

  assert.deepEqual(
    readCurrencyPreference(memoryStorage('{not json')),
    defaultCurrencyPreference(),
  );
});

test('writes and reads back the preference', () => {
  const storage = memoryStorage();
  const preference = {
    currency: 'CNY' as const,
    rates: { CNY: 7.12, JPY: 152 },
  };
  assert.equal(writeCurrencyPreference(preference, storage), true);
  assert.deepEqual(readCurrencyPreference(storage), preference);
});

test('USD and EUR formatting use their own symbols', () => {
  assert.equal(
    formatCostWith({ currency: 'USD', rates: {} }, 1.234),
    '$1.23',
  );
  assert.equal(
    formatCostWith({ currency: 'EUR', rates: {} }, 1),
    '€0.92',
  );
  assert.equal(
    formatCostWith({ currency: 'GBP', rates: {} }, 1),
    '£0.79',
  );
  assert.equal(
    formatCostWith({ currency: 'USD', rates: {} }, Number.NaN),
    '$0.00',
  );
});

test('CNY formatting converts at the configured rate', () => {
  const preference = { currency: 'CNY' as const, rates: { CNY: 7.2 } };
  assert.equal(formatCostWith(preference, 0), '¥0.00');
  assert.equal(formatCostWith(preference, 1), '¥7.20');
  assert.equal(formatCostWith(preference, 12.345), '¥88.88');
  assert.equal(
    formatCostWith({ currency: 'CNY', rates: { CNY: 7.35 } }, 1),
    '¥7.35',
  );
});

test('JPY drops decimals and HKD keeps the HK prefix', () => {
  assert.equal(
    formatCostWith({ currency: 'JPY', rates: {} }, 1.24),
    '¥186',
  );
  assert.equal(
    formatCostWith({ currency: 'HKD', rates: {} }, 1),
    'HK$7.80',
  );
});

test('compact cost formatting respects symbol and precision', () => {
  assert.equal(
    formatCostCompactWith({ currency: 'USD', rates: {} }, 1.24),
    '$1.2',
  );
  assert.equal(
    formatCostCompactWith({ currency: 'USD', rates: {} }, 12.6),
    '$13',
  );
  assert.equal(
    formatCostCompactWith({ currency: 'CNY', rates: { CNY: 7.2 } }, 1.24),
    '¥8.9',
  );
  assert.equal(
    formatCostCompactWith({ currency: 'JPY', rates: {} }, 1.24),
    '¥186',
  );
});
