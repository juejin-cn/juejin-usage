import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test, { type TestContext } from 'node:test';
import { parseTraeAccount, traeAccountRequest } from '../src/parsers/trae-account.js';
import { fetchTraeUsage, traeUsageBuckets } from '../src/parsers/trae-usage.js';
import { parseTraeIncremental } from '../src/parsers/trae.js';
import { replaceTraeSnapshot, syncTraeCnApi } from '../src/sync/trae-api.js';
import { syncTrae } from '../src/sync/index.js';
import { aggregateForIngest } from '../src/aggregate.js';
import { bucketToIngestEvent } from '../src/upload/events.js';
import { computeRowCost } from '../src/pricing/index.js';
import { appendBuckets, loadBucketsForRange } from '../src/queue/index.js';
import { pinHomeEnv } from './platform-fixtures.js';

const now = Date.parse('2026-11-05T12:00:00Z'), since = '2026-11-01T00:00:00.000Z';
const auth = { token: 'fixture-trae-token-never-a-real-secret', userId: 'fixture-cn-account', region: 'cn' };
const cnAccount = parseTraeAccount(auth, 'mainland')!;
const session = (id = 'session-cn-1', extra: Record<string, unknown> = {}, model = 'Claude Sonnet 4.5') => ({
  session_id: id,
  model_name: model,
  usage_time: now / 1000 - 3600,
  ...extra,
  extra_info: { input_token: 1000, output_token: 20, cache_read_token: 100, cache_write_token: 0 },
});
const withCost = (id?: string, model?: string) => session(id, { dollar_float: 0.2 }, model);

async function cnFixture(t: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), 'jusage-trae-cn-api-'));
  const cnHome = join(directory, 'trae-cn');
  const globalHome = join(directory, 'trae-global');
  await mkdir(join(cnHome, 'User', 'globalStorage'), { recursive: true });
  await mkdir(join(globalHome, 'User', 'globalStorage'), { recursive: true });
  const oldCn = process.env.TRAE_CN_HOME, oldGlobal = process.env.TRAE_HOME;
  process.env.TRAE_CN_HOME = cnHome;
  process.env.TRAE_HOME = globalHome;
  t.after(async () => {
    if (oldCn === undefined) delete process.env.TRAE_CN_HOME; else process.env.TRAE_CN_HOME = oldCn;
    if (oldGlobal === undefined) delete process.env.TRAE_HOME; else process.env.TRAE_HOME = oldGlobal;
    await rm(directory, { recursive: true, force: true });
  });
  const storage = join(cnHome, 'User', 'globalStorage', 'storage.json');
  const login = async (value: unknown) => writeFile(storage, JSON.stringify({ 'iCubeAuthInfo://icube.cloudide': value }));
  await login(auth);
  const dataDir = join(directory, 'data');
  await mkdir(dataDir, { recursive: true });
  return { directory, dataDir, login };
}

test('mainland account allows the CN usage endpoint on v1 while rejecting unrelated pay routes', async () => {
  let seen: { url: string; init?: RequestInit } | undefined;
  const response = await traeAccountRequest(cnAccount, 'query_user_usage_group_by_session', { page_num: 1 }, async (input, init) => {
    seen = { url: String(input), init };
    return Response.json({ total: 0, user_usage_group_by_sessions: [] });
  });
  assert.deepEqual(response, { total: 0, user_usage_group_by_sessions: [] });
  assert.equal(seen?.url, 'https://api.trae.cn/trae/api/v1/pay/query_user_usage_group_by_session');
  assert.equal(seen?.init?.redirect, 'error');
  assert.equal(new Headers(seen?.init?.headers).get('Authorization'), `Cloud-IDE-JWT ${auth.token}`);
  await assert.rejects(traeAccountRequest(cnAccount, 'user_current_entitlement_list', {}, async () => Response.json({})), /REGION_UNSUPPORTED/);
  await assert.rejects(traeAccountRequest(cnAccount, 'unknown_endpoint', {}, async () => Response.json({})), /REGION_UNSUPPORTED/);
});

test('CN usage buckets use the trae-cn-api collector, keep optional reported cost, and stay out of cloud ingest', () => {
  const priced = session('cn-priced', { dollar_float: 0.2 });
  const noCost = session('cn-no-cost');
  const [pricedRow] = traeUsageBuckets([priced], 0, now / 1000, 'trae-cn-api');
  assert.equal(pricedRow!.collector, 'trae-cn-api');
  assert.equal(pricedRow!.reported_cost_usd, 0.2);
  assert.equal(computeRowCost(pricedRow!), 0.2);
  const [freeRow] = traeUsageBuckets([session('cn-free', { dollar_float: 0 })], 0, now / 1000, 'trae-cn-api');
  assert.equal(computeRowCost(freeRow!), 0);
  const [estimatedRow] = traeUsageBuckets([noCost], 0, now / 1000, 'trae-cn-api');
  assert.equal(estimatedRow!.collector, 'trae-cn-api');
  assert.equal(estimatedRow!.reported_cost_usd, undefined);
  assert.ok(Number.isFinite(computeRowCost(estimatedRow!)));
  assert.equal(estimatedRow!.total_tokens, 1020);
  assert.equal(aggregateForIngest([pricedRow!]).length, 0);
  assert.equal(bucketToIngestEvent(estimatedRow!, 'device'), null);
  // International rows still require the vendor cost.
  assert.throws(() => traeUsageBuckets([noCost], 0, now / 1000), /FORMAT/);
  assert.throws(() => traeUsageBuckets([session('bad', { dollar_float: -1 })], 0, now / 1000, 'trae-cn-api'), /FORMAT/);
});

test('fetchTraeUsage routes mainland accounts to api.trae.cn with the CN collector', async () => {
  const rows = await fetchTraeUsage(cnAccount, since, { now, pageDelayMs: 0, fetcher: async (input, init) => {
    assert.equal(String(input), 'https://api.trae.cn/trae/api/v1/pay/query_user_usage_group_by_session');
    assert.equal(init?.redirect, 'error');
    assert.equal(new Headers(init?.headers).get('Authorization'), `Cloud-IDE-JWT ${auth.token}`);
    return Response.json({ total: 1, user_usage_group_by_sessions: [withCost()] });
  } });
  assert.equal(rows.length, 1);
  assert.equal(rows[0]!.collector, 'trae-cn-api');
  assert.equal(rows[0]!.reported_cost_usd, 0.2);
});

test('CN snapshots retract CN database rows without touching global collectors', () => {
  const [cnApi] = traeUsageBuckets([withCost('cn-api', 'cn-model')], 0, now / 1000, 'trae-cn-api');
  const [cnDb] = traeUsageBuckets([withCost('cn-db', 'cn-db-model')], 0, now / 1000, 'trae-cn-ide');
  const [globalApi] = traeUsageBuckets([withCost('global-api', 'global-model')], 0, now / 1000, 'trae-global-api');
  const [legacyGlobal] = traeUsageBuckets([withCost('legacy', 'legacy-model')], 0, now / 1000, 'trae-ide');
  const changes = replaceTraeSnapshot([cnDb!, globalApi!, legacyGlobal!], [cnApi!], since, 'mainland');
  assert.equal(changes.length, 2);
  assert.ok(changes.some(row => row.collector === 'trae-cn-ide' && row.total_tokens === 0));
  assert.ok(changes.some(row => row.collector === 'trae-cn-api' && row.total_tokens === 1020));
  assert.ok(!changes.some(row => row.collector === 'trae-global-api' || row.collector === 'trae-ide'));
  // Global snapshots still retract the legacy global database, never CN rows.
  const globalChanges = replaceTraeSnapshot([cnApi!, cnDb!, legacyGlobal!], [], since);
  assert.ok(globalChanges.every(row => row.collector !== 'trae-cn-api' && row.collector !== 'trae-cn-ide'));
  assert.ok(globalChanges.some(row => row.collector === 'trae-ide' && row.total_tokens === 0));
});

test('syncTraeCnApi persists its own snapshot, throttles polls, preserves failures, and replays without duplication', async t => {
  const { dataDir } = await cnFixture(t);
  let calls = 0, fail = false;
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL) => {
    assert.equal(String(input), 'https://api.trae.cn/trae/api/v1/pay/query_user_usage_group_by_session');
    calls++;
    if (fail) throw new Error('fixture outage');
    return Response.json({ user_usage_group_by_sessions: [withCost(), withCost('session-cn-2')], total: 2 });
  });
  const [legacyCn] = traeUsageBuckets([withCost('legacy', 'cn-legacy')], 0, now / 1000, 'trae-cn-ide');
  const [globalApi] = traeUsageBuckets([withCost('global', 'global-model')], 0, now / 1000, 'trae-global-api');
  await appendBuckets(dataDir, [{ ...legacyCn!, collector: 'trae-cn-ide' }, globalApi!]);
  const first = await syncTraeCnApi(dataDir, since, 60_000);
  assert.equal(first.ownsMainland, true);
  assert.equal(first.result.bucketsWritten, 2);
  assert.equal(first.result.error, undefined);
  const queued = await loadBucketsForRange(dataDir, since);
  assert.equal(queued.filter(row => row.collector === 'trae-cn-api').reduce((sum, row) => sum + row.total_tokens, 0), 2040);
  assert.equal(queued.filter(row => row.collector === 'trae-cn-ide').reduce((sum, row) => sum + row.total_tokens, 0), 0);
  assert.equal(queued.filter(row => row.collector === 'trae-global-api').reduce((sum, row) => sum + row.total_tokens, 0), 1020);
  const second = await syncTraeCnApi(dataDir, since, 60_000);
  assert.equal(second.result.skipped, true);
  assert.equal(calls, 1);
  fail = true;
  const bad = await syncTraeCnApi(dataDir, since);
  assert.ok(bad.result.error?.includes('Trae 国内版'));
  assert.equal(bad.result.bucketsWritten, 0);
  const state = await readFile(join(dataDir, 'trae-cn-usage-state.json'), 'utf8');
  assert.ok(!state.includes(auth.token));
  await assert.rejects(readFile(join(dataDir, 'trae-usage-state.json'), 'utf8'));
});

test('CN account switches retract only the previous CN snapshot after a complete success', async t => {
  const { dataDir, login } = await cnFixture(t);
  let prompt = 1000;
  t.mock.method(globalThis, 'fetch', async () => Response.json({
    total: 1,
    user_usage_group_by_sessions: [{ ...session('session-cn', { dollar_float: 0.1 }), extra_info: { input_token: prompt, output_token: 20, cache_read_token: 0, cache_write_token: 0 } }],
  }));
  await syncTraeCnApi(dataDir, since);
  await login({ ...auth, userId: 'replacement-cn-account' });
  prompt = 2000;
  await syncTraeCnApi(dataDir, since);
  const rows = await loadBucketsForRange(dataDir, since);
  assert.equal(rows.filter(row => row.collector === 'trae-cn-api').reduce((sum, row) => sum + row.total_tokens, 0), 2020);
  assert.equal((await syncTraeCnApi(dataDir, since, 60_000)).result.skipped, true);
});

test('parseTraeIncremental and syncTrae skip the CN database once CN official usage owns it', async t => {
  const { directory, dataDir } = await cnFixture(t);
  const restoreEnv = pinHomeEnv(directory);
  t.after(restoreEnv);
  const plain = join(directory, 'plain-cn.db');
  const db = new DatabaseSync(plain);
  db.exec('CREATE TABLE chat_turn (id TEXT PRIMARY KEY, context TEXT, created_at TEXT, project_path TEXT)');
  db.prepare('INSERT INTO chat_turn (id, context, created_at, project_path) VALUES (?, ?, ?, ?)').run(
    'turn-1',
    JSON.stringify({ token_usage: { prompt_tokens: 100, completion_tokens: 20 }, persist_user_message_context: { model_info: { config_name: 'kimi-k2.5' } } }),
    '2026-11-05T10:00:00.000Z',
    '/Users/me/proj',
  );
  db.close();
  process.env.TRAE_DECRYPTED_DB_TRAE_CN_IDE = plain;
  t.after(() => { delete process.env.TRAE_DECRYPTED_DB_TRAE_CN_IDE; });
  const skipped = await parseTraeIncremental({}, since, { dataDir, skipMainland: true });
  assert.equal(skipped.result.eventsParsed, 0);
  assert.equal(skipped.result.filesProcessed, 0);
  const parsed = await parseTraeIncremental({}, since, { dataDir });
  assert.equal(parsed.result.eventsParsed, 1);
  assert.equal(parsed.result.buckets[0]!.collector, 'trae-cn-ide');
  t.mock.method(globalThis, 'fetch', async () => Response.json({ total: 1, user_usage_group_by_sessions: [withCost()] }));
  const sync = await syncTrae(dataDir, {
    deviceId: 'test', dataDir, hostname: 'test', statsSince: since,
    juejin: { enabled: false, apiUrl: '', authMode: 'device', token: null },
  });
  assert.equal(sync.error, undefined);
  assert.ok(sync.writtenBuckets.some(row => row.collector === 'trae-cn-api' && row.total_tokens === 1020));
  assert.ok(sync.writtenBuckets.every(row => row.collector !== 'trae-cn-ide'));
});
