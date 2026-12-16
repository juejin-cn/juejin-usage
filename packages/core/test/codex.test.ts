import assert from 'node:assert/strict';
import { mkdtemp, writeFile, mkdir, symlink, rm } from 'node:fs/promises';
import { join, delimiter } from 'node:path';
import { tmpdir } from 'node:os';
import test from 'node:test';

import { parseCodexIncremental } from '../src/parsers/codex.js';
import {
  billingModelForServiceTier,
  modelFromRolloutEvent,
  serviceTierFromRolloutEvent,
} from '../src/parsers/rollout-model.js';
import { computeRowCost } from '../src/pricing/index.js';
import { codexHomeCandidates } from '../src/paths.js';
import type { CursorsFile } from '../src/types.js';

const CODEX_ENV_KEYS = ['HOME', 'USERPROFILE', 'CODEX_HOME', 'AI_USAGE_CODEX_HOME'] as const;

type CodexEnvSnapshot = Record<(typeof CODEX_ENV_KEYS)[number], string | undefined>;

function snapshotCodexEnv(): CodexEnvSnapshot {
  return {
    HOME: process.env.HOME,
    USERPROFILE: process.env.USERPROFILE,
    CODEX_HOME: process.env.CODEX_HOME,
    AI_USAGE_CODEX_HOME: process.env.AI_USAGE_CODEX_HOME,
  };
}

function restoreCodexEnv(snapshot: CodexEnvSnapshot): void {
  for (const key of CODEX_ENV_KEYS) {
    if (snapshot[key] === undefined) delete process.env[key];
    else process.env[key] = snapshot[key];
  }
}

/** Pin HOME + CODEX_HOME to a temp tree so discovery cannot see the developer's sessions. */
async function withIsolatedCodexHome<T>(tempHome: string, fn: () => Promise<T>): Promise<T> {
  const snapshot = snapshotCodexEnv();
  process.env.HOME = tempHome;
  process.env.USERPROFILE = tempHome;
  process.env.CODEX_HOME = join(tempHome, '.codex');
  delete process.env.AI_USAGE_CODEX_HOME;
  try {
    return await fn();
  } finally {
    restoreCodexEnv(snapshot);
  }
}

const SOURCE_FILE = [
  '{"type":"session_meta","timestamp":"2026-06-09T20:46:00.000Z","payload":{"id":"source-session-1","cwd":"/Users/dev/my-app"}}',
  '{"type":"event_msg","timestamp":"2026-06-09T20:46:30.000Z","payload":{"type":"token_count","info":{"last_token_usage":{"input_tokens":50,"cached_input_tokens":0,"output_tokens":10,"reasoning_output_tokens":0,"total_tokens":60},"model":"gpt-5.4"}}}',
].join('\n');

const FORK_FILE = [
  '{"type":"session_meta","timestamp":"2026-06-09T21:00:00.000Z","payload":{"id":"fork-session-1","forked_from_id":"source-session-1","cwd":"/Users/dev/my-app"}}',
  '{"type":"event_msg","timestamp":"2026-06-09T21:00:01.000Z","payload":{"type":"token_count","info":{"last_token_usage":{"input_tokens":50,"cached_input_tokens":0,"output_tokens":10,"reasoning_output_tokens":0,"total_tokens":60},"model":"gpt-5.4"}}}',
  '{"type":"event_msg","timestamp":"2026-06-09T21:00:05.000Z","payload":{"type":"token_count","info":{"last_token_usage":{"input_tokens":20,"cached_input_tokens":5,"output_tokens":8,"reasoning_output_tokens":2,"total_tokens":28},"model":"gpt-5.4"}}}',
].join('\n');

test('parseCodexIncremental normalizes input and skips fork replay', async () => {
  const tempHome = await mkdtemp(join(tmpdir(), 'ai-usage-codex-'));
  const sessionsDir = join(tempHome, '.codex', 'sessions', '2026', '06', '09');
  await mkdir(sessionsDir, { recursive: true });

  await writeFile(join(sessionsDir, 'rollout-source.jsonl'), `${SOURCE_FILE}\n`, 'utf8');
  await writeFile(join(sessionsDir, 'rollout-fork.jsonl'), `${FORK_FILE}\n`, 'utf8');

  await withIsolatedCodexHome(tempHome, async () => {
    const { result } = await parseCodexIncremental({}, '2026-01-01T00:00:00.000Z');
    assert.equal(result.eventsParsed, 2);

    const totalInput = result.buckets.reduce((sum, b) => sum + b.input_tokens, 0);
    const totalOutput = result.buckets.reduce((sum, b) => sum + b.output_tokens, 0);

    assert.equal(totalInput, 50 + 15);
    assert.equal(totalOutput, 10 + 6);
  });
});

test('parseCodexIncremental preserves cache_read_input_tokens in cumulative deltas', async () => {
  const tempHome = await mkdtemp(join(tmpdir(), 'ai-usage-codex-cache-read-'));
  const sessionsDir = join(tempHome, '.codex', 'sessions', '2026', '10', '14');
  await mkdir(sessionsDir, { recursive: true });
  const filePath = join(sessionsDir, 'rollout-cache-read.jsonl');
  const sessionMeta = {
    type: 'session_meta',
    payload: { id: 'cache-read-session', cwd: '/Users/dev/my-app' },
  };
  const firstCumulativeUsage = {
    type: 'event_msg',
    timestamp: '2026-10-14T01:00:00.000Z',
    payload: {
      type: 'token_count',
      info: {
        model: 'gpt-5.4',
        total_token_usage: {
          input_tokens: 100,
          cache_read_input_tokens: 60,
          output_tokens: 10,
          total_tokens: 110,
        },
      },
    },
  };
  const secondCumulativeUsage = {
    type: 'event_msg',
    timestamp: '2026-10-14T01:01:00.000Z',
    payload: {
      type: 'token_count',
      info: {
        model: 'gpt-5.4',
        total_token_usage: {
          input_tokens: 160,
          cache_read_input_tokens: 100,
          output_tokens: 20,
          total_tokens: 180,
        },
      },
    },
  };

  await writeFile(
    filePath,
    `${JSON.stringify(sessionMeta)}\n${JSON.stringify(firstCumulativeUsage)}\n`,
    'utf8',
  );

  await withIsolatedCodexHome(tempHome, async () => {
    const cursors: CursorsFile = {};
    await parseCodexIncremental(cursors, '2026-01-01T00:00:00.000Z');
    await writeFile(
      filePath,
      `${JSON.stringify(sessionMeta)}\n${JSON.stringify(firstCumulativeUsage)}\n${JSON.stringify(secondCumulativeUsage)}\n`,
      'utf8',
    );

    const { result } = await parseCodexIncremental(
      cursors,
      '2026-01-01T00:00:00.000Z',
    );

    assert.equal(result.eventsParsed, 1);
    assert.equal(result.buckets[0]?.input_tokens, 20);
    assert.equal(result.buckets[0]?.cached_input_tokens, 40);
    assert.equal(result.buckets[0]?.output_tokens, 10);
    assert.equal(result.buckets[0]?.total_tokens, 70);
  });
});

test('parseCodexIncremental defers cumulative totals until the event has a timestamp', async () => {
  const tempHome = await mkdtemp(join(tmpdir(), 'ai-usage-codex-missing-timestamp-'));
  const sessionsDir = join(tempHome, '.codex', 'sessions', '2026', '10', '31');
  await mkdir(sessionsDir, { recursive: true });
  const filePath = join(sessionsDir, 'rollout-missing-timestamp.jsonl');
  const sessionMeta = {
    type: 'session_meta',
    payload: { id: 'missing-timestamp-session', cwd: '/Users/dev/my-app' },
  };
  const cumulativeUsage = {
    type: 'event_msg',
    payload: {
      type: 'token_count',
      info: {
        model: 'gpt-5.4',
        total_token_usage: {
          input_tokens: 100,
          cached_input_tokens: 60,
          output_tokens: 10,
          total_tokens: 110,
        },
      },
    },
  };

  await writeFile(
    filePath,
    `${JSON.stringify(sessionMeta)}\n${JSON.stringify(cumulativeUsage)}\n`,
    'utf8',
  );

  await withIsolatedCodexHome(tempHome, async () => {
    const cursors: CursorsFile = {};
    const first = await parseCodexIncremental(cursors, '2026-01-01T00:00:00.000Z');
    assert.equal(first.result.eventsParsed, 0);

    const completedUsage = {
      ...cumulativeUsage,
      timestamp: '2026-10-31T01:00:00.000Z',
    };
    await writeFile(
      filePath,
      `${JSON.stringify(sessionMeta)}\n${JSON.stringify(cumulativeUsage)}\n${JSON.stringify(completedUsage)}\n`,
      'utf8',
    );

    const second = await parseCodexIncremental(cursors, '2026-01-01T00:00:00.000Z');
    assert.equal(second.result.eventsParsed, 1);
    assert.equal(second.result.buckets[0]?.input_tokens, 40);
    assert.equal(second.result.buckets[0]?.cached_input_tokens, 60);
    assert.equal(second.result.buckets[0]?.output_tokens, 10);
    assert.equal(second.result.buckets[0]?.total_tokens, 110);
  });
});

test('codexHomeCandidates splits env path lists and deduplicates roots', async () => {
  const tempHome = await mkdtemp(join(tmpdir(), 'ai-usage-codex-env-list-'));
  const snapshot = snapshotCodexEnv();
  process.env.HOME = tempHome;
  process.env.USERPROFILE = tempHome;
  process.env.CODEX_HOME = `/tmp/codex-primary${delimiter}/tmp/codex-shared`;
  process.env.AI_USAGE_CODEX_HOME = `/tmp/codex-shared${delimiter}/tmp/codex-extra`;
  try {
    const roots = codexHomeCandidates();
    assert.deepEqual(roots, ['/tmp/codex-shared', '/tmp/codex-extra', '/tmp/codex-primary']);
  } finally {
    restoreCodexEnv(snapshot);
  }
});

test('codexHomeCandidates defaults to ~/.codex without environment overrides', async () => {
  const tempHome = await mkdtemp(join(tmpdir(), 'ai-usage-home-'));
  const snapshot = snapshotCodexEnv();
  delete process.env.CODEX_HOME;
  delete process.env.AI_USAGE_CODEX_HOME;
  process.env.HOME = tempHome;
  process.env.USERPROFILE = tempHome;
  try {
    assert.deepEqual(codexHomeCandidates(), [join(tempHome, '.codex')]);
  } finally {
    restoreCodexEnv(snapshot);
  }
});

test('codexHomeCandidates uses an explicit directory without adding the default', async () => {
  const tempHome = await mkdtemp(join(tmpdir(), 'ai-usage-env-'));
  const snapshot = snapshotCodexEnv();
  process.env.HOME = tempHome;
  process.env.USERPROFILE = tempHome;
  process.env.CODEX_HOME = join(tempHome, 'codex-custom');
  delete process.env.AI_USAGE_CODEX_HOME;
  try {
    assert.deepEqual(codexHomeCandidates(), [join(tempHome, 'codex-custom')]);
  } finally {
    restoreCodexEnv(snapshot);
  }
});

const EXTRA_TOKEN_LINE =
  '{"type":"event_msg","timestamp":"2026-06-09T20:47:00.000Z","payload":{"type":"token_count","info":{"last_token_usage":{"input_tokens":30,"cached_input_tokens":0,"output_tokens":5,"reasoning_output_tokens":0,"total_tokens":35},"model":"gpt-5.4"}}}';

test('parseCodexIncremental reuses cached session meta for unchanged files', async () => {
  const tempHome = await mkdtemp(join(tmpdir(), 'ai-usage-codex-'));
  const sessionsDir = join(tempHome, '.codex', 'sessions', '2026', '06', '12');
  await mkdir(sessionsDir, { recursive: true });
  const filePath = join(sessionsDir, 'rollout-meta-cache.jsonl');
  await writeFile(filePath, `${SOURCE_FILE}\n`, 'utf8');

  await withIsolatedCodexHome(tempHome, async () => {
    const cursors: CursorsFile = {};
    await parseCodexIncremental(cursors, '2026-01-01T00:00:00.000Z');
    const fileCursor = cursors.codex!.files[filePath]!;
    assert.equal(fileCursor.meta?.sessionId, 'source-session-1');
    assert.equal(fileCursor.meta?.tokenCountRecords, 1);

    // Rewrite in place with the same byte length but a different session id:
    // same inode + size must hit the cached meta instead of re-indexing.
    await writeFile(
      filePath,
      `${SOURCE_FILE.replace('source-session-1', 'source-session-9')}\n`,
      'utf8',
    );
    const second = await parseCodexIncremental(cursors, '2026-01-01T00:00:00.000Z');
    assert.equal(second.result.eventsParsed, 0);
    assert.equal(cursors.codex!.files[filePath]!.meta?.sessionId, 'source-session-1');
    assert.equal(cursors.codex!.sessionIndex!['source-session-9'], undefined);

    // Growing the file invalidates the cached meta and re-indexes it.
    await writeFile(filePath, `${SOURCE_FILE}\n${EXTRA_TOKEN_LINE}\n`, 'utf8');
    const third = await parseCodexIncremental(cursors, '2026-01-01T00:00:00.000Z');
    assert.equal(third.result.eventsParsed, 1);
    assert.equal(cursors.codex!.files[filePath]!.meta?.tokenCountRecords, 2);
  });
});

test('parseCodexIncremental uses the model from thread settings', async () => {
  const tempHome = await mkdtemp(join(tmpdir(), 'ai-usage-codex-'));
  const sessionsDir = join(tempHome, '.codex', 'sessions', '2026', '06', '10');
  await mkdir(sessionsDir, { recursive: true });
  await writeFile(
    join(sessionsDir, 'rollout-settings.jsonl'),
    [
      '{"type":"session_meta","payload":{"id":"settings-session","cwd":"/Users/dev/my-app"}}',
      '{"type":"thread_settings_applied","thread_settings":{"model":"gpt-5.6-sol"}}',
      '{"timestamp":"2026-06-10T10:00:00.000Z","type":"event_msg","payload":{"type":"token_count","info":{"last_token_usage":{"input_tokens":50,"output_tokens":10,"total_tokens":60}}}}',
    ].join('\n'),
    'utf8',
  );

  await withIsolatedCodexHome(tempHome, async () => {
    const { result } = await parseCodexIncremental({}, '2026-01-01T00:00:00.000Z');
    assert.equal(result.buckets.length, 1);
    assert.equal(result.buckets[0]?.model, 'gpt-5.6-sol');
  });
});

test('serviceTierFromRolloutEvent reads every rollout shape and defaults to null', () => {
  assert.equal(
    serviceTierFromRolloutEvent({
      type: 'thread_settings_applied',
      thread_settings: { model: 'gpt-5.5', service_tier: 'priority' },
    }),
    'priority',
  );
  assert.equal(
    serviceTierFromRolloutEvent({
      type: 'thread_settings_applied',
      payload: { thread_settings: { model: 'gpt-5.5', service_tier: 'Default' } },
    }),
    'default',
  );
  assert.equal(
    serviceTierFromRolloutEvent({ type: 'turn_context', payload: { service_tier: 'flex' } }),
    'flex',
  );
  assert.equal(
    serviceTierFromRolloutEvent({ type: 'world_state', payload: { state: { service_tier: 'priority' } } }),
    'priority',
  );
  assert.equal(serviceTierFromRolloutEvent({ type: 'event_msg', payload: {} }), null);
});

test('billingModelForServiceTier only suffixes priced tiers', () => {
  assert.equal(billingModelForServiceTier('gpt-5.5', 'priority'), 'gpt-5.5-fast');
  assert.equal(billingModelForServiceTier('gpt-5.5', 'fast'), 'gpt-5.5-fast');
  assert.equal(billingModelForServiceTier('gpt-5.5', 'flex'), 'gpt-5.5-flex');
  assert.equal(billingModelForServiceTier('gpt-5.5', 'default'), 'gpt-5.5');
  assert.equal(billingModelForServiceTier('gpt-5.5', 'auto'), 'gpt-5.5');
  assert.equal(billingModelForServiceTier('gpt-5.5', null), 'gpt-5.5');
  assert.equal(billingModelForServiceTier('gpt-5.5-fast', 'priority'), 'gpt-5.5-fast');
});

test('parseCodexIncremental bills fast (priority) turns at the fast price tier', async () => {
  const tempHome = await mkdtemp(join(tmpdir(), 'ai-usage-codex-'));
  const sessionsDir = join(tempHome, '.codex', 'sessions', '2026', '06', '11');
  await mkdir(sessionsDir, { recursive: true });
  await writeFile(
    join(sessionsDir, 'rollout-fast.jsonl'),
    [
      '{"type":"session_meta","payload":{"id":"fast-session","cwd":"/Users/dev/my-app"}}',
      '{"type":"thread_settings_applied","thread_settings":{"model":"gpt-5.5","service_tier":"priority"}}',
      '{"timestamp":"2026-06-11T10:00:00.000Z","type":"event_msg","payload":{"type":"token_count","info":{"last_token_usage":{"input_tokens":1000000,"output_tokens":100000,"total_tokens":1100000}}}}',
    ].join('\n'),
    'utf8',
  );

  await withIsolatedCodexHome(tempHome, async () => {
    const { result } = await parseCodexIncremental({}, '2026-01-01T00:00:00.000Z');
    assert.equal(result.buckets.length, 1);
    const bucket = result.buckets[0]!;
    assert.equal(bucket.model, 'gpt-5.5-fast');
    // fast row: 12.5 in / 75 out per 1M; the ordinary row would be 5 / 30.
    assert.equal(computeRowCost(bucket), 12.5 + 7.5);
  });
});

test('parseCodexIncremental bills flex turns at the flex price tier', async () => {
  const tempHome = await mkdtemp(join(tmpdir(), 'ai-usage-codex-'));
  const sessionsDir = join(tempHome, '.codex', 'sessions', '2026', '06', '12');
  await mkdir(sessionsDir, { recursive: true });
  await writeFile(
    join(sessionsDir, 'rollout-flex.jsonl'),
    [
      '{"type":"session_meta","payload":{"id":"flex-session","cwd":"/Users/dev/my-app"}}',
      '{"type":"turn_context","payload":{"model":"gpt-5.5","service_tier":"flex"}}',
      '{"timestamp":"2026-06-12T10:00:00.000Z","type":"event_msg","payload":{"type":"token_count","info":{"last_token_usage":{"input_tokens":1000000,"output_tokens":100000,"total_tokens":1100000}}}}',
    ].join('\n'),
    'utf8',
  );

  await withIsolatedCodexHome(tempHome, async () => {
    const { result } = await parseCodexIncremental({}, '2026-01-01T00:00:00.000Z');
    assert.equal(result.buckets.length, 1);
    assert.equal(result.buckets[0]!.model, 'gpt-5.5-flex');
    assert.equal(computeRowCost(result.buckets[0]!), 2.5 + 1.5);
  });
});

test('parseCodexIncremental keeps default-tier usage at the base price', async () => {
  const tempHome = await mkdtemp(join(tmpdir(), 'ai-usage-codex-'));
  const sessionsDir = join(tempHome, '.codex', 'sessions', '2026', '06', '13');
  await mkdir(sessionsDir, { recursive: true });
  await writeFile(
    join(sessionsDir, 'rollout-default.jsonl'),
    [
      '{"type":"session_meta","payload":{"id":"default-session","cwd":"/Users/dev/my-app"}}',
      '{"type":"thread_settings_applied","thread_settings":{"model":"gpt-5.5","service_tier":"default"}}',
      '{"timestamp":"2026-06-13T10:00:00.000Z","type":"event_msg","payload":{"type":"token_count","info":{"last_token_usage":{"input_tokens":1000000,"output_tokens":100000,"total_tokens":1100000}}}}',
    ].join('\n'),
    'utf8',
  );

  await withIsolatedCodexHome(tempHome, async () => {
    const { result } = await parseCodexIncremental({}, '2026-01-01T00:00:00.000Z');
    assert.equal(result.buckets.length, 1);
    assert.equal(result.buckets[0]!.model, 'gpt-5.5');
    assert.equal(computeRowCost(result.buckets[0]!), 5 + 3);
  });
});

test('parseCodexIncremental does not double count when the tier changes mid-session', async () => {
  const tempHome = await mkdtemp(join(tmpdir(), 'ai-usage-codex-'));
  const sessionsDir = join(tempHome, '.codex', 'sessions', '2026', '06', '14');
  await mkdir(sessionsDir, { recursive: true });
  await writeFile(
    join(sessionsDir, 'rollout-switch.jsonl'),
    [
      '{"type":"session_meta","payload":{"id":"switch-session","cwd":"/Users/dev/my-app"}}',
      '{"type":"thread_settings_applied","thread_settings":{"model":"gpt-5.5","service_tier":"default"}}',
      '{"timestamp":"2026-06-14T10:00:00.000Z","type":"event_msg","payload":{"type":"token_count","info":{"total_token_usage":{"input_tokens":1000,"output_tokens":100,"total_tokens":1100}}}}',
      '{"type":"thread_settings_applied","thread_settings":{"model":"gpt-5.5","service_tier":"priority"}}',
      '{"timestamp":"2026-06-14T10:10:00.000Z","type":"event_msg","payload":{"type":"token_count","info":{"total_token_usage":{"input_tokens":3000,"output_tokens":200,"total_tokens":3200}}}}',
    ].join('\n'),
    'utf8',
  );

  await withIsolatedCodexHome(tempHome, async () => {
    const { result } = await parseCodexIncremental({}, '2026-01-01T00:00:00.000Z');
    // Cumulative deltas stay keyed on the base model, so the second event only
    // adds the 2000 in / 100 out it introduced — under the fast price.
    const input = result.buckets.reduce((sum, b) => sum + b.input_tokens, 0);
    const output = result.buckets.reduce((sum, b) => sum + b.output_tokens, 0);
    assert.equal(input, 3000);
    assert.equal(output, 200);
    const models = result.buckets.map((b) => b.model).sort();
    assert.deepEqual(models, ['gpt-5.5', 'gpt-5.5-fast']);
  });
});

test('parseCodexIncremental keeps the tier across tail scans without info.model', async () => {
  const tempHome = await mkdtemp(join(tmpdir(), 'ai-usage-codex-'));
  const sessionsDir = join(tempHome, '.codex', 'sessions', '2026', '06', '15');
  await mkdir(sessionsDir, { recursive: true });
  const filePath = join(sessionsDir, 'rollout-tail-tier.jsonl');
  await writeFile(
    filePath,
    [
      '{"type":"session_meta","payload":{"id":"tail-tier-session","cwd":"/Users/dev/my-app"}}',
      '{"type":"thread_settings_applied","thread_settings":{"model":"gpt-5.5","service_tier":"priority"}}',
    ].join('\n'),
    'utf8',
  );

  await withIsolatedCodexHome(tempHome, async () => {
    const cursors: CursorsFile = {};
    await parseCodexIncremental(cursors, '2026-01-01T00:00:00.000Z');
    assert.equal(cursors.codex!.files[filePath]!.lastServiceTier, 'priority');

    await writeFile(
      filePath,
      `${[
        '{"type":"session_meta","payload":{"id":"tail-tier-session","cwd":"/Users/dev/my-app"}}',
        '{"type":"thread_settings_applied","thread_settings":{"model":"gpt-5.5","service_tier":"priority"}}',
        '{"timestamp":"2026-06-15T10:00:00.000Z","type":"event_msg","payload":{"type":"token_count","info":{"last_token_usage":{"input_tokens":50,"output_tokens":10,"total_tokens":60}}}}',
      ].join('\n')}\n`,
      'utf8',
    );
    const { result } = await parseCodexIncremental(cursors, '2026-01-01T00:00:00.000Z');
    assert.equal(result.eventsParsed, 1);
    assert.equal(result.buckets[0]?.model, 'gpt-5.5-fast');
  });
});

test('parseCodexIncremental recovers the tier from the skipped prefix', async () => {
  const tempHome = await mkdtemp(join(tmpdir(), 'ai-usage-codex-'));
  const sessionsDir = join(tempHome, '.codex', 'sessions', '2026', '06', '16');
  await mkdir(sessionsDir, { recursive: true });
  const filePath = join(sessionsDir, 'rollout-prefix-tier.jsonl');
  const context = [
    '{"type":"session_meta","payload":{"id":"prefix-tier-session","cwd":"/Users/dev/my-app"}}',
    '{"type":"thread_settings_applied","thread_settings":{"model":"gpt-5.5","service_tier":"priority"}}',
  ];
  await writeFile(filePath, `${context.join('\n')}\n`, 'utf8');

  await withIsolatedCodexHome(tempHome, async () => {
    const cursors: CursorsFile = {};
    await parseCodexIncremental(cursors, '2026-01-01T00:00:00.000Z');
    // Simulate a cursor written before tier tracking existed.
    delete cursors.codex!.files[filePath]!.lastServiceTier;

    await writeFile(
      filePath,
      `${[
        ...context,
        '{"timestamp":"2026-06-16T10:00:00.000Z","type":"event_msg","payload":{"type":"token_count","info":{"last_token_usage":{"input_tokens":50,"output_tokens":10,"total_tokens":60}}}}',
      ].join('\n')}\n`,
      'utf8',
    );
    const { result } = await parseCodexIncremental(cursors, '2026-01-01T00:00:00.000Z');
    assert.equal(result.eventsParsed, 1);
    assert.equal(result.buckets[0]?.model, 'gpt-5.5-fast');
  });
});

const CONTEXT_ONLY = [
  '{"type":"session_meta","payload":{"id":"desktop-session","cwd":"/Users/dev/alipay-service"}}',
  '{"type":"turn_context","payload":{"model":"deepseek-v4-flash"}}',
].join('\n');const TOKEN_WITHOUT_MODEL =
  '{"timestamp":"2026-08-21T02:26:00.000Z","type":"event_msg","payload":{"type":"token_count","info":{"last_token_usage":{"input_tokens":50,"output_tokens":10,"total_tokens":60}}}}';

test('modelFromRolloutEvent reads turn_context, thread settings, and world_state', () => {
  assert.equal(
    modelFromRolloutEvent({
      type: 'turn_context',
      payload: { model: 'deepseek-v4-flash' },
    }),
    'deepseek-v4-flash',
  );
  assert.equal(
    modelFromRolloutEvent({
      type: 'thread_settings_applied',
      thread_settings: { model: 'gpt-5.6-sol' },
    }),
    'gpt-5.6-sol',
  );
  assert.equal(
    modelFromRolloutEvent({
      type: 'world_state',
      payload: {
        state: { model: 'deepseek-v4-flash' },
        collaboration_mode: { model: 'other' },
      },
    }),
    'deepseek-v4-flash',
  );
  assert.equal(
    modelFromRolloutEvent({
      type: 'world_state',
      payload: { collaboration_mode: { model: 'gpt-5.4' } },
    }),
    'gpt-5.4',
  );
  assert.equal(modelFromRolloutEvent({ type: 'event_msg', payload: {} }), null);
});

test('parseCodexIncremental persists lastModel across tail scans without info.model', async () => {
  const tempHome = await mkdtemp(join(tmpdir(), 'ai-usage-codex-'));
  const sessionsDir = join(tempHome, '.codex', 'sessions', '2026', '08', '21');
  await mkdir(sessionsDir, { recursive: true });
  const filePath = join(sessionsDir, 'rollout-last-model.jsonl');
  await writeFile(filePath, `${CONTEXT_ONLY}\n`, 'utf8');

  await withIsolatedCodexHome(tempHome, async () => {
    const cursors: CursorsFile = {};
    const first = await parseCodexIncremental(cursors, '2026-01-01T00:00:00.000Z');
    assert.equal(first.result.eventsParsed, 0);
    assert.equal(cursors.codex!.files[filePath]!.lastModel, 'deepseek-v4-flash');

    await writeFile(filePath, `${CONTEXT_ONLY}\n${TOKEN_WITHOUT_MODEL}\n`, 'utf8');
    const second = await parseCodexIncremental(cursors, '2026-01-01T00:00:00.000Z');
    assert.equal(second.result.eventsParsed, 1);
    assert.equal(second.result.buckets.length, 1);
    assert.equal(second.result.buckets[0]?.model, 'deepseek-v4-flash');
  });
});

test('parseCodexIncremental recovers lastModel from the skipped prefix', async () => {
  const tempHome = await mkdtemp(join(tmpdir(), 'ai-usage-codex-'));
  const sessionsDir = join(tempHome, '.codex', 'sessions', '2026', '08', '21');
  await mkdir(sessionsDir, { recursive: true });
  const filePath = join(sessionsDir, 'rollout-prefix-recover.jsonl');
  await writeFile(filePath, `${CONTEXT_ONLY}\n`, 'utf8');

  await withIsolatedCodexHome(tempHome, async () => {
    const cursors: CursorsFile = {};
    await parseCodexIncremental(cursors, '2026-01-01T00:00:00.000Z');
    delete cursors.codex!.files[filePath]!.lastModel;

    await writeFile(filePath, `${CONTEXT_ONLY}\n${TOKEN_WITHOUT_MODEL}\n`, 'utf8');
    const { result } = await parseCodexIncremental(cursors, '2026-01-01T00:00:00.000Z');
    assert.equal(result.eventsParsed, 1);
    assert.equal(result.buckets[0]?.model, 'deepseek-v4-flash');
    assert.equal(cursors.codex!.files[filePath]!.lastModel, 'deepseek-v4-flash');
  });
});

test('parseCodexIncremental uses the model from world_state', async () => {
  const tempHome = await mkdtemp(join(tmpdir(), 'ai-usage-codex-'));
  const sessionsDir = join(tempHome, '.codex', 'sessions', '2026', '08', '21');
  await mkdir(sessionsDir, { recursive: true });
  await writeFile(
    join(sessionsDir, 'rollout-world-state.jsonl'),
    [
      '{"type":"session_meta","payload":{"id":"world-session","cwd":"/Users/dev/my-app"}}',
      '{"type":"world_state","payload":{"state":{"model":"deepseek-v4-flash"}}}',
      TOKEN_WITHOUT_MODEL,
    ].join('\n'),
    'utf8',
  );

  await withIsolatedCodexHome(tempHome, async () => {
    const { result } = await parseCodexIncremental({}, '2026-01-01T00:00:00.000Z');
    assert.equal(result.buckets.length, 1);
    assert.equal(result.buckets[0]?.model, 'deepseek-v4-flash');
  });
});

test('parseCodexIncremental folds early unknown token_count into the later model', async () => {
  const tempHome = await mkdtemp(join(tmpdir(), 'ai-usage-codex-'));
  const sessionsDir = join(tempHome, '.codex', 'sessions', '2026', '08', '21');
  await mkdir(sessionsDir, { recursive: true });
  await writeFile(
    join(sessionsDir, 'rollout-unknown-fold.jsonl'),
    [
      '{"type":"session_meta","payload":{"id":"fold-session","cwd":"/Users/dev/alipay-service"}}',
      '{"timestamp":"2026-08-21T02:26:00.000Z","type":"event_msg","payload":{"type":"token_count","info":{"last_token_usage":{"input_tokens":20,"output_tokens":5,"total_tokens":25}}}}',
      '{"type":"turn_context","payload":{"model":"deepseek-v4-flash"}}',
      '{"timestamp":"2026-08-21T02:26:30.000Z","type":"event_msg","payload":{"type":"token_count","info":{"last_token_usage":{"input_tokens":30,"output_tokens":10,"total_tokens":40}}}}',
    ].join('\n'),
    'utf8',
  );

  await withIsolatedCodexHome(tempHome, async () => {
    const { result } = await parseCodexIncremental({}, '2026-01-01T00:00:00.000Z');
    assert.equal(result.buckets.length, 1);
    assert.equal(result.buckets[0]?.model, 'deepseek-v4-flash');
    assert.equal(result.buckets[0]?.input_tokens, 50);
    assert.equal(result.buckets[0]?.output_tokens, 15);
    assert.equal(result.buckets[0]?.total_tokens, 65);
  });
});

test('parseCodexIncremental does not lose a record written across two scans', async () => {
  const tempHome = await mkdtemp(join(tmpdir(), 'ai-usage-codex-partial-'));
  const sessionsDir = join(tempHome, '.codex', 'sessions', '2026', '06', '09');
  await mkdir(sessionsDir, { recursive: true });
  const filePath = join(sessionsDir, 'rollout-partial.jsonl');

  const meta =
    '{"type":"session_meta","timestamp":"2026-06-09T20:46:00.000Z","payload":{"id":"partial-session","cwd":"/Users/dev/my-app"}}';
  const usage =
    '{"type":"event_msg","timestamp":"2026-06-09T20:46:30.000Z","payload":{"type":"token_count","info":{"last_token_usage":{"input_tokens":50,"cached_input_tokens":0,"output_tokens":10,"reasoning_output_tokens":0,"total_tokens":60},"model":"gpt-5.4"}}}';

  await writeFile(filePath, `${meta}\n${usage.slice(0, 40)}`, 'utf8');

  await withIsolatedCodexHome(tempHome, async () => {
    const first = await parseCodexIncremental({}, '2026-01-01T00:00:00.000Z');
    assert.equal(first.result.eventsParsed, 0);

    await writeFile(filePath, `${meta}\n${usage}\n`, 'utf8');
    const second = await parseCodexIncremental(first.cursors, '2026-01-01T00:00:00.000Z');
    assert.equal(second.result.eventsParsed, 1);
    assert.equal(second.result.buckets[0]?.input_tokens, 50);
    assert.equal(second.result.buckets[0]?.output_tokens, 10);

    const third = await parseCodexIncremental(second.cursors, '2026-01-01T00:00:00.000Z');
    assert.equal(third.result.eventsParsed, 0);
  });
});

test('parseCodexIncremental caps retained dedup keys', async () => {
  const tempHome = await mkdtemp(join(tmpdir(), 'ai-usage-codex-seen-hashes-'));
  const retainedKeys = Array.from(
    { length: 50_001 },
    (_, index) => `session:event:${index}`,
  );
  const cursors: CursorsFile = {
    codex: {
      files: {},
      sessionIndex: {},
      seenHashes: retainedKeys,
    },
  };

  await withIsolatedCodexHome(tempHome, async () => {
    await parseCodexIncremental(cursors, '2026-01-01T00:00:00.000Z');

    assert.equal(cursors.codex!.seenHashes!.length, 50_000);
    assert.equal(cursors.codex!.seenHashes![0], 'session:event:1');
    assert.equal(cursors.codex!.seenHashes!.at(-1), 'session:event:50000');
  });
});

test('codexHomeCandidates includes Orca managed account homes', async () => {
  const tempHome = await mkdtemp(join(tmpdir(), 'ai-usage-codex-orca-'));
  const snapshot = snapshotCodexEnv();
  const prevOrca = process.env.ORCA_HOME;
  const orcaHome = join(tempHome, 'orca');
  const accountHome = join(orcaHome, 'codex-accounts', 'acct-1', 'home');
  const sessionsDir = join(accountHome, 'sessions', '2026', '06', '09');
  await mkdir(sessionsDir, { recursive: true });
  await writeFile(join(sessionsDir, 'rollout-orca.jsonl'), `${SOURCE_FILE}\n`, 'utf8');
  process.env.HOME = tempHome;
  process.env.USERPROFILE = tempHome;
  delete process.env.CODEX_HOME;
  delete process.env.AI_USAGE_CODEX_HOME;
  process.env.ORCA_HOME = orcaHome;
  try {
    assert.deepEqual(codexHomeCandidates(), [join(tempHome, '.codex'), accountHome]);
    const { result } = await parseCodexIncremental({}, '2026-01-01T00:00:00.000Z');
    assert.equal(result.eventsParsed, 1);
    assert.equal(result.buckets[0]?.input_tokens, 50);
  } finally {
    restoreCodexEnv(snapshot);
    if (prevOrca === undefined) delete process.env.ORCA_HOME;
    else process.env.ORCA_HOME = prevOrca;
    await rm(tempHome, { recursive: true, force: true });
  }
});

test('codexHomeCandidates skips Orca homes whose sessions link back to ~/.codex', async () => {
  const tempHome = await mkdtemp(join(tmpdir(), 'ai-usage-codex-orca-link-'));
  const snapshot = snapshotCodexEnv();
  const prevOrca = process.env.ORCA_HOME;
  const defaultSessions = join(tempHome, '.codex', 'sessions');
  const orcaHome = join(tempHome, 'orca');
  const accountHome = join(orcaHome, 'codex-accounts', 'acct-1', 'home');
  await mkdir(defaultSessions, { recursive: true });
  await mkdir(accountHome, { recursive: true });
  await symlink(defaultSessions, join(accountHome, 'sessions'));
  process.env.HOME = tempHome;
  process.env.USERPROFILE = tempHome;
  delete process.env.CODEX_HOME;
  delete process.env.AI_USAGE_CODEX_HOME;
  process.env.ORCA_HOME = orcaHome;
  try {
    assert.deepEqual(codexHomeCandidates(), [join(tempHome, '.codex')]);
  } finally {
    restoreCodexEnv(snapshot);
    if (prevOrca === undefined) delete process.env.ORCA_HOME;
    else process.env.ORCA_HOME = prevOrca;
    await rm(tempHome, { recursive: true, force: true });
  }
});
