import test from 'node:test';
import assert from 'node:assert/strict';
import { receiveLogin, uploadAnnual } from '../dist/annual.js';
import { fetchRemoteUploadWatermark, postBatch } from '@juejin-opensource/jusage-core';

test('loopback accepts only valid callbacks and closes after success', async () => {
  let url;
  const opened = new Promise((resolve) => {
    url = resolve;
  });
  const login = receiveLogin(url);
  const target = new URL(await opened);
  assert.equal(target.searchParams.get('login_from_client'), 'cli');
  const base = 'http://127.0.0.1:' + target.searchParams.get('port');
  assert.equal((await fetch(base + '/?user_id=plain')).status, 400);
  assert.equal((await fetch(base + '/?user_id=jau.demo&cli_state=wrong')).status, 400);
  const reply = await fetch(
    base + '/?user_id=jau.demo&origin_user_id=42&cli_state=' + target.searchParams.get('cli_state'),
  );
  assert.equal(reply.status, 200);
  assert.ok(!(await reply.text()).includes('jau.demo'));
  assert.equal((await login).get('origin_user_id'), '42');
  await assert.rejects(fetch(base));
});

test('only annual requests opt into the extended ingest window', async (t) => {
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (url) => {
    requests.push(new URL(url).searchParams.get('annual'));
    return Response.json({ success: true, data: { accepted_count: 1 } });
  });
  for (const year of [undefined, 2026]) {
    await fetchRemoteUploadWatermark('https://example.org', 'test', 'device', year);
    await postBatch('https://example.org', 'test', 'device', [], year);
  }
  assert.deepEqual(requests, [null, null, '2026', '2026']);
});

import { mkdtemp, rm, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('annual upload merges queues, bounds the Shanghai year and batches stable IDs', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'annual-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const start = Date.parse('2025-12-31T16:00:00Z');
  const rows = Array.from({ length: 503 }, (_, i) => ({
    hour_start: new Date(start + (i - 1) * 3600000).toISOString(),
    source: 'codex',
    model: 'gpt-5',
    project: 'test',
    input_tokens: 1,
    output_tokens: 0,
    cached_input_tokens: 0,
    reasoning_output_tokens: 0,
    cache_creation_input_tokens: 0,
    total_tokens: 1,
    conversation_count: 1,
  }));
  rows.at(-1).hour_start = '2026-12-31T16:00:00.000Z';
  for (const dir of ['local', 'temp']) {
    await mkdir(join(root, dir, 'queue'), { recursive: true });
    await writeFile(
      join(root, dir, 'queue', '2026-01.jsonl'),
      rows.map((r) => JSON.stringify(r)).join('\n') + '\n',
    );
  }
  const batches = [];
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    assert.equal(new URL(url).searchParams.get('annual'), '2026');
    const { events } = JSON.parse(opts.body);
    batches.push(events);
    return Response.json({ success: true, data: { duplicate_count: events.length } });
  });
  for (let i = 0; i < 2; i++)
    await uploadAnnual(join(root, 'local'), join(root, 'temp'), 'https://example.org', 'test', 'device');
  assert.deepEqual(
    batches.map((b) => b.length),
    [500, 1, 500, 1],
  );
  assert.deepEqual(batches[0], batches[2]);
  assert.equal(batches[0][0].usage.input_tokens, 1);
});

import { submission, statsSchema } from '../dist/annual-schema.js';

test('annual submission rejects malformed or untrusted fields', () => {
  const insights = {
    title: '夜行者',
    keywords: ['一', '二', '三'],
    timeline: '模型',
    agents: '工具',
    heat: '活跃',
    auto: '占比',
    night: '夜晚',
  };
  const input = { snapshot: 'a'.repeat(64), insights };
  assert.ok(submission.safeParse(input).success);
  assert.ok(submission.safeParse({ ...input, insights: { ...insights, summary: '旧总结', message: '旧寄语' } }).success);
  for (const invalid of [
    { ...input, stats: {} },
    { ...input, userId: 'another' },
    { ...input, insights: { ...insights, night: ' ' } },
    { ...input, insights: { ...insights, title: '长'.repeat(17) } },
  ]) {
    assert.equal(submission.safeParse(invalid).success, false);
  }
  const dates = statsSchema(2027).shape.daily;
  assert.ok(dates.safeParse({ '2027-01-01': 1 }).success);
  assert.equal(dates.safeParse({ '2026-12-31': 1 }).success, false);
  assert.equal(dates.safeParse({ '2027-02-29': 1 }).success, false);
});
