import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test, { type TestContext } from 'node:test';
import { loadConfig } from '../src/config.js';
import { appendBuckets, loadRecentBuckets } from '../src/queue/index.js';
import { syncCursor } from '../src/sync/index.js';

import {
  collectCursorSessionUserIds,
  normalizeCursorBillingItem,
  parseCursorCsv,
  parseCursorIncremental,
  recordsToBuckets,
  resetCursorCookieCache,
  resolveCursorBillingSinceMs,
  resolveCursorBillingUntilMs,
} from '../src/parsers/cursor.js';

const SAMPLE_CSV = `Date,Kind,Model,Max Mode,Input (w/ Cache Write),Input (w/o Cache Write),Cache Read,Output Tokens,Total Tokens,Cost
2026-07-09T10:15:00.000Z,Usage-based,claude-4-sonnet,No,1200,1000,500,800,3500,0.05
2026-07-09T10:45:00.000Z,Usage-based,gpt-4.1,No,300,200,100,150,750,0.01
`;

const SAMPLE_BILLING_ITEM = {
  billingItemId: '13dba27d-0000-4000-8000-000000000001',
  eventTime: '2026-12-10T03:43:46.022Z',
  product: 'cursor',
  chargeCategory: 'usage',
  usageType: 'included',
  usage: {
    'cache-write-text-tokens': '0',
    'cached-prompt-text-tokens': '46400',
    'completion-text-tokens': '312',
    'prompt-text-tokens': '1263',
  },
  pricing: { currency: 'USD', contracted: '0.0000000000' },
  displayExtras: { model: 'composer-2.5' },
  hasTokenMeters: true,
  totalTokens: '47975',
};

test('parseCursorCsv maps columns by header name', () => {
  const records = parseCursorCsv(SAMPLE_CSV);
  assert.equal(records.length, 2);
  assert.equal(records[0]!.model, 'claude-4-sonnet');
  assert.equal(records[0]!.inputTokens, 1000);
  assert.equal(records[0]!.cacheWriteTokens, 200);
  assert.equal(records[0]!.cacheReadTokens, 500);
  assert.equal(records[0]!.outputTokens, 800);
  assert.equal(records[0]!.costUsd, 0.05);
});

test('resolveCursorBillingSinceMs migrates without a hard-coded CSV cutover', () => {
  const now = Date.parse('2026-12-15T12:00:00.000Z');
  const migrationLookback = now - 365 * 24 * 60 * 60 * 1000;
  const recentFloor = '2026-10-01T00:00:00.000Z';
  // No watermark → up to 365d (covers breaks earlier than any one rumor date).
  assert.equal(resolveCursorBillingSinceMs(recentFloor, null, now), Date.parse(recentFloor));
  assert.equal(resolveCursorBillingSinceMs('2016-12-17T00:00:00.000Z', null, now), migrationLookback);
  assert.equal(resolveCursorBillingSinceMs('2026-06-01T00:00:00.000Z', null, now), Date.parse('2026-06-01T00:00:00.000Z'));
  // Watermark resume with 2h overlap (not lastRecordTimestamp).
  assert.equal(
    resolveCursorBillingSinceMs(recentFloor, '2026-11-15T00:00:00.000Z', now),
    Date.parse('2026-11-14T22:00:00.000Z'),
  );
  // Segmented until: at most two 30-day windows per sync.
  const since = Date.parse(recentFloor);
  assert.equal(
    resolveCursorBillingUntilMs(since, now),
    since + 2 * 30 * 24 * 60 * 60 * 1000,
  );
  assert.equal(
    resolveCursorBillingUntilMs(Date.parse('2026-12-14T00:00:00.000Z'), now),
    now,
  );
});

test('normalizeCursorBillingItem maps meters and spaced meter names', () => {
  const record = normalizeCursorBillingItem(SAMPLE_BILLING_ITEM);
  assert.ok(record);
  assert.equal(record!.model, 'composer-2.5');
  assert.equal(record!.inputTokens, 1263);
  assert.equal(record!.cacheReadTokens, 46400);
  assert.equal(record!.cacheWriteTokens, 0);
  assert.equal(record!.outputTokens, 312);
  assert.equal(record!.totalTokens, 47975);
  assert.equal(record!.date, '2026-12-10T03:43:46.022Z');

  const spaced = normalizeCursorBillingItem({
    ...SAMPLE_BILLING_ITEM,
    billingItemId: '13dba27d-0000-4000-8000-000000000002',
    usage: {
      'Prompt text tokens': '10',
      'Cached prompt text tokens': '20',
      'Cache write text tokens': '5',
      'Completion text tokens': '7',
    },
    totalTokens: '42',
  });
  assert.ok(spaced);
  assert.equal(spaced!.inputTokens, 10);
  assert.equal(spaced!.cacheReadTokens, 20);
  assert.equal(spaced!.cacheWriteTokens, 5);
  assert.equal(spaced!.outputTokens, 7);

  assert.equal(normalizeCursorBillingItem({ ...SAMPLE_BILLING_ITEM, product: 'other' }), null);
  assert.equal(
    normalizeCursorBillingItem({ ...SAMPLE_BILLING_ITEM, usage: {}, totalTokens: undefined }),
    null,
  );
});

test('parseCursorIncremental skips the remote fetch when lastSyncAt is fresh', async () => {
  const cursors = {
    cursor: { lastSyncAt: new Date().toISOString(), lastError: null },
  };
  const { result } = await parseCursorIncremental(cursors, '2026-01-01T00:00:00.000Z', {
    minFetchIntervalMs: 5 * 60_000,
  });
  assert.equal(result.skipped, true);
  assert.match(result.error ?? '', /节流/);
  // Throttling is not a failure: lastError must stay untouched.
  assert.equal(cursors.cursor.lastError, null);
});

test('parseCursorIncremental treats a response-body timeout as a skipped sync', async () => {
  const tempDir = mkdtempSync(join(tmpdir(), 'jusage-cursor-timeout-'));
  const stateDbPath = join(tempDir, 'state.vscdb');
  const header = Buffer.from(JSON.stringify({ alg: 'none' })).toString('base64url');
  const payload = Buffer.from(JSON.stringify({ sub: 'auth0|user_timeout' })).toString('base64url');
  const accessToken = `${header}.${payload}.sig`;
  const stateDb = new DatabaseSync(stateDbPath);
  stateDb.exec('CREATE TABLE ItemTable (key TEXT PRIMARY KEY, value TEXT)');
  stateDb.prepare('INSERT INTO ItemTable VALUES (?, ?)').run('cursorAuth/accessToken', accessToken);
  stateDb.close();

  const originalCursorStateDbPath = process.env.CURSOR_STATE_DB_PATH;
  const originalCursorFetchTimeoutMs = process.env.JUSAGE_CURSOR_FETCH_TIMEOUT_MS;
  const originalFetch = globalThis.fetch;
  const originalAbortSignalTimeout = AbortSignal.timeout;

  try {
    process.env.CURSOR_STATE_DB_PATH = stateDbPath;
    delete process.env.JUSAGE_CURSOR_FETCH_TIMEOUT_MS;
    resetCursorCookieCache();

    let observedTimeoutMs = 0;
    Object.defineProperty(AbortSignal, 'timeout', {
      configurable: true,
      value: (timeoutMs: number) => {
        observedTimeoutMs = timeoutMs;
        return new AbortController().signal;
      },
    });
    globalThis.fetch = async () =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.error(new DOMException('The operation was aborted due to timeout', 'TimeoutError'));
          },
        }),
        { status: 200 },
      );

    const firstAttempt = await parseCursorIncremental({}, '2026-01-01T00:00:00.000Z');
    assert.equal(observedTimeoutMs, 180_000);
    assert.equal(firstAttempt.result.skipped, true);
    assert.match(firstAttempt.result.error ?? '', /timeout/);

    process.env.JUSAGE_CURSOR_FETCH_TIMEOUT_MS = '240000';
    const configuredAttempt = await parseCursorIncremental({}, '2026-01-01T00:00:00.000Z');
    assert.equal(observedTimeoutMs, 240_000);
    assert.equal(configuredAttempt.result.skipped, true);
    assert.match(configuredAttempt.result.error ?? '', /timeout/);
  } finally {
    if (originalCursorStateDbPath === undefined) delete process.env.CURSOR_STATE_DB_PATH;
    else process.env.CURSOR_STATE_DB_PATH = originalCursorStateDbPath;
    if (originalCursorFetchTimeoutMs === undefined) delete process.env.JUSAGE_CURSOR_FETCH_TIMEOUT_MS;
    else process.env.JUSAGE_CURSOR_FETCH_TIMEOUT_MS = originalCursorFetchTimeoutMs;
    globalThis.fetch = originalFetch;
    Object.defineProperty(AbortSignal, 'timeout', {
      configurable: true,
      value: originalAbortSignalTimeout,
    });
    resetCursorCookieCache();
    rmSync(tempDir, { recursive: true, force: true });
  }
});

test('collectCursorSessionUserIds prefers the JWT subject over a stale CLI authId', () => {
  const header = Buffer.from(JSON.stringify({ alg: 'none' })).toString('base64url');
  const payload = Buffer.from(JSON.stringify({ sub: 'auth0|user_live' })).toString('base64url');
  const jwt = `${header}.${payload}.sig`;
  assert.deepEqual(collectCursorSessionUserIds(jwt, 'auth0|user_stale'), [
    'user_live',
    'auth0|user_live',
    'user_stale',
    'auth0|user_stale',
  ]);
});

test('recordsToBuckets aggregates into half-hour UTC buckets', () => {
  const records = parseCursorCsv(SAMPLE_CSV);
  const buckets = recordsToBuckets(records, '2026-01-01T00:00:00.000Z');
  assert.equal(buckets.length, 2);
  assert.equal(buckets[0]!.source, 'cursor');
  assert.equal(buckets[0]!.project, 'unknown');
  assert.equal(buckets[0]!.hour_start, '2026-07-09T10:00:00.000Z');
  assert.equal(buckets[1]!.hour_start, '2026-07-09T10:30:00.000Z');
  assert.equal(buckets[0]!.cache_creation_input_tokens, 200);
  assert.equal(buckets[0]!.cached_input_tokens, 500);
  assert.equal(buckets[0]!.reported_cost_usd, 0.05);
  assert.equal(buckets[1]!.reported_cost_usd, 0.01);
});

function writeEmptyCursorStateDb(dir: string): string {
  const stateDbPath = join(dir, 'User', 'globalStorage', 'state.vscdb');
  mkdirSync(join(dir, 'User', 'globalStorage'), { recursive: true });
  const stateDb = new DatabaseSync(stateDbPath);
  stateDb.exec('CREATE TABLE ItemTable (key TEXT PRIMARY KEY, value TEXT)');
  stateDb.close();
  return stateDbPath;
}

test('parseCursorIncremental skips cursor.com when Cursor is not logged in', async () => {
  const appDir = mkdtempSync(join(tmpdir(), 'jusage-cursor-logout-'));
  const stateDbPath = writeEmptyCursorStateDb(appDir);
  const originalState = process.env.CURSOR_STATE_DB_PATH;
  const originalFetch = globalThis.fetch;
  let fetched = false;
  try {
    process.env.CURSOR_STATE_DB_PATH = stateDbPath;
    globalThis.fetch = async () => {
      fetched = true;
      return new Response('nope', { status: 500 });
    };
    const { result } = await parseCursorIncremental({}, '2026-01-01T00:00:00.000Z');
    assert.equal(result.skipped, true);
    assert.equal(result.error, 'Cursor 未登录');
    assert.equal(fetched, false);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalState === undefined) delete process.env.CURSOR_STATE_DB_PATH;
    else process.env.CURSOR_STATE_DB_PATH = originalState;
    rmSync(appDir, { recursive: true, force: true });
  }
});

function writeCursorStateDbWithToken(dir: string, sub: string): string {
  const stateDbPath = join(dir, 'state.vscdb');
  const header = Buffer.from(JSON.stringify({ alg: 'none' })).toString('base64url');
  const payload = Buffer.from(JSON.stringify({ sub })).toString('base64url');
  const accessToken = `${header}.${payload}.sig`;
  const stateDb = new DatabaseSync(stateDbPath);
  stateDb.exec('CREATE TABLE ItemTable (key TEXT PRIMARY KEY, value TEXT)');
  stateDb.prepare('INSERT INTO ItemTable VALUES (?, ?)').run('cursorAuth/accessToken', accessToken);
  stateDb.close();
  return stateDbPath;
}

test('parseCursorIncremental prefers Billing V2 query-billing-items', async t => {
  t.mock.method(Date, 'now', () => Date.parse('2026-12-15T12:17:00Z'));
  const tempDir = mkdtempSync(join(tmpdir(), 'jusage-cursor-billing-'));
  const stateDbPath = writeCursorStateDbWithToken(tempDir, 'auth0|user_billing');
  const originalState = process.env.CURSOR_STATE_DB_PATH;
  const originalFetch = globalThis.fetch;
  const requested: string[] = [];

  try {
    process.env.CURSOR_STATE_DB_PATH = stateDbPath;
    resetCursorCookieCache();
    globalThis.fetch = async (input: RequestInfo | URL) => {
      const url = String(input);
      requested.push(url);
      assert.match(url, /\/api\/dashboard\/v2\/query-billing-items/);
      assert.doesNotMatch(url, /export-usage-events-csv/);
      return new Response(
        JSON.stringify({
          data: [SAMPLE_BILLING_ITEM],
          pagination: { hasMore: false },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    };

    const { result, cursors } = await parseCursorIncremental({}, '2026-12-01T00:00:00.000Z');
    assert.equal(result.skipped, undefined);
    assert.equal(result.eventsParsed, 1);
    assert.equal(result.buckets.length, 1);
    assert.equal(result.buckets[0]!.model, 'composer-2.5');
    assert.equal(result.buckets[0]!.input_tokens, 1263);
    assert.equal(result.buckets[0]!.cached_input_tokens, 46400);
    assert.equal(result.buckets[0]!.output_tokens, 312);
    assert.equal(cursors.cursor?.lastRecordTimestamp, '2026-12-10T03:43:46.022Z');
    assert.ok(cursors.cursor?.billingSyncedThrough);
    assert.ok(requested.length >= 1);

    // Second pass resumes from billingSyncedThrough (not lastRecordTimestamp).
    requested.length = 0;
    const watermark = cursors.cursor!.billingSyncedThrough!;
    await parseCursorIncremental(cursors, '2026-12-01T00:00:00.000Z');
    assert.ok(requested.length >= 1);
    const resumeUrl = new URL(requested[0]!);
    const resumeStart = Date.parse(resumeUrl.searchParams.get('startTime')!);
    assert.equal(resumeStart, Date.parse('2026-12-15T10:00:00Z'));
    assert.ok(resumeStart <= Date.parse(watermark) - 2 * 60 * 60 * 1000);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalState === undefined) delete process.env.CURSOR_STATE_DB_PATH;
    else process.env.CURSOR_STATE_DB_PATH = originalState;
    resetCursorCookieCache();
    rmSync(tempDir, { recursive: true, force: true });
  }
});

test('parseCursorIncremental falls back to CSV when Billing V2 is unavailable', async () => {
  const tempDir = mkdtempSync(join(tmpdir(), 'jusage-cursor-billing-fallback-'));
  const stateDbPath = writeCursorStateDbWithToken(tempDir, 'auth0|user_csv');
  const originalState = process.env.CURSOR_STATE_DB_PATH;
  const originalFetch = globalThis.fetch;
  const requested: string[] = [];

  try {
    process.env.CURSOR_STATE_DB_PATH = stateDbPath;
    resetCursorCookieCache();
    globalThis.fetch = async (input: RequestInfo | URL) => {
      const url = String(input);
      requested.push(url);
      if (url.includes('query-billing-items')) {
        return new Response(JSON.stringify({ availability: 'missing_team_id' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.includes('export-usage-events-csv')) {
        return new Response(SAMPLE_CSV, { status: 200 });
      }
      return new Response('nope', { status: 404 });
    };

    const { result } = await parseCursorIncremental({}, '2026-01-01T00:00:00.000Z');
    assert.equal(result.eventsParsed, 2);
    assert.equal(result.buckets.length, 2);
    assert.ok(requested.some((url) => url.includes('query-billing-items')));
    assert.ok(requested.some((url) => url.includes('export-usage-events-csv')));
  } finally {
    globalThis.fetch = originalFetch;
    if (originalState === undefined) delete process.env.CURSOR_STATE_DB_PATH;
    else process.env.CURSOR_STATE_DB_PATH = originalState;
    resetCursorCookieCache();
    rmSync(tempDir, { recursive: true, force: true });
  }
});

test('segmented Cursor backfill visits every day of a year without jumping to the last 90 days', () => {
  const now = Date.parse('2026-12-15T12:17:00Z');
  const floor = '2025-12-15T12:00:00Z';
  let through: string | null = null;
  let covered = Date.parse(floor) + 17 * 60_000;
  for (let i = 0; i < 8 && covered < now; i++) {
    const start = resolveCursorBillingSinceMs(floor, through, now)!;
    assert.ok(start <= covered, 'must resume at or before the last fetched end');
    const end = resolveCursorBillingUntilMs(start, now);
    assert.ok(end > covered);
    through = new Date(end).toISOString();
    covered = end;
  }
  assert.equal(covered, now);
});

async function cursorFixture(t: TestContext, since: string, csv?: string) {
  const dir = mkdtempSync(join(tmpdir(), 'jusage-cursor-sync-'));
  const previous = process.env.CURSOR_STATE_DB_PATH;
  t.after(() => {
    resetCursorCookieCache();
    if (previous == null) delete process.env.CURSOR_STATE_DB_PATH;
    else process.env.CURSOR_STATE_DB_PATH = previous;
    rmSync(dir, { recursive: true, force: true });
  });
  resetCursorCookieCache();
  process.env.CURSOR_STATE_DB_PATH = writeCursorStateDbWithToken(dir, 'auth0|user_fixture');
  const { config } = await loadConfig(dir);
  config.statsSince = config.localCollectSince = since;
  config.juejin.enabled = false;
  t.mock.method(Date, 'now', () => Date.parse('2026-12-15T12:17:00Z'));
  const data: typeof SAMPLE_BILLING_ITEM[] = [];
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL) => {
    if (csv != null) {
      return String(input).includes('query-billing-items')
        ? Response.json({ availability: 'missing_team_id' })
        : new Response(csv);
    }
    return Response.json({ data, pagination: { hasMore: false } });
  });
  return {
    dir, data,
    sync: () => syncCursor(dir, config),
    read: () => loadRecentBuckets(dir, since),
  };
}

function usageAt(eventTime: string, tokens: number) {
  return {
    ...SAMPLE_BILLING_ITEM, eventTime, billingItemId: eventTime,
    totalTokens: String(tokens),
    usage: {
      'prompt-text-tokens': String(tokens), 'cached-prompt-text-tokens': '0',
      'cache-write-text-tokens': '0', 'completion-text-tokens': '0',
    },
  };
}

test('replaying the two-hour overlap keeps both events in its first half hour', async t => {
  const f = await cursorFixture(t, '2026-12-01T00:00:00Z');
  f.data.push(usageAt('2026-12-15T10:05:00Z', 100), usageAt('2026-12-15T10:25:00Z', 50));
  await f.sync();
  assert.equal((await f.read())[0]!.total_tokens, 150);
  assert.equal((await f.sync()).bucketsWritten, 0);
  assert.equal((await f.read())[0]!.total_tokens, 150);
});

test('Cursor only retracts missing complete buckets inside the fetched interval, including cost', async t => {
  const f = await cursorFixture(t, '2026-09-16T12:00:00Z');
  const seed = (hour_start: string) => ({
    ...recordsToBuckets(parseCursorCsv(SAMPLE_CSV), '2026-01-01')[0]!,
    hour_start, reported_cost_usd: 1,
  });
  const stale = seed('2026-11-02T10:00:00.000Z');
  const earlierMonth = seed('2026-10-11T09:00:00.000Z');
  const boundary = seed('2026-11-15T12:00:00.000Z');
  const future = seed('2026-11-25T12:00:00.000Z');
  await appendBuckets(f.dir, [stale, earlierMonth, boundary, future]);
  f.data.push(usageAt('2026-11-01T12:05:00Z', 10));
  await f.sync();
  const rows = await f.read();
  const rowAt = (row: typeof stale) => rows.find(r => r.hour_start === row.hour_start);
  assert.deepEqual(rowAt(future), future);
  assert.deepEqual(rowAt(boundary), boundary);
  assert.equal(rowAt(earlierMonth)?.total_tokens, 0);
  assert.equal(rowAt(stale)?.total_tokens, 0);
  assert.equal(rowAt(stale)?.reported_cost_usd, 0);
});

test('Cursor leaves the open half hour intact when its events are not yet billed', async t => {
  const f = await cursorFixture(t, '2026-12-01T00:00:00Z');
  const open = {
    ...recordsToBuckets(parseCursorCsv(SAMPLE_CSV), '2026-01-01')[0]!,
    hour_start: '2026-12-15T12:00:00.000Z',
  };
  await appendBuckets(f.dir, [open]);
  f.data.push(usageAt('2026-12-15T11:30:00Z', 100));
  await f.sync();
  assert.deepEqual((await f.read()).find(row => row.hour_start === open.hour_start), open);
});

test('an empty Billing window still retracts stale complete buckets', async t => {
  const f = await cursorFixture(t, '2026-12-01T00:00:00Z');
  const stale = {
    ...recordsToBuckets(parseCursorCsv(SAMPLE_CSV), '2026-01-01')[0]!,
    hour_start: '2026-12-15T11:30:00.000Z',
    reported_cost_usd: 1,
  };
  const open = { ...stale, hour_start: '2026-12-15T12:00:00.000Z' };
  await appendBuckets(f.dir, [stale, open]);
  await f.sync();
  const rows = await f.read();
  assert.equal(rows.find(row => row.hour_start === stale.hour_start)?.total_tokens, 0);
  assert.equal(rows.find(row => row.hour_start === stale.hour_start)?.reported_cost_usd, 0);
  assert.deepEqual(rows.find(row => row.hour_start === open.hour_start), open);
});

test('a lagging open half hour cannot shrink usage already collected', async t => {
  const f = await cursorFixture(t, '2026-12-01T00:00:00Z');
  f.data.push(usageAt('2026-12-15T12:05:00Z', 100));
  await f.sync();
  assert.equal((await f.read()).find(row => row.hour_start === '2026-12-15T12:00:00.000Z')?.total_tokens, 100);
  f.data.length = 0;
  f.data.push(usageAt('2026-12-15T12:10:00Z', 20));
  await f.sync();
  assert.equal((await f.read()).find(row => row.hour_start === '2026-12-15T12:00:00.000Z')?.total_tokens, 100);
});

test('a partial CSV export cannot retract other Cursor history in the same month', async t => {
  const f = await cursorFixture(t, '2026-07-01T00:00:00Z', SAMPLE_CSV);
  const later = {
    ...recordsToBuckets(parseCursorCsv(SAMPLE_CSV), '2026-01-01')[0]!,
    hour_start: '2026-07-15T10:00:00.000Z',
  };
  await appendBuckets(f.dir, [later]);
  await f.sync();
  assert.deepEqual((await f.read()).find(row => row.hour_start === later.hour_start), later);
});

test('Cursor uses the new account on the first fetch after switching profiles', async t => {
  const f = await cursorFixture(t, '2026-12-01T00:00:00Z');
  const accounts: string[] = [];
  t.mock.method(globalThis, 'fetch', async (_input: unknown, init?: RequestInit) => {
    const cookie = new Headers(init?.headers).get('cookie') ?? '';
    accounts.push(cookie.includes('user_other') ? 'B' : 'A');
    return Response.json({ data: [], pagination: { hasMore: false } });
  });
  await f.sync();
  const other = join(f.dir, 'other');
  mkdirSync(other);
  process.env.CURSOR_STATE_DB_PATH = writeCursorStateDbWithToken(other, 'auth0|user_other');
  await f.sync();
  assert.deepEqual(accounts, ['A', 'B']);
});

test('unreadable Cursor token meters cannot retract history or advance the watermark', async t => {
  const f = await cursorFixture(t, '2026-12-01T00:00:00Z');
  const item = usageAt('2026-12-15T11:05:00Z', 100);
  f.data.push(item);
  await f.sync();
  const before = await f.read();
  const cursors = { cursor: { billingSyncedThrough: '2026-12-15T11:00:00.000Z' } };
  const prior = cursors.cursor.billingSyncedThrough;
  t.mock.method(globalThis, 'fetch', async () => Response.json({
    data: [usageAt('2026-12-15T11:35:00Z', 20), { ...item, usage: { 'future-tokens': '100' } }],
    pagination: { hasMore: false },
  }));
  const { result } = await parseCursorIncremental(cursors, '2026-12-01T00:00:00Z');
  assert.equal(result.skipped, true);
  assert.equal(cursors.cursor.billingSyncedThrough, prior);
  assert.equal((await f.sync()).bucketsWritten, 0);
  assert.deepEqual(await f.read(), before);
});

test('a model correction in the open Cursor interval replaces the old attribution once', async t => {
  const f = await cursorFixture(t, '2026-12-01T00:00:00Z');
  const row = usageAt('2026-12-15T12:05:00Z', 100);
  f.data.push({ ...row, displayExtras: { model: '' } });
  await f.sync();
  f.data[0] = row;
  await f.sync();
  const rows = await f.read();
  assert.equal(rows.reduce((n, b) => n + b.total_tokens, 0), 100);
  assert.equal(rows.find(b => b.model === row.displayExtras.model)?.total_tokens, 100);
  assert.equal((await f.sync()).bucketsWritten, 0);
});

test('Cursor filters individual events at a partial collect floor and reloads the first bucket', async t => {
  const f = await cursorFixture(t, '2026-12-15T10:17:00Z');
  f.data.push(usageAt('2026-12-15T10:04:00Z', 500), usageAt('2026-12-15T10:25:00Z', 100),
    usageAt('2026-12-15T10:31:00Z', 50));
  await f.sync();
  assert.deepEqual((await f.read()).map(b => b.total_tokens).sort((a, b) => a - b), [50, 100]);
  assert.equal((await f.sync()).bucketsWritten, 0);
});

test('a lagging Cursor model correction never combines two versions of the same request', async t => {
  const f = await cursorFixture(t, '2026-12-01T00:00:00Z');
  const time = '2026-12-15T12:05:00Z';
  const original = usageAt(time, 100);
  f.data.push({ ...original, displayExtras: { model: 'old' } });
  await f.sync();
  f.data[0] = usageAt(time, 30);
  await f.sync();
  assert.equal((await f.read()).reduce((sum, row) => sum + row.total_tokens, 0), 100);
  f.data[0] = original;
  f.data.push(usageAt('2026-12-15T12:10:00Z', 20));
  await f.sync();
  assert.equal((await f.read()).reduce((sum, row) => sum + row.total_tokens, 0), 120);
});

test('a non-usage product does not block valid Cursor records', async t => {
  const f = await cursorFixture(t, '2026-12-01T00:00:00Z');
  f.data.push({ ...SAMPLE_BILLING_ITEM, product: 'other' }, usageAt('2026-12-15T11:05:00Z', 100));
  const result = await f.sync();
  assert.equal(result.eventsParsed, 1);
  assert.equal((await f.read())[0]?.total_tokens, 100);
});
