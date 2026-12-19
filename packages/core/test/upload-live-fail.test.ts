import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { appendBuckets } from '../src/queue/index.js';
import { drainBackfillRound, uploadToServer } from '../src/upload/client.js';
import {
  getUploadSlot,
  loadUploadStateFile,
  saveUploadStateFile,
  setUploadSlot,
} from '../src/upload/state.js';
import { uploadLogPath } from '../src/paths.js';
import type { QueueBucket, TudConfig } from '../src/types.js';

const DEVICE_ID = '550e8400-e29b-41d4-a716-446655440000';
const API_URL = 'https://example.invalid';

function configFor(dir: string): TudConfig {
  return {
    deviceId: DEVICE_ID,
    statsSince: '2026-01-01T00:00:00.000Z',
    hostname: 'test',
    dataDir: dir,
    juejin: {
      enabled: true,
      apiUrl: API_URL,
      authMode: 'tbd',
      token: 'user-token-not-device',
    },
  };
}

function recentHourIso(): string {
  const d = new Date();
  d.setUTCMinutes(0, 0, 0);
  return d.toISOString();
}

function liveBucket(hourStart: string): QueueBucket {
  return {
    hour_start: hourStart,
    source: 'claude',
    model: 'claude-opus-4-6',
    project: '',
    input_tokens: 100,
    output_tokens: 20,
    cached_input_tokens: 0,
    cache_creation_input_tokens: 0,
    reasoning_output_tokens: 0,
    total_tokens: 120,
    conversation_count: 1,
  };
}

test('live post failure enqueues backfill and sets needsFullScan', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'tud-upload-live-fail-'));
  const hour = recentHourIso();
  const bucket = liveBucket(hour);
  const originalFetch = globalThis.fetch;

  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes('tud-sync-status')) {
      return new Response(
        JSON.stringify({
          success: true,
          data: {
            lastUploadAt: '2026-08-01T00:00:00.000Z',
            ingestMinOccurredAt: '2026-01-01T00:00:00.000Z',
          },
        }),
      );
    }
    if (url.includes('/v1/model-usage/reports')) {
      return new Response('gateway timeout', { status: 504 });
    }
    return new Response('not found', { status: 404 });
  }) as typeof fetch;

  try {
    await appendBuckets(dir, [bucket]);
    await saveUploadStateFile(
      dir,
      setUploadSlot(
        { version: 2, remotes: {} },
        API_URL,
        DEVICE_ID,
        {
          buckets: {
            'claude||other|2026-08-01T00:00:00.000Z': 'deadbeefdeadbeef',
          },
          backfill: { items: [], enqueuedSince: '2026-01-01T00:00:00.000Z' },
        },
      ),
    );

    await assert.rejects(
      () =>
        uploadToServer(dir, configFor(dir), {
          recentBuckets: [bucket],
          skipDrain: true,
        }),
      /504|gateway|上报|HTTP/i,
    );

    const slot = getUploadSlot(await loadUploadStateFile(dir), API_URL, DEVICE_ID);
    assert.equal(slot.needsFullScan, true);
    assert.ok((slot.backfill?.items.length ?? 0) >= 1);
    assert.ok(
      slot.backfill?.items.some((item) => item.key.includes(hour.slice(0, 13))),
    );

    const log = await readFile(uploadLogPath(dir), 'utf8');
    assert.match(log, /live_failed_enqueued_backfill/);
  } finally {
    globalThis.fetch = originalFetch;
    await rm(dir, { recursive: true, force: true });
  }
});

test('needsFullScan forces full scan even when recentBuckets is empty', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'tud-upload-needs-full-'));
  const hour = recentHourIso();
  const bucket = liveBucket(hour);
  const originalFetch = globalThis.fetch;
  let reportPosts = 0;

  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes('tud-sync-status')) {
      return new Response(
        JSON.stringify({
          success: true,
          data: {
            lastUploadAt: '2026-08-01T00:00:00.000Z',
            ingestMinOccurredAt: '2026-01-01T00:00:00.000Z',
          },
        }),
      );
    }
    if (url.includes('/v1/model-usage/reports')) {
      reportPosts += 1;
      return new Response(
        JSON.stringify({
          success: true,
          data: {
            accepted_count: 1,
            duplicate_count: 0,
            report_id: 'r1',
          },
        }),
      );
    }
    return new Response('not found', { status: 404 });
  }) as typeof fetch;

  try {
    await appendBuckets(dir, [bucket]);
    await saveUploadStateFile(
      dir,
      setUploadSlot(
        { version: 2, remotes: {} },
        API_URL,
        DEVICE_ID,
        {
          buckets: {
            'claude||other|2026-08-01T00:00:00.000Z': 'deadbeefdeadbeef',
          },
          backfill: { items: [], enqueuedSince: '2026-01-01T00:00:00.000Z' },
          needsFullScan: true,
        },
      ),
    );

    const result = await uploadToServer(dir, configFor(dir), {
      recentBuckets: [],
      skipDrain: true,
    });
    assert.ok(result);
    assert.ok(reportPosts >= 1);
    assert.ok((result?.uploaded ?? 0) + (result?.accepted ?? 0) >= 0);

    const slot = getUploadSlot(await loadUploadStateFile(dir), API_URL, DEVICE_ID);
    assert.ok(!slot.needsFullScan);
  } finally {
    globalThis.fetch = originalFetch;
    await rm(dir, { recursive: true, force: true });
  }
});

for (const [size, accepted] of [[1, 0], [2, 1], [501, 500]] as const) {
  test(`live upload keeps unconfirmed batch pending (${accepted}/${size}) and retries it`, async t => {
    const dir = await mkdtemp(path.join(tmpdir(), 'tud-unconfirmed-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const config = configFor(dir);
    const rows = Array.from({ length: size }, (_, i) => ({
      ...liveBucket(recentHourIso()), model: `model-${i}`,
    }));
    await appendBuckets(dir, rows);
    const posts: number[] = [];
    let remaining: number = accepted;
    let retry = false;
    t.mock.method(globalThis, 'fetch', async (_url: unknown, init?: RequestInit) => {
      if (init?.method !== 'POST') return Response.json({ success: true, data: {
        ingestMinOccurredAt: config.statsSince, lastUploadAt: recentHourIso(),
      } });
      const count = JSON.parse(String(init.body)).events.length;
      posts.push(count);
      const n = Math.min(remaining, count);
      remaining -= n;
      return Response.json({ success: true, data: retry
        ? { accepted_count: 1, duplicate_count: count - 1 }
        : { accepted_count: n, duplicate_count: 0 } });
    });
    const state = async () => getUploadSlot(await loadUploadStateFile(dir), API_URL, DEVICE_ID);
    await assert.rejects(uploadToServer(dir, config, { skipDrain: true }), /上报/);
    const pending = size === 501 ? 1 : size;
    const slot = await state();
    assert.equal(Object.keys(slot.buckets).length, size - pending);
    assert.equal(slot.backfill?.items.length, pending);
    if (size === 2) {
      // A partial response during backfill must not consume the pending keys either.
      remaining = 1;
      await drainBackfillRound(dir, config);
      assert.equal((await state()).backfill?.items.length, pending);
    }
    retry = true;
    await drainBackfillRound(dir, config, { nowMs: Date.now() + 60_000 });
    assert.equal(posts.at(-1), pending);
    assert.equal((await state()).backfill?.items.length, 0);
    assert.equal(Object.keys((await state()).buckets).length, size);
  });
}

test('incremental uploads respect both the configured floor and rolling 90-day window', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'tud-floor-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const config = configFor(dir);
  const now = Date.parse(recentHourIso());
  const ago = (days: number) => new Date(now - days * 86_400_000).toISOString();
  config.statsSince = ago(120);
  const sent: string[] = [];
  t.mock.method(globalThis, 'fetch', async (_url: unknown, init?: RequestInit) => {
    if (init?.method !== 'POST') return Response.json({ success: true, data: {
      ingestMinOccurredAt: ago(90), lastUploadAt: recentHourIso(),
    } });
    const { events } = JSON.parse(String(init.body));
    for (const event of events) sent.push(event.occurred_at);
    return Response.json({ success: true, data: { accepted_count: events.length, duplicate_count: 0 } });
  });
  await saveUploadStateFile(dir, setUploadSlot({ version: 2, remotes: {} }, API_URL, DEVICE_ID, {
    buckets: { [`claude||old|${ago(100)}`]: 'old' },
    backfill: { items: [], enqueuedSince: ago(120) },
  }));
  for (const [floor, old] of [[120, 95], [1, 2]] as const) {
    config.statsSince = ago(floor);
    const rows = [liveBucket(ago(old)), liveBucket(ago(floor === 120 ? 0.5 : 0.25))];
    await appendBuckets(dir, rows);
    await uploadToServer(dir, config, { recentBuckets: rows, skipDrain: true });
    assert.deepEqual(sent.splice(0), [rows[1]!.hour_start]);
  }
});
