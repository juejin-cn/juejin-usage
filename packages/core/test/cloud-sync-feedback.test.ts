import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createLocalApiApp } from '../src/server/local-api.js';
import { BACKFILL_BATCH_LIMIT, BACKFILL_GAP_MS } from '../src/upload/backfill.js';
import { maybeUploadAfterSync, stopBackfillDrain, uploadToServer } from '../src/upload/client.js';
import { getUploadSlot, loadUploadStateFile } from '../src/upload/state.js';
import { appendBuckets } from '../src/queue/index.js';
import { runSync, BucketStore } from '../src/server/state.js';
import { createSyncRunner } from '../src/server/sync-on-signal.js';
import type { TudConfig } from '../src/types.js';

function configFor(dir: string): TudConfig {
  return { dataDir: dir, deviceId: '550e8400-e29b-41d4-a716-446655440000', hostname: 'test',
    statsSince: '2026-01-01T00:00:00.000Z',
    juejin: { enabled: true, apiUrl: 'https://example.invalid', authMode: 'tbd', token: 'linked-user-token' } };
}

test('manual sync preserves local success and exposes skipped/failed/uploaded outcomes from shared runner', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'cloud-feedback-'));
  const originalFetch = globalThis.fetch;
  const config = configFor(dir);
  const runner = createSyncRunner({ dataDir: dir, getConfig: () => config,
    loadConfig: async () => ({ dir, config }), syncAllFn: async () => [] });
  const deps = { dataDir: dir, getConfig: () => config, bucketStore: new BucketStore(), runSyncViaRunner: runner.runSync };
  try {
    config.juejin.enabled = false;
    assert.equal((await runSync(deps)).cloudUpload.status, 'skipped');
    config.juejin.enabled = true;
    config.juejin.token = config.deviceId;
    assert.deepEqual(await maybeUploadAfterSync(dir, config), { status: 'skipped' });
    config.juejin.token = 'linked-user-token';
    await appendBuckets(dir, [{ hour_start: new Date().toISOString(), source: 'codex', model: 'gpt-5', project: '',
      input_tokens: 100, output_tokens: 20, cached_input_tokens: 0, cache_creation_input_tokens: 0,
      reasoning_output_tokens: 0, total_tokens: 120, conversation_count: 1 }]);
    globalThis.fetch = async () => new Response('unavailable', { status: 503 });
    const failed = await runSync(deps);
    assert.equal(failed.ok, true);
    assert.equal(failed.cloudUpload.status, 'failed');
    stopBackfillDrain();
    globalThis.fetch = async (input) => String(input).includes('tud-sync-status')
      ? Response.json({ success: true, data: { lastUploadAt: null, ingestMinOccurredAt: null } })
      : Response.json({ success: true, data: { accepted_count: 1, duplicate_count: 0, report_id: 'test' } });
    const retrying = await runSync(deps);
    assert.equal(retrying.ok, true);
    // Failed live events are owned by the asynchronous backfill worker.
    // The next sync may observe either side of its successful commit.
    assert.ok(['pending', 'uploaded'].includes(retrying.cloudUpload.status));
    stopBackfillDrain();
    // A fresh device queue has no older backfill left after its live upload.
    const cleanDir = await mkdtemp(join(tmpdir(), 'cloud-feedback-clean-'));
    try {
      const clean = configFor(cleanDir);
      await appendBuckets(cleanDir, [{ hour_start: new Date().toISOString(), source: 'codex', model: 'gpt-5', project: '',
        input_tokens: 100, output_tokens: 20, cached_input_tokens: 0, cache_creation_input_tokens: 0,
        reasoning_output_tokens: 0, total_tokens: 120, conversation_count: 1 }]);
      assert.equal((await maybeUploadAfterSync(cleanDir, clean)).status, 'uploaded');
    } finally { stopBackfillDrain(); await rm(cleanDir, { recursive: true, force: true }); }
    const legacy = await runSync({ ...deps, runSyncViaRunner: async () => [] });
    assert.equal(legacy.cloudUpload.status, 'unknown');
  } finally {
    stopBackfillDrain(); globalThis.fetch = originalFetch;
    await rm(dir, { recursive: true, force: true });
  }
});

test('turning off upload stops the remaining backfill batches', { timeout: 20_000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'cloud-cancel-'));
  t.after(async () => { stopBackfillDrain(dir); await rm(dir, { recursive: true, force: true, maxRetries: 3 }); });
  const config = configFor(dir);
  config.juejin.enabled = false;
  const start = Math.floor(Date.now() / 1_800_000) * 1_800_000;
  config.statsSince = new Date(start - 60 * 86_400_000).toISOString();
  const rows = Array.from({ length: BACKFILL_BATCH_LIMIT + 1 }, (_, index) => ({
    hour_start: new Date(start - (200 + index) * 1_800_000).toISOString(),
    source: 'codex', model: 'demo', project: '', input_tokens: 7, output_tokens: 0,
    cached_input_tokens: 0, cache_creation_input_tokens: 0, reasoning_output_tokens: 0,
    total_tokens: 7, conversation_count: 1,
  }));
  await appendBuckets(dir, rows);
  const batches: number[] = [];
  t.mock.method(globalThis, 'fetch', async (_url: unknown, init?: RequestInit) => {
    if (init?.method !== 'POST') {
      return Response.json({ success: true, data: {
        ingestMinOccurredAt: config.statsSince,
        lastUploadAt: batches.length ? new Date().toISOString() : null,
      } });
    }
    const count = JSON.parse(String(init.body)).events.length;
    batches.push(count);
    return Response.json({ success: true, data: { accepted_count: count, duplicate_count: 0 } });
  });
  const app = createLocalApiApp({ dataDir: dir, getConfig: () => config, bucketStore: new BucketStore() });
  const setEnabled = async (enabled: boolean) => {
    const res = await app.request('/functions/tud-config', {
      method: 'PUT', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ juejin: { enabled } }),
    });
    assert.equal(res.status, 200);
    assert.equal(config.juejin.enabled, enabled);
  };
  // Wait for the uploader to persist the batch, not just dispatch the request.
  const waitForCommit = async (count: number) => {
    for (let i = 0; i < 200; i++) {
      const slot = getUploadSlot(await loadUploadStateFile(dir), 'https://example.invalid', config.deviceId);
      if (Object.keys(slot.buckets).length === count) {
        assert.equal(slot.backfill?.items.length, rows.length - count);
        return;
      }
      await new Promise(r => setTimeout(r, 25));
    }
    assert.fail(`Expected ${count} committed buckets`);
  };
  await setEnabled(true);
  await waitForCommit(BACKFILL_BATCH_LIMIT);
  assert.deepEqual(batches, [BACKFILL_BATCH_LIMIT]);
  await setEnabled(false);
  await new Promise(r => setTimeout(r, BACKFILL_GAP_MS + 500));
  assert.deepEqual(batches, [BACKFILL_BATCH_LIMIT]);
  await setEnabled(true);
  await waitForCommit(rows.length);
  assert.deepEqual(batches, [BACKFILL_BATCH_LIMIT, 1]);
});

test('an automatic upload cannot retry a rate-limited batch after logout', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'cloud-logout-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const config = configFor(dir);
  let current = config;
  let posts = 0;
  await appendBuckets(dir, [{
    source: 'codex', model: 'demo', project: '', hour_start: new Date().toISOString(),
    input_tokens: 7, output_tokens: 0, cached_input_tokens: 0, cache_creation_input_tokens: 0,
    reasoning_output_tokens: 0, total_tokens: 7, conversation_count: 1,
  }]);
  t.mock.method(globalThis, 'fetch', async (_url: unknown, init?: RequestInit) => {
    if (init?.method !== 'POST') return Response.json({ success: true, data: {} });
    posts++;
    current = { ...config, juejin: { ...config.juejin, token: null } };
    return new Response(null, { status: 429, headers: { 'Retry-After': '0.01' } });
  });
  const result = await uploadToServer(dir, config, { getConfig: () => current, skipDrain: true });
  assert.equal(posts, 1);
  assert.equal(result, null);
});
