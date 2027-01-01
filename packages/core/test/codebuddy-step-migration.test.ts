import assert from 'node:assert/strict';
import { statSync } from 'node:fs';
import { appendFile, mkdir, mkdtemp, readFile, rename, unlink, writeFile } from 'node:fs/promises';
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
async function seedStepSession(
  home: string,
  opts?: { sessionId?: string; requestId?: string; cwd?: string; fileName?: string },
): Promise<string> {
  // CODEBUDDY_HOME is the `~/.codebuddy` dir itself.
  const sessionId = opts?.sessionId ?? 'sess-mig';
  const requestId = opts?.requestId ?? 'req-mig';
  const cwd = opts?.cwd ?? '/Users/me/cb-demo';
  const fileName = opts?.fileName ?? `${sessionId}.jsonl`;
  const projects = join(home, 'projects', 'p1');
  await mkdir(projects, { recursive: true });
  const filePath = join(projects, fileName);
  const line = (seq: number, type: string, role: string | undefined, prompt: number): string =>
    JSON.stringify({
      id: `${sessionId}-rec-${seq}`,
      type,
      role,
      timestamp: TS + seq * 1_000,
      sessionId,
      cwd,
      providerData: {
        conversationRequestId: requestId,
        messageId: `${sessionId}-msg-${seq}`,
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

test('step migration deducts only replayed legacy usage when part of a half-hour is missing', async () => {
  const legacyTwoSessions: QueueBucket = {
    source: 'codebuddy',
    collector: 'codebuddy',
    model: 'cb-model',
    project: 'unknown',
    hour_start: HOUR,
    input_tokens: 600,
    output_tokens: 20,
    cached_input_tokens: 0,
    cache_creation_input_tokens: 0,
    reasoning_output_tokens: 0,
    total_tokens: 620,
    conversation_count: 2,
  };

  // Case 1: one of the two jsonl files is deleted before step migration.
  const partialDir = await makeDataDir();
  await withCodebuddyHome(async (home) => {
    const fileA = await seedStepSession(home, {
      sessionId: 'sess-a',
      requestId: 'req-a',
      cwd: '/Users/me/cb-a',
    });
    const fileB = await seedStepSession(home, {
      sessionId: 'sess-b',
      requestId: 'req-b',
      cwd: '/Users/me/cb-b',
    });
    await appendBuckets(partialDir, [legacyTwoSessions]);
    const stA = statSync(fileA);
    const stB = statSync(fileB);
    await writeFile(
      join(partialDir, 'cursors.json'),
      `${JSON.stringify({
        codebuddy: {
          seenIds: ['sess-a:req-a:3', 'sess-b:req-b:3'],
          fileOffsets: {
            [fileA]: { size: stA.size, mtimeMs: stA.mtimeMs, ino: stA.ino },
            [fileB]: { size: stB.size, mtimeMs: stB.mtimeMs, ino: stB.ino },
          },
          cursorCapHealed: true,
        },
      } as CursorsFile)}\n`,
    );
    resetCursorsCache();

    await unlink(fileB);

    const res = await syncCodebuddy(partialDir, baseConfig(partialDir));
    const keys = res.writtenBuckets.map(bucketKey);
    assert.equal(new Set(keys).size, keys.length);

    const rows = dedupeBuckets(await loadRecentBuckets(partialDir, SINCE));
    const unknownRow = rows.find(
      (row) => row.source === 'codebuddy' && row.project === 'unknown',
    );
    const projectARow = rows.find(
      (row) => row.source === 'codebuddy' && row.project === 'cb-a',
    );
    assert.equal(unknownRow?.input_tokens, 300);
    assert.equal(unknownRow?.output_tokens, 10);
    assert.equal(unknownRow?.total_tokens, 310);
    assert.equal(unknownRow?.conversation_count, 1);
    assert.equal(projectARow?.total_tokens, 630);
    assert.equal(projectARow?.conversation_count, 1);
    assert.equal(codebuddyTotals(rows), 940);

    const second = await syncCodebuddy(partialDir, baseConfig(partialDir));
    assert.equal(second.bucketsWritten, 0);
    assert.equal(codebuddyTotals(await loadRecentBuckets(partialDir, SINCE)), 940);
  });

  // Case 2: both files remain on disk; unknown row is fully cleared.
  const fullDir = await makeDataDir();
  await withCodebuddyHome(async (home) => {
    const fileA = await seedStepSession(home, {
      sessionId: 'sess-a',
      requestId: 'req-a',
      cwd: '/Users/me/cb-a',
    });
    const fileB = await seedStepSession(home, {
      sessionId: 'sess-b',
      requestId: 'req-b',
      cwd: '/Users/me/cb-b',
    });
    await appendBuckets(fullDir, [legacyTwoSessions]);
    const stA = statSync(fileA);
    const stB = statSync(fileB);
    await writeFile(
      join(fullDir, 'cursors.json'),
      `${JSON.stringify({
        codebuddy: {
          seenIds: ['sess-a:req-a:3', 'sess-b:req-b:3'],
          fileOffsets: {
            [fileA]: { size: stA.size, mtimeMs: stA.mtimeMs, ino: stA.ino },
            [fileB]: { size: stB.size, mtimeMs: stB.mtimeMs, ino: stB.ino },
          },
          cursorCapHealed: true,
        },
      } as CursorsFile)}\n`,
    );
    resetCursorsCache();

    await syncCodebuddy(fullDir, baseConfig(fullDir));
    const rows = dedupeBuckets(await loadRecentBuckets(fullDir, SINCE));
    const unknownRow = rows.find(
      (row) => row.source === 'codebuddy' && row.project === 'unknown',
    );
    assert.equal(unknownRow?.total_tokens, 0);
    assert.equal(unknownRow?.conversation_count, 0);
    assert.equal(codebuddyTotals(rows), 1260);
  });
});

test('cap heal with zero in-window buckets zeroes stale rows in the partial starting half-hour', async () => {
  const dir = await makeDataDir();
  await withCodebuddyHome(async (home) => {
    const projects = join(home, 'projects', 'p1');
    await mkdir(projects, { recursive: true });
    await writeFile(
      join(projects, 'before-floor.jsonl'),
      `${JSON.stringify({
        id: 'rec-before',
        type: 'message',
        role: 'assistant',
        timestamp: TS + 1_000,
        sessionId: 'sess-before',
        cwd: '/Users/me/cb-demo',
        providerData: {
          conversationRequestId: 'req-before',
          stepSeq: 1,
          model: 'cb-model',
          rawUsage: { prompt_tokens: 490, completion_tokens: 10 },
        },
      })}\n`,
    );

    await appendBuckets(dir, [legacyBucket('unknown', 500)]);

    const config = baseConfig(dir);
    config.localCollectSince = new Date(TS + 2_000).toISOString();

    const first = await syncCodebuddy(dir, config);
    assert.equal(first.filesProcessed, 1);
    assert.equal(first.bucketsWritten, 1);

    const rows = dedupeBuckets(await loadRecentBuckets(dir, config.localCollectSince));
    const healed = rows.find((row) => bucketKey(row) === bucketKey(legacyBucket('unknown', 500)));
    assert.equal(healed?.total_tokens, 0);
    assert.equal(healed?.conversation_count, 0);
    assert.equal(codebuddyTotals(rows), 0);

    const cursors = await loadCursors(dir);
    assert.equal(cursors.codebuddy?.cursorCapHealed, true);

    const second = await syncCodebuddy(dir, config);
    assert.equal(second.bucketsWritten, 0);
  });
});

test('full rescan retraction does not append duplicate zero rows after unknown model alignment', async () => {
  const dir = await makeDataDir();
  await withCodebuddyHome(async (home) => {
    await seedStepSession(home);
    const staleUnknownModel: QueueBucket = {
      source: 'codebuddy',
      collector: 'codebuddy',
      model: 'unknown',
      project: 'cb-demo',
      hour_start: HOUR,
      input_tokens: 100,
      output_tokens: 0,
      cached_input_tokens: 0,
      cache_creation_input_tokens: 0,
      reasoning_output_tokens: 0,
      total_tokens: 100,
      conversation_count: 1,
    };
    await appendBuckets(dir, [staleUnknownModel]);

    const res = await syncCodebuddy(dir, baseConfig(dir));
    const keys = res.writtenBuckets.map(bucketKey);
    assert.equal(new Set(keys).size, keys.length);

    const unknownModelKey = bucketKey(staleUnknownModel);
    const writtenUnknownModel = res.writtenBuckets.filter(
      (row) => bucketKey(row) === unknownModelKey,
    );
    assert.equal(writtenUnknownModel.length, 1);
    assert.equal(writtenUnknownModel[0]?.total_tokens, 0);
    assert.equal(writtenUnknownModel[0]?.conversation_count, 0);

    const rows = dedupeBuckets(await loadRecentBuckets(dir, SINCE));
    const modelRow = rows.find(
      (row) => row.source === 'codebuddy' && row.model === 'cb-model' && row.project === 'cb-demo',
    );
    const unknownModelRow = rows.find((row) => bucketKey(row) === unknownModelKey);
    assert.equal(modelRow?.total_tokens, 630);
    assert.equal(modelRow?.conversation_count, 1);
    assert.equal(unknownModelRow?.total_tokens, 0);
    assert.equal(unknownModelRow?.conversation_count, 0);
    assert.equal(codebuddyTotals(rows), 630);
  });
});

test('step migration recovers cleanly when a missing CLI file returns later', async () => {
  const dir = await makeDataDir();
  await withCodebuddyHome(async (home) => {
    const fileA = await seedStepSession(home, {
      sessionId: 'sess-a',
      requestId: 'req-a',
      cwd: '/Users/me/cb-a',
    });
    const fileB = await seedStepSession(home, {
      sessionId: 'sess-b',
      requestId: 'req-b',
      cwd: '/Users/me/cb-b',
    });
    const legacyTwoSessions: QueueBucket = {
      source: 'codebuddy',
      collector: 'codebuddy',
      model: 'cb-model',
      project: 'unknown',
      hour_start: HOUR,
      input_tokens: 600,
      output_tokens: 20,
      cached_input_tokens: 0,
      cache_creation_input_tokens: 0,
      reasoning_output_tokens: 0,
      total_tokens: 620,
      conversation_count: 2,
    };
    await appendBuckets(dir, [legacyTwoSessions]);
    const stA = statSync(fileA);
    const stB = statSync(fileB);
    await writeFile(
      join(dir, 'cursors.json'),
      `${JSON.stringify({
        codebuddy: {
          seenIds: ['sess-a:req-a:3', 'sess-b:req-b:3'],
          fileOffsets: {
            [fileA]: { size: stA.size, mtimeMs: stA.mtimeMs, ino: stA.ino },
            [fileB]: { size: stB.size, mtimeMs: stB.mtimeMs, ino: stB.ino },
          },
          cursorCapHealed: true,
        },
      } as CursorsFile)}\n`,
    );
    resetCursorsCache();

    // Temporarily move fileB out of CODEBUDDY_HOME before step migration.
    const backupB = join(home, 'sess-b.jsonl.bak');
    await rename(fileB, backupB);

    await syncCodebuddy(dir, baseConfig(dir));
    const afterPartial = dedupeBuckets(await loadRecentBuckets(dir, SINCE));
    assert.equal(codebuddyTotals(afterPartial), 940);
    assert.equal(
      afterPartial.find((row) => row.source === 'codebuddy' && row.project === 'unknown')?.total_tokens,
      310,
    );

    // Restoring fileB later must deduct its legacy unknown balance instead of double-counting.
    await rename(backupB, fileB);
    await syncCodebuddy(dir, baseConfig(dir));

    const afterRestore = dedupeBuckets(await loadRecentBuckets(dir, SINCE));
    const unknownRow = afterRestore.find(
      (row) => row.source === 'codebuddy' && row.project === 'unknown',
    );
    const rowA = afterRestore.find((row) => row.source === 'codebuddy' && row.project === 'cb-a');
    const rowB = afterRestore.find((row) => row.source === 'codebuddy' && row.project === 'cb-b');
    assert.equal(unknownRow?.total_tokens, 0);
    assert.equal(unknownRow?.conversation_count, 0);
    assert.equal(rowA?.total_tokens, 630);
    assert.equal(rowA?.conversation_count, 1);
    assert.equal(rowB?.total_tokens, 630);
    assert.equal(rowB?.conversation_count, 1);
    assert.equal(codebuddyTotals(afterRestore), 1260);

    const idle = await syncCodebuddy(dir, baseConfig(dir));
    assert.equal(idle.bucketsWritten, 0);
    assert.equal(codebuddyTotals(await loadRecentBuckets(dir, SINCE)), 1260);
  });
});

test('step migration preserves dedup cursors when all source files are temporarily missing', async () => {
  const dir = await makeDataDir();
  const home = await mkdtemp(join(tmpdir(), 'tud-cb-all-missing-home-'));
  const extRoot = await mkdtemp(join(tmpdir(), 'tud-cb-all-missing-ext-'));
  const emptyHome = await mkdtemp(join(tmpdir(), 'tud-cb-all-missing-empty-home-'));
  const emptyExt = await mkdtemp(join(tmpdir(), 'tud-cb-all-missing-empty-ext-'));
  const prevHome = process.env.CODEBUDDY_HOME;
  const prevExt = process.env.CODEBUDDY_EXTENSION_ROOTS;
  try {
    const fileA = await seedStepSession(home, {
      sessionId: 'sess-a',
      requestId: 'req-a',
      cwd: '/Users/me/cb-a',
    });
    const encodedCwd = Buffer.from('/Users/me/ext-proj', 'utf8').toString('base64url');
    const msgDir = join(
      extRoot,
      'default',
      'CodeBuddyIDE',
      encodedCwd,
      'history',
      'ws1',
      'sess-ext',
      'messages',
    );
    await mkdir(msgDir, { recursive: true });
    const extFile = join(msgDir, 'm1.json');
    await writeFile(
      extFile,
      JSON.stringify({
        id: 'm1',
        role: 'assistant',
        createdAt: new Date(TS + 5_000).toISOString(),
        extra: {
          modelId: 'cb-model',
          statsSnapshot: { inputTokens: 1000, outputTokens: 0 },
        },
      }),
    );

    const legacyUnknown: QueueBucket = {
      source: 'codebuddy',
      collector: 'codebuddy',
      model: 'cb-model',
      project: 'unknown',
      hour_start: HOUR,
      input_tokens: 300,
      output_tokens: 10,
      cached_input_tokens: 0,
      cache_creation_input_tokens: 0,
      reasoning_output_tokens: 0,
      total_tokens: 310,
      conversation_count: 1,
    };
    const extRow = legacyBucket('ext-proj', 1000);
    await appendBuckets(dir, [legacyUnknown, extRow]);

    const stA = statSync(fileA);
    const stExt = statSync(extFile);
    await writeFile(
      join(dir, 'cursors.json'),
      `${JSON.stringify({
        codebuddy: {
          seenIds: ['sess-a:req-a:3'],
          fileOffsets: {
            [fileA]: { size: stA.size, mtimeMs: stA.mtimeMs, ino: stA.ino },
          },
          extSeenIds: ['m1'],
          extFileMtimes: { [extFile]: stExt.mtimeMs },
          cursorCapHealed: true,
        },
      } as CursorsFile)}\n`,
    );
    resetCursorsCache();

    // Round 1: neither CLI nor extension files are visible.
    process.env.CODEBUDDY_HOME = emptyHome;
    process.env.CODEBUDDY_EXTENSION_ROOTS = emptyExt;
    const round1 = await syncCodebuddy(dir, baseConfig(dir));
    assert.equal(round1.bucketsWritten, 0);
    assert.equal(codebuddyTotals(await loadRecentBuckets(dir, SINCE)), 1310);

    const cursorsAfterMissing = await loadCursors(dir);
    assert.deepEqual(cursorsAfterMissing.codebuddy?.seenIds, ['sess-a:req-a:3']);
    assert.deepEqual(cursorsAfterMissing.codebuddy?.extSeenIds, ['m1']);
    assert.equal(cursorsAfterMissing.codebuddy?.stepUsage, undefined);

    // Round 2: both channels become visible again.
    process.env.CODEBUDDY_HOME = home;
    process.env.CODEBUDDY_EXTENSION_ROOTS = extRoot;
    await syncCodebuddy(dir, baseConfig(dir));

    const rows = dedupeBuckets(await loadRecentBuckets(dir, SINCE));
    const unknownRow = rows.find(
      (row) => row.source === 'codebuddy' && row.project === 'unknown',
    );
    const cliRow = rows.find((row) => row.source === 'codebuddy' && row.project === 'cb-a');
    const extensionRow = rows.find(
      (row) => row.source === 'codebuddy' && row.project === 'ext-proj',
    );
    assert.equal(unknownRow?.total_tokens, 0);
    assert.equal(unknownRow?.conversation_count, 0);
    assert.equal(cliRow?.total_tokens, 630);
    assert.equal(cliRow?.conversation_count, 1);
    assert.equal(extensionRow?.total_tokens, 1000);
    assert.equal(extensionRow?.conversation_count, 1);
    assert.equal(codebuddyTotals(rows), 1630);

    const cursorsAfterRestore = await loadCursors(dir);
    assert.equal(cursorsAfterRestore.codebuddy?.stepUsage, true);

    const round3 = await syncCodebuddy(dir, baseConfig(dir));
    assert.equal(round3.bucketsWritten, 0);
    assert.equal(codebuddyTotals(await loadRecentBuckets(dir, SINCE)), 1630);
  } finally {
    if (prevHome === undefined) delete process.env.CODEBUDDY_HOME;
    else process.env.CODEBUDDY_HOME = prevHome;
    if (prevExt === undefined) delete process.env.CODEBUDDY_EXTENSION_ROOTS;
    else process.env.CODEBUDDY_EXTENSION_ROOTS = prevExt;
  }
});

test('CLI step migration keeps extension history without double-counting when both channels are present', async () => {
  const dir = await makeDataDir();
  const home = await mkdtemp(join(tmpdir(), 'tud-cb-both-ch-home-'));
  const extRoot = await mkdtemp(join(tmpdir(), 'tud-cb-both-ch-ext-'));
  const prevHome = process.env.CODEBUDDY_HOME;
  const prevExt = process.env.CODEBUDDY_EXTENSION_ROOTS;
  process.env.CODEBUDDY_HOME = home;
  process.env.CODEBUDDY_EXTENSION_ROOTS = extRoot;
  try {
    const fileA = await seedStepSession(home, {
      sessionId: 'sess-a',
      requestId: 'req-a',
      cwd: '/Users/me/cb-a',
    });
    const encodedCwd = Buffer.from('/Users/me/ext-proj', 'utf8').toString('base64url');
    const msgDir = join(
      extRoot,
      'default',
      'CodeBuddyIDE',
      encodedCwd,
      'history',
      'ws1',
      'sess-ext',
      'messages',
    );
    await mkdir(msgDir, { recursive: true });
    const extFile = join(msgDir, 'm1.json');
    await writeFile(
      extFile,
      JSON.stringify({
        id: 'm1',
        role: 'assistant',
        createdAt: new Date(TS + 5_000).toISOString(),
        extra: {
          modelId: 'cb-model',
          statsSnapshot: { inputTokens: 1000, outputTokens: 0 },
        },
      }),
    );

    const legacyUnknown: QueueBucket = {
      source: 'codebuddy',
      collector: 'codebuddy',
      model: 'cb-model',
      project: 'unknown',
      hour_start: HOUR,
      input_tokens: 300,
      output_tokens: 10,
      cached_input_tokens: 0,
      cache_creation_input_tokens: 0,
      reasoning_output_tokens: 0,
      total_tokens: 310,
      conversation_count: 1,
    };
    await appendBuckets(dir, [legacyUnknown, legacyBucket('ext-proj', 1000)]);

    const stA = statSync(fileA);
    await writeFile(
      join(dir, 'cursors.json'),
      `${JSON.stringify({
        codebuddy: {
          seenIds: ['sess-a:req-a:3'],
          fileOffsets: {
            [fileA]: { size: stA.size, mtimeMs: stA.mtimeMs, ino: stA.ino },
          },
          extSeenIds: ['m1'],
          // Force mtime mismatch so dedup must rely on extSeenIds staying intact.
          extFileMtimes: { [extFile]: 1 },
          cursorCapHealed: true,
        },
      } as CursorsFile)}\n`,
    );
    resetCursorsCache();

    await syncCodebuddy(dir, baseConfig(dir));
    const rows = dedupeBuckets(await loadRecentBuckets(dir, SINCE));
    assert.equal(
      rows.find((row) => row.source === 'codebuddy' && row.project === 'unknown')?.total_tokens,
      0,
    );
    assert.equal(
      rows.find((row) => row.source === 'codebuddy' && row.project === 'cb-a')?.total_tokens,
      630,
    );
    assert.equal(
      rows.find((row) => row.source === 'codebuddy' && row.project === 'ext-proj')?.total_tokens,
      1000,
    );
    assert.equal(codebuddyTotals(rows), 1630);
  } finally {
    if (prevHome === undefined) delete process.env.CODEBUDDY_HOME;
    else process.env.CODEBUDDY_HOME = prevHome;
    if (prevExt === undefined) delete process.env.CODEBUDDY_EXTENSION_ROOTS;
    else process.env.CODEBUDDY_EXTENSION_ROOTS = prevExt;
  }
});

test('step migration deducts legacy unknown coverage for pre-step message-id cursors when both files are present', async () => {
  const dir = await makeDataDir();
  await withCodebuddyHome(async (home) => {
    const fileA = await seedStepSession(home, {
      sessionId: 'sess-a',
      requestId: 'req-a',
      cwd: '/Users/me/cb-a',
    });
    const fileB = await seedStepSession(home, {
      sessionId: 'sess-b',
      requestId: 'req-b',
      cwd: '/Users/me/cb-b',
    });
    const legacyTwoSessions: QueueBucket = {
      source: 'codebuddy',
      collector: 'codebuddy',
      model: 'cb-model',
      project: 'unknown',
      hour_start: HOUR,
      input_tokens: 600,
      output_tokens: 20,
      cached_input_tokens: 0,
      cache_creation_input_tokens: 0,
      reasoning_output_tokens: 0,
      total_tokens: 620,
      conversation_count: 2,
    };
    await appendBuckets(dir, [legacyTwoSessions]);
    const stA = statSync(fileA);
    const stB = statSync(fileB);
    await writeFile(
      join(dir, 'cursors.json'),
      `${JSON.stringify({
        codebuddy: {
          seenIds: ['sess-a-rec-3', 'sess-b-rec-3'],
          fileOffsets: {
            [fileA]: { size: stA.size, mtimeMs: stA.mtimeMs, ino: stA.ino },
            [fileB]: { size: stB.size, mtimeMs: stB.mtimeMs, ino: stB.ino },
          },
          cursorCapHealed: true,
        },
      } as CursorsFile)}\n`,
    );
    resetCursorsCache();

    await syncCodebuddy(dir, baseConfig(dir));
    const rows = dedupeBuckets(await loadRecentBuckets(dir, SINCE));
    const unknownRow = rows.find((row) => row.source === 'codebuddy' && row.project === 'unknown');
    const rowA = rows.find((row) => row.source === 'codebuddy' && row.project === 'cb-a');
    const rowB = rows.find((row) => row.source === 'codebuddy' && row.project === 'cb-b');
    assert.equal(unknownRow?.total_tokens, 0);
    assert.equal(unknownRow?.conversation_count, 0);
    assert.equal(rowA?.total_tokens, 630);
    assert.equal(rowA?.conversation_count, 1);
    assert.equal(rowB?.total_tokens, 630);
    assert.equal(rowB?.conversation_count, 1);
    assert.equal(codebuddyTotals(rows), 1260);

    const cursors = await loadCursors(dir);
    assert.equal(cursors.codebuddy?.stepUsage, true);
    assert.equal(cursors.codebuddy?.legacyCliSeenIds, undefined);

    const second = await syncCodebuddy(dir, baseConfig(dir));
    assert.equal(second.bucketsWritten, 0);
    assert.equal(codebuddyTotals(await loadRecentBuckets(dir, SINCE)), 1260);
  });
});

test('step migration with pre-step message-id cursors recovers cleanly when a missing CLI file returns', async () => {
  const dir = await makeDataDir();
  await withCodebuddyHome(async (home) => {
    const fileA = await seedStepSession(home, {
      sessionId: 'sess-a',
      requestId: 'req-a',
      cwd: '/Users/me/cb-a',
    });
    const fileB = await seedStepSession(home, {
      sessionId: 'sess-b',
      requestId: 'req-b',
      cwd: '/Users/me/cb-b',
    });
    const legacyTwoSessions: QueueBucket = {
      source: 'codebuddy',
      collector: 'codebuddy',
      model: 'cb-model',
      project: 'unknown',
      hour_start: HOUR,
      input_tokens: 600,
      output_tokens: 20,
      cached_input_tokens: 0,
      cache_creation_input_tokens: 0,
      reasoning_output_tokens: 0,
      total_tokens: 620,
      conversation_count: 2,
    };
    await appendBuckets(dir, [legacyTwoSessions]);
    const stA = statSync(fileA);
    const stB = statSync(fileB);
    await writeFile(
      join(dir, 'cursors.json'),
      `${JSON.stringify({
        codebuddy: {
          seenIds: ['sess-a-rec-3', 'sess-b-rec-3'],
          fileOffsets: {
            [fileA]: { size: stA.size, mtimeMs: stA.mtimeMs, ino: stA.ino },
            [fileB]: { size: stB.size, mtimeMs: stB.mtimeMs, ino: stB.ino },
          },
          cursorCapHealed: true,
        },
      } as CursorsFile)}\n`,
    );
    resetCursorsCache();

    const backupB = join(home, 'sess-b.jsonl.bak');
    await rename(fileB, backupB);

    await syncCodebuddy(dir, baseConfig(dir));
    const afterPartial = dedupeBuckets(await loadRecentBuckets(dir, SINCE));
    assert.equal(
      afterPartial.find((row) => row.source === 'codebuddy' && row.project === 'unknown')?.total_tokens,
      310,
    );
    assert.equal(codebuddyTotals(afterPartial), 940);

    const cursorsAfterPartial = await loadCursors(dir);
    assert.deepEqual(cursorsAfterPartial.codebuddy?.legacyCliSeenIds, ['sess-b-rec-3']);

    await rename(backupB, fileB);
    await syncCodebuddy(dir, baseConfig(dir));

    const afterRestore = dedupeBuckets(await loadRecentBuckets(dir, SINCE));
    const unknownRow = afterRestore.find(
      (row) => row.source === 'codebuddy' && row.project === 'unknown',
    );
    const rowA = afterRestore.find((row) => row.source === 'codebuddy' && row.project === 'cb-a');
    const rowB = afterRestore.find((row) => row.source === 'codebuddy' && row.project === 'cb-b');
    assert.equal(unknownRow?.total_tokens, 0);
    assert.equal(unknownRow?.conversation_count, 0);
    assert.equal(rowA?.total_tokens, 630);
    assert.equal(rowA?.conversation_count, 1);
    assert.equal(rowB?.total_tokens, 630);
    assert.equal(rowB?.conversation_count, 1);
    assert.equal(codebuddyTotals(afterRestore), 1260);

    const cursorsAfterRestore = await loadCursors(dir);
    assert.equal(cursorsAfterRestore.codebuddy?.legacyCliSeenIds, undefined);

    const idle = await syncCodebuddy(dir, baseConfig(dir));
    assert.equal(idle.bucketsWritten, 0);
    assert.equal(codebuddyTotals(await loadRecentBuckets(dir, SINCE)), 1260);
  });
});
