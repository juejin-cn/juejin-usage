import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import test from 'node:test';

import {
  normalizeQoderUsage,
  parseQoderIncremental,
  QODER_COLLECTOR_CLI,
  readQoderNominalCredits,
} from '../src/parsers/qoder.js';
import { pinHomeEnv } from './platform-fixtures.js';

function assistantLine(partial: {
  id?: string;
  uuid?: string;
  sessionId?: string;
  model?: string;
  usage: Record<string, unknown>;
  timestamp?: string;
}): string {
  return JSON.stringify({
    type: 'assistant',
    timestamp: partial.timestamp ?? '2026-12-18T08:00:00.000Z',
    uuid: partial.uuid,
    sessionId: partial.sessionId,
    message: {
      id: partial.id,
      model: partial.model ?? 'qfmodel',
      role: 'assistant',
      usage: partial.usage,
    },
  });
}

test('readQoderNominalCredits prefers max of credits and original_credits', () => {
  assert.equal(readQoderNominalCredits({ credits: 0, original_credits: 1.5 }), 1.5);
  assert.equal(readQoderNominalCredits({ credits: 2, original_credits: 1 }), 2);
  assert.equal(readQoderNominalCredits({ credits: 1e-9 }), 0);
  assert.equal(readQoderNominalCredits({ credits: 0.2 }), 0.2);
});

test('normalizeQoderUsage returns null for credit-only rows', () => {
  assert.equal(
    normalizeQoderUsage({
      input_tokens: 0,
      output_tokens: 0,
      cache_read_input_tokens: 0,
      cache_creation_input_tokens: 0,
      credits: 0.64,
      billable: false,
    }),
    null,
  );
});

test('normalizeQoderUsage keeps Anthropic-shaped tokens disjoint', () => {
  const delta = normalizeQoderUsage({
    input_tokens: 100,
    output_tokens: 10,
    cache_read_input_tokens: 40,
    cache_creation_input_tokens: 5,
  });
  assert.ok(delta);
  assert.equal(delta.input_tokens, 100);
  assert.equal(delta.cached_input_tokens, 40);
  assert.equal(delta.cache_creation_input_tokens, 5);
  assert.equal(delta.output_tokens, 10);
  assert.equal(delta.total_tokens, 155);
});

test('normalizeQoderUsage splits cache-inclusive input via context_usage_ratio', () => {
  const delta = normalizeQoderUsage({
    input_tokens: 1000,
    output_tokens: 20,
    cache_read_input_tokens: 300,
    cache_creation_input_tokens: 100,
    context_usage_ratio: 0.25,
  });
  assert.ok(delta);
  assert.equal(delta.input_tokens, 600);
  assert.equal(delta.cached_input_tokens, 300);
  assert.equal(delta.cache_creation_input_tokens, 100);
  assert.equal(delta.output_tokens, 20);
  assert.equal(delta.total_tokens, 1020);
});

test('parseQoderIncremental admits qfmodel credit-only rows as conversation', async () => {
  const tempHome = await mkdtemp(join(tmpdir(), 'ai-usage-qoder-jsonl-'));
  const sessionDir = join(tempHome, '.qoder', 'projects', '-Users-demo-proj');
  await mkdir(sessionDir, { recursive: true });
  await writeFile(
    join(sessionDir, 'sess-credit.jsonl'),
    `${assistantLine({
      id: 'msg_credit',
      uuid: 'uuid-credit',
      sessionId: 'sess-credit',
      usage: {
        input_tokens: 0,
        output_tokens: 0,
        cache_read_input_tokens: 0,
        cache_creation_input_tokens: 0,
        credits: 0.638,
        original_credits: 0.638,
        billable: false,
      },
    })}\n`,
  );

  const restoreEnv = pinHomeEnv(tempHome);
  try {
    const { result } = await parseQoderIncremental({}, '2020-01-01T00:00:00.000Z');
    assert.equal(result.eventsParsed, 1);
    assert.equal(result.buckets.length, 1);
    const bucket = result.buckets[0]!;
    assert.equal(bucket.source, 'qoder');
    assert.equal(bucket.collector, QODER_COLLECTOR_CLI);
    assert.equal(bucket.total_tokens, 0);
    assert.equal(bucket.input_tokens, 0);
    assert.equal(bucket.conversation_count, 1);
  } finally {
    restoreEnv();
  }
});

test('parseQoderIncremental counts Anthropic token rows', async () => {
  const tempHome = await mkdtemp(join(tmpdir(), 'ai-usage-qoder-jsonl-tok-'));
  const sessionDir = join(tempHome, '.qoder', 'projects', '-Users-demo-tok');
  await mkdir(sessionDir, { recursive: true });
  await writeFile(
    join(sessionDir, 'sess-tok.jsonl'),
    `${assistantLine({
      id: 'msg_tok',
      model: 'claude-like',
      usage: {
        input_tokens: 50,
        output_tokens: 5,
        cache_read_input_tokens: 10,
        cache_creation_input_tokens: 0,
        credits: 1.2,
        billable: true,
      },
    })}\n`,
  );

  const restoreEnv = pinHomeEnv(tempHome);
  try {
    const { result } = await parseQoderIncremental({}, '2020-01-01T00:00:00.000Z');
    assert.equal(result.eventsParsed, 1);
    const bucket = result.buckets[0]!;
    assert.equal(bucket.input_tokens, 50);
    assert.equal(bucket.cached_input_tokens, 10);
    assert.equal(bucket.output_tokens, 5);
    assert.equal(bucket.total_tokens, 65);
    assert.equal(bucket.conversation_count, 1);
  } finally {
    restoreEnv();
  }
});

test('parseQoderIncremental subagent credit-only does not count conversation', async () => {
  const tempHome = await mkdtemp(join(tmpdir(), 'ai-usage-qoder-jsonl-sub-'));
  const sessionDir = join(
    tempHome,
    '.qoder',
    'projects',
    '-Users-demo-sub',
    'sess-main',
    'subagents',
  );
  await mkdir(sessionDir, { recursive: true });
  await writeFile(
    join(sessionDir, 'agent-1.jsonl'),
    `${assistantLine({
      id: 'msg_sub',
      uuid: 'uuid-sub',
      sessionId: 'sess-main',
      usage: {
        input_tokens: 0,
        output_tokens: 0,
        cache_read_input_tokens: 0,
        cache_creation_input_tokens: 0,
        credits: 0.5,
        billable: false,
      },
    })}\n`,
  );

  const restoreEnv = pinHomeEnv(tempHome);
  try {
    const { result } = await parseQoderIncremental({}, '2020-01-01T00:00:00.000Z');
    // Credit-only subagent: conversation_count 0 and no tokens → not bucketed.
    assert.equal(result.eventsParsed, 0);
    assert.equal(result.buckets.length, 0);
  } finally {
    restoreEnv();
  }
});

test('parseQoderIncremental subagent with tokens counts tokens only', async () => {
  const tempHome = await mkdtemp(join(tmpdir(), 'ai-usage-qoder-jsonl-subtok-'));
  const sessionDir = join(
    tempHome,
    '.qoder',
    'projects',
    '-Users-demo-subtok',
    'sess-main',
    'subagents',
  );
  await mkdir(sessionDir, { recursive: true });
  await writeFile(
    join(sessionDir, 'agent-2.jsonl'),
    `${assistantLine({
      id: 'msg_subtok',
      usage: {
        input_tokens: 30,
        output_tokens: 3,
        cache_read_input_tokens: 0,
        cache_creation_input_tokens: 0,
        credits: 0.1,
        billable: true,
      },
    })}\n`,
  );

  const restoreEnv = pinHomeEnv(tempHome);
  try {
    const { result } = await parseQoderIncremental({}, '2020-01-01T00:00:00.000Z');
    assert.equal(result.eventsParsed, 1);
    const bucket = result.buckets[0]!;
    assert.equal(bucket.total_tokens, 33);
    assert.equal(bucket.conversation_count, 0);
  } finally {
    restoreEnv();
  }
});

test('parseQoderIncremental applies cache-inclusive split from transcript', async () => {
  const tempHome = await mkdtemp(join(tmpdir(), 'ai-usage-qoder-jsonl-incl-'));
  const sessionDir = join(tempHome, '.qoder', 'projects', '-Users-demo-incl');
  await mkdir(sessionDir, { recursive: true });
  await writeFile(
    join(sessionDir, 'sess-incl.jsonl'),
    `${assistantLine({
      id: 'msg_incl',
      model: 'dfmodel',
      usage: {
        input_tokens: 1000,
        output_tokens: 20,
        cache_read_input_tokens: 300,
        cache_creation_input_tokens: 100,
        context_usage_ratio: 0.25,
        credits: 1,
        billable: true,
      },
    })}\n`,
  );

  const restoreEnv = pinHomeEnv(tempHome);
  try {
    const { result } = await parseQoderIncremental({}, '2020-01-01T00:00:00.000Z');
    assert.equal(result.eventsParsed, 1);
    const bucket = result.buckets[0]!;
    assert.equal(bucket.input_tokens, 600);
    assert.equal(bucket.cached_input_tokens, 300);
    assert.equal(bucket.cache_creation_input_tokens, 100);
    assert.equal(bucket.total_tokens, 1020);
  } finally {
    restoreEnv();
  }
});
