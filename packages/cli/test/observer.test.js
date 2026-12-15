import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { appendBuckets, writeRuntimeOwner, writeSyncDone } from '@juejin-opensource/jusage-core';

const bin = fileURLToPath(new URL('../bin/jusage.js', import.meta.url));

async function snapshot(home) {
  const files = {};
  for (const rel of await readdir(home, { recursive: true })) {
    const path = join(home, rel);
    const info = await stat(path);
    files[rel] = info.isDirectory() ? null : [info.mtimeMs, await readFile(path, 'utf8')];
  }
  return files;
}

test('observer rejects writes and follows desktop sync without modifying shared files', { timeout: 90_000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), 'jusage-observer-'));
  const home = join(root, 'home');
  const dir = join(home, '.ai-usage');
  const codex = join(home, '.codex');
  const env = {
    ...process.env, HOME: home, USERPROFILE: home, JUSAGE_CONFIG_HOME: join(home, 'identity'),
    CODEX_HOME: codex, AI_USAGE_CODEX_HOME: codex, TUD_PRICING_URL: 'http://127.0.0.1:1',
  };
  let child;
  async function stop() {
    if (!child?.pid || child.exitCode !== null || child.signalCode !== null) return;
    const exited = once(child, 'exit');
    child.kill();
    await exited;
  }
  t.after(async () => {
    await stop();
    await rm(root, { recursive: true, force: true });
  });
  await mkdir(home);
  if (process.platform === 'win32') {
    // Windows initializes Roaming on first use. PowerShell also caches startup
    // data in LOCALAPPDATA when checking the owner PID. Isolate that cache
    // outside the shared home so all application files remain under assertion.
    env.APPDATA = join(home, 'AppData', 'Roaming');
    env.LOCALAPPDATA = join(root, 'Local');
    await mkdir(env.APPDATA, { recursive: true });
    await mkdir(env.LOCALAPPDATA, { recursive: true });
  }
  await mkdir(dir);
  await writeRuntimeOwner({ pid: process.pid, kind: 'desktop' }, dir);
  const config = {
    deviceId: '550e8400-e29b-41d4-a716-446655440000', dataDir: dir,
    serverPort: 0, hostname: 'test', lastSyncAt: null,
    statsSince: new Date(Date.now() - 3 * 86_400_000).toISOString(),
    juejin: { enabled: false, apiUrl: 'http://127.0.0.1:1', authMode: 'tbd' },
  };
  await writeFile(join(dir, 'config.json'), JSON.stringify(config));
  const row = {
    hour_start: new Date(Date.now() - 86_400_000).toISOString(),
    source: 'codex', model: 'demo', project: 'demo', conversation_count: 1,
    input_tokens: 100, output_tokens: 0, cached_input_tokens: 0,
    cache_creation_input_tokens: 0, reasoning_output_tokens: 0, total_tokens: 100,
  };
  await appendBuckets(dir, [row]);
  const initial = await snapshot(home);
  child = spawn(process.execPath, [bin, 'start', '--host', '127.0.0.1'], {
    env, stdio: ['ignore', 'pipe', 'inherit'],
  });
  let url;
  for await (const line of createInterface({ input: child.stdout })) {
    const match = line.match(/面板: (http:\/\/127\.0\.0\.1:\d+)/);
    if (match) { url = match[1]; break; }
  }
  assert.ok(url, 'CLI did not start');
  const request = (path, options) => fetch(url + '/functions/tud-' + path, options);
  const data = async path => {
    const res = await request(path);
    assert.equal(res.status, 200);
    return (await res.json()).data;
  };
  assert.equal((await data('usage-summary')).totalTokens, 100);
  assert.equal((await data('config')).statsSince, config.statsSince);
  assert.equal((await data('config')).readOnly, true);
  assert.equal((await data('sync-status')).sources.cursor.status, 'ok');
  for (const [method, path] of [
    ['POST', 'trigger-sync'], ['POST', 'ensure-local-range'],
    ['PUT', 'config'], ['PUT', 'leaderboard-preference'], ['POST', 'calibrate-apply'],
  ]) {
    const res = await request(path, { method, body: '{"days":90}' });
    assert.equal(res.status, 403, path);
    assert.equal((await res.json()).message, 'OBSERVER_READ_ONLY');
  }
  for (const args of [['sync', '--source=codex'], ['upload', '--force']]) {
    await assert.rejects(promisify(execFile)(process.execPath, [bin, ...args], { env }),
      /桌面端正在负责同步和上报/);
  }
  const status = await promisify(execFile)(process.execPath, [bin, 'status'], { env });
  assert.match(status.stdout, /Runtime: .*pid/);
  assert.deepEqual(await snapshot(home), initial);

  // Only the simulated desktop writes. A nearby hook notification must not mask sync.done.
  await appendBuckets(dir, [{ ...row, input_tokens: 150, total_tokens: 150 }]);
  await writeFile(join(dir, 'cursors.json'), JSON.stringify({ cursor: { lastError: 'offline' } }));
  await writeSyncDone(dir);
  await writeFile(join(dir, 'notify.signal'), 'codex');
  const updated = await snapshot(home);
  for (let i = 0; i < 60 && (await data('usage-summary')).totalTokens !== 150; i++) await delay(100);
  assert.equal((await data('usage-summary')).totalTokens, 150);
  assert.equal((await data('sync-status')).sources.cursor.error, 'offline');
  assert.deepEqual(await snapshot(home), updated);

  // Follow the owner's migration and read fresh shard data without opening a write cache.
  await mkdir(join(dir, 'cursors'));
  const shard = join(dir, 'cursors', 'cursor.json');
  await writeFile(shard, JSON.stringify({ lastError: 'retry' }));
  assert.equal((await data('sync-status')).sources.cursor.error, 'retry');
  await writeFile(shard, '{}');
  const recovered = await snapshot(home);
  assert.equal((await data('sync-status')).sources.cursor.status, 'ok');
  await stop();
  assert.deepEqual(await snapshot(home), recovered);
});
