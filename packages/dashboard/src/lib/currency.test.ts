import assert from 'node:assert/strict';
import test from 'node:test';
import {
  CURRENCY_STORAGE_KEY,
  DEFAULT_USD_TO_CNY,
  defaultCurrencyPreference,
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

test('defaults to USD with a reference CNY rate', () => {
  assert.deepEqual(defaultCurrencyPreference(), {
    currency: 'USD',
    usdToCny: DEFAULT_USD_TO_CNY,
  });
  assert.deepEqual(readCurrencyPreference(memoryStorage()), defaultCurrencyPreference());
});

test('reads a persisted CNY preference and custom rate', () => {
  const storage = memoryStorage(
    JSON.stringify({ version: 1, currency: 'CNY', usdToCny: 7.35 }),
  );
  assert.deepEqual(readCurrencyPreference(storage), {
    currency: 'CNY',
    usdToCny: 7.35,
  });
});

test('invalid saved fields fall back individually', () => {
  const invalidRate = readCurrencyPreference(
    memoryStorage(JSON.stringify({ version: 1, currency: 'CNY', usdToCny: -1 })),
  );
  assert.deepEqual(invalidRate, {
    currency: 'CNY',
    usdToCny: DEFAULT_USD_TO_CNY,
  });

  const invalidCurrency = readCurrencyPreference(
    memoryStorage(JSON.stringify({ version: 1, currency: 'EUR', usdToCny: 8 })),
  );
  assert.deepEqual(invalidCurrency, { currency: 'USD', usdToCny: 8 });

  const corrupt = readCurrencyPreference(memoryStorage('{not json'));
  assert.deepEqual(corrupt, defaultCurrencyPreference());
});

test('writes and reads back the preference', () => {
  const storage = memoryStorage();
  const preference = { currency: 'CNY' as const, usdToCny: 7.12 };
  assert.equal(writeCurrencyPreference(preference, storage), true);
  assert.deepEqual(readCurrencyPreference(storage), preference);
});

test('USD formatting never applies the exchange rate', () => {
  const preference = { currency: 'USD' as const, usdToCny: 7.2 };
  assert.equal(formatCostWith(preference, 0), '$0.00');
  assert.equal(formatCostWith(preference, 1.234), '$1.23');
  assert.equal(formatCostWith(preference, Number.NaN), '$0.00');
});

test('CNY formatting converts USD estimates at the configured rate', () => {
  const preference = { currency: 'CNY' as const, usdToCny: 7.2 };
  assert.equal(formatCostWith(preference, 0), '¥0.00');
  assert.equal(formatCostWith(preference, 1), '¥7.20');
  assert.equal(formatCostWith(preference, 12.345), '¥88.88');
  assert.equal(formatCostWith(preference, Number.POSITIVE_INFINITY), '¥0.00');
});

test('compact cost formatting switches symbol and precision', () => {
  assert.equal(
    formatCostCompactWith({ currency: 'USD', usdToCny: 7.2 }, 1.24),
    '$1.2',
  );
  assert.equal(
    formatCostCompactWith({ currency: 'USD', usdToCny: 7.2 }, 12.6),
    '$13',
  );
  assert.equal(
    formatCostCompactWith({ currency: 'CNY', usdToCny: 7.2 }, 1.24),
    '¥8.9',
  );
});
