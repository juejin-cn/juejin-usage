import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';

import { cindyDbPaths, parseCindyIncremental } from '../src/parsers/cindy.js';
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

test('parseCindyIncremental reads daily_token_attribution and skips claude-code harness', async () => {
  const { dbPath, db } = await createFixtureDb();
  const insert = db.prepare('INSERT INTO daily_token_attribution VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)');
  insert.run('2026-12-18', 'xd', 'cindy-ai', 'claude-sonnet-4-5', 'claude-code', 1000, 200, 50, 30);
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

test('parseCindyIncremental supports pre-harness schema and drops stale cursor keys', async () => {
  const { dbPath, db } = await createFixtureDb('tud-cindy-legacy-');
  // Recreate with the pre-0167 shape (no harness column).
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
    assert.equal(result.eventsParsed, 1);
    assert.equal(result.buckets[0]!.model, 'claude-sonnet-4-5');
    assert.equal(cursors.cindy?.rows[Object.keys(cursors.cindy!.rows)[0]!]?.last.input_tokens, 120);

    // A row that disappeared is pruned once the ledger returns other rows.
    const db2 = new DatabaseSync(dbPath);
    db2.exec('DELETE FROM daily_token_attribution');
    db2.prepare('INSERT INTO daily_token_attribution VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(
      '2026-12-18', 'openai', 'api', 'gpt-5.1-codex', 10, 5, 0, 0,
    );
    db2.close();
    resetSqliteQueryCache();

    const next = await parseCindyIncremental(cursors, SINCE);
    assert.equal(next.result.eventsParsed, 1);
    assert.equal(Object.keys(next.cursors.cindy?.rows ?? {}).length, 1);
    assert.match(Object.keys(next.cursors.cindy?.rows ?? {})[0]!, /gpt-5\.1-codex/);
  });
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
