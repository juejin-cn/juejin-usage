import assert from 'node:assert/strict';
import test from 'node:test';

import {
  CURRENCY_DISPLAY_STORAGE_KEY,
  CURRENCY_RATE_STORAGE_KEY,
  CURRENCY_RATE_OVERRIDE_STORAGE_KEY,
  DEFAULT_USD_CNY_RATE,
  displayCostAmount,
  formatCost,
  formatCostCaption,
  formatCnyAmount,
  formatUsdAmount,
  invalidateCurrencyCache,
  readCurrencyDisplay,
  refreshExchangeRate,
  resolveCurrencyState,
  type CurrencyStorage,
} from './currency.ts';

function memoryStorage(seed: Record<string, string> = {}): CurrencyStorage & {
  values: Map<string, string>;
} {
  const values = new Map(Object.entries(seed));
  return {
    values,
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => {
      values.set(key, value);
    },
    removeItem: (key) => {
      values.delete(key);
    },
  };
}

test('display preference falls back to usd for missing or unknown values', () => {
  assert.equal(readCurrencyDisplay(memoryStorage()), 'usd');
  assert.equal(
    readCurrencyDisplay(memoryStorage({ [CURRENCY_DISPLAY_STORAGE_KEY]: 'eur' })),
    'usd',
  );
  assert.equal(
    readCurrencyDisplay(memoryStorage({ [CURRENCY_DISPLAY_STORAGE_KEY]: 'cny' })),
    'cny',
  );
  assert.equal(
    readCurrencyDisplay(memoryStorage({ [CURRENCY_DISPLAY_STORAGE_KEY]: 'both' })),
    'both',
  );
});

test('rate resolution prefers manual override, then remote, then default', () => {
  const base = memoryStorage({ [CURRENCY_DISPLAY_STORAGE_KEY]: 'cny' });
  assert.deepEqual(resolveCurrencyState(base), {
    display: 'cny',
    rate: DEFAULT_USD_CNY_RATE,
    rateSource: 'default',
    rateUpdatedAt: null,
  });

  const remote = memoryStorage({
    [CURRENCY_DISPLAY_STORAGE_KEY]: 'cny',
    [CURRENCY_RATE_STORAGE_KEY]: JSON.stringify({
      rate: 7.18,
      updatedAt: '2026-12-01T00:00:00.000Z',
      source: 'remote',
    }),
  });
  assert.deepEqual(resolveCurrencyState(remote), {
    display: 'cny',
    rate: 7.18,
    rateSource: 'remote',
    rateUpdatedAt: '2026-12-01T00:00:00.000Z',
  });

  const manual = memoryStorage({
    [CURRENCY_DISPLAY_STORAGE_KEY]: 'cny',
    [CURRENCY_RATE_STORAGE_KEY]: JSON.stringify({
      rate: 7.18,
      updatedAt: '2026-12-01T00:00:00.000Z',
    }),
    [CURRENCY_RATE_OVERRIDE_STORAGE_KEY]: '7.5',
  });
  assert.deepEqual(resolveCurrencyState(manual), {
    display: 'cny',
    rate: 7.5,
    rateSource: 'manual',
    rateUpdatedAt: null,
  });
});

test('invalid stored rates are ignored', () => {
  const storage = memoryStorage({
    [CURRENCY_RATE_STORAGE_KEY]: JSON.stringify({ rate: -1, updatedAt: 'x' }),
    [CURRENCY_RATE_OVERRIDE_STORAGE_KEY]: '0',
  });
  assert.equal(resolveCurrencyState(storage).rateSource, 'default');
});

test('money formatters keep two decimals and thousands separators', () => {
  assert.equal(formatUsdAmount(12.3), '$12.30');
  assert.equal(formatUsdAmount(Number.NaN), '$0.00');
  assert.equal(formatCnyAmount(888.5), '¥888.50');
  assert.equal(formatCnyAmount(12345.678), '¥12,345.68');
});

test('refreshExchangeRate caches a successful USD→CNY quote', async () => {
  const storage = memoryStorage();
  const ok = await refreshExchangeRate({
    force: true,
    storage,
    nowMs: Date.parse('2026-12-07T00:00:00.000Z'),
    fetchImpl: (async () =>
      new Response(JSON.stringify({ result: 'success', rates: { CNY: 7.21 } }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })) as typeof fetch,
  });
  assert.equal(ok, true);
  assert.deepEqual(JSON.parse(storage.values.get(CURRENCY_RATE_STORAGE_KEY)!), {
    rate: 7.21,
    updatedAt: '2026-12-07T00:00:00.000Z',
    source: 'remote',
  });
});

test('refreshExchangeRate keeps the previous rate on failure', async () => {
  const storage = memoryStorage({
    [CURRENCY_RATE_STORAGE_KEY]: JSON.stringify({
      rate: 7.18,
      updatedAt: '2026-12-01T00:00:00.000Z',
    }),
  });
  const ok = await refreshExchangeRate({
    force: true,
    storage,
    fetchImpl: (async () =>
      new Response('nope', { status: 500 })) as typeof fetch,
  });
  assert.equal(ok, false);
  assert.equal(
    JSON.parse(storage.values.get(CURRENCY_RATE_STORAGE_KEY)!).rate,
    7.18,
  );
});

test('manual override skips the network', async () => {
  let called = false;
  const storage = memoryStorage({
    [CURRENCY_RATE_OVERRIDE_STORAGE_KEY]: '7.5',
  });
  const ok = await refreshExchangeRate({
    force: true,
    storage,
    fetchImpl: (async () => {
      called = true;
      return new Response('{}');
    }) as typeof fetch,
  });
  assert.equal(ok, false);
  assert.equal(called, false);
});

test('cny display shows only yuan; both keeps a secondary caption', () => {
  const original = globalThis.localStorage;
  const storage = memoryStorage({
    [CURRENCY_DISPLAY_STORAGE_KEY]: 'cny',
    [CURRENCY_RATE_OVERRIDE_STORAGE_KEY]: '7',
  });
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: storage,
  });
  invalidateCurrencyCache();
  try {
    assert.equal(displayCostAmount(10), 70);
    assert.equal(formatCost(10), '¥70.00');
    assert.equal(formatCostCaption(10), null);

    storage.setItem(CURRENCY_DISPLAY_STORAGE_KEY, 'both');
    invalidateCurrencyCache();
    assert.equal(displayCostAmount(10), 10);
    assert.equal(formatCost(10), '$10.00 ≈ ¥70.00');
    assert.equal(formatCostCaption(10), '≈ ¥70.00');

    storage.setItem(CURRENCY_DISPLAY_STORAGE_KEY, 'usd');
    invalidateCurrencyCache();
    assert.equal(formatCost(10), '$10.00');
    assert.equal(formatCostCaption(10), null);
  } finally {
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: original,
    });
    invalidateCurrencyCache();
  }
});
