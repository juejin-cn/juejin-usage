import assert from 'node:assert/strict';
import { statSync } from 'node:fs';
import { appendFile, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import test from 'node:test';

import {
  appendBuckets,
  dedupeBuckets,
  loadCursors,
  loadRecentBuckets,
  resetCursorsCache,
} from '../src/queue/index.js';
import { bucketKey } from '../src/queue/keys.js';
import { syncCodebuddy } from '../src/sync/index.js';
import type { CursorsFile, QueueBucket, TudConfig } from '../src/types.js';

const SINCE = '2020-01-01T00:00:00.000Z';
const HOUR = '2026-12-09T07:30:00.000Z';
const TS = Date.parse(HOUR);

function baseConfig(dataDir: string): TudConfig {
  return {
    deviceId: 'test-device',
    statsSince: SINCE,
    localCollectSince: SINCE,
    dataDir,
    hostname: 'test-host',
    juejin: { enabled: false, apiUrl: '', authMode: 'device', token: null },
  } as TudConfig;
}

function legacyBucket(project: string, totalTokens: number): QueueBucket {
  return {
    source: 'codebuddy',
    collector: 'codebuddy',
    model: 'cb-model',
    project,
    hour_start: HOUR,
    input_tokens: totalTokens,
    output_tokens: 0,
    cached_input_tokens: 0,
    cache_creation_input_tokens: 0,
    reasoning_output_tokens: 0,
    total_tokens: totalTokens,
    conversation_count: 1,
  };
}

function codebuddyTotals(rows: QueueBucket[]): number {
  return dedupeBuckets(rows.filter((row) => row.source === 'codebuddy')).reduce(
    (sum, row) => sum + row.total_tokens,
    0,
  );
}

async function makeDataDir(): Promise<string> {
  const dataDir = await mkdtemp(join(tmpdir(), 'tud-cb-mig-data-'));
  await mkdir(join(dataDir, 'queue'), { recursive: true });
  resetCursorsCache();
  return dataDir;
}

/** Point CodeBuddy at a scratch home; extension roots stay empty. */
async function withCodebuddyHome<T>(fn: (home: string) => Promise<T>): Promise<T> {
  const home = await mkdtemp(join(tmpdir(), 'tud-cb-mig-home-'));
  const emptyExt = await mkdtemp(join(tmpdir(), 'tud-cb-mig-ext-'));
  const prevHome = process.env.CODEBUDDY_HOME;
  const prevExt = process.env.CODEBUDDY_EXTENSION_ROOTS;
  process.env.CODEBUDDY_HOME = home;
  process.env.CODEBUDDY_EXTENSION_ROOTS = emptyExt;
  try {
    return await fn(home);
  } finally {
    if (prevHome === undefined) delete process.env.CODEBUDDY_HOME;
    else process.env.CODEBUDDY_HOME = prevHome;
    if (prevExt === undefined) delete process.env.CODEBUDDY_EXTENSION_ROOTS;
    else process.env.CODEBUDDY_EXTENSION_ROOTS = prevExt;
  }
}

/**
 * One per-step CodeBuddy turn: two tool-call steps plus the final message,
 * all under the same conversation request. Old parser read only the message.
 */
async function seedStepSession(home: string): Promise<string> {
  // CODEBUDDY_HOME is the `~/.codebuddy` dir itself.
  const projects = join(home, 'projects', 'p1');
  await mkdir(projects, { recursive: true });
  const filePath = join(projects, 'sess-mig.jsonl');
  const line = (seq: number, type: string, role: string | undefined, prompt: number): string =>
    JSON.stringify({
      id: `rec-${seq}`,
      type,
      role,
      timestamp: TS + seq * 1_000,
      sessionId: 'sess-mig',
      cwd: '/Users/me/cb-demo',
      providerData: {
        conversationRequestId: 'req-mig',
        messageId: `msg-${seq}`,
        stepSeq: seq,
        model: 'cb-model',
        rawUsage: { prompt_tokens: prompt, completion_tokens: 10 },
      },
    });
  await writeFile(
    filePath,
    [
      line(1, 'function_call', undefined, 100),
      line(2, 'reasoning', undefined, 200),
      line(3, 'message', 'assistant', 300),
    ].join('\n') + '\n',
  );
  return filePath;
}

async function writeConsumedCursors(dataDir: string, filePath: string): Promise<void> {
  const st = statSync(filePath);
  await writeFile(
    join(dataDir, 'cursors.json'),
    `${JSON.stringify({
      codebuddy: {
        seenIds: ['sess-mig:req-mig:3'],
        // Offset already past every step record: the old parser consumed the
        // file without ever counting steps 1 and 2.
        fileOffsets: {
          [filePath]: { size: st.size, mtimeMs: st.mtimeMs, ino: st.ino },
        },
        // Cap heal is a separate one-shot. These cases cover the step-usage
        // migration after that heal has already run.
        cursorCapHealed: true,
      },
    } as CursorsFile)}\n`,
  );
  resetCursorsCache();
}

test('syncCodebuddy backfills per-step usage once and retracts the old rows', async () => {
  const dataDir = await makeDataDir();
  await withCodebuddyHome(async (home) => {
    const filePath = await seedStepSession(home);
    await appendBuckets(dataDir, [legacyBucket('unknown', 300)]);
    await writeConsumedCursors(dataDir, filePath);

    const first = await syncCodebuddy(dataDir, baseConfig(dataDir));
    assert.ok(first.eventsParsed >= 3);
    assert.ok(first.bucketsWritten >= 1);

    const rows = dedupeBuckets(await loadRecentBuckets(dataDir, SINCE));
    const stale = rows.find((row) => bucketKey(row) === bucketKey(legacyBucket('unknown', 300)));
    const fresh = rows.find(
      (row) => row.source === 'codebuddy' && row.project === 'cb-demo' && row.total_tokens > 0,
    );
    assert.equal(stale?.total_tokens, 0);
    assert.equal(fresh?.total_tokens, 630);
    assert.equal(fresh?.conversation_count, 1);
    // Old total (300) is replaced by the full step sum, never added on top.
    assert.equal(codebuddyTotals(rows), 630);

    const cursors = await loadCursors(dataDir);
    assert.equal(
      (cursors as { codebuddy?: { stepUsage?: boolean } }).codebuddy?.stepUsage,
      true,
    );

    const second = await syncCodebuddy(dataDir, baseConfig(dataDir));
    assert.equal(second.eventsParsed, 0);
    assert.equal(second.bucketsWritten, 0);
    assert.equal(codebuddyTotals(await loadRecentBuckets(dataDir, SINCE)), 630);
  });
});

test('syncCodebuddy marks stepUsage without rescanning an empty queue', async () => {
  const dataDir = await makeDataDir();
  await withCodebuddyHome(async (home) => {
    await seedStepSession(home);
    const first = await syncCodebuddy(dataDir, baseConfig(dataDir));
    assert.equal(first.eventsParsed, 3);
    assert.equal(codebuddyTotals(await loadRecentBuckets(dataDir, SINCE)), 630);

    const cursors = await loadCursors(dataDir);
    assert.equal(
      (cursors as { codebuddy?: { stepUsage?: boolean } }).codebuddy?.stepUsage,
      true,
    );

    const second = await syncCodebuddy(dataDir, baseConfig(dataDir));
    assert.equal(second.eventsParsed, 0);
    assert.equal(second.bucketsWritten, 0);
    assert.equal(codebuddyTotals(await loadRecentBuckets(dataDir, SINCE)), 630);
  });
});

test('syncCodebuddy leaves attributed extension rows alone', async () => {
  const dataDir = await makeDataDir();
  await withCodebuddyHome(async (home) => {
    const filePath = await seedStepSession(home);
    // Extension-channel rows already carried real project names and were
    // correct, so they must not force a replay.
    await appendBuckets(dataDir, [legacyBucket('cb-demo', 300)]);
    await writeConsumedCursors(dataDir, filePath);

    const result = await syncCodebuddy(dataDir, baseConfig(dataDir));
    assert.equal(result.eventsParsed, 0);
    assert.equal(result.bucketsWritten, 0);

    const rows = dedupeBuckets(await loadRecentBuckets(dataDir, SINCE));
    assert.equal(rows.find((row) => bucketKey(row) === bucketKey(legacyBucket('cb-demo', 300)))?.total_tokens, 300);

    const cursors = await loadCursors(dataDir);
    assert.equal(
      (cursors as { codebuddy?: { stepUsage?: boolean } }).codebuddy?.stepUsage,
      true,
    );
  });
});

test('syncCodebuddy ignores codebuddy rows outside the collect window', async () => {
  const dataDir = await makeDataDir();
  await withCodebuddyHome(async (home) => {
    const filePath = await seedStepSession(home);
    const old = legacyBucket('unknown', 300);
    old.hour_start = '2026-01-01T00:00:00.000Z';
    await appendBuckets(dataDir, [old]);
    await writeConsumedCursors(dataDir, filePath);

    const config = baseConfig(dataDir);
    config.localCollectSince = '2026-12-01T00:00:00.000Z';

    const result = await syncCodebuddy(dataDir, config);
    // Outside the window means nothing to correct; no rescan, no replay.
    assert.equal(result.eventsParsed, 0);
    assert.equal(result.bucketsWritten, 0);

    const rows = dedupeBuckets(await loadRecentBuckets(dataDir, SINCE));
    assert.equal(rows.find((row) => bucketKey(row) === bucketKey(old))?.total_tokens, 300);

    const cursors = await loadCursors(dataDir);
    assert.equal(
      (cursors as { codebuddy?: { stepUsage?: boolean } }).codebuddy?.stepUsage,
      true,
    );
  });
});

test('step migration keeps missing projects and unrelated history from the same month', async () => {
  const dir = await makeDataDir();
  await withCodebuddyHome(async home => {
    await seedStepSession(home);
    // Cap heal rebuilds the collect window first. This case covers the later
    // step-usage migration, after that one-shot has already run.
    await writeFile(
      join(dir, 'cursors.json'),
      `${JSON.stringify({ codebuddy: { seenIds: [], fileOffsets: {}, cursorCapHealed: true } })}\n`,
    );
    resetCursorsCache();
    const archived = { ...legacyBucket('archived', 600), hour_start: '2026-12-09T06:00:00.000Z' };
    const missing = { ...legacyBucket('unknown', 400), hour_start: '2026-12-09T05:00:00.000Z' };
    await appendBuckets(dir, [legacyBucket('unknown', 300), archived, missing]);
    await syncCodebuddy(dir, baseConfig(dir));
    const rows = await loadRecentBuckets(dir, SINCE);
    assert.equal(codebuddyTotals(rows), 630 + 600 + 400);
    assert.deepEqual(rows.find(row => row.hour_start === archived.hour_start), archived);
    assert.equal((await syncCodebuddy(dir, baseConfig(dir))).bucketsWritten, 0);
  });
});

test('a turn split across incremental reads keeps one conversation and its project', async () => {
  const dir = await makeDataDir();
  await withCodebuddyHome(async home => {
    const file = await seedStepSession(home);
    const lines = (await readFile(file, 'utf8')).trim().split('\n');
    await writeFile(file, lines[0] + '\n');
    await syncCodebuddy(dir, baseConfig(dir));
    resetCursorsCache();
    for (const line of lines.slice(1)) {
      const step = JSON.parse(line);
      delete step.cwd;
      await appendFile(file, JSON.stringify(step) + '\n');
    }
    await syncCodebuddy(dir, baseConfig(dir));
    const rows = await loadRecentBuckets(dir, SINCE);
    assert.deepEqual(rows.map(r => [r.project, r.total_tokens, r.conversation_count]), [['cb-demo', 630, 1]]);
  });
});

test('CodeBuddy clips usage before rounding and restores the first partial interval', async () => {
  const dir = await makeDataDir();
  await withCodebuddyHome(async home => {
    await seedStepSession(home);
    const config = baseConfig(dir);
    config.localCollectSince = new Date(TS + 2000).toISOString();
    await syncCodebuddy(dir, config);
    assert.equal(codebuddyTotals(await loadRecentBuckets(dir, config.localCollectSince)), 520);
    assert.equal((await syncCodebuddy(dir, config)).bucketsWritten, 0);
  });
});
