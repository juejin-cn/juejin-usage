import assert from 'node:assert/strict';
import test from 'node:test';

import {
  MAX_LOOKBACK_DAYS,
  clampDateRange,
  daysInRange,
  formatDashboardRangeLabel,
  isDashboardRange,
  isValidDashboardDateRange,
  minDashboardDate,
  resolveDashboardQueryWindow,
} from './dashboard-range.ts';

// Shanghai 2026-12-03 12:00
const NOW = new Date('2026-12-03T04:00:00.000Z');

test('resolveDashboardQueryWindow: presets use inclusive local calendar days', () => {
  assert.deepEqual(resolveDashboardQueryWindow('today', null, NOW), {
    range: 'today',
    from: '2026-12-03',
    to: '2026-12-03',
    all: false,
    days: 1,
    lookbackDays: 1,
  });
  assert.deepEqual(resolveDashboardQueryWindow('last-7-days', null, NOW), {
    range: 'last-7-days',
    from: '2026-11-27',
    to: '2026-12-03',
    all: false,
    days: 7,
    lookbackDays: 7,
  });
});

test('resolveDashboardQueryWindow: 总计 is a long but finite lookback', () => {
  const window = resolveDashboardQueryWindow('all', null, NOW);
  assert.equal(window.all, true);
  assert.equal(window.to, '2026-12-03');
  assert.equal(window.days, MAX_LOOKBACK_DAYS);
  assert.equal(window.lookbackDays, MAX_LOOKBACK_DAYS);
  assert.ok(window.from < '1930-01-01');
});

test('resolveDashboardQueryWindow: maxLookbackDays caps the cloud window', () => {
  const all = resolveDashboardQueryWindow('all', null, NOW, {
    maxLookbackDays: 365,
  });
  assert.equal(all.from, '2025-12-04');
  assert.equal(all.days, 365);
  assert.equal(all.lookbackDays, 365);

  const custom = resolveDashboardQueryWindow(
    'custom',
    { from: '2024-01-01', to: '2024-02-01' },
    NOW,
    { maxLookbackDays: 365 },
  );
  assert.equal(custom.from, '2025-12-04');
  assert.equal(custom.to, '2025-12-04');
  assert.equal(custom.days, 1);
  assert.equal(custom.lookbackDays, 365);
});

test('resolveDashboardQueryWindow: custom end date keeps a longer fetch lookback', () => {
  const window = resolveDashboardQueryWindow(
    'custom',
    { from: '2026-11-01', to: '2026-11-15' },
    NOW,
  );
  assert.equal(window.from, '2026-11-01');
  assert.equal(window.to, '2026-11-15');
  assert.equal(window.days, 15);
  // Nov 1 → Dec 3 inclusive (the breakdown is anchored at today).
  assert.equal(window.lookbackDays, 33);
});

test('resolveDashboardQueryWindow: missing/invalid custom range falls back to 30 days', () => {
  assert.deepEqual(resolveDashboardQueryWindow('custom', null, NOW), {
    range: 'custom',
    from: '2026-11-04',
    to: '2026-12-03',
    all: false,
    days: 30,
    lookbackDays: 30,
  });
  assert.equal(
    resolveDashboardQueryWindow('custom', { from: '2026-12-05', to: '2026-12-01' }, NOW).to,
    '2026-12-03',
  );
});

test('daysInRange counts inclusively and clamps invalid spans', () => {
  assert.equal(daysInRange('2026-12-01', '2026-12-03'), 3);
  assert.equal(daysInRange('2026-12-03', '2026-12-03'), 1);
  assert.equal(daysInRange('2026-12-03', '2026-12-01'), 1);
});

test('clampDateRange keeps both endpoints inside the selectable window', () => {
  assert.deepEqual(
    clampDateRange(
      { from: '2026-10-01', to: '2026-12-10' },
      { minDate: '2026-11-01', maxDate: '2026-12-03' },
    ),
    { from: '2026-11-01', to: '2026-12-03' },
  );
  assert.deepEqual(
    clampDateRange(
      { from: '2026-12-10', to: '2026-12-20' },
      { minDate: '2026-11-01', maxDate: '2026-12-03' },
    ),
    { from: '2026-12-03', to: '2026-12-03' },
  );
});

test('range labels stay compact and readable', () => {
  assert.equal(formatDashboardRangeLabel('all', null), '总计');
  assert.equal(formatDashboardRangeLabel('today', null), '今天');
  assert.equal(formatDashboardRangeLabel('last-90-days', null), '近 90 天');
  assert.equal(
    formatDashboardRangeLabel('custom', { from: '2026-11-01', to: '2026-11-15' }),
    '11月1日 - 11月15日',
  );
  assert.equal(
    formatDashboardRangeLabel('custom', { from: '2026-11-01', to: '2026-11-01' }),
    '2026年11月1日',
  );
  assert.equal(
    formatDashboardRangeLabel('custom', { from: '2025-11-01', to: '2026-01-03' }),
    '2025年11月1日 - 2026年1月3日',
  );
});

test('stored range/date guards reject malformed values', () => {
  assert.equal(isDashboardRange('all'), true);
  assert.equal(isDashboardRange('custom'), true);
  assert.equal(isDashboardRange('last-14-days'), false);
  assert.equal(isDashboardRange(null), false);
  assert.equal(isValidDashboardDateRange({ from: '2026-02-30', to: '2026-03-01' }), false);
  assert.equal(isValidDashboardDateRange({ from: '2026-03-02', to: '2026-03-01' }), false);
  assert.equal(isValidDashboardDateRange({ from: '2026-03-01', to: '2026-03-02' }), true);
});

test('minDashboardDate anchors to the stats timezone', () => {
  assert.equal(minDashboardDate(30, NOW), '2026-11-04');
  assert.equal(minDashboardDate(1, NOW), '2026-12-03');
});
