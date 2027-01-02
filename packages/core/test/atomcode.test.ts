import assert from 'node:assert/strict';
import { appendFile, mkdir, mkdtemp, rename, rm, stat, truncate, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import test from 'node:test';

import {
  atomCodeSessionsDir,
  findAtomCodeSessionFiles,
  parseAtomCodeIncremental,
} from '../src/parsers/atomcode.js';
import { loadConfig } from '../src/config.js';
import { clearCursors, loadRecentBuckets } from '../src/queue/index.js';
import { normalizeSyncSource, syncAll } from '../src/sync/index.js';
import { isSyncSourcePresent } from '../src/sync/source-presence.js';
import { bucketToIngestEvent } from '../src/upload/events.js';
import { findEnabledTool } from '../src/tool-catalog.js';
import { isolateAgentHome } from './platform-fixtures.js';
import type { CursorsFile } from '../src/types.js';

const SINCE = '2020-01-01T00:00:00.000Z';
const AT_MS = Date.parse('2026-06-09T20:46:30.000Z');
const CREATED_MS = Date.parse('2026-06-09T20:00:00.000Z');

type Json = Record<string, unknown>;

function headerLine(overrides: Json = {}): Json {
  return {
    header: {
      version: 2,
      id: 'sess-1',
      created_at: CREATED_MS,
      cwd: '/Users/dev/my-app',
      inherited: 0,
      ...overrides,
    },
  };
}

function requestHeader(
  seq: number,
  turn: number,
  round: number,
  model: string,
  at = AT_MS,
): Json {
  return {
    seq,
    at,
    event: { kind: 'request_header', turn, round, model, reason: 'append' },
  };
}

function usageEvent(
  seq: number,
  turn: number,
  round: number,
  usage: { prompt: number; completion: number; cached: number },
  at: number | undefined = AT_MS,
): Json {
  return {
    seq,
    at,
    event: { kind: 'usage', turn, round, usage },
  };
}

function assistantMessage(seq: number, content: string, at = AT_MS): Json {
  return {
    seq,
    at,
    event: { kind: 'assistant_message', content },
  };
}

function formatRecords(records: Json[]): string {
  return `${records.map((r) => JSON.stringify(r)).join('\n')}\n`;
}

async function seedEventsFile(
  home: string,
  bucket: string,
  id: string,
  records: Json[],
): Promise<string> {
  const dir = join(home, '.atomcode', 'sessions', bucket);
  await mkdir(dir, { recursive: true });
  const filePath = join(dir, `${id}.events`);
  await writeFile(filePath, formatRecords(records), 'utf8');
  return filePath;
}

async function atomCodeTotalTokens(dataDir: string): Promise<number> {
  const buckets = await loadRecentBuckets(dataDir, SINCE);
  return buckets
    .filter((b) => b.source === 'atomcode')
    .reduce((sum, b) => sum + b.total_tokens, 0);
}

async function withSyncEnv(
  fn: (ctx: { home: string; dataDir: string; config: Awaited<ReturnType<typeof loadConfig>>['config'] }) => Promise<void>,
): Promise<void> {
  const home = await mkdtemp(join(tmpdir(), 'tud-atomcode-sync-'));
  const restore = isolateAgentHome(home);
  const previousConfigHome = process.env.JUSAGE_CONFIG_HOME;
  process.env.JUSAGE_CONFIG_HOME = join(home, 'config');
  try {
    const dataDir = join(home, 'data');
    const { config } = await loadConfig(dataDir);
    config.statsSince = SINCE;
    config.localCollectSince = SINCE;
    await fn({ home, dataDir, config });
  } finally {
    if (previousConfigHome === undefined) delete process.env.JUSAGE_CONFIG_HOME;
    else process.env.JUSAGE_CONFIG_HOME = previousConfigHome;
    restore();
    await rm(home, { recursive: true, force: true });
  }
}

test('parseAtomCodeIncremental collects usage with model, project and cached split', async () => {
  const home = await mkdtemp(join(tmpdir(), 'tud-atomcode-'));
  const restore = isolateAgentHome(home);
  try {
    await seedEventsFile(home, '0123456789abcdef', 'sess-1', [
      headerLine(),
      requestHeader(1, 1, 1, 'claude-sonnet-4-5'),
      usageEvent(2, 1, 1, { prompt: 1000, completion: 200, cached: 400 }),
    ]);

    const cursors: CursorsFile = {};
    const { result } = await parseAtomCodeIncremental(cursors, SINCE);

    assert.equal(result.eventsParsed, 1);
    assert.equal(result.buckets.length, 1);
    const bucket = result.buckets[0]!;
    assert.equal(bucket.source, 'atomcode');
    assert.equal(bucket.collector, 'atomcode');
    assert.equal(bucket.model, 'claude-sonnet-4-5');
    assert.equal(bucket.project, 'my-app');
    // AtomCode's prompt includes the cached prefix; carve it out.
    assert.equal(bucket.input_tokens, 600);
    assert.equal(bucket.cached_input_tokens, 400);
    assert.equal(bucket.output_tokens, 200);
    assert.equal(bucket.total_tokens, 1200);
    assert.equal(bucket.conversation_count, 1);
    assert.equal(bucket.hour_start, '2026-06-09T20:30:00.000Z');
  } finally {
    restore();
    await rm(home, { recursive: true, force: true });
  }
});

test('parseAtomCodeIncremental is incremental across runs and counts appended usage', async () => {
  const home = await mkdtemp(join(tmpdir(), 'tud-atomcode-'));
  const restore = isolateAgentHome(home);
  try {
    const filePath = await seedEventsFile(home, 'bucket-a', 'sess-1', [
      headerLine(),
      requestHeader(1, 1, 1, 'gpt-5-codex'),
      usageEvent(2, 1, 1, { prompt: 100, completion: 20, cached: 0 }),
    ]);

    const cursors: CursorsFile = {};
    const first = await parseAtomCodeIncremental(cursors, SINCE);
    assert.equal(first.result.eventsParsed, 1);

    const second = await parseAtomCodeIncremental(cursors, SINCE);
    assert.equal(second.result.eventsParsed, 0);
    assert.equal(second.result.buckets.length, 0);

    const appended = [
      requestHeader(3, 2, 1, 'gpt-5-codex', AT_MS + 600_000),
      usageEvent(4, 2, 1, { prompt: 50, completion: 10, cached: 5 }, AT_MS + 600_000),
    ];
    await appendFile(filePath, formatRecords(appended), 'utf8');

    const third = await parseAtomCodeIncremental(cursors, SINCE);
    assert.equal(third.result.eventsParsed, 1);
    assert.equal(third.result.buckets[0]!.input_tokens, 45);
    assert.equal(third.result.buckets[0]!.cached_input_tokens, 5);
    assert.equal(third.result.buckets[0]!.total_tokens, 60);
  } finally {
    restore();
    await rm(home, { recursive: true, force: true });
  }
});

test('parseAtomCodeIncremental remembers the model when usage lands in a later round', async () => {
  const home = await mkdtemp(join(tmpdir(), 'tud-atomcode-'));
  const restore = isolateAgentHome(home);
  try {
    const filePath = await seedEventsFile(home, 'bucket-a', 'sess-1', [
      headerLine(),
      requestHeader(1, 1, 1, 'deepseek-v3.2'),
    ]);

    const cursors: CursorsFile = {};
    const first = await parseAtomCodeIncremental(cursors, SINCE);
    assert.equal(first.result.eventsParsed, 0);

    await appendFile(
      filePath,
      `${JSON.stringify(usageEvent(2, 1, 1, { prompt: 30, completion: 5, cached: 0 }))}\n`,
      'utf8',
    );
    const second = await parseAtomCodeIncremental(cursors, SINCE);
    assert.equal(second.result.eventsParsed, 1);
    assert.equal(second.result.buckets[0]!.model, 'deepseek-v3.2');
  } finally {
    restore();
    await rm(home, { recursive: true, force: true });
  }
});

test('parseAtomCodeIncremental skips inherited leading records of a forked session', async () => {
  const home = await mkdtemp(join(tmpdir(), 'tud-atomcode-'));
  const restore = isolateAgentHome(home);
  try {
    await seedEventsFile(home, 'bucket-a', 'parent', [
      headerLine({ id: 'parent' }),
      requestHeader(1, 1, 1, 'claude-sonnet-4-5'),
      usageEvent(2, 1, 1, { prompt: 1000, completion: 100, cached: 0 }),
    ]);
    await seedEventsFile(home, 'bucket-a', 'fork', [
      headerLine({ id: 'fork', parent: 'parent', inherited: 2 }),
      // Two leading records inherited from the parent log (header + usage).
      requestHeader(1, 1, 1, 'claude-sonnet-4-5'),
      usageEvent(2, 1, 1, { prompt: 1000, completion: 100, cached: 0 }),
      requestHeader(3, 2, 1, 'claude-sonnet-4-5'),
      usageEvent(4, 2, 1, { prompt: 200, completion: 50, cached: 20 }),
    ]);

    const cursors: CursorsFile = {};
    const { result } = await parseAtomCodeIncremental(cursors, SINCE);
    assert.equal(result.eventsParsed, 2);
    const total = result.buckets.reduce((sum, b) => sum + b.total_tokens, 0);
    assert.equal(total, 1100 + 250);
  } finally {
    restore();
    await rm(home, { recursive: true, force: true });
  }
});

test('parseAtomCodeIncremental uses each round model and falls back to the last known model', async () => {
  const home = await mkdtemp(join(tmpdir(), 'tud-atomcode-'));
  const restore = isolateAgentHome(home);
  try {
    await seedEventsFile(home, 'bucket-a', 'sess-1', [
      headerLine(),
      requestHeader(1, 1, 1, 'glm-4.6'),
      usageEvent(2, 1, 1, { prompt: 100, completion: 10, cached: 0 }),
      requestHeader(3, 2, 1, 'kimi-k2'),
      usageEvent(4, 2, 1, { prompt: 200, completion: 20, cached: 0 }),
      usageEvent(5, 3, 1, { prompt: 300, completion: 30, cached: 0 }),
    ]);

    const cursors: CursorsFile = {};
    const { result } = await parseAtomCodeIncremental(cursors, SINCE);
    assert.equal(result.eventsParsed, 3);
    const models = result.buckets.map((b) => b.model).sort();
    assert.deepEqual(models, ['glm-4.6', 'kimi-k2']);
    // Round 3 has no request_header, so it reuses kimi-k2 and accumulates with round 2.
    const kimi = result.buckets.find((b) => b.model === 'kimi-k2')!;
    assert.equal(kimi.total_tokens, 220 + 330);
  } finally {
    restore();
    await rm(home, { recursive: true, force: true });
  }
});

test('parseAtomCodeIncremental falls back to the last known model without a round match', async () => {
  const home = await mkdtemp(join(tmpdir(), 'tud-atomcode-'));
  const restore = isolateAgentHome(home);
  try {
    await seedEventsFile(home, 'bucket-a', 'sess-1', [
      headerLine(),
      requestHeader(1, 1, 1, 'qwen3-coder'),
      usageEvent(2, 9, 9, { prompt: 10, completion: 2, cached: 0 }),
    ]);

    const cursors: CursorsFile = {};
    const { result } = await parseAtomCodeIncremental(cursors, SINCE);
    assert.equal(result.buckets[0]!.model, 'qwen3-coder');
  } finally {
    restore();
    await rm(home, { recursive: true, force: true });
  }
});

test('parseAtomCodeIncremental reports unknown when no request header was logged', async () => {
  const home = await mkdtemp(join(tmpdir(), 'tud-atomcode-'));
  const restore = isolateAgentHome(home);
  try {
    await seedEventsFile(home, 'bucket-a', 'sess-1', [
      headerLine(),
      usageEvent(1, 1, 1, { prompt: 10, completion: 5, cached: 0 }),
    ]);

    const cursors: CursorsFile = {};
    const { result } = await parseAtomCodeIncremental(cursors, SINCE);
    assert.equal(result.eventsParsed, 1);
    assert.equal(result.buckets[0]!.model, 'unknown');
  } finally {
    restore();
    await rm(home, { recursive: true, force: true });
  }
});

test('parseAtomCodeIncremental skips zero-usage events and events older than statsSince', async () => {
  const home = await mkdtemp(join(tmpdir(), 'tud-atomcode-'));
  const restore = isolateAgentHome(home);
  try {
    await seedEventsFile(home, 'bucket-a', 'sess-1', [
      headerLine(),
      requestHeader(1, 1, 1, 'claude-sonnet-4-5'),
      usageEvent(2, 1, 1, { prompt: 0, completion: 0, cached: 0 }),
      usageEvent(3, 1, 2, { prompt: 10, completion: 5, cached: 0 }),
    ]);

    const cursors: CursorsFile = {};
    const { result } = await parseAtomCodeIncremental(
      cursors,
      '2026-06-10T00:00:00.000Z',
    );
    assert.equal(result.eventsParsed, 0);
    assert.equal(result.buckets.length, 0);
  } finally {
    restore();
    await rm(home, { recursive: true, force: true });
  }
});

test('parseAtomCodeIncremental falls back to header created_at when at is 0', async () => {
  const home = await mkdtemp(join(tmpdir(), 'tud-atomcode-'));
  const restore = isolateAgentHome(home);
  try {
    await seedEventsFile(home, 'bucket-a', 'sess-1', [
      headerLine(),
      requestHeader(1, 1, 1, 'claude-sonnet-4-5', 0),
      usageEvent(2, 1, 1, { prompt: 10, completion: 5, cached: 0 }, 0),
    ]);

    const cursors: CursorsFile = {};
    const { result } = await parseAtomCodeIncremental(
      cursors,
      '2026-01-01T00:00:00.000Z',
    );
    assert.equal(result.eventsParsed, 1);
    assert.equal(result.buckets[0]!.hour_start, '2026-06-09T20:00:00.000Z');
  } finally {
    restore();
    await rm(home, { recursive: true, force: true });
  }
});

test('parseAtomCodeIncremental attributes unknown project when the header has no cwd', async () => {
  const home = await mkdtemp(join(tmpdir(), 'tud-atomcode-'));
  const restore = isolateAgentHome(home);
  try {
    await seedEventsFile(home, 'bucket-a', 'sess-1', [
      headerLine({ cwd: undefined }),
      requestHeader(1, 1, 1, 'claude-sonnet-4-5'),
      usageEvent(2, 1, 1, { prompt: 10, completion: 5, cached: 0 }),
    ]);

    const cursors: CursorsFile = {};
    const { result } = await parseAtomCodeIncremental(cursors, SINCE);
    assert.equal(result.buckets[0]!.project, 'unknown');
  } finally {
    restore();
    await rm(home, { recursive: true, force: true });
  }
});

test('syncAll atomcode does not double-count on same-inode truncation that preserves usage, and still counts appended usage', async () => {
  await withSyncEnv(async ({ home, dataDir, config }) => {
    const baseRecords = [
      headerLine(),
      requestHeader(1, 1, 1, 'claude-sonnet-4-5'),
      usageEvent(2, 1, 1, { prompt: 100, completion: 20, cached: 0 }),
    ];
    const filePath = await seedEventsFile(home, 'bucket-a', 'sess-1', [
      ...baseRecords,
      assistantMessage(3, 'x'.repeat(200), AT_MS + 1000),
    ]);

    const initialStat = await stat(filePath);
    await syncAll(dataDir, config, 'atomcode');
    assert.equal(await atomCodeTotalTokens(dataDir), 120);

    // Unchanged file remains idempotent.
    await syncAll(dataDir, config, 'atomcode');
    assert.equal(await atomCodeTotalTokens(dataDir), 120);

    // Same-inode truncate removes the trailing non-usage record while keeping usage seq=2.
    const truncatedBytes = Buffer.byteLength(formatRecords(baseRecords), 'utf8');
    await truncate(filePath, truncatedBytes);
    const afterTruncate = await stat(filePath);
    assert.equal(afterTruncate.ino, initialStat.ino);
    assert.ok(afterTruncate.size < initialStat.size);

    await syncAll(dataDir, config, 'atomcode');
    assert.equal(await atomCodeTotalTokens(dataDir), 120);

    // Appending a higher-seq usage after truncation adds only the new delta.
    await appendFile(
      filePath,
      formatRecords([
        requestHeader(3, 2, 1, 'claude-sonnet-4-5', AT_MS + 2000),
        usageEvent(4, 2, 1, { prompt: 50, completion: 10, cached: 0 }, AT_MS + 2000),
      ]),
      'utf8',
    );
    await syncAll(dataDir, config, 'atomcode');
    assert.equal(await atomCodeTotalTokens(dataDir), 180);
  });
});

test('syncAll atomcode does not double-count on rename to a new inode (including identical bytes), and still counts appended usage', async () => {
  await withSyncEnv(async ({ home, dataDir, config }) => {
    const baseRecords = [
      headerLine(),
      requestHeader(1, 1, 1, 'claude-sonnet-4-5'),
      usageEvent(2, 1, 1, { prompt: 100, completion: 20, cached: 0 }),
    ];
    const baseContent = formatRecords(baseRecords);
    const filePath = await seedEventsFile(home, 'bucket-a', 'sess-1', baseRecords);
    const firstStat = await stat(filePath);

    await syncAll(dataDir, config, 'atomcode');
    assert.equal(await atomCodeTotalTokens(dataDir), 120);

    // Atomic tmp + rename with identical bytes produces a new inode.
    const tmpPath = `${filePath}.tmp`;
    await writeFile(tmpPath, baseContent, 'utf8');
    await rename(tmpPath, filePath);
    const secondStat = await stat(filePath);
    assert.notEqual(secondStat.ino, firstStat.ino);
    assert.equal(secondStat.size, firstStat.size);

    await syncAll(dataDir, config, 'atomcode');
    assert.equal(await atomCodeTotalTokens(dataDir), 120);

    // Appending a new usage after the inode swap adds only the new usage.
    await appendFile(
      filePath,
      formatRecords([
        requestHeader(3, 2, 1, 'claude-sonnet-4-5', AT_MS + 2000),
        usageEvent(4, 2, 1, { prompt: 30, completion: 10, cached: 0 }, AT_MS + 2000),
      ]),
      'utf8',
    );
    await syncAll(dataDir, config, 'atomcode');
    assert.equal(await atomCodeTotalTokens(dataDir), 160);
  });
});

test('syncAll atomcode counts retries in the same turn:round with distinct seq and scopes dedup by session id', async () => {
  await withSyncEnv(async ({ home, dataDir, config }) => {
    const filePath = await seedEventsFile(home, 'bucket-a', 'sess-1', [
      headerLine({ id: 'sess-1' }),
      requestHeader(1, 1, 1, 'claude-sonnet-4-5'),
      usageEvent(2, 1, 1, { prompt: 100, completion: 20, cached: 0 }),
      // Retry on the same (turn=1, round=1) gets a higher monotonic seq.
      usageEvent(3, 1, 1, { prompt: 50, completion: 10, cached: 0 }),
    ]);

    await syncAll(dataDir, config, 'atomcode');
    assert.equal(await atomCodeTotalTokens(dataDir), 180);

    // Replacing the same path with a new session id must not be blocked by sess-1's dedup state.
    const tmpPath = `${filePath}.tmp`;
    await writeFile(
      tmpPath,
      formatRecords([
        headerLine({ id: 'sess-2' }),
        requestHeader(1, 1, 1, 'claude-sonnet-4-5', AT_MS + 5000),
        usageEvent(2, 1, 1, { prompt: 80, completion: 20, cached: 0 }, AT_MS + 5000),
      ]),
      'utf8',
    );
    await rename(tmpPath, filePath);

    await syncAll(dataDir, config, 'atomcode');
    assert.equal(await atomCodeTotalTokens(dataDir), 280);
  });
});

test('syncAll atomcode preserves fork inherited dedup across truncation, inode replacement and appends', async () => {
  await withSyncEnv(async ({ home, dataDir, config }) => {
    await seedEventsFile(home, 'bucket-a', 'parent', [
      headerLine({ id: 'parent' }),
      requestHeader(1, 1, 1, 'claude-sonnet-4-5'),
      usageEvent(2, 1, 1, { prompt: 1000, completion: 100, cached: 0 }),
    ]);
    const forkBase = [
      headerLine({ id: 'fork', parent: 'parent', inherited: 2 }),
      requestHeader(1, 1, 1, 'claude-sonnet-4-5'),
      usageEvent(2, 1, 1, { prompt: 1000, completion: 100, cached: 0 }),
      requestHeader(3, 2, 1, 'claude-sonnet-4-5'),
      usageEvent(4, 2, 1, { prompt: 200, completion: 50, cached: 20 }),
    ];
    const forkPath = await seedEventsFile(home, 'bucket-a', 'fork', [
      ...forkBase,
      assistantMessage(5, 'y'.repeat(200), AT_MS + 1000),
    ]);

    await syncAll(dataDir, config, 'atomcode');
    assert.equal(await atomCodeTotalTokens(dataDir), 1350);

    // Same-inode truncate on fork log: neither inherited prefix nor fork's seq=4 re-counts.
    await truncate(forkPath, Buffer.byteLength(formatRecords(forkBase), 'utf8'));
    await syncAll(dataDir, config, 'atomcode');
    assert.equal(await atomCodeTotalTokens(dataDir), 1350);

    // New inode replacement on fork log: still 1350.
    const tmpPath = `${forkPath}.tmp`;
    await writeFile(tmpPath, formatRecords(forkBase), 'utf8');
    await rename(tmpPath, forkPath);
    await syncAll(dataDir, config, 'atomcode');
    assert.equal(await atomCodeTotalTokens(dataDir), 1350);

    // New fork usage appended after truncation + rename adds only the new delta.
    await appendFile(
      forkPath,
      formatRecords([
        requestHeader(5, 3, 1, 'claude-sonnet-4-5', AT_MS + 2000),
        usageEvent(6, 3, 1, { prompt: 40, completion: 10, cached: 0 }, AT_MS + 2000),
      ]),
      'utf8',
    );
    await syncAll(dataDir, config, 'atomcode');
    assert.equal(await atomCodeTotalTokens(dataDir), 1400);
  });
});

test('findAtomCodeSessionFiles walks nested buckets and respects ATOMCODE_HOME', async () => {
  const home = await mkdtemp(join(tmpdir(), 'tud-atomcode-'));
  const restore = isolateAgentHome(home);
  try {
    assert.equal(findAtomCodeSessionFiles().length, 0);
    assert.equal(atomCodeSessionsDir(), join(home, '.atomcode', 'sessions'));

    await seedEventsFile(home, 'bucket-a', 'sess-1', [headerLine()]);
    await seedEventsFile(home, join('bucket-a', 'nested'), 'sess-2', [
      headerLine({ id: 'sess-2' }),
    ]);
    await writeFile(join(home, '.atomcode', 'sessions', 'bucket-a', 'sess-1.jsonl'), '{}\n', 'utf8');

    assert.equal(findAtomCodeSessionFiles().length, 2);

    const custom = await mkdtemp(join(tmpdir(), 'tud-atomcode-custom-'));
    process.env.ATOMCODE_HOME = custom;
    try {
      await mkdir(join(custom, 'sessions', 'b'), { recursive: true });
      await writeFile(join(custom, 'sessions', 'b', 'x.events'), `${JSON.stringify(headerLine())}\n`, 'utf8');
      assert.equal(findAtomCodeSessionFiles().length, 1);
      assert.equal(findAtomCodeSessionFiles()[0], join(custom, 'sessions', 'b', 'x.events'));
    } finally {
      delete process.env.ATOMCODE_HOME;
      await rm(custom, { recursive: true, force: true });
    }
  } finally {
    restore();
    await rm(home, { recursive: true, force: true });
  }
});

test('isSyncSourcePresent detects AtomCode sessions dir and normalizeSyncSource accepts aliases', async () => {
  const home = await mkdtemp(join(tmpdir(), 'tud-atomcode-'));
  const restore = isolateAgentHome(home);
  try {
    assert.equal(isSyncSourcePresent('atomcode'), false);
    await seedEventsFile(home, 'bucket-a', 'sess-1', [headerLine()]);
    assert.equal(isSyncSourcePresent('atomcode'), true);
    assert.equal(normalizeSyncSource('atomcode'), 'atomcode');
    assert.equal(normalizeSyncSource('atom-code'), 'atomcode');
  } finally {
    restore();
    await rm(home, { recursive: true, force: true });
  }
});

test('tool catalog exposes AtomCode for ranking filters', () => {
  assert.equal(findEnabledTool('atomcode')?.displayName, 'AtomCode');
});

test('bucketToIngestEvent maps atomcode source and collector', () => {
  const event = bucketToIngestEvent(
    {
      hour_start: '2026-06-09T20:30:00.000Z',
      source: 'atomcode',
      model: 'claude-sonnet-4-5',
      collector: 'atomcode',
      input_tokens: 600,
      output_tokens: 200,
      cached_input_tokens: 400,
      cache_creation_input_tokens: 0,
      reasoning_output_tokens: 0,
      total_tokens: 1200,
      conversation_count: 1,
    },
    '550e8400-e29b-41d4-a716-446655440000',
  );
  assert.equal(event?.integration, 'atomcode');
  assert.equal(event?.collector, 'atomcode');
});

test('syncAll atomcode persists queue buckets and is idempotent', async () => {
  await withSyncEnv(async ({ home, dataDir, config }) => {
    await seedEventsFile(home, 'bucket-a', 'sess-1', [
      headerLine(),
      requestHeader(1, 1, 1, 'claude-sonnet-4-5'),
      usageEvent(2, 1, 1, { prompt: 1000, completion: 200, cached: 400 }),
    ]);

    await syncAll(dataDir, config, 'atomcode');
    let buckets = await loadRecentBuckets(dataDir, SINCE);
    assert.equal(buckets.length, 1);
    assert.equal(buckets[0]!.source, 'atomcode');
    assert.equal(buckets[0]!.collector, 'atomcode');
    assert.equal(buckets[0]!.model, 'claude-sonnet-4-5');
    assert.equal(buckets[0]!.project, 'my-app');
    assert.equal(buckets[0]!.total_tokens, 1200);

    await syncAll(dataDir, config, 'atomcode');
    buckets = await loadRecentBuckets(dataDir, SINCE);
    assert.equal(buckets.length, 1);
    assert.equal(buckets[0]!.total_tokens, 1200);

    await clearCursors(dataDir);
    await syncAll(dataDir, config, 'atomcode');
    buckets = await loadRecentBuckets(dataDir, SINCE);
    assert.equal(buckets.length, 1);
    assert.equal(buckets[0]!.total_tokens, 1200);
  });
});
