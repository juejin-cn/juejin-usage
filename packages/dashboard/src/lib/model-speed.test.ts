import assert from 'node:assert/strict';
import test from 'node:test';

import {
  buildModelSpeedRows,
  formatTokensPerSecond,
} from './model-speed.ts';

const metrics = (tps: number | null, requests = 1) => ({
  outputTokensPerSecond: tps,
  measuredRequestCount: requests,
  measuredOutputTokens: tps == null ? 0 : Math.round(tps * 2),
  measuredDurationMs: tps == null ? 0 : 2_000,
});

test('buildModelSpeedRows keeps only rows with real speed evidence', () => {
  const rows = buildModelSpeedRows([
    {
      source: 'claude',
      model: 'claude-sonnet-4-6',
      tokens: 1_000,
      localMetrics: metrics(120.5, 4),
    },
    {
      source: 'codex',
      model: 'gpt-5.4',
      tokens: 5_000,
      localMetrics: metrics(42.25, 2),
    },
    // No timing evidence (e.g. Cursor) → excluded.
    {
      source: 'cursor',
      model: 'claude-sonnet-4-6',
      tokens: 9_000,
      localMetrics: { outputTokensPerSecond: null, measuredRequestCount: 0 },
    },
    // Server payload without local metrics → excluded.
    { source: 'claude', model: 'untimed', tokens: 3_000 },
    // Missing request count despite a number → excluded.
    {
      source: 'opencode',
      model: 'zero-sample',
      tokens: 500,
      localMetrics: metrics(10, 0),
    },
  ]);

  assert.deepEqual(
    rows.map((row) => [row.source, row.model, row.outputTokensPerSecond]),
    [
      ['claude', 'claude-sonnet-4-6', 120.5],
      ['codex', 'gpt-5.4', 42.25],
    ],
  );
  assert.equal(rows[0]!.measuredRequestCount, 4);
  assert.equal(rows[0]!.key, 'claude\0claude-sonnet-4-6');
});

test('same model from different sources stays separate; ties sort by tokens', () => {
  const rows = buildModelSpeedRows([
    { source: 'claude', model: 'same', tokens: 100, localMetrics: metrics(50) },
    { source: 'opencode', model: 'same', tokens: 900, localMetrics: metrics(50) },
  ]);
  assert.equal(rows.length, 2);
  assert.equal(rows[0]!.source, 'opencode');
  assert.equal(rows[1]!.source, 'claude');
});

test('formatTokensPerSecond rounds by magnitude and hides missing values', () => {
  assert.equal(formatTokensPerSecond(42.25), '42.3 tok/s');
  assert.equal(formatTokensPerSecond(99.96), '100 tok/s');
  assert.equal(formatTokensPerSecond(123.4), '123 tok/s');
  assert.equal(formatTokensPerSecond(0), '—');
  assert.equal(formatTokensPerSecond(Number.NaN), '—');
});
