import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { createLocalApiApp } from '../src/server/local-api.js';
import { BucketStore } from '../src/server/state.js';
import { createSyncRunner } from '../src/server/sync-on-signal.js';
import { syncAll, syncAllStaggered } from '../src/sync/index.js';
import {
  IDLE_SYNC_PROGRESS,
  SyncProgressTracker,
  type SyncProgressSnapshot,
} from '../src/sync/progress.js';
import type { TudConfig } from '../src/types.js';
import {
  isolateAgentHome,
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

test('SyncProgressTracker records phase + channel transitions and notifies listeners', () => {
  const tracker = new SyncProgressTracker();
  const seen: SyncProgressSnapshot[] = [];
  const stop = tracker.subscribe((snapshot) => seen.push(snapshot));
  // A broken listener must not break the round or other listeners.
  tracker.subscribe(() => {
    throw new Error('listener failed');
  });

  assert.deepEqual(tracker.snapshot(), IDLE_SYNC_PROGRESS);

  tracker.begin('startup');
  assert.equal(tracker.snapshot().active, true);
  assert.equal(tracker.snapshot().phase, 'initializing');
  assert.equal(tracker.snapshot().reason, 'startup');
  assert.equal(tracker.snapshot().source, null);

  tracker.sourceStart('claude', 0, 3);
  assert.equal(tracker.snapshot().phase, 'scanning');
  assert.equal(tracker.snapshot().source, 'claude');
  assert.equal(tracker.snapshot().completedSources, 0);
  assert.equal(tracker.snapshot().totalSources, 3);
  assert.ok(tracker.snapshot().startedAt);

  tracker.sourceStart('codex', 1, 3);
  assert.equal(tracker.snapshot().source, 'codex');
  assert.equal(tracker.snapshot().completedSources, 1);
  assert.equal(tracker.snapshot().startedAt, seen[1]!.startedAt);

  tracker.setPhase('saving');
  assert.equal(tracker.snapshot().phase, 'saving');
  assert.equal(tracker.snapshot().source, null);

  tracker.setPhase('uploading');
  assert.equal(tracker.snapshot().phase, 'uploading');

  tracker.finish();
  assert.equal(tracker.snapshot().active, false);
  assert.equal(tracker.snapshot().phase, 'idle');
  assert.equal(tracker.snapshot().source, null);
  // finish() is idempotent once the round is already idle.
  const notifications = seen.length;
  tracker.finish();
  assert.equal(seen.length, notifications);

  stop();
  tracker.begin('poll');
  assert.equal(seen.length, notifications, 'unsubscribed listener stops receiving updates');
  tracker.finish();
  assert.ok(seen.some((s) => s.phase === 'scanning' && s.source === 'codex'));
});

test('syncAllStaggered reports installed channels in order and announces saving', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'tud-progress-stagger-'));
  const home = await mkdtemp(join(tmpdir(), 'tud-progress-home-'));
  const restoreEnv = isolateAgentHome(home);
  try {
    await seedClaudeSession(home);
    await seedCodexSession(home);

    const starts: Array<{ source: string; index: number; total: number }> = [];
    const phases: string[] = [];
    await syncAllStaggered(dir, baseConfig(dir), {
      gapMs: 0,
      onSourceStart: (source, index, total) => {
        starts.push({ source, index, total });
      },
      onPhase: (phase) => phases.push(phase),
    });

    assert.deepEqual(starts.map((s) => s.source).slice(0, 2), ['claude', 'codex']);
    assert.deepEqual(
      starts.map((s) => s.index),
      starts.map((_, i) => i),
    );
    assert.ok(starts.length >= 2);
    for (const start of starts) {
      assert.equal(start.total, starts.length, 'total counts only installed channels');
    }
    assert.deepEqual(phases, ['saving']);
  } finally {
    restoreEnv();
    await rm(dir, { recursive: true, force: true });
    await rm(home, { recursive: true, force: true });
  }
});

test('syncAll reports installed channels and saving for full and single-source rounds', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'tud-progress-all-'));
  const home = await mkdtemp(join(tmpdir(), 'tud-progress-all-home-'));
  const restoreEnv = isolateAgentHome(home);
  try {
    await seedClaudeSession(home);
    await seedCodexSession(home);

    const starts: Array<{ source: string; index: number; total: number }> = [];
    const phases: string[] = [];
    await syncAll(dir, baseConfig(dir), undefined, {
      onSourceStart: (source, index, total) => starts.push({ source, index, total }),
      onPhase: (phase) => phases.push(phase),
    });
    assert.deepEqual(starts.map((s) => s.source).slice(0, 2), ['claude', 'codex']);
    assert.deepEqual(
      starts.map((s) => s.index),
      starts.map((_, i) => i),
    );
    assert.ok(starts.every((s) => s.total === starts.length));
    assert.deepEqual(phases, ['saving']);

    const single: Array<{ source: string; index: number; total: number }> = [];
    await syncAll(dir, baseConfig(dir), 'codex', {
      onSourceStart: (source, index, total) => single.push({ source, index, total }),
    });
    assert.deepEqual(single, [{ source: 'codex', index: 0, total: 1 }]);
  } finally {
    restoreEnv();
    await rm(dir, { recursive: true, force: true });
    await rm(home, { recursive: true, force: true });
  }
});

test('createSyncRunner drives the tracker for a round and clears it on failure', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'tud-progress-runner-'));
  try {
    const config = baseConfig(dir);
    const tracker = new SyncProgressTracker();
    const seen: SyncProgressSnapshot[] = [];
    tracker.subscribe((snapshot) => seen.push(snapshot));

    const { runSync } = createSyncRunner({
      dataDir: dir,
      getConfig: () => config,
      loadConfig: async () => ({ dir, config }),
      progressTracker: tracker,
      syncAllFn: async (_dataDir, _cfg, _source, options) => {
        assert.equal(tracker.snapshot().phase, 'initializing');
        assert.equal(tracker.snapshot().reason, 'manual');
        options?.onSourceStart?.('claude', 0, 2);
        assert.equal(tracker.snapshot().phase, 'scanning');
        assert.equal(tracker.snapshot().source, 'claude');
        options?.onSourceStart?.('codex', 1, 2);
        options?.onPhase?.('saving');
        assert.equal(tracker.snapshot().phase, 'saving');
        return [];
      },
    });

    await runSync('manual');
    assert.equal(tracker.snapshot().active, false);
    assert.equal(tracker.snapshot().phase, 'idle');
    assert.ok(seen.some((s) => s.phase === 'initializing'));
    assert.ok(seen.some((s) => s.phase === 'scanning' && s.source === 'codex'));
    assert.ok(seen.some((s) => s.phase === 'saving'));
    assert.ok(seen.some((s) => s.phase === 'uploading'));

    const failing = createSyncRunner({
      dataDir: dir,
      getConfig: () => config,
      loadConfig: async () => ({ dir, config }),
      progressTracker: tracker,
      syncAllFn: async () => {
        throw new Error('boom');
      },
    });
    await assert.rejects(() => failing.runSync('manual'), /boom/);
    assert.equal(tracker.snapshot().active, false);
    assert.equal(tracker.snapshot().phase, 'idle');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('local API exposes live sync progress and falls back to idle without a tracker', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'tud-progress-api-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const config = baseConfig(dir);
  const tracker = new SyncProgressTracker();
  tracker.begin('startup');
  tracker.sourceStart('cursor', 2, 5);

  const app = createLocalApiApp({
    dataDir: dir,
    getConfig: () => config,
    bucketStore: new BucketStore(),
    getSyncProgress: () => tracker.snapshot(),
  });
  const res = await app.request('/functions/tud-sync-progress');
  assert.equal(res.status, 200);
  const body = (await res.json()) as {
    success: boolean;
    data: SyncProgressSnapshot;
  };
  assert.equal(body.success, true);
  assert.equal(body.data.active, true);
  assert.equal(body.data.phase, 'scanning');
  assert.equal(body.data.source, 'cursor');
  assert.equal(body.data.completedSources, 2);
  assert.equal(body.data.totalSources, 5);

  const idleApp = createLocalApiApp({
    dataDir: dir,
    getConfig: () => config,
    bucketStore: new BucketStore(),
  });
  const idle = (await (
    await idleApp.request('/functions/tud-sync-progress')
  ).json()) as { success: boolean; data: SyncProgressSnapshot };
  assert.equal(idle.success, true);
  assert.deepEqual(idle.data, IDLE_SYNC_PROGRESS);
});
