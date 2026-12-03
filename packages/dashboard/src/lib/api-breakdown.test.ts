import assert from 'node:assert/strict';
import test from 'node:test';

import {
  subtractModelRows,
  subtractProjectRows,
  type ModelBreakdownRow,
  type ProjectBreakdownRow,
} from './api.ts';

function model(
  source: string,
  name: string,
  tokens: number,
  costUsd: number,
): ModelBreakdownRow {
  return { source, model: name, tokens, costUsd, pct: 0 };
}

test('subtractModelRows removes the trailing window and recomputes shares', () => {
  const result = subtractModelRows(
    [model('claude', 'm1', 100, 1), model('codex', 'm2', 50, 0.5)],
    [model('codex', 'm2', 20, 0.2)],
  );
  assert.deepEqual(result, [
    { source: 'claude', model: 'm1', tokens: 100, costUsd: 1, pct: 76.9 },
    { source: 'codex', model: 'm2', tokens: 30, costUsd: 0.3, pct: 23.1 },
  ]);
});

test('subtractModelRows ignores unknown trailing rows and drops fully consumed rows', () => {
  const result = subtractModelRows(
    [model('claude', 'm1', 10, 0.1)],
    [model('claude', 'm1', 20, 0.2), model('codex', 'absent', 5, 0.1)],
  );
  assert.deepEqual(result, []);
});

test('subtractProjectRows removes trailing project and nested model usage', () => {
  const full: ProjectBreakdownRow[] = [
    {
      project: 'alpha',
      tokens: 100,
      costUsd: 1,
      pct: 66.7,
      models: [model('claude', 'm1', 100, 1)],
    },
    {
      project: 'beta',
      tokens: 50,
      costUsd: 0.5,
      pct: 33.3,
      models: [model('codex', 'm2', 50, 0.5)],
    },
  ];
  const trailing: ProjectBreakdownRow[] = [
    {
      project: 'beta',
      tokens: 20,
      costUsd: 0.2,
      pct: 100,
      models: [model('codex', 'm2', 20, 0.2)],
    },
  ];
  const result = subtractProjectRows(full, trailing);
  assert.deepEqual(result, [
    {
      project: 'alpha',
      tokens: 100,
      costUsd: 1,
      pct: 76.9,
      models: [
        { source: 'claude', model: 'm1', tokens: 100, costUsd: 1, pct: 100 },
      ],
    },
    {
      project: 'beta',
      tokens: 30,
      costUsd: 0.3,
      pct: 23.1,
      models: [
        { source: 'codex', model: 'm2', tokens: 30, costUsd: 0.3, pct: 100 },
      ],
    },
  ]);
});
