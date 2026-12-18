import assert from 'node:assert/strict';
import test from 'node:test';

import type { SyncProgressSnapshot } from './api.ts';
import { describeBootStatus } from './boot-status.ts';

function progress(
  overrides: Partial<SyncProgressSnapshot> = {},
): SyncProgressSnapshot {
  return {
    active: true,
    phase: 'scanning',
    reason: 'startup',
    source: 'claude',
    completedSources: 0,
    totalSources: 3,
    startedAt: '2026-12-18T01:00:00.000Z',
    updatedAt: '2026-12-18T01:00:00.000Z',
    ...overrides,
  };
}

test('no progress and no native runtime falls back to generic loading', () => {
  assert.deepEqual(describeBootStatus(null, null), {
    phase: 'loading',
    title: '正在加载用量数据…',
    detail: null,
  });
  assert.equal(describeBootStatus(progress({ active: false, phase: 'idle' }), 'ready').phase, 'loading');
});

test('native sidecar startup / recovery phase outranks sync progress', () => {
  assert.deepEqual(describeBootStatus(progress(), 'starting'), {
    phase: 'runtime-starting',
    title: '正在启动本地服务…',
    detail: null,
  });
  assert.deepEqual(describeBootStatus(progress(), 'recovering'), {
    phase: 'runtime-recovering',
    title: '本地服务恢复中…',
    detail: null,
  });
});

test('scanning shows the current channel display name and its position', () => {
  assert.deepEqual(describeBootStatus(progress(), 'ready'), {
    phase: 'scanning',
    title: '正在扫描 Claude 日志…',
    detail: '第 1 / 3 个应用',
  });
  const second = describeBootStatus(
    progress({ source: 'codex', completedSources: 1, totalSources: 3 }),
    'ready',
  );
  assert.equal(second.title, '正在扫描 Codex 日志…');
  assert.equal(second.detail, '第 2 / 3 个应用');
  const dashed = describeBootStatus(progress({ source: 'every-code' }), null);
  assert.equal(dashed.title, '正在扫描 Every Code 日志…');
});

test('scanning position clamps and tolerates an unknown total', () => {
  assert.equal(
    describeBootStatus(progress({ completedSources: 9, totalSources: 3 }), null).detail,
    '第 3 / 3 个应用',
  );
  assert.deepEqual(
    describeBootStatus(progress({ source: 'cursor', completedSources: 2, totalSources: 0 }), null),
    { phase: 'scanning', title: '正在扫描 Cursor 日志…', detail: null },
  );
  assert.deepEqual(describeBootStatus(progress({ source: null }), null), {
    phase: 'scanning',
    title: '正在扫描本地应用日志…',
    detail: null,
  });
});

test('remaining sync phases map to readable captions', () => {
  const cases = [
    ['initializing', '正在初始化本地数据…'],
    ['saving', '正在写入本地用量数据…'],
    ['uploading', '正在同步到云端…'],
  ] as const;
  for (const [phase, title] of cases) {
    assert.deepEqual(describeBootStatus(progress({ phase, source: null }), 'ready'), {
      phase,
      title,
      detail: null,
    });
  }
});
