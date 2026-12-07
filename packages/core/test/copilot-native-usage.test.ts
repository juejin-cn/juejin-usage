import assert from 'node:assert/strict';
import { statSync } from 'node:fs';
import { appendFile, mkdir, mkdtemp, readFile, rename, rm, rmdir, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { tmpdir } from 'node:os';
import test, { type TestContext } from 'node:test';

import { parseCopilotIncremental } from '../src/parsers/copilot.js';
import { appendBuckets, clearCursors, loadRecentBuckets, resetCursorsCache } from '../src/queue/index.js';
import { bucketKey } from '../src/queue/keys.js';
import { syncCopilot } from '../src/sync/index.js';
import type { CopilotFileCursor, CursorsFile, QueueBucket, TudConfig } from '../src/types.js';

const SINCE = '2020-01-01T00:00:00.000Z';
const MODEL = 'gpt-5.4-copilot';
const PROJECT = 'copilot-demo';
const PROJECT_PATH = '/synthetic/copilot-demo';
const NUMERIC_FIELDS = [
  'input_tokens', 'output_tokens', 'cached_input_tokens',
  'cache_creation_input_tokens', 'reasoning_output_tokens', 'total_tokens', 'conversation_count',
] as const;

type LogLine = Record<string, unknown> | string;
type UsageInput = { inputTokens: number; outputTokens: number; cacheReadTokens?: number; cacheWriteTokens?: number };
type ExpectedUsage = { input?: number; output?: number; cached?: number; created?: number; conversations?: number };

const atMinute = (minute: number, hour = 10) =>
  `2026-07-24T${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:00.000Z`;
const usageFields = (inputTokens: number, outputTokens: number, cacheReadTokens = 0, cacheWriteTokens = 0): UsageInput =>
  ({ inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens });
const startEvent = (timestamp = atMinute(0), cwd = PROJECT_PATH) =>
  ({ type: 'session.start', timestamp, data: { context: { cwd } } });
const usageEvent = (id: string, timestamp: string, usage: UsageInput, model: string | null = MODEL) =>
  ({ type: 'session.usage_record', id, timestamp, data: { usage: model === null ? { ...usage } : { model, ...usage } } });
const shutdownEvent = (timestamp: string, usage: UsageInput, model = MODEL) =>
  ({ type: 'session.shutdown', timestamp, data: { modelMetrics: { [model]: { usage } } } });
const serializeLines = (lines: LogLine[]) =>
  lines.map((line) => (typeof line === 'string' ? line : JSON.stringify(line))).join('\n') + '\n';
const cursorFor = (cursors: CursorsFile, filePath: string): CopilotFileCursor | undefined =>
  cursors.copilot?.files?.[filePath];
const parse = (cursors: CursorsFile = {}, since = SINCE) => parseCopilotIncremental(cursors, since);

async function replaceFile(filePath: string, lines: LogLine[]): Promise<void> {
  const tmpPath = `${filePath}.tmp`;
  await writeFile(tmpPath, serializeLines(lines), 'utf8');
  await rename(tmpPath, filePath);
}

function expectedBucket(hour: string, values: ExpectedUsage, model = MODEL, project = PROJECT): QueueBucket {
  const { input = 0, output = 0, cached = 0, created = 0, conversations = 1 } = values;
  return {
    source: 'copilot', collector: 'copilot-cli', model, project, hour_start: hour,
    input_tokens: input, output_tokens: output, cached_input_tokens: cached,
    cache_creation_input_tokens: created, reasoning_output_tokens: 0,
    total_tokens: input + output + cached + created, conversation_count: conversations,
  };
}

function assertBucket(rows: QueueBucket[], hour: string, values: ExpectedUsage, model = MODEL, project = PROJECT) {
  const expected = expectedBucket(hour, values, model, project);
  assert.deepEqual(rows.find((row) => bucketKey(row) === bucketKey(expected)), expected);
}

function sumBuckets(rows: QueueBucket[]): QueueBucket[] {
  const totals = new Map<string, QueueBucket>();
  for (const row of rows) {
    const key = bucketKey(row);
    const prev = totals.get(key);
    if (prev) {
      for (const field of NUMERIC_FIELDS) prev[field] += row[field];
    } else {
      totals.set(key, { ...row });
    }
  }
  return [...totals.values()].sort((a, b) => bucketKey(a).localeCompare(bucketKey(b)));
}

function preUpgradeCursors(...filePaths: string[]): CursorsFile {
  const files: Record<string, CopilotFileCursor> = {};
  for (const filePath of filePaths) {
    const { ino, size } = statSync(filePath);
    files[filePath] = { inode: ino, offset: size, project: PROJECT };
  }
  return { copilot: { files, seenHashes: [] } };
}

async function createFixture(t: TestContext) {
  const home = await mkdtemp(join(tmpdir(), 'copilot-native-'));
  const dataDir = join(home, 'data');
  const previousHome = process.env.COPILOT_HOME;
  process.env.COPILOT_HOME = home;
  t.after(async () => {
    resetCursorsCache(dataDir);
    if (previousHome === undefined) delete process.env.COPILOT_HOME;
    else process.env.COPILOT_HOME = previousHome;
    await rm(home, { recursive: true, force: true });
  });

  const writeSession = async (sessionId: string, lines: LogLine[]) => {
    const dir = join(home, 'session-state', sessionId);
    await mkdir(dir, { recursive: true });
    const filePath = join(dir, 'events.jsonl');
    await writeFile(filePath, serializeLines(lines), 'utf8');
    return filePath;
  };
  const appendSession = (filePath: string, lines: LogLine[]) => appendFile(filePath, serializeLines(lines), 'utf8');
  const saveCursors = async (cursors: CursorsFile) => {
    await mkdir(dataDir, { recursive: true });
    await writeFile(join(dataDir, 'cursors.json'), JSON.stringify(cursors) + '\n', 'utf8');
    resetCursorsCache(dataDir);
  };
  const accountingState = () =>
    readFile(join(dataDir, 'copilot-accounting.json'), 'utf8')
      .then((raw) => JSON.parse(raw) as { version?: number; status?: string }, () => undefined);
  const config = {
    deviceId: 'copilot-test-device', statsSince: SINCE, localCollectSince: SINCE,
    dataDir, hostname: 'copilot-test-host',
    juejin: { enabled: false, apiUrl: '', authMode: 'device', token: null },
  } as TudConfig;

  return { dataDir, config, writeSession, appendSession, saveCursors, accountingState };
}

test('parseCopilotIncremental books usage_record events with per-file dedup and late-timestamp resumes', async (t) => {
  const { writeSession, appendSession } = await createFixture(t);
  const path = await writeSession('native', [
    startEvent(),
    usageEvent('shared-id', atMinute(29), usageFields(20, 2, 4, 1)),
    usageEvent('shared-id', atMinute(29), usageFields(99, 99)),
    shutdownEvent(atMinute(30), usageFields(1200, 100)),
    usageEvent('req-2', atMinute(31), usageFields(12, 2)),
    usageEvent('req-zero', atMinute(32), usageFields(0, 0)),
  ]);
  const unknownProject = '/synthetic/copilot-unknown-model';
  await writeSession('other-session', [
    startEvent(atMinute(0), unknownProject),
    usageEvent('shared-id', atMinute(33), usageFields(1, 0), null),
  ]);

  const first = await parse();
  assert.equal(first.result.buckets.length, 3);
  assertBucket(first.result.buckets, atMinute(0), { input: 16, output: 2, cached: 4, created: 1 });
  assertBucket(first.result.buckets, atMinute(30), { input: 12, output: 2 });
  assertBucket(first.result.buckets, atMinute(30), { input: 1 }, 'unknown', basename(unknownProject));

  await appendSession(path, [
    usageEvent('late-write', atMinute(4), usageFields(6, 1)),
    usageEvent('late-write', atMinute(4), usageFields(99, 99)),
  ]);
  const next = await parse(first.cursors);
  assert.deepEqual(next.result.buckets, [expectedBucket(atMinute(0), { input: 6, output: 1 })]);
});

test('parseCopilotIncremental converges between incremental and full scans across legacy-to-native transition', async (t) => {
  const { writeSession, appendSession } = await createFixture(t);
  const path = await writeSession('mixed', [startEvent()]);
  const r0 = await parse();
  await appendSession(path, [
    shutdownEvent(atMinute(5), usageFields(100, 10)),
    shutdownEvent(atMinute(8), usageFields(140, 14)),
  ]);
  const r1 = await parse(r0.cursors);
  await appendSession(path, [
    usageEvent('req-1', atMinute(10), usageFields(5, 1)),
    shutdownEvent(atMinute(15), usageFields(500, 50)),
    usageEvent('req-2', atMinute(20), usageFields(3, 1)),
  ]);
  const r2 = await parse(r1.cursors);
  const full = await parse();

  const expected = [expectedBucket(atMinute(0), { input: 148, output: 16, conversations: 4 })];
  assert.deepEqual(full.result.buckets, expected);
  assert.deepEqual(sumBuckets([...r0.result.buckets, ...r1.result.buckets, ...r2.result.buckets]), full.result.buckets);
});

test('parseCopilotIncremental diffs legacy shutdown snapshots across repeats, rollbacks, and statsSince', async (t) => {
  const { writeSession, appendSession } = await createFixture(t);
  const since = atMinute(0);
  const path = await writeSession('legacy', [
    startEvent(atMinute(0, 9)),
    shutdownEvent(atMinute(35, 9), usageFields(100, 20, 10, 3)),
  ]);

  const preWindow = await parse({}, since);
  assert.deepEqual(preWindow.result.buckets, []);
  let cursors = preWindow.cursors;

  const steps: Array<{ snapshot: UsageInput; expected: ExpectedUsage | null; model?: string }> = [
    { snapshot: usageFields(130, 28, 20, 8), expected: { input: 20, output: 8, cached: 10, created: 5 } },
    { snapshot: usageFields(130, 28, 20, 8), expected: null },
    { snapshot: usageFields(60, 12, 5, 1), expected: null },
    { snapshot: usageFields(150, 30, 25, 9), expected: { input: 15, output: 2, cached: 5, created: 1 } },
    { snapshot: usageFields(40, 5), expected: { input: 40, output: 5 }, model: 'constructor' },
  ];
  for (const [i, { snapshot, expected, model = MODEL }] of steps.entries()) {
    await appendSession(path, [shutdownEvent(atMinute(5 + i * 5), snapshot, model)]);
    const parsed = await parse(cursors, since);
    cursors = parsed.cursors;
    assert.deepEqual(parsed.result.buckets, expected ? [expectedBucket(atMinute(0), expected, model)] : []);
  }
});

test('parseCopilotIncremental deduplicates rewrites and truncations while keeping cursors bounded', async (t) => {
  await t.test('native rewrite and legacy truncation preserve dedup state', async (sub) => {
    const { writeSession } = await createFixture(sub);
    const nativePrefix = [startEvent(), usageEvent('seen', atMinute(5), usageFields(20, 2))];
    const nativeSuffix = [shutdownEvent(atMinute(10), usageFields(20, 2)), shutdownEvent(atMinute(15), usageFields(20, 2))];
    const legacyStart = startEvent(atMinute(0, 11));
    const nativePath = await writeSession('rewrite-native', [...nativePrefix, ...nativeSuffix]);
    await writeSession('truncate-legacy', [
      legacyStart,
      shutdownEvent(atMinute(5, 11), usageFields(100, 10)),
      shutdownEvent(atMinute(10, 11), usageFields(100, 10)),
    ]);

    const first = await parse();
    await replaceFile(nativePath, [...nativePrefix, usageEvent('fresh', atMinute(20), usageFields(7, 3)), ...nativeSuffix]);
    await writeSession('truncate-legacy', [legacyStart, shutdownEvent(atMinute(20, 11), usageFields(130, 12))]);

    const next = await parse(first.cursors);
    assert.equal(next.result.buckets.length, 2);
    assertBucket(next.result.buckets, atMinute(0), { input: 7, output: 3 });
    assertBucket(next.result.buckets, atMinute(0, 11), { input: 30, output: 2 });
  });

  await t.test('bounded dedup window skips evicted ids on truncation while normal resumes stay unaffected', async (sub) => {
    const { writeSession, appendSession } = await createFixture(sub);
    const baseMs = Date.parse(atMinute(5));
    const records = Array.from({ length: 34 }, (_, i) =>
      usageEvent(`req-${i}`, new Date(baseMs + i).toISOString(), usageFields(1, 0)),
    );
    const path = await writeSession('bounded', [startEvent(), ...records]);

    const first = await parse();
    assert.equal(first.result.eventsParsed, 34);
    assert.ok((cursorFor(first.cursors, path)?.recentEvents?.length ?? 0) <= 32);

    await writeSession('bounded', [
      startEvent(), records[0], records[2],
      usageEvent('new-above', new Date(baseMs + 2).toISOString(), usageFields(7, 3)),
      usageEvent('new-old', new Date(baseMs + 1).toISOString(), usageFields(100, 10)),
    ]);
    const rewritten = await parse(first.cursors);
    assert.deepEqual(rewritten.result.buckets, [expectedBucket(atMinute(0), { input: 7, output: 3 })]);

    await appendSession(path, [usageEvent('resumed-old', new Date(baseMs + 1).toISOString(), usageFields(5, 2))]);
    const resumed = await parse(rewritten.cursors);
    assert.deepEqual(resumed.result.buckets, [expectedBucket(atMinute(0), { input: 5, output: 2 })]);
  });

  await t.test('prunes deleted files and caps files carrying recentEvents across sessions', async (sub) => {
    const { writeSession } = await createFixture(sub);
    const baseMs = Date.parse(atMinute(5));
    const paths: string[] = [];
    for (let i = 0; i < 10; i += 1) {
      paths.push(await writeSession(`sess-${i}`, [
        startEvent(), usageEvent(`req-${i}`, new Date(baseMs + i * 1000).toISOString(), usageFields(1, 0)),
      ]));
    }
    const first = await parse({ copilot: { files: {}, seenHashes: ['legacy-hash'] } });
    assert.equal('seenHashes' in first.cursors.copilot!, false);
    const withRecent = Object.values(first.cursors.copilot!.files!).filter((c) => (c.recentEvents?.length ?? 0) > 0);
    assert.ok(withRecent.length <= 8);

    await replaceFile(paths[0], [startEvent(), usageEvent('req-0', new Date(baseMs).toISOString(), usageFields(1, 0))]);
    await rm(paths[9]);
    const next = await parse(first.cursors);
    assert.deepEqual(next.result.buckets, []);
    assert.equal(cursorFor(next.cursors, paths[9]), undefined);
  });
});

test('parseCopilotIncremental replays pre-upgrade cursors without double-counting', async (t) => {
  const { writeSession, appendSession } = await createFixture(t);
  const legacyPath = await writeSession('old-legacy', [
    startEvent(), shutdownEvent(atMinute(5), usageFields(100, 10)), shutdownEvent(atMinute(10), usageFields(130, 15)),
  ]);
  const nativePrefix = [startEvent(), usageEvent('in-prefix', atMinute(10), usageFields(100, 10))];
  const nativePath = await writeSession('old-native', nativePrefix);
  const cursors = preUpgradeCursors(legacyPath, nativePath);

  await appendSession(legacyPath, [shutdownEvent(atMinute(15), usageFields(150, 19))]);
  const nativeAppended = [
    shutdownEvent(atMinute(15), usageFields(150, 19)), usageEvent('after-upgrade', atMinute(5), usageFields(12, 1)),
  ];
  await appendSession(nativePath, nativeAppended);

  const upgraded = await parse(cursors);
  assertBucket(upgraded.result.buckets, atMinute(0), { input: 32, output: 5, conversations: 2 });

  await replaceFile(nativePath, [...nativePrefix, ...nativeAppended]);
  assert.deepEqual((await parse(upgraded.cursors)).result.buckets, []);
});

test('parseCopilotIncremental preserves cursors when a log is temporarily unavailable', async (t) => {
  const { writeSession, appendSession } = await createFixture(t);
  const path = await writeSession('unavailable', [startEvent(), usageEvent('initial', atMinute(5), usageFields(10, 1))]);
  const first = await parse();
  const savedCursor = structuredClone(cursorFor(first.cursors, path));
  await appendSession(path, [usageEvent('after-recovery', atMinute(10), usageFields(20, 2))]);

  const backup = `${path}.bak`;
  await rename(path, backup);
  await mkdir(path);
  let blocked;
  try {
    blocked = await parse(first.cursors);
  } finally {
    await rmdir(path);
    await rename(backup, path);
  }

  assert.equal(blocked.result.rebuildComplete, false);
  assert.deepEqual(blocked.result.buckets, []);
  assert.deepEqual(cursorFor(blocked.cursors, path), savedCursor);
  assertBucket((await parse(blocked.cursors)).result.buckets, atMinute(0), { input: 20, output: 2 });
});

test('parseCopilotIncremental skips malformed middle lines and retries incomplete final lines', async (t) => {
  const modes = [
    { name: 'native', rows: [usageFields(20, 2), usageFields(12, 3), usageFields(8, 3)] },
    { name: 'legacy', rows: [usageFields(20, 2), usageFields(32, 5), usageFields(40, 8)] },
  ] as const;
  for (const { name, rows } of modes) {
    await t.test(name, async (sub) => {
      const { writeSession } = await createFixture(sub);
      const events = [atMinute(5), atMinute(35), atMinute(5, 11)].map((time, i) =>
        name === 'native' ? usageEvent(`ev-${i}`, time, rows[i]) : shutdownEvent(time, rows[i]),
      );
      const path = await writeSession('malformed', [startEvent(), events[0], '{"bad":', events[1]]);
      const retryOffset = statSync(path).size;
      await appendFile(path, JSON.stringify(events[2]).slice(0, -1), 'utf8');

      const partial = await parse();
      assert.equal(partial.result.rebuildComplete, true);
      assert.equal(cursorFor(partial.cursors, path)?.offset, retryOffset);
      assertBucket(partial.result.buckets, atMinute(0), { input: 20, output: 2 });
      assertBucket(partial.result.buckets, atMinute(30), { input: 12, output: 3 });

      const stillPartial = await parse(partial.cursors);
      assert.deepEqual(stillPartial.result.buckets, []);

      await appendFile(path, '}\n', 'utf8');
      const finished = await parse(stillPartial.cursors);
      assertBucket(finished.result.buckets, atMinute(0, 11), { input: 8, output: 3 });
    });
  }
});

test('syncCopilot rebuilds inflated history, zeroes stale buckets, and runs once', async (t) => {
  const { dataDir, config, writeSession, appendSession, saveCursors, accountingState } = await createFixture(t);
  const path = await writeSession('sync-rebuild', [
    startEvent(), shutdownEvent(atMinute(5), usageFields(100, 10, 10, 2)), shutdownEvent(atMinute(10), usageFields(130, 20, 20, 4)),
  ]);
  const inflated = expectedBucket(atMinute(0), { input: 200, output: 30, cached: 30, created: 6, conversations: 2 });
  const stale = expectedBucket(atMinute(30), { input: 128, output: 26, cached: 32, created: 7 });
  const unrelated = { ...inflated, source: 'codex', project: 'unrelated' };
  await appendBuckets(dataDir, [inflated, stale, unrelated]);
  await saveCursors(preUpgradeCursors(path));
  await appendSession(path, [
    shutdownEvent(atMinute(20), usageFields(160, 26, 32, 7)), shutdownEvent(atMinute(35), usageFields(160, 26, 32, 7)),
  ]);

  assert.equal((await syncCopilot(dataDir, config)).bucketsWritten, 2);
  const rows = await loadRecentBuckets(dataDir, SINCE);
  assertBucket(rows, atMinute(0), { input: 128, output: 26, cached: 32, created: 7, conversations: 3 });
  assertBucket(rows, atMinute(30), { input: 0, output: 0, cached: 0, created: 0, conversations: 0 });
  assert.deepEqual(rows.find((row) => row.source === 'codex'), unrelated);
  assert.deepEqual(await accountingState(), { version: 1, status: 'rebuilt' });

  resetCursorsCache(dataDir);
  assert.equal((await syncCopilot(dataDir, config)).bucketsWritten, 0);
  assert.deepEqual(await loadRecentBuckets(dataDir, SINCE), rows);

  await writeSession('kept', [startEvent(), usageEvent('kept-1', atMinute(0, 11), usageFields(10, 1))]);
  await syncCopilot(dataDir, config);
  await rm(path);
  await clearCursors(dataDir);
  await syncCopilot(dataDir, config);
  const afterBackfill = await loadRecentBuckets(dataDir, SINCE);
  assertBucket(afterBackfill, atMinute(0), { input: 128, output: 26, cached: 32, created: 7, conversations: 3 });
  assertBucket(afterBackfill, atMinute(0, 11), { input: 10, output: 1 });
});

test('syncCopilot guards missing logs and unreadable files while tolerating partial/malformed lines', async (t) => {
  await t.test('missing indexed log marks skipped and keeps history even after clearCursors', async (sub) => {
    const { dataDir, config, writeSession, saveCursors, accountingState } = await createFixture(sub);
    const keptPath = await writeSession('kept', [startEvent(), shutdownEvent(atMinute(5), usageFields(100, 10))]);
    const deletedBucket = expectedBucket(atMinute(0, 11), { input: 500, output: 50 });
    const keptBucket = expectedBucket(atMinute(0), { input: 100, output: 10 });
    const cursors = preUpgradeCursors(keptPath);
    cursors.copilot!.files![join(dataDir, 'deleted', 'events.jsonl')] = { inode: 1, offset: 1, project: PROJECT };
    await appendBuckets(dataDir, [deletedBucket, keptBucket]);
    await saveCursors(cursors);

    await syncCopilot(dataDir, config);
    assert.deepEqual(await accountingState(), { version: 1, status: 'skipped' });
    await clearCursors(dataDir);
    await syncCopilot(dataDir, config);
    const rows = await loadRecentBuckets(dataDir, SINCE);
    assertBucket(rows, atMinute(0, 11), { input: 500, output: 50 });
    assertBucket(rows, atMinute(0), { input: 100, output: 10 });
  });

  await t.test('empty cursors with existing Copilot buckets skips destructive rebuild', async (sub) => {
    const { dataDir, config, writeSession, saveCursors, accountingState } = await createFixture(sub);
    await writeSession('fresh', [startEvent(), usageEvent('f-1', atMinute(5), usageFields(40, 5))]);
    await appendBuckets(dataDir, [expectedBucket(atMinute(0, 11), { input: 500, output: 50 })]);
    await saveCursors({});

    await syncCopilot(dataDir, config);
    assert.deepEqual(await accountingState(), { version: 1, status: 'skipped' });
    const rows = await loadRecentBuckets(dataDir, SINCE);
    assertBucket(rows, atMinute(0, 11), { input: 500, output: 50 });
    assertBucket(rows, atMinute(0), { input: 40, output: 5 });
  });

  await t.test('unreadable log defers rebuild without marking skipped', async (sub) => {
    const { dataDir, config, writeSession, saveCursors, accountingState } = await createFixture(sub);
    const path = await writeSession('blocked', [startEvent(), shutdownEvent(atMinute(5), usageFields(100, 10))]);
    const oldBucket = expectedBucket(atMinute(0), { input: 900, output: 90 });
    await appendBuckets(dataDir, [oldBucket]);
    await saveCursors(preUpgradeCursors(path));

    const backup = `${path}.bak`;
    await rename(path, backup);
    await mkdir(path);
    try {
      await syncCopilot(dataDir, config);
    } finally {
      await rmdir(path);
      await rename(backup, path);
    }
    assert.deepEqual(await loadRecentBuckets(dataDir, SINCE), [oldBucket]);
    assert.equal(await accountingState(), undefined);
  });

  await t.test('malformed middle line and incomplete trailing line rebuild now and finish tail next poll', async (sub) => {
    const { dataDir, config, writeSession, saveCursors, accountingState } = await createFixture(sub);
    const path = await writeSession('partial-tail', [
      startEvent(), shutdownEvent(atMinute(5), usageFields(100, 10)), '{"bad":', shutdownEvent(atMinute(10), usageFields(130, 20)),
    ]);
    await appendBuckets(dataDir, [expectedBucket(atMinute(0), { input: 200, output: 30, conversations: 2 })]);
    await saveCursors(preUpgradeCursors(path));
    await appendFile(path, JSON.stringify(shutdownEvent(atMinute(15), usageFields(150, 25))).slice(0, -1), 'utf8');

    await syncCopilot(dataDir, config);
    assert.deepEqual(await accountingState(), { version: 1, status: 'rebuilt' });
    assert.deepEqual(await loadRecentBuckets(dataDir, SINCE), [
      expectedBucket(atMinute(0), { input: 130, output: 20, conversations: 2 }),
    ]);

    await appendFile(path, '}\n', 'utf8');
    await syncCopilot(dataDir, config);
    assert.deepEqual(await loadRecentBuckets(dataDir, SINCE), [
      expectedBucket(atMinute(0), { input: 150, output: 25, conversations: 3 }),
    ]);
  });
});
