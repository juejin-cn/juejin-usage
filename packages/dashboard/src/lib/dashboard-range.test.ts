import assert from 'node:assert/strict';
import test from 'node:test';

import {
  ALL_RANGE_DAYS,
  DASHBOARD_RANGE_DAYS,
  isDashboardRange,
  RANGE_OPTIONS,
} from './dashboard-range.ts';

test('全部 preset maps to an effectively unbounded local window', () => {
  assert.equal(ALL_RANGE_DAYS, 3650);
  assert.equal(DASHBOARD_RANGE_DAYS.all, ALL_RANGE_DAYS);
  // Presets keep their existing day counts.
  assert.deepEqual(
    {
      today: DASHBOARD_RANGE_DAYS.today,
      week: DASHBOARD_RANGE_DAYS['last-7-days'],
      month: DASHBOARD_RANGE_DAYS['last-30-days'],
      quarter: DASHBOARD_RANGE_DAYS['last-90-days'],
    },
    { today: 1, week: 7, month: 30, quarter: 90 },
  );
});

test('every chip has a day value and 全部 is offered last', () => {
  for (const option of RANGE_OPTIONS) {
    assert.ok(DASHBOARD_RANGE_DAYS[option.id] > 0, option.id);
  }
  assert.deepEqual(
    RANGE_OPTIONS.map((option) => option.id),
    ['today', 'last-7-days', 'last-30-days', 'last-90-days', 'all'],
  );
});

test('isDashboardRange accepts persisted 全部 and rejects drift', () => {
  assert.equal(isDashboardRange('all'), true);
  assert.equal(isDashboardRange('last-365-days'), false);
  assert.equal(isDashboardRange(3650), false);
});
