import assert from 'node:assert/strict';
import { appendFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';

import { aggregateForIngest } from '../src/aggregate.js';
import {
  aggregateLocalMetrics,
  localEvidence,
  measureSpeed,
  mergeLocalEvidence,
  mergeLocalMetrics,
  metricsFromBucket,
  withSpeedEvidence,
} from '../src/local-metrics.js';
import { parseClaudeIncremental } from '../src/parsers/claude.js';
import { parseCodexIncremental } from '../src/parsers/codex.js';
import { parseOpencodeIncremental } from '../src/parsers/opencode.js';
import { resetProjectNameCache } from '../src/project-name.js';
import type { QueueBucket } from '../src/types.js';
import { pinHomeEnv } from './platform-fixtures.js';

const SINCE = '2020-01-01T00:00:00.000Z';

function bucketWithSpeed(overrides: Partial<QueueBucket> = {}): QueueBucket {
  return {
    hour_start: '2026-12-01T10:00:00.000Z',
    source: 'claude',
    model: 'sample-model',
    project: 'sample-project',
    input_tokens: 100,
    cached_input_tokens: 0,
    cache_creation_input_tokens: 0,
    output_tokens: 400,
    reasoning_output_tokens: 0,
    total_tokens: 500,
    conversation_count: 1,
    local_metrics: withSpeedEvidence(localEvidence(1), {
      requestCount: 1,
      outputTokens: 400,
      durationMs: 4000,
    }),
    ...overrides,
  };
}

test('measureSpeed only accepts plausible positive durations and token counts', () => {
  assert.deepEqual(measureSpeed(400, 1_000, 5_000), {
    requestCount: 1,
    outputTokens: 400,
    durationMs: 4_000,
  });
  assert.equal(measureSpeed(0, 1_000, 5_000), null);
  assert.equal(measureSpeed(400, 5_000, 5_000), null);
  assert.equal(measureSpeed(400, 5_000, 1_000), null);
  assert.equal(measureSpeed(400, 0, 31 * 60_000), null);
  assert.equal(measureSpeed(Number.NaN, 0, 1_000), null);
});

test('local speed evidence merges into weighted TPS and never reaches upload', () => {
  const first = metricsFromBucket(bucketWithSpeed());
  assert.equal(first.measuredRequestCount, 1);
  assert.equal(first.measuredOutputTokens, 400);
  assert.equal(first.measuredDurationMs, 4_000);
  assert.equal(first.outputTokensPerSecond, 100);
  assert.equal(first.requestCount, 1);

  const second = metricsFromBucket(
    bucketWithSpeed({
      local_metrics: withSpeedEvidence(localEvidence(1), {
        requestCount: 1,
        outputTokens: 100,
        durationMs: 4_000,
      }),
    }),
  );
  // Weighted by duration: (400 + 100) / 8s = 62.5, not the mean of 100 and 25.
  const merged = mergeLocalMetrics([first, second]);
  assert.equal(merged.measuredRequestCount, 2);
  assert.equal(merged.measuredOutputTokens, 500);
  assert.equal(merged.measuredDurationMs, 8_000);
  assert.equal(merged.outputTokensPerSecond, 62.5);

  // Sources without timing evidence keep TPS null but do not poison others.
  const untimed = metricsFromBucket(
    bucketWithSpeed({ local_metrics: localEvidence(1), output_tokens: 999 }),
  );
  assert.equal(untimed.outputTokensPerSecond, null);
  const mixed = aggregateLocalMetrics([
    bucketWithSpeed(),
    bucketWithSpeed({
      source: 'cursor',
      local_metrics: localEvidence(1),
      output_tokens: 999,
    }),
  ]);
  assert.equal(mixed.outputTokensPerSecond, 100);
  assert.equal(mixed.measuredRequestCount, 1);

  // Partial speed evidence adds; zeroed/stale evidence (no speed) adds nothing.
  const withZero = mergeLocalEvidence(
    mergeLocalEvidence(undefined, bucketWithSpeed().local_metrics),
    localEvidence(0),
  );
  assert.deepEqual(withZero.speed, {
    requestCount: 1,
    outputTokens: 400,
    durationMs: 4_000,
  });
  assert.equal(mergeLocalEvidence(localEvidence(1), localEvidence(1)).speed, undefined);

  // Upload rows must not carry local speed evidence.
  const ingest = aggregateForIngest([bucketWithSpeed()]);
  assert.ok(ingest.every((row) => !('local_metrics' in row)));
});

async function withClaudeHome(
  lines: string[],
): Promise<{
  sessionFile: string;
  restore: () => void;
  append: (line: string) => Promise<void>;
}> {
  const home = await mkdtemp(join(tmpdir(), 'ai-usage-speed-claude-'));
  const folder = join(home, '.claude', 'projects', '-tmp-app');
  await mkdir(folder, { recursive: true });
  const sessionFile = join(folder, 'speed-session.jsonl');
  await writeFile(sessionFile, `${lines.join('\n')}\n`, 'utf8');
  const prevConfig = process.env.CLAUDE_CONFIG_DIR;
  delete process.env.CLAUDE_CONFIG_DIR;
  const restoreHome = pinHomeEnv(home);
  resetProjectNameCache();
  return {
    sessionFile,
    append: async (line: string) => {
      await appendFile(sessionFile, `${line}\n`, 'utf8');
    },
    restore: async () => {
      restoreHome();
      if (prevConfig === undefined) delete process.env.CLAUDE_CONFIG_DIR;
      else process.env.CLAUDE_CONFIG_DIR = prevConfig;
      resetProjectNameCache();
      await rm(home, { recursive: true, force: true });
    },
  };
}

function claudeUser(timestamp: string): string {
  return JSON.stringify({
    type: 'user',
    timestamp,
    message: { role: 'user', content: 'continue' },
  });
}

function claudeAssistant(opts: {
  timestamp: string;
  id: string;
  requestId: string;
  outputTokens: number;
  stopReason: string | null;
}): string {
  return JSON.stringify({
    type: 'assistant',
    timestamp: opts.timestamp,
    requestId: opts.requestId,
    message: {
      id: opts.id,
      model: 'claude-sonnet-4-6',
      stop_reason: opts.stopReason,
      usage: {
        input_tokens: 120,
        output_tokens: opts.outputTokens,
        cache_creation_input_tokens: 0,
        cache_read_input_tokens: 40,
      },
    },
  });
}

test('claude streamed fragments keep their request anchor across sync rounds', async () => {
  const fixture = await withClaudeHome([
    claudeUser('2026-12-01T10:00:00.000Z'),
    claudeAssistant({
      timestamp: '2026-12-01T10:00:00.500Z',
      id: 'msg_speed_1',
      requestId: 'req_speed_1',
      outputTokens: 1,
      stopReason: null,
    }),
  ]);
  try {
    const round1 = await parseClaudeIncremental({}, SINCE);
    assert.equal(round1.result.eventsParsed, 1);
    assert.equal(round1.result.buckets[0]!.output_tokens, 1);
    assert.equal(round1.result.buckets[0]!.local_metrics?.speed, undefined);
    assert.equal(round1.cursors.claude!.files[fixture.sessionFile]!.lastAssistantKey, 'msg_speed_1:req_speed_1');

    // A mid-stream user record (e.g. a tool result) must not move the anchor.
    await fixture.append(claudeUser('2026-12-01T10:00:02.000Z'));
    await fixture.append(
      claudeAssistant({
        timestamp: '2026-12-01T10:00:03.000Z',
        id: 'msg_speed_1',
        requestId: 'req_speed_1',
        outputTokens: 200,
        stopReason: null,
      }),
    );
    const round2 = await parseClaudeIncremental(round1.cursors, SINCE);
    assert.equal(round2.result.eventsParsed, 1);
    assert.equal(round2.result.buckets[0]!.output_tokens, 199);
    assert.equal(round2.result.buckets[0]!.local_metrics?.speed, undefined);

    await fixture.append(
      claudeAssistant({
        timestamp: '2026-12-01T10:00:04.000Z',
        id: 'msg_speed_1',
        requestId: 'req_speed_1',
        outputTokens: 400,
        stopReason: 'end_turn',
      }),
    );
    const round3 = await parseClaudeIncremental(round2.cursors, SINCE);
    assert.equal(round3.result.eventsParsed, 1);
    assert.equal(round3.result.buckets[0]!.output_tokens, 200);
    // Anchor is the user record before the first fragment (10:00:00.000).
    assert.deepEqual(round3.result.buckets[0]!.local_metrics?.speed, {
      requestCount: 1,
      outputTokens: 400,
      durationMs: 4_000,
    });

    const again = await parseClaudeIncremental(round3.cursors, SINCE);
    assert.equal(again.result.eventsParsed, 0);
    assert.equal(again.result.buckets.length, 0);
  } finally {
    await fixture.restore();
  }
});

const CODEX_KEYS = ['HOME', 'USERPROFILE', 'CODEX_HOME', 'AI_USAGE_CODEX_HOME'] as const;

async function withCodexHome(): Promise<{
  filePath: string;
  append: (lines: string[]) => Promise<void>;
  restore: () => Promise<void>;
}> {
  const home = await mkdtemp(join(tmpdir(), 'ai-usage-speed-codex-'));
  const dir = join(home, '.codex', 'sessions', '2026', '12', '01');
  await mkdir(dir, { recursive: true });
  const filePath = join(dir, 'rollout-2026-12-01T10-00-00-speed.jsonl');
  await writeFile(filePath, '', 'utf8');
  const snapshot: Record<string, string | undefined> = {};
  for (const key of CODEX_KEYS) snapshot[key] = process.env[key];
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  process.env.CODEX_HOME = join(home, '.codex');
  delete process.env.AI_USAGE_CODEX_HOME;
  return {
    filePath,
    append: async (lines: string[]) => {
      await appendFile(filePath, `${lines.join('\n')}\n`, 'utf8');
    },
    restore: async () => {
      for (const key of CODEX_KEYS) {
        if (snapshot[key] === undefined) delete process.env[key];
        else process.env[key] = snapshot[key];
      }
      await rm(home, { recursive: true, force: true });
    },
  };
}

test('codex measures generation from the previous boundary to token_usage_record', async () => {
  const fixture = await withCodexHome();
  const call1Usage = {
    input_tokens: 100,
    cached_input_tokens: 0,
    cache_creation_input_tokens: 0,
    output_tokens: 100,
    reasoning_output_tokens: 5,
    total_tokens: 205,
  };
  const call2Usage = {
    input_tokens: 200,
    cached_input_tokens: 100,
    cache_creation_input_tokens: 0,
    output_tokens: 200,
    reasoning_output_tokens: 0,
    total_tokens: 400,
  };
  const tokenCountLine = (timestamp: string, usage: typeof call1Usage, total: number) =>
    JSON.stringify({
      type: 'event_msg',
      timestamp,
      payload: {
        type: 'token_count',
        info: {
          model: 'gpt-5.4',
          last_token_usage: usage,
          total_token_usage: { ...usage, total_tokens: total },
        },
      },
    });
  try {
    // Round 1 stops right after the response-end record, before tool output.
    await fixture.append([
      JSON.stringify({
        type: 'session_meta',
        timestamp: '2026-12-01T10:00:00.000Z',
        payload: { id: 'speed-session', cwd: '/Users/dev/my-app' },
      }),
      JSON.stringify({
        type: 'event_msg',
        timestamp: '2026-12-01T10:00:00.100Z',
        payload: { type: 'task_started' },
      }),
      JSON.stringify({
        type: 'token_usage_record',
        timestamp: '2026-12-01T10:00:04.000Z',
        payload: { usage: call1Usage, model: 'gpt-5.4' },
      }),
    ]);
    const round1 = await parseCodexIncremental({}, SINCE);
    assert.equal(round1.result.eventsParsed, 0);

    // Round 2 delivers the tool output + token_count, then a second full call.
    await fixture.append([
      JSON.stringify({
        type: 'response_item',
        timestamp: '2026-12-01T10:00:04.500Z',
        payload: { type: 'custom_tool_call_output', call_id: 'call_1' },
      }),
      tokenCountLine('2026-12-01T10:00:04.600Z', call1Usage, 205),
      JSON.stringify({
        type: 'token_usage_record',
        timestamp: '2026-12-01T10:00:10.000Z',
        payload: { usage: call2Usage, model: 'gpt-5.4' },
      }),
      JSON.stringify({
        type: 'response_item',
        timestamp: '2026-12-01T10:00:10.500Z',
        payload: { type: 'custom_tool_call_output', call_id: 'call_2' },
      }),
      tokenCountLine('2026-12-01T10:00:10.600Z', call2Usage, 605),
    ]);
    const round2 = await parseCodexIncremental(round1.cursors, SINCE);
    assert.equal(round2.result.eventsParsed, 2);

    const speed = round2.result.buckets.reduce(
      (acc, bucket) => {
        const s = bucket.local_metrics?.speed;
        if (!s) return acc;
        return {
          requestCount: acc.requestCount + s.requestCount,
          outputTokens: acc.outputTokens + s.outputTokens,
          durationMs: acc.durationMs + s.durationMs,
        };
      },
      { requestCount: 0, outputTokens: 0, durationMs: 0 },
    );
    // Call 1: task_started (0.100s) → record (4.000s) = 3900ms, 100 tokens.
    // Call 2: first tool output (4.500s) → record (10.000s) = 5500ms, 200 tokens.
    assert.deepEqual(speed, {
      requestCount: 2,
      outputTokens: 300,
      durationMs: 9_400,
    });
    assert.equal(
      aggregateLocalMetrics(round2.result.buckets).outputTokensPerSecond,
      31.915,
    );

    const again = await parseCodexIncremental(round2.cursors, SINCE);
    assert.equal(again.result.eventsParsed, 0);
  } finally {
    await fixture.restore();
  }
});

test('opencode records time.created → time.completed once per message', async () => {
  const home = await mkdtemp(join(tmpdir(), 'tud-opencode-speed-'));
  const prev = process.env.OPENCODE_HOME;
  process.env.OPENCODE_HOME = home;
  try {
    const dbPath = join(home, 'opencode.db');
    const db = new DatabaseSync(dbPath);
    db.exec(`CREATE TABLE message (
      id TEXT PRIMARY KEY,
      session_id TEXT,
      data TEXT
    )`);
    const pending = {
      role: 'assistant',
      time: { created: Date.parse('2026-12-01T10:00:00.000Z') },
      modelID: 'claude-sonnet-4',
      tokens: { input: 100, output: 10, reasoning: 0, cache: { read: 0, write: 0 } },
      path: { root: '/Users/me/opencode-app' },
    };
    db.prepare('INSERT INTO message (id, session_id, data) VALUES (?, ?, ?)').run(
      'msg_speed',
      'ses_speed',
      JSON.stringify(pending),
    );
    db.close();

    const first = await parseOpencodeIncremental({}, SINCE);
    assert.equal(first.result.eventsParsed, 1);
    assert.equal(first.result.buckets[0]!.local_metrics?.speed, undefined);

    const db2 = new DatabaseSync(dbPath);
    const completed = {
      ...pending,
      time: { created: pending.time.created, completed: pending.time.created + 2_000 },
      tokens: { input: 100, output: 50, reasoning: 10, cache: { read: 0, write: 0 } },
    };
    db2.prepare('UPDATE message SET data = ? WHERE id = ?').run(
      JSON.stringify(completed),
      'msg_speed',
    );
    db2.close();

    const second = await parseOpencodeIncremental(first.cursors, SINCE);
    assert.equal(second.result.eventsParsed, 1);
    // Generated output = output (50) + reasoning (10) over 2s.
    assert.deepEqual(second.result.buckets[0]!.local_metrics?.speed, {
      requestCount: 1,
      outputTokens: 60,
      durationMs: 2_000,
    });
    assert.equal(
      metricsFromBucket(second.result.buckets[0]!).outputTokensPerSecond,
      30,
    );

    // Later rewrites of the completed row keep the message's single sample.
    const db3 = new DatabaseSync(dbPath);
    db3.prepare('UPDATE message SET data = ? WHERE id = ?').run(
      JSON.stringify({
        ...completed,
        tokens: { input: 120, output: 60, reasoning: 10, cache: { read: 0, write: 0 } },
      }),
      'msg_speed',
    );
    db3.close();
    const third = await parseOpencodeIncremental(second.cursors, SINCE);
    assert.equal(third.result.eventsParsed, 1);
    assert.equal(third.result.buckets[0]!.local_metrics?.speed, undefined);
  } finally {
    if (prev === undefined) delete process.env.OPENCODE_HOME;
    else process.env.OPENCODE_HOME = prev;
    await rm(home, { recursive: true, force: true });
  }
});
