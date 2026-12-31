import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import test from 'node:test';

import {
  createSyncRunner,
  readNotifySignalSource,
  watchRuntimeSignals,
} from '../src/server/sync-on-signal.js';
import { syncAll } from '../src/sync/index.js';
import type { TudConfig } from '../src/types.js';
import {
  isolateAgentHome,
  SEEDED_CLAUDE,
  SEEDED_CODEX,
  seedClaudeSession,
  seedCodexSession,
} from './platform-fixtures.js';

function baseConfig(dataDir: string): TudConfig {
  return {
    deviceId: '550e8400-e29b-41d4-a716-446655440000',
    statsSince: '2026-01-01T00:00:00.000Z',
    hostname: 'test',
    dataDir,
    juejin: {
      enabled: false,
      apiUrl: 'http://127.0.0.1:8787',
      authMode: 'tbd',
      token: null,
    },
    serverPort: 8452,
    lastSyncAt: null,
  };
}

test('readNotifySignalSource returns source from JSON payload', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ai-usage-signal-'));
  await writeFile(
    join(dir, 'notify.signal'),
    JSON.stringify({ ts: '2026-01-01T00:00:00Z', source: 'codex' }),
    'utf8',
  );
  assert.equal(await readNotifySignalSource(dir), 'codex');
});

test('readNotifySignalSource returns undefined when missing or invalid', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ai-usage-signal-'));
  assert.equal(await readNotifySignalSource(dir), undefined);

  await writeFile(join(dir, 'notify.signal'), 'not-json', 'utf8');
  assert.equal(await readNotifySignalSource(dir), undefined);

  await writeFile(
    join(dir, 'notify.signal'),
    JSON.stringify({ ts: '2026-01-01T00:00:00Z' }),
    'utf8',
  );
  assert.equal(await readNotifySignalSource(dir), undefined);
});

test('createSyncRunner poll/manual sync all sources without checking hooks', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ai-usage-sync-runner-'));
  const config = baseConfig(dir);
  const calls: Array<{ source: string | undefined; reason: string }> = [];

  const { runSync } = createSyncRunner({
    dataDir: dir,
    getConfig: () => config,
    loadConfig: async () => ({ dir, config }),
    syncAllFn: async (_dataDir, _cfg, source) => {
      calls.push({ source, reason: 'captured' });
      return [];
    },
  });

  // Poll path — used by CLI/Desktop setInterval; must not require hooks.
  await runSync('poll');
  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.source, undefined);

  // Manual path with explicit channel (jusage sync --source / trigger-sync).
  await runSync('manual', 'claude');
  assert.equal(calls.length, 2);
  assert.equal(calls[1]?.source, 'claude');

  await runSync('manual', 'codex');
  assert.equal(calls.length, 3);
  assert.equal(calls[2]?.source, 'codex');
});

test('createSyncRunner notify.signal respects source from payload', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ai-usage-sync-source-'));
  const config = baseConfig(dir);
  const sources: Array<string | undefined> = [];

  const { runSync } = createSyncRunner({
    dataDir: dir,
    getConfig: () => config,
    loadConfig: async () => ({ dir, config }),
    syncAllFn: async (_dataDir, _cfg, source) => {
      sources.push(source);
      return [];
    },
  });

  await writeFile(
    join(dir, 'notify.signal'),
    JSON.stringify({ ts: '2026-01-01T00:00:00Z', source: 'claude' }),
    'utf8',
  );
  const signalSource = await readNotifySignalSource(dir);
  await runSync('notify.signal', signalSource);
  assert.deepEqual(sources, ['claude']);

  await writeFile(
    join(dir, 'notify.signal'),
    JSON.stringify({ ts: '2026-01-01T00:00:01Z', source: 'codex' }),
    'utf8',
  );
  await runSync('notify.signal', await readNotifySignalSource(dir));
  assert.deepEqual(sources, ['claude', 'codex']);
});

test('syncAll with source=claude|codex only runs that channel', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ai-usage-sync-all-'));
  const config = baseConfig(dir);
  // Same sandbox as sync-staggered: without it this case parsed the real
  // ~/.claude and ~/.codex (~55s here) just to assert which channel ran.
  const home = await mkdtemp(join(tmpdir(), 'ai-usage-sync-all-home-'));
  const restoreEnv = isolateAgentHome(home);
  try {
    await seedClaudeSession(home);
    await seedCodexSession(home);

    const claudeOnly = await syncAll(dir, config, 'claude');
    assert.deepEqual(
      claudeOnly.map((r) => r.source),
      ['claude'],
    );
    // Filtering to one channel must still collect that channel's data — the
    // old assertion passed even when the round parsed nothing at all.
    assert.equal(claudeOnly[0]?.eventsParsed, SEEDED_CLAUDE.events);

    const codexOnly = await syncAll(dir, config, 'codex');
    assert.deepEqual(
      codexOnly.map((r) => r.source),
      ['codex'],
    );
    assert.equal(codexOnly[0]?.eventsParsed, SEEDED_CODEX.events);
  } finally {
    restoreEnv();
    await rm(dir, { recursive: true, force: true });
    await rm(home, { recursive: true, force: true });
  }
});

test('createSyncRunner coalesces overlapping poll and notify', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ai-usage-sync-busy-'));
  const config = baseConfig(dir);
  let active = 0;
  let maxActive = 0;
  let calls = 0;

  const { runSync, isBusy } = createSyncRunner({
    dataDir: dir,
    getConfig: () => config,
    loadConfig: async () => ({ dir, config }),
    syncAllFn: async () => {
      calls += 1;
      active += 1;
      maxActive = Math.max(maxActive, active);
      await new Promise((r) => setTimeout(r, 40));
      active -= 1;
      return [];
    },
  });

  const a = runSync('poll');
  assert.equal(isBusy(), true);
  const b = runSync('notify.signal', 'claude');
  await Promise.all([a, b]);
  assert.equal(calls, 1);
  assert.equal(maxActive, 1);
  assert.equal(isBusy(), false);
});

test('watchRuntimeSignals wrapRunSync covers notify.signal and direct runSync', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ai-usage-sync-wrap-'));
  const config = baseConfig(dir);
  const reasons: string[] = [];
  const { stop, runSync } = watchRuntimeSignals({
    dataDir: dir,
    getConfig: () => config,
    loadConfig: async () => ({ dir, config }),
    refreshFromDisk: async () => {},
    isOwner: () => true,
    syncAllFn: async () => [],
    wrapRunSync: (inner) => async (reason, source) => {
      reasons.push(reason);
      return inner(reason, source);
    },
  }, 20);
  try {
    await runSync('manual');
    await writeFile(join(dir, 'notify.signal'), JSON.stringify({ source: 'codex' }));
    const deadline = Date.now() + 2000;
    while (!reasons.includes('notify.signal') && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    assert.deepEqual(reasons, ['manual', 'notify.signal']);
  } finally {
    stop();
    await rm(dir, { recursive: true, force: true });
  }
});

test('watchRuntimeSignals runSyncOverride bypasses in-process createSyncRunner', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ai-usage-sync-override-'));
  const config = baseConfig(dir);
  const reasons: string[] = [];
  const { stop, runSync } = watchRuntimeSignals({
    dataDir: dir,
    getConfig: () => config,
    loadConfig: async () => ({ dir, config }),
    refreshFromDisk: async () => {},
    isOwner: () => true,
    runSyncOverride: async (reason) => {
      reasons.push(reason);
      return [];
    },
  });
  try {
    await runSync('poll');
    assert.deepEqual(reasons, ['poll']);
  } finally {
    stop();
  }
});

test('overlapping requests for distinct sources serialize and return their own results', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'sync-sources-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const config = baseConfig(dir);
  const calls: string[] = [];
  let running = false;
  const { runSync } = createSyncRunner({
    dataDir: dir, getConfig: () => config, loadConfig: async () => ({ dir, config }),
    syncAllFn: async (_dir, _cfg, source) => {
      assert.equal(running, false);
      running = true;
      calls.push(source ?? 'all');
      await new Promise(resolve => setTimeout(resolve, 5));
      running = false;
      return [{ source: source ?? 'all', eventsParsed: 0, filesProcessed: 0, bucketsWritten: 0, writtenBuckets: [] }];
    },
  });
  const results = await Promise.all(['codex', 'cursor', 'cursor', undefined].map(s => runSync('manual', s)));
  assert.deepEqual(results.map(rows => rows[0]?.source), ['codex', 'cursor', 'cursor', 'all']);
  assert.deepEqual(calls, ['codex', 'cursor', 'all']);
});

test('an error in one source does not cancel another queued source', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'sync-recover-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const config = baseConfig(dir);
  const runner = createSyncRunner({
    dataDir: dir, getConfig: () => config, loadConfig: async () => ({ dir, config }),
    syncAllFn: async (_dir, _cfg, source) => {
      if (source === 'cursor') throw new Error('offline');
      return [];
    },
  });
  const failed = runner.runSync('manual', 'cursor');
  const next = runner.runSync('manual', 'codex');
  assert.equal(runner.isBusy(), true);
  await assert.rejects(failed, /offline/);
  assert.equal((await next).length, 0);
  assert.equal(runner.isBusy(), false);
});
