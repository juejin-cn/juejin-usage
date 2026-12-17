import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import {
  appendBuckets,
  compactQueueMonth,
  compactQueueMonths,
  loadBucketsForRange,
} from '../src/queue/index.js';
import type { QueueBucket } from '../src/types.js';

function row(hourStart: string, tokens: number, extra: Partial<QueueBucket> = {}): QueueBucket {
  return {
    hour_start: hourStart,
    source: 'codex',
    model: 'gpt-5',
    project: 'demo',
    input_tokens: tokens,
    output_tokens: 0,
    cached_input_tokens: 0,
    cache_creation_input_tokens: 0,
    reasoning_output_tokens: 0,
    total_tokens: tokens,
    conversation_count: 1,
    ...extra,
  };
}

function lines(rows: QueueBucket[]): string {
  return rows.map((r) => JSON.stringify(r)).join('\n') + '\n';
}

async function seedMonth(dir: string, month: string, rows: QueueBucket[]): Promise<string> {
  const file = join(dir, 'queue', `${month}.jsonl`);
  await mkdir(join(dir, 'queue'), { recursive: true });
  await writeFile(file, lines(rows), 'utf8');
  return file;
}

test('compactQueueMonth keeps the last row per bucket, matching what readers resolve', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'tud-queue-compact-'));
  try {
    const hour = '2026-05-11T07:00:00.000Z';
    const before = [
      row(hour, 100),
      row(hour, 250),
      row(hour, 400),
      row(hour, 10, { model: 'gpt-5-mini' }),
    ];
    const file = await seedMonth(dir, '2026-05', before);
    const resolvedBefore = await loadBucketsForRange(dir, new Date(0).toISOString());

    const result = await compactQueueMonth(dir, '2026-05', 0);
    assert.ok(result);
    assert.equal(result.month, '2026-05');
    assert.equal(result.beforeRows, 4);
    assert.equal(result.afterRows, 2);
    assert.ok(result.afterBytes < result.beforeBytes);

    const rewritten = (await readFile(file, 'utf8')).trim().split('\n').map((l) => JSON.parse(l) as QueueBucket);
    assert.equal(rewritten.length, 2);
    const gpt5 = rewritten.find((r) => r.model === 'gpt-5');
    assert.ok(gpt5);
    // The newest cumulative snapshot wins, not the first one.
    assert.equal(gpt5.total_tokens, 400);

    // Readers already resolve last-wins, so their output must be identical.
    assert.deepEqual(await loadBucketsForRange(dir, new Date(0).toISOString()), resolvedBefore);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('compactQueueMonth leaves small files and already-compact files alone', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'tud-queue-compact-'));
  try {
    const small = await seedMonth(dir, '2026-06', [
      row('2026-06-01T00:00:00.000Z', 1),
      row('2026-06-01T00:00:00.000Z', 2),
    ]);
    assert.equal(await compactQueueMonth(dir, '2026-06', 8 * 1024 * 1024), null);
    assert.equal((await readFile(small, 'utf8')).trim().split('\n').length, 2);

    const compact = await seedMonth(dir, '2026-07', [row('2026-07-01T00:00:00.000Z', 1)]);
    assert.equal(await compactQueueMonth(dir, '2026-07', 0), null);
    assert.equal((await readFile(compact, 'utf8')).trim().split('\n').length, 1);

    assert.equal(await compactQueueMonth(dir, '2026-01', 0), null);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('compactQueueMonths sweeps only oversized months', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'tud-queue-compact-'));
  try {
    const big = await seedMonth(dir, '2026-05', [
      row('2026-05-01T00:00:00.000Z', 1),
      row('2026-05-01T00:00:00.000Z', 2),
      row('2026-05-01T00:00:00.000Z', 3),
    ]);
    await seedMonth(dir, '2026-06', [row('2026-06-01T00:00:00.000Z', 1)]);

    const compacted = await compactQueueMonths(dir, 0);
    assert.deepEqual(compacted.map((c) => c.month), ['2026-05']);
    assert.equal((await readFile(big, 'utf8')).trim().split('\n').length, 1);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('appendBuckets folds a bloated month back to one line per bucket', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'tud-queue-compact-'));
  try {
    const hour = '2026-05-11T07:00:00.000Z';
    // ~9 MB of rewrites of the same bucket, as repeated sync rounds leave behind.
    const bloated: QueueBucket[] = [];
    for (let i = 1; i <= 35_000; i += 1) bloated.push(row(hour, i));
    const file = await seedMonth(dir, '2026-05', bloated);

    await appendBuckets(dir, [row(hour, 31_000)]);

    const kept = (await readFile(file, 'utf8')).trim().split('\n').map((l) => JSON.parse(l) as QueueBucket);
    assert.equal(kept.length, 1);
    assert.equal(kept[0]!.total_tokens, 31_000);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
