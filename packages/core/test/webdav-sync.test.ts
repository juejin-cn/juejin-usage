import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';

import {
  BucketStore,
  appendBuckets,
  buildWebDavUrl,
  createLocalApiApp,
  isTallyLocalOnly,
  maybeUploadAfterSync,
  parsePropfindXml,
  syncWebDav,
  testWebDavConnection,
  type QueueBucket,
  type TudConfig,
} from '../src/index.js';

function makeBucket(overrides: Partial<QueueBucket> = {}): QueueBucket {
  return {
    hour_start: '2026-12-26T02:00:00.000Z',
    source: 'claude',
    model: 'claude-sonnet-4',
    project: 'tally-usage',
    input_tokens: 600,
    output_tokens: 400,
    cached_input_tokens: 100,
    cache_creation_input_tokens: 50,
    reasoning_output_tokens: 0,
    total_tokens: 1000,
    conversation_count: 2,
    ...overrides,
  };
}

function makeConfig(dataDir: string, deviceId: string, deviceName: string): TudConfig {
  return {
    deviceId,
    statsSince: '2026-01-01T00:00:00.000Z',
    localCollectSince: '2026-01-01T00:00:00.000Z',
    hostname: deviceName,
    dataDir,
    juejin: {
      enabled: true,
      apiUrl: 'https://api.juejin.cn/aiusage_api',
      authMode: 'tbd',
      token: 'jau.fake-token',
    },
    webdav: {
      enabled: true,
      url: 'https://dav.example.com/dav',
      remotePath: 'tally-usage',
      username: 'alice',
      password: 'secret-app-password',
      autoSync: true,
      intervalMinutes: 10,
      deviceName,
    },
  };
}

/** Minimal in-memory WebDAV server implementing MKCOL, PROPFIND, PUT, GET + Basic Auth. */
function createMockWebDavFetch(expectedUser = 'alice', expectedPass = 'secret-app-password') {
  const dirs = new Set<string>(['/dav']);
  const files = new Map<string, string>();
  const expectedAuth = `Basic ${Buffer.from(`${expectedUser}:${expectedPass}`).toString('base64')}`;
  let putCount = 0;

  const normalize = (p: string) => decodeURIComponent(p).replace(/\/+$/, '') || '/';

  const fetchMock: typeof fetch = async (input, init) => {
    const reqUrl = new URL(String(input));
    const method = (init?.method ?? 'GET').toUpperCase();
    const headers = new Headers(init?.headers);
    if (headers.get('authorization') !== expectedAuth) {
      return new Response('Unauthorized', { status: 401 });
    }

    const path = normalize(reqUrl.pathname);

    if (method === 'MKCOL') {
      if (dirs.has(path)) return new Response('', { status: 405 });
      const parent = path.slice(0, path.lastIndexOf('/')) || '/';
      if (!dirs.has(parent)) return new Response('Conflict', { status: 409 });
      dirs.add(path);
      return new Response('', { status: 201 });
    }

    if (method === 'PUT') {
      const parent = path.slice(0, path.lastIndexOf('/')) || '/';
      if (!dirs.has(parent)) return new Response('Conflict', { status: 409 });
      files.set(path, String(init?.body ?? ''));
      putCount += 1;
      return new Response('', { status: 201 });
    }

    if (method === 'GET') {
      const body = files.get(path);
      if (body === undefined) return new Response('Not Found', { status: 404 });
      return new Response(body, { status: 200, headers: { etag: `"len-${body.length}"` } });
    }

    if (method === 'PROPFIND') {
      const depth = headers.get('depth') ?? '1';
      if (!dirs.has(path) && !files.has(path)) {
        return new Response('Not Found', { status: 404 });
      }
      const responses: string[] = [];
      const addResp = (href: string, isCol: boolean) => {
        responses.push(`<d:response>
          <d:href>${href}${isCol ? '/' : ''}</d:href>
          <d:propstat><d:prop>
            <d:resourcetype>${isCol ? '<d:collection/>' : ''}</d:resourcetype>
          </d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat>
        </d:response>`);
      };
      addResp(path, dirs.has(path));
      if (depth !== '0' && dirs.has(path)) {
        const prefix = path === '/' ? '/' : `${path}/`;
        for (const d of dirs) {
          if (d !== path && d.startsWith(prefix) && !d.slice(prefix.length).includes('/')) {
            addResp(d, true);
          }
        }
        for (const f of files.keys()) {
          if (f.startsWith(prefix) && !f.slice(prefix.length).includes('/')) {
            addResp(f, false);
          }
        }
      }
      const xml = `<?xml version="1.0" encoding="utf-8"?><d:multistatus xmlns:d="DAV:">${responses.join('')}</d:multistatus>`;
      return new Response(xml, { status: 207, headers: { 'content-type': 'application/xml' } });
    }

    return new Response('Method Not Allowed', { status: 405 });
  };

  return {
    fetchMock,
    dirs,
    files,
    getPutCount: () => putCount,
  };
}

describe('webdav-sync', () => {
  it('normalizes URLs and parses PROPFIND XML across namespaces', () => {
    assert.equal(
      buildWebDavUrl('https://dav.jianguoyun.com/dav/', '/tally-usage/../tally-usage/', ['devices', 'dev-1'], true),
      'https://dav.jianguoyun.com/dav/tally-usage/tally-usage/devices/dev-1/',
    );

    const xml = `<?xml version="1.0" encoding="utf-8"?>
      <D:multistatus xmlns:D="DAV:">
        <D:response>
          <D:href>/dav/tally-usage/devices/</D:href>
          <D:propstat><D:prop><D:resourcetype><D:collection/></D:resourcetype></D:prop></D:propstat>
        </D:response>
        <D:response>
          <D:href>/dav/tally-usage/devices/dev-a/</D:href>
          <D:propstat><D:prop><D:resourcetype><D:collection/></D:resourcetype></D:prop></D:propstat>
        </D:response>
        <D:response>
          <D:href>/dav/tally-usage/devices/dev-a/2026-12.jsonl</D:href>
          <D:propstat><D:prop><D:resourcetype/></D:prop></D:propstat>
        </D:response>
        <D:response>
          <D:href>https://dav.example.com/dav/tally-usage/devices/dev-b</D:href>
          <D:propstat><D:prop><D:resourcetype><D:collection/></D:resourcetype><D:getetag>"e1"</D:getetag></D:prop></D:propstat>
        </D:response>
      </D:multistatus>`;

    const entries = parsePropfindXml(xml, 'https://dav.example.com/dav/tally-usage/devices/');
    assert.deepEqual(
      entries.map((e) => ({ name: e.name, isCollection: e.isCollection })),
      [
        { name: 'dev-a', isCollection: true },
        { name: 'dev-b', isCollection: true },
      ],
    );
  });

  it('syncs two devices without overwriting overlapping half-hour buckets and skips unchanged uploads', async () => {
    const dirA = await mkdtemp(join(tmpdir(), 'tally-dav-a-'));
    const dirB = await mkdtemp(join(tmpdir(), 'tally-dav-b-'));
    const server = createMockWebDavFetch();

    try {
      const cfgA = makeConfig(dirA, '11111111-1111-4111-8111-111111111111', 'Work-PC');
      const cfgB = makeConfig(dirB, '22222222-2222-4222-8222-222222222222', 'Home-Mac');

      // Connection test before directory creation succeeds against /dav root
      const testOk = await testWebDavConnection(cfgA.webdav!, server.fetchMock);
      assert.equal(testOk.ok, true);
      assert.equal(testOk.directoryExists, false);

      const testBadAuth = await testWebDavConnection(
        { ...cfgA.webdav!, password: 'wrong' },
        server.fetchMock,
      );
      assert.equal(testBadAuth.ok, false);
      assert.equal(testBadAuth.status, 401);

      // Device A and Device B both work in the same half-hour on the same project/model
      await appendBuckets(dirA, [makeBucket({ input_tokens: 600, output_tokens: 400, total_tokens: 1000 })]);
      await appendBuckets(dirB, [
        makeBucket({ input_tokens: 300, output_tokens: 200, total_tokens: 500 }),
        makeBucket({
          hour_start: '2026-12-26T03:00:00.000Z',
          source: 'codex',
          model: 'gpt-5',
          input_tokens: 200,
          output_tokens: 100,
          total_tokens: 300,
        }),
      ]);

      // 1. Device A pushes its shard
      const resA1 = await syncWebDav(dirA, cfgA, { fetchFn: server.fetchMock });
      assert.equal(resA1.ok, true);
      assert.deepEqual(resA1.pushedMonths, ['2026-12']);
      assert.equal(resA1.pulledMonths.length, 0);

      // 2. Device B pushes its shard and pulls Device A
      const resB1 = await syncWebDav(dirB, cfgB, { fetchFn: server.fetchMock });
      assert.equal(resB1.ok, true);
      assert.deepEqual(resB1.pushedMonths, ['2026-12']);
      assert.deepEqual(resB1.pulledMonths, [{ deviceId: cfgA.deviceId, month: '2026-12' }]);
      assert.equal(resB1.remoteChanged, true);

      // 3. Device A syncs again: skips re-pushing unchanged 2026-12, pulls Device B
      const putsBefore = server.getPutCount();
      const resA2 = await syncWebDav(dirA, cfgA, { fetchFn: server.fetchMock });
      assert.equal(resA2.ok, true);
      assert.equal(resA2.pushedMonths.length, 0);
      assert.equal(server.getPutCount(), putsBefore);
      assert.deepEqual(resA2.pulledMonths, [{ deviceId: cfgB.deviceId, month: '2026-12' }]);
      assert.equal(resA2.remoteChanged, true);
      assert.equal(resA2.remoteDevices.length, 1);
      assert.equal(resA2.remoteDevices[0]!.deviceName, 'Home-Mac');

      // 4. BucketStore on Device A sums overlapping bucket (1000 + 500 = 1500) + unique bucket (300)
      const storeA = new BucketStore();
      await storeA.reload(dirA, cfgA.localCollectSince!, cfgA.deviceId);
      const rows = storeA.getRows();
      assert.equal(rows.length, 2);
      const shared = rows.find((r) => r.source === 'claude')!;
      const unique = rows.find((r) => r.source === 'codex')!;
      assert.equal(shared.total_tokens, 1500);
      assert.equal(shared.input_tokens, 900);
      assert.equal(shared.output_tokens, 600);
      assert.equal(unique.total_tokens, 300);

      // 5. Incremental local apply on Device A preserves Device B's 500 tokens
      storeA.apply([makeBucket({ input_tokens: 700, output_tokens: 500, total_tokens: 1200 })]);
      const updatedShared = storeA.getRows().find((r) => r.source === 'claude')!;
      assert.equal(updatedShared.total_tokens, 1700);
    } finally {
      await rm(dirA, { recursive: true, force: true });
      await rm(dirB, { recursive: true, force: true });
    }
  });

  it('masks passwords on /functions/tud-webdav-config and skips Juejin upload in Tally local-only mode', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'tally-dav-api-'));
    try {
      const cfg = makeConfig(dir, '33333333-3333-4333-8333-333333333333', 'Desk-PC');
      assert.equal(isTallyLocalOnly(), true);
      const uploadOutcome = await maybeUploadAfterSync(dir, cfg);
      assert.equal(uploadOutcome.status, 'skipped');

      const store = new BucketStore();
      const app = createLocalApiApp({
        dataDir: dir,
        getConfig: () => cfg,
        bucketStore: store,
      });

      const getRes = await app.request('/functions/tud-webdav-config');
      assert.equal(getRes.status, 200);
      const getJson = (await getRes.json()) as { success: boolean; data: Record<string, unknown> };
      assert.equal(getJson.success, true);
      assert.equal(getJson.data.hasPassword, true);
      assert.equal('password' in getJson.data, false);

      // PUT without password preserves existing password
      const putRes = await app.request('/functions/tud-webdav-config', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ deviceName: 'Renamed-PC', intervalMinutes: 15 }),
      });
      assert.equal(putRes.status, 200);
      assert.equal(cfg.webdav?.deviceName, 'Renamed-PC');
      assert.equal(cfg.webdav?.intervalMinutes, 15);
      assert.equal(cfg.webdav?.password, 'secret-app-password');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
