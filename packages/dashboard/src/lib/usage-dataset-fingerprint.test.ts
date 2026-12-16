import assert from 'node:assert/strict';
import test from 'node:test';
import type { UsageDataset } from './api';
import { fingerprintUsageDataset } from './usage-dataset-fingerprint.ts';

const now = new Date('2026-12-14T15:30:00Z');
const date = '2026-12-14';
const base: UsageDataset = {
  summary: { totalTokens: 100, todayTokens: 100, totalCostUsd: 1, todayCostUsd: 1, statsSince: date, bySource: [] },
  dailyRows: [{ date, tokens: 100, costUsd: 1, models: { a: 100 } }],
  hourlyRows: [{ date, hour: 1, source: 'codex', tokens: 100, costUsd: 1, inputTokens: 90, outputTokens: 10, cachedInputTokens: 0 }],
  modelRows: [{ model: 'a', source: 'codex', tokens: 100, costUsd: 1, pct: 100 }],
  projectRows: [{ project: 'one', tokens: 100, costUsd: 1, pct: 100 }],
  syncStatus: { statsSince: date, lastSyncAt: null, sources: {} },
};

test('same-total corrections invalidate the chart even with unchanged sync time', () => {
  const before = fingerprintUsageDataset(base, 7, now);
  const changes: Array<(next: UsageDataset) => void> = [
    next => { next.modelRows[0].model = 'b'; },
    next => { next.projectRows[0].project = 'two'; },
    next => { next.hourlyRows[0].hour = 2; },
    next => { next.dailyRows[0].models = { b: 100 }; },
    next => { next.dailyRows[0].inputTokens = 95; },
    next => { next.summary.totalCostUsd += 0.0001; },
  ];
  for (const change of changes) {
    const next = structuredClone(base);
    change(next);
    assert.notEqual(fingerprintUsageDataset(next, 7, now), before);
  }
});

test('idle polls reuse charts until the range or local clock window changes', () => {
  const before = fingerprintUsageDataset(base, 7, now);
  const next = structuredClone(base);
  next.syncStatus!.lastSyncAt = now.toISOString();
  assert.equal(fingerprintUsageDataset(next, 7, now), before);
  assert.notEqual(fingerprintUsageDataset(base, 30, now), before);
  assert.notEqual(fingerprintUsageDataset(base, 7, new Date('2026-12-14T16:00:00Z')), before);
});
