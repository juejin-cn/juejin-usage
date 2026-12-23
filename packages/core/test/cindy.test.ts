import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';

import { cindyDbPaths, cindyProfileDirs, parseCindyIncremental } from '../src/parsers/cindy.js';
import { appendBuckets, loadRecentBuckets } from '../src/queue/index.js';
import { resetSqliteQueryCache } from '../src/parsers/sqlite.js';
import { TOOL_CATALOG } from '../src/tool-catalog.js';
import { bucketToIngestEvent } from '../src/upload/events.js';

const SINCE = '2020-01-01T00:00:00.000Z';

async function createFixtureDb(prefix = 'tud-cindy-'): Promise<{ dir: string; dbPath: string; db: DatabaseSync }> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  const dbPath = join(dir, 'cindy-owner-a.db');
  const db = new DatabaseSync(dbPath);
  db.exec(`CREATE TABLE daily_token_attribution (
    day TEXT NOT NULL,
    provider TEXT NOT NULL,
    billing_source TEXT NOT NULL,
    model TEXT NOT NULL,
    harness TEXT NOT NULL DEFAULT 'unknown',
    input_tokens INTEGER NOT NULL,
    output_tokens INTEGER NOT NULL,
    cache_read_tokens INTEGER NOT NULL,
    cache_create_tokens INTEGER NOT NULL,
    PRIMARY KEY(day, provider, billing_source, model, harness)
  );`);
  return { dir, dbPath, db };
}

async function withCindyDb<T>(dbPath: string, fn: () => Promise<T>): Promise<T> {
  const prev = process.env.AI_USAGE_CINDY_DB;
  process.env.AI_USAGE_CINDY_DB = dbPath;
  resetSqliteQueryCache();
  try {
    return await fn();
  } finally {
    if (prev === undefined) delete process.env.AI_USAGE_CINDY_DB;
    else process.env.AI_USAGE_CINDY_DB = prev;
    resetSqliteQueryCache();
  }
}

test('parseCindyIncremental reads daily_token_attribution and skips claude-code and unknown harnesses', async () => {
  const { dbPath, db } = await createFixtureDb();
  const insert = db.prepare('INSERT INTO daily_token_attribution VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)');
  insert.run('2026-12-18', 'xd', 'cindy-ai', 'claude-sonnet-4-5', 'claude-code', 1000, 200, 50, 30);
  // Pre-0167 migrated rows are labelled unknown; they may include Claude Code usage
  // and are already covered by the native claude parser → skipped.
  insert.run('2026-12-18', 'anthropic', 'api', 'claude-sonnet-4-5', 'unknown', 550, 100, 0, 0);
  insert.run('2026-12-18', 'openai', 'subscription', 'gpt-5.1-codex', 'codex', 400, 80, 20, 10);
  insert.run('2026-12-18', 'anthropic', 'api', 'claude-opus-4-5', 'plugin:acp-x', 300, 60, 0, 0);
  insert.run(
    '2026-12-18',
    'acme',
    'api',
    'acp-model:["deepseek-v4", "deepseek"]',
    'plugin:acme',
    200,
    40,
    5,
    5,
  );
  db.close();

  await withCindyDb(dbPath, async () => {
    const { result, cursors } = await parseCindyIncremental({}, SINCE);
    // claude-code harness is counted by the native claude parser → skipped.
    // unknown rows cannot be attributed safely → skipped as well.
    assert.equal(result.eventsParsed, 3);
    assert.equal(result.filesProcessed, 1);

    const byModel = new Map(result.buckets.map((b) => [b.model, b]));
    assert.equal(byModel.get('gpt-5.1-codex')?.input_tokens, 400);
    assert.equal(byModel.get('gpt-5.1-codex')?.output_tokens, 80);
    assert.equal(byModel.get('gpt-5.1-codex')?.cached_input_tokens, 20);
    assert.equal(byModel.get('gpt-5.1-codex')?.cache_creation_input_tokens, 10);
    assert.equal(byModel.get('gpt-5.1-codex')?.total_tokens, 510);
    assert.equal(byModel.get('gpt-5.1-codex')?.hour_start, '2026-12-18T00:00:00.000Z');
    assert.equal(byModel.get('gpt-5.1-codex')?.collector, 'cindy');
    assert.equal(byModel.get('claude-sonnet-4-5'), undefined);
    // ACP ledger model name is decoded back to the raw model id.
    assert.ok(byModel.has('deepseek-v4'));

    const bucket = byModel.get('gpt-5.1-codex')!;
    const event = bucketToIngestEvent(bucket, '550e8400-e29b-41d4-a716-446655440000');
    assert.ok(event, 'ingest event should build');
    assert.equal(event!.integration, 'cindy');
    assert.equal(event!.collector, 'cindy');

    // Second sync with unchanged ledger emits nothing.
    const again = await parseCindyIncremental(cursors, SINCE);
    assert.equal(again.result.eventsParsed, 0);
    assert.equal(again.result.buckets.length, 0);
  });
});

test('parseCindyIncremental tracks cumulative ledger deltas', async () => {
  const { dbPath, db } = await createFixtureDb();
  const insert = db.prepare('INSERT INTO daily_token_attribution VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)');
  insert.run('2026-12-18', 'anthropic', 'api', 'claude-sonnet-4-5', 'pi', 100, 20, 10, 5);
  db.close();

  await withCindyDb(dbPath, async () => {
    const first = await parseCindyIncremental({}, SINCE);
    assert.equal(first.result.eventsParsed, 1);
    assert.equal(first.result.buckets[0]!.total_tokens, 135);

    // Cindy increments the same ledger row via ON CONFLICT DO UPDATE SET x = x + excluded.x.
    const db2 = new DatabaseSync(dbPath);
    db2.prepare(
      'UPDATE daily_token_attribution SET input_tokens = input_tokens + 50, output_tokens = output_tokens + 10 WHERE day = ? AND harness = ?',
    ).run('2026-12-18', 'pi');
    db2.close();
    resetSqliteQueryCache();

    const second = await parseCindyIncremental(first.cursors, SINCE);
    assert.equal(second.result.eventsParsed, 1);
    assert.equal(second.result.buckets[0]!.input_tokens, 50);
    assert.equal(second.result.buckets[0]!.output_tokens, 10);
    assert.equal(second.result.buckets[0]!.cached_input_tokens, 0);
    assert.equal(second.result.buckets[0]!.total_tokens, 60);

    // A ledger reset (smaller totals) never emits negative deltas.
    const db3 = new DatabaseSync(dbPath);
    db3.prepare(
      'UPDATE daily_token_attribution SET input_tokens = 10, output_tokens = 0, cache_read_tokens = 0, cache_create_tokens = 0',
    ).run();
    db3.close();
    resetSqliteQueryCache();

    const third = await parseCindyIncremental(second.cursors, SINCE);
    assert.equal(third.result.eventsParsed, 0);
    assert.equal(third.result.buckets.length, 0);
  });
});

test('parseCindyIncremental skips legacy pre-harness rows and drops stale cursor keys', async () => {
  const { dbPath, db } = await createFixtureDb('tud-cindy-legacy-');
  // Recreate with the pre-0167 shape (no harness column): every row is unknown.
  db.exec('DROP TABLE daily_token_attribution');
  db.exec(`CREATE TABLE daily_token_attribution (
    day TEXT NOT NULL,
    provider TEXT NOT NULL,
    billing_source TEXT NOT NULL,
    model TEXT NOT NULL,
    input_tokens INTEGER NOT NULL,
    output_tokens INTEGER NOT NULL,
    cache_read_tokens INTEGER NOT NULL,
    cache_create_tokens INTEGER NOT NULL,
    PRIMARY KEY(day, provider, billing_source, model)
  );`);
  db.prepare('INSERT INTO daily_token_attribution VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(
    '2026-12-17', 'anthropic', 'api', 'claude-sonnet-4-5', 120, 30, 0, 0,
  );
  db.close();

  await withCindyDb(dbPath, async () => {
    const { result, cursors } = await parseCindyIncremental({}, SINCE);
    assert.equal(result.eventsParsed, 0);
    assert.equal(result.buckets.length, 0);
    assert.equal(Object.keys(cursors.cindy?.rows ?? {}).length, 0);

    // Seed a named-harness cursor row, then let it disappear from the ledger.
    const seeded = await parseCindyIncremental({}, SINCE);
    const rows = (seeded.cursors.cindy!.rows as Record<string, unknown>);
    rows[`${dbPath}|2026-12-17|openai|api|gpt-5.1-codex|pi`] = {
      last: { input_tokens: 10, output_tokens: 5, cached_input_tokens: 0, cache_creation_input_tokens: 0 },
    };

    // A row that disappeared is pruned once the ledger returns other rows.
    const db2 = new DatabaseSync(dbPath);
    db2.exec('DROP TABLE daily_token_attribution');
    db2.exec(`CREATE TABLE daily_token_attribution (
      day TEXT NOT NULL,
      provider TEXT NOT NULL,
      billing_source TEXT NOT NULL,
      model TEXT NOT NULL,
      harness TEXT NOT NULL DEFAULT 'unknown',
      input_tokens INTEGER NOT NULL,
      output_tokens INTEGER NOT NULL,
      cache_read_tokens INTEGER NOT NULL,
      cache_create_tokens INTEGER NOT NULL,
      PRIMARY KEY(day, provider, billing_source, model, harness)
    );`);
    db2.prepare('INSERT INTO daily_token_attribution VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run(
      '2026-12-18', 'openai', 'api', 'gpt-5.1-codex', 'codex', 10, 5, 0, 0,
    );
    db2.close();
    resetSqliteQueryCache();

    const next = await parseCindyIncremental(seeded.cursors, SINCE);
    assert.equal(next.result.eventsParsed, 1);
    assert.equal(Object.keys(next.cursors.cindy?.rows ?? {}).length, 1);
    assert.match(Object.keys(next.cursors.cindy?.rows ?? {})[0]!, /gpt-5\.1-codex\|codex$/);
  });
});

test('parseCindyIncremental keeps cursor rows when one of several databases is temporarily unreadable', async () => {
  const { dbPath: dbA, db: dbAHandle } = await createFixtureDb('tud-cindy-multi-');
  const dir = join(dbA, '..');
  const dbB = join(dir, 'cindy-owner-b.db');
  const dbBHandle = new DatabaseSync(dbB);
  const schema = `CREATE TABLE daily_token_attribution (
    day TEXT NOT NULL,
    provider TEXT NOT NULL,
    billing_source TEXT NOT NULL,
    model TEXT NOT NULL,
    harness TEXT NOT NULL DEFAULT 'unknown',
    input_tokens INTEGER NOT NULL,
    output_tokens INTEGER NOT NULL,
    cache_read_tokens INTEGER NOT NULL,
    cache_create_tokens INTEGER NOT NULL,
    PRIMARY KEY(day, provider, billing_source, model, harness)
  );`;
  dbBHandle.exec(schema);
  dbAHandle.prepare('INSERT INTO daily_token_attribution VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run(
    '2026-12-18', 'openai', 'api', 'gpt-5.1-codex', 'codex', 100, 0, 0, 0,
  );
  dbAHandle.close();
  dbBHandle.prepare('INSERT INTO daily_token_attribution VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run(
    '2026-12-18', 'openai', 'api', 'gpt-5.1-codex', 'codex', 200, 0, 0, 0,
  );
  dbBHandle.close();

  const backupB = join(await mkdtemp(join(tmpdir(), 'tud-cindy-backup-')), 'b.db');
  copyFileSync(dbB, backupB);

  await withCindyDb(dir, async () => {
    const first = await parseCindyIncremental({}, SINCE);
    assert.equal(first.result.eventsParsed, 2);
    const totalFirst = first.result.buckets.reduce((sum, b) => sum + b.input_tokens, 0);
    assert.equal(totalFirst, 300);
    assert.equal(Object.keys(first.cursors.cindy?.rows ?? {}).length, 2);

    // Second DB becomes unreadable (corrupt file): its cursor keys must survive.
    await rm(`${dbB}-wal`, { force: true });
    await rm(`${dbB}-shm`, { force: true });
    await writeFile(dbB, 'not a sqlite database');
    resetSqliteQueryCache();

    const during = await parseCindyIncremental(first.cursors, SINCE);
    assert.equal(during.result.eventsParsed, 0);
    assert.equal(during.result.buckets.length, 0);
    assert.equal(Object.keys(during.cursors.cindy?.rows ?? {}).length, 2);

    // DB recovers unchanged: nothing is re-emitted (no double counting).
    copyFileSync(backupB, dbB);
    resetSqliteQueryCache();

    const after = await parseCindyIncremental(during.cursors, SINCE);
    assert.equal(after.result.eventsParsed, 0);
    assert.equal(after.result.buckets.length, 0);
    assert.equal(Object.keys(after.cursors.cindy?.rows ?? {}).length, 2);

    // A later increment in the recovered DB is still picked up as a delta only.
    const dbB2 = new DatabaseSync(dbB);
    dbB2.prepare('UPDATE daily_token_attribution SET input_tokens = input_tokens + 50').run();
    dbB2.close();
    resetSqliteQueryCache();

    const increment = await parseCindyIncremental(after.cursors, SINCE);
    assert.equal(increment.result.eventsParsed, 1);
    assert.equal(increment.result.buckets[0]!.input_tokens, 50);
  });
});

test('parseCindyIncremental keeps usage of the UTC day containing statsSince', async () => {
  const { dbPath, db } = await createFixtureDb();
  const insert = db.prepare('INSERT INTO daily_token_attribution VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)');
  insert.run('2026-12-17', 'openai', 'api', 'gpt-5.1-codex', 'codex', 10, 0, 0, 0);
  insert.run('2026-12-18', 'openai', 'api', 'gpt-5.1-codex', 'codex', 20, 0, 0, 0);
  db.close();

  await withCindyDb(dbPath, async () => {
    const { result, cursors } = await parseCindyIncremental({}, '2026-12-18T10:15:00.000Z');
    // 12-17 is entirely before the window → baseline only; 12-18 overlaps the window.
    assert.equal(result.eventsParsed, 1);
    assert.equal(result.buckets.length, 1);
    // The bucket stays at UTC midnight so the key is stable across window changes.
    assert.equal(result.buckets[0]!.hour_start, '2026-12-18T00:00:00.000Z');
    assert.equal(result.buckets[0]!.input_tokens, 20);
    // The earlier day still built its baseline.
    assert.equal(Object.keys(cursors.cindy?.rows ?? {}).length, 2);
  });
});

test('Cindy boundary-day bucket loads for a mid-day floor and is not double counted after range expansion', async () => {
  const { dbPath, db } = await createFixtureDb('tud-cindy-window-');
  db.prepare('INSERT INTO daily_token_attribution VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run(
    '2026-09-21', 'openai', 'api', 'gpt-5.1-codex', 'codex', 100, 0, 0, 0,
  );
  db.close();

  const dataDir = await mkdtemp(join(tmpdir(), 'tud-cindy-data-'));
  const floor = '2026-09-21T03:22:00.000Z';
  await withCindyDb(dbPath, async () => {
    const first = await parseCindyIncremental({}, floor);
    assert.equal(first.result.buckets.length, 1);
    await appendBuckets(dataDir, first.result.buckets);

    // The day bucket at UTC midnight precedes the mid-day floor but must still load.
    const loaded = await loadRecentBuckets(dataDir, floor);
    assert.equal(loaded.length, 1);
    assert.equal(loaded[0]!.input_tokens, 100);

    // Widening the range moves the floor earlier and clears cursors: the rescan
    // re-emits the same bucket key, which replaces rather than adds.
    const earlier = '2016-01-01T00:00:00.000Z';
    const rescan = await parseCindyIncremental({}, earlier);
    assert.equal(rescan.result.buckets.length, 1);
    assert.equal(rescan.result.buckets[0]!.hour_start, '2026-09-21T00:00:00.000Z');
    await appendBuckets(dataDir, rescan.result.buckets);

    const after = await loadRecentBuckets(dataDir, earlier);
    assert.equal(after.length, 1);
    assert.equal(after.reduce((sum, row) => sum + row.input_tokens, 0), 100);
  });
});

test('cindyProfileDirs includes the global desktop userData directory (CindyGlobal)', () => {
  const home = join(tmpdir(), 'fake-cindy-home');
  const dirs = cindyProfileDirs({ HOME: home } as NodeJS.ProcessEnv);
  assert.ok(dirs.some((dir) => dir.endsWith('CindyGlobal')), `expected CindyGlobal in ${dirs.join(', ')}`);
  assert.ok(dirs.some((dir) => dir.endsWith('Cindy')));
  assert.ok(dirs.some((dir) => dir.endsWith(join('CindyHost', 'global'))));
  assert.ok(dirs.some((dir) => dir.endsWith(join('CindyHost', 'cn'))));
});

test('cindyDbPaths discovers databases in Cindy, CindyGlobal, CindyHost/global and legacy xdt-maker', async () => {
  const root = await mkdtemp(join(tmpdir(), 'tud-cindy-home-'));
  const dirs = [
    join(root, 'Cindy'),
    join(root, 'CindyGlobal'),
    join(root, 'CindyHost', 'global'),
    join(root, 'xdt-maker'),
  ];
  for (const dir of dirs) {
    mkdirSync(dir, { recursive: true });
    const db = new DatabaseSync(join(dir, dir.endsWith('xdt-maker') ? 'xdt-maker-owner.db' : 'cindy-owner.db'));
    db.close();
  }
  // Lock files are ignored.
  await writeFile(join(root, 'CindyGlobal', 'cindy-owner.lock.db'), '');

  const prevDb = process.env.AI_USAGE_CINDY_DB;
  const prevData = process.env.AI_USAGE_CINDY_DATA_DIR;
  const prevHost = process.env.CINDY_HOST_DATA_DIR;
  const prevXdt = process.env.XDT_USER_DATA_DIR;
  delete process.env.AI_USAGE_CINDY_DB;
  delete process.env.AI_USAGE_CINDY_DATA_DIR;
  delete process.env.CINDY_HOST_DATA_DIR;
  delete process.env.XDT_USER_DATA_DIR;
  process.env.AI_USAGE_CINDY_DATA_DIR = dirs.join(',');
  try {
    const paths = cindyDbPaths();
    assert.equal(paths.length, 4);
    assert.ok(paths.some((p) => p.includes(join('CindyGlobal', 'cindy-owner.db'))));
    assert.ok(paths.some((p) => p.includes(join('Cindy', 'cindy-owner.db'))));
    assert.ok(paths.some((p) => p.includes(join('CindyHost', 'global', 'cindy-owner.db'))));
    assert.ok(paths.some((p) => p.includes(join('xdt-maker', 'xdt-maker-owner.db'))));
  } finally {
    if (prevDb === undefined) delete process.env.AI_USAGE_CINDY_DB;
    else process.env.AI_USAGE_CINDY_DB = prevDb;
    if (prevData === undefined) delete process.env.AI_USAGE_CINDY_DATA_DIR;
    else process.env.AI_USAGE_CINDY_DATA_DIR = prevData;
    if (prevHost === undefined) delete process.env.CINDY_HOST_DATA_DIR;
    else process.env.CINDY_HOST_DATA_DIR = prevHost;
    if (prevXdt === undefined) delete process.env.XDT_USER_DATA_DIR;
    else process.env.XDT_USER_DATA_DIR = prevXdt;
  }
});

test('parseCindyIncremental returns empty result without Cindy data', async () => {
  await withCindyDb(join(tmpdir(), 'does-not-exist-cindy', 'cindy-none.db'), async () => {
    const { result } = await parseCindyIncremental({}, SINCE);
    assert.equal(result.eventsParsed, 0);
    assert.equal(result.buckets.length, 0);
  });
});

test('cindyDbPaths discovers all owner databases in a profile dir', async () => {
  const { dbPath } = await createFixtureDb();
  const dir = join(dbPath, '..');
  const db2 = new DatabaseSync(join(dir, 'cindy-owner-b.db'));
  db2.close();

  const prev = process.env.AI_USAGE_CINDY_DB;
  process.env.AI_USAGE_CINDY_DB = dir;
  try {
    const paths = cindyDbPaths();
    assert.equal(paths.length, 2);
    assert.ok(paths.some((p) => p.endsWith('cindy-owner-a.db')));
    assert.ok(paths.some((p) => p.endsWith('cindy-owner-b.db')));
  } finally {
    if (prev === undefined) delete process.env.AI_USAGE_CINDY_DB;
    else process.env.AI_USAGE_CINDY_DB = prev;
  }
});

test('Cindy is registered in the enabled tool catalog', () => {
  const cindy = TOOL_CATALOG.find((tool) => tool.key === 'cindy');
  assert.ok(cindy);
  assert.equal(cindy!.displayName, 'Cindy');
  assert.equal(cindy!.enabled, true);
});
