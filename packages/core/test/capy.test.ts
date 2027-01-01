import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';

import { fetchCapyUsageBuckets } from '../src/parsers/capy.js';
import { syncCapy } from '../src/sync/index.js';
import { loadRecentBuckets } from '../src/queue/index.js';
import { bucketToIngestEvent } from '../src/upload/events.js';
import { findEnabledTool } from '../src/tool-catalog.js';
import type { TudConfig } from '../src/types.js';

const SINCE = '2026-12-01T00:00:00.000Z';
const NOW = new Date('2026-12-29T12:00:00.000Z');

function overrideEnv(t: TestContext, overrides: Record<string, string | undefined>): void {
  const previous = new Map<string, string | undefined>();
  for (const [key, value] of Object.entries(overrides)) {
    previous.set(key, process.env[key]);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  t.after(() => {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

test('Capy usage series maps hourly LLM items and paginates', async () => {
  const urls: string[] = [];
  const fetchImpl = (async (input: RequestInfo | URL) => {
    const url = String(input);
    urls.push(url);
    if (urls.length === 1) {
      return jsonResponse({
        currency: 'USD',
        items: [
          {
            start: '2026-12-29T10:00:00.000Z',
            end: '2026-12-29T11:00:00.000Z',
            dimensions: { itemType: 'llm', itemId: 'claude-opus-5-5', model: 'claude-opus-5-5', label: 'Opus' },
            llmDollars: 1.25,
            tokens: { inputTokens: 100, outputTokens: 20, cacheReadTokens: 50, cacheWriteTokens: 5 },
          },
          {
            start: '2026-12-29T10:00:00.000Z',
            dimensions: { itemType: 'machine', itemId: 'large' },
            tokens: { inputTokens: 999, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
          },
        ],
        cursor: 'next-page',
      });
    }
    return jsonResponse({
      currency: 'USD',
      items: [
        {
          start: '2026-12-29T11:00:00.000Z',
          end: '2026-12-29T12:00:00.000Z',
          dimensions: { itemType: 'llm', itemId: 'gpt-6', model: 'gpt-6' },
          llmDollars: 0.5,
          tokens: { inputTokens: 7, outputTokens: 3, cacheReadTokens: 0, cacheWriteTokens: 0 },
        },
      ],
      cursor: null,
    });
  }) as typeof fetch;

  const result = await fetchCapyUsageBuckets({
    apiKey: 'capy_test_key',
    sinceIso: SINCE,
    now: NOW,
    baseUrl: 'https://mock.capy.local/api/v1',
    fetchImpl,
  });
  assert.equal(urls.length, 2);
  assert.match(urls[0]!, /\/usage\/series\?/);
  assert.match(urls[0]!, /granularity=hour/);
  assert.match(urls[0]!, /groupBy=item/);
  assert.match(urls[1]!, /cursor=next-page/);
  assert.equal(result.itemsParsed, 2);
  assert.equal(result.buckets.length, 2);

  const opus = result.buckets.find((b) => b.model === 'claude-opus-5-5');
  assert.ok(opus);
  assert.equal(opus.source, 'capy');
  assert.equal(opus.collector, 'capy');
  assert.equal(opus.hour_start, '2026-12-29T10:00:00.000Z');
  assert.equal(opus.input_tokens, 45);
  assert.equal(opus.output_tokens, 20);
  assert.equal(opus.cached_input_tokens, 50);
  assert.equal(opus.cache_creation_input_tokens, 5);
  assert.equal(opus.total_tokens, 120);
  assert.equal(opus.reported_cost_usd, 1.25);
  assert.equal(opus.conversation_count, 0);

  const gpt = result.buckets.find((b) => b.model === 'gpt-6');
  assert.ok(gpt);
  assert.equal(gpt.hour_start, '2026-12-29T11:00:00.000Z');
  assert.equal(gpt.total_tokens, 10);

  assert.equal(findEnabledTool('capy')?.displayName, 'Capy');
  const event = bucketToIngestEvent(opus, '550e8400-e29b-41d4-a716-446655440000');
  assert.equal(event?.integration, 'capy');
  assert.equal(event?.collector, 'capy');
  assert.equal(event?.reported_cost_usd, 1.25);
});

test('Capy sync replaces the snapshot and drops stale buckets', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'jusage-capy-'));
  const previousFetch = globalThis.fetch;
  overrideEnv(t, { CAPY_API_KEY: 'capy_test_key', CAPY_API_BASE: 'https://mock.capy.local/api/v1', CAPY_SYNC_FORCE: '1' });
  t.after(async () => {
    globalThis.fetch = previousFetch;
    await rm(dir, { recursive: true, force: true });
  });
  const config: TudConfig = {
    deviceId: 'test-device',
    statsSince: SINCE,
    localCollectSince: SINCE,
    hostname: 'test',
    dataDir: dir,
    juejin: { enabled: false, apiUrl: '', authMode: 'test', token: null },
  };
  let items = [
    {
      start: '2026-12-29T10:00:00.000Z',
      dimensions: { itemType: 'llm', model: 'claude-opus-5-5' },
      llmDollars: 1.25,
      tokens: { inputTokens: 100, outputTokens: 20, cacheReadTokens: 0, cacheWriteTokens: 0 },
    },
  ];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = new URL(String(input));
    const granularity = url.searchParams.get('granularity');
    const fromMs = Date.parse(url.searchParams.get('from') ?? '');
    const toMs = Date.parse(url.searchParams.get('to') ?? '');
    const visible = items.filter((item) => {
      const startMs = Date.parse(item.start);
      if (granularity === 'day') return startMs >= fromMs && startMs < toMs;
      return granularity === 'hour' && startMs >= fromMs && startMs < toMs;
    });
    return jsonResponse({ currency: 'USD', items: visible, cursor: null });
  }) as typeof fetch;
  const first = await syncCapy(dir, config);
  assert.equal(first.bucketsWritten, 1);
  assert.equal(first.eventsParsed, 1);
  let rows = await loadRecentBuckets(dir, SINCE);
  assert.equal(rows.filter((r) => r.source === 'capy').length, 1);
  assert.equal(rows.find((r) => r.source === 'capy')?.total_tokens, 120);

  items = [
    {
      start: '2026-12-29T11:00:00.000Z',
      dimensions: { itemType: 'llm', model: 'gpt-6' },
      llmDollars: 0.5,
      tokens: { inputTokens: 7, outputTokens: 3, cacheReadTokens: 0, cacheWriteTokens: 0 },
    },
  ];
  const second = await syncCapy(dir, config);
  assert.equal(second.bucketsWritten, 2);
  rows = await loadRecentBuckets(dir, SINCE);
  const capyRows = rows.filter((r) => r.source === 'capy');
  assert.equal(capyRows.length, 2);
  const oldRow = capyRows.find((r) => r.hour_start === '2026-12-29T10:00:00.000Z');
  assert.equal(oldRow?.total_tokens, 0);
  const newRow = capyRows.find((r) => r.hour_start === '2026-12-29T11:00:00.000Z');
  assert.equal(newRow?.total_tokens, 10);
});

test('Capy splits a 90-day window into day and hour requests', async () => {
  const urls: string[] = [];
  const fetchImpl = (async (input: RequestInfo | URL) => {
    urls.push(String(input));
    return jsonResponse({ currency: 'USD', items: [], cursor: null });
  }) as typeof fetch;
  await fetchCapyUsageBuckets({
    apiKey: 'capy_test_key',
    sinceIso: '2026-09-30T12:00:00.000Z',
    now: NOW,
    baseUrl: 'https://mock.capy.local/api/v1',
    fetchImpl,
  });
  assert.equal(urls.length, 2);
  const dayUrl = new URL(urls[0]!);
  const hourUrl = new URL(urls[1]!);
  assert.equal(dayUrl.searchParams.get('granularity'), 'day');
  assert.equal(hourUrl.searchParams.get('granularity'), 'hour');
  const hourFrom = Date.parse(hourUrl.searchParams.get('from') ?? '');
  assert.ok(NOW.getTime() - hourFrom <= 31 * 24 * 60 * 60 * 1000);
  assert.equal(dayUrl.searchParams.get('to'), hourUrl.searchParams.get('from'));
});

test('Capy day buckets keep the official input-plus-output total', async () => {
  const fetchImpl = (async (input: RequestInfo | URL) => {
    const granularity = new URL(String(input)).searchParams.get('granularity');
    if (granularity !== 'day') return jsonResponse({ currency: 'USD', items: [], cursor: null });
    return jsonResponse({
      currency: 'USD',
      items: [
        {
          start: '2026-10-14T00:00:00.000Z',
          end: '2026-10-15T00:00:00.000Z',
          dimensions: { itemType: 'llm', model: 'anthropic/claude-opus-5-5' },
          billedDollars: 41.53,
          llmDollars: 41.22,
          tokens: {
            inputTokens: 9120455,
            outputTokens: 84210,
            cacheReadTokens: 8811020,
            cacheWriteTokens: 301877,
          },
        },
      ],
      cursor: null,
    });
  }) as typeof fetch;
  const result = await fetchCapyUsageBuckets({
    apiKey: 'capy_test_key',
    sinceIso: '2026-09-30T00:00:00.000Z',
    now: NOW,
    baseUrl: 'https://mock.capy.local/api/v1',
    fetchImpl,
  });
  assert.equal(result.buckets.length, 1);
  assert.equal(result.buckets[0]?.total_tokens, 9204665);
  assert.equal(result.buckets[0]?.input_tokens, 9120455 - 8811020 - 301877);
  assert.equal(result.buckets[0]?.reported_cost_usd, 41.53);
  assert.equal(result.buckets[0]?.hour_start, '2026-10-14T12:00:00.000Z');
});
