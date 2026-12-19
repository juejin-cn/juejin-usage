import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';

import { parseQoderIncremental, QODER_COLLECTOR_IDE } from '../src/parsers/qoder.js';
import { appSupportDir, pinHomeEnv } from './platform-fixtures.js';

function seedMainDb(
  dbPath: string,
  rows: Array<{
    sessionId: string;
    messageId: string;
    tokens: number;
    createdAt: number;
    model?: string;
    cwd?: string;
  }>,
): void {
  const db = new DatabaseSync(dbPath);
  db.exec(`
    CREATE TABLE chat_sessions (
      session_id TEXT PRIMARY KEY,
      title TEXT NOT NULL DEFAULT '',
      cwd TEXT NOT NULL DEFAULT '',
      model TEXT,
      created_at TIMESTAMP NOT NULL DEFAULT 0,
      updated_at TIMESTAMP NOT NULL DEFAULT 0,
      additional_direcotries TEXT NOT NULL DEFAULT '{}',
      extra_json TEXT NOT NULL DEFAULT '{}',
      execution_target_json TEXT NOT NULL DEFAULT '{}',
      session_kind TEXT NOT NULL DEFAULT 'standard',
      conversation_mode TEXT NOT NULL DEFAULT 'normal',
      product_mode TEXT NOT NULL DEFAULT 'coding',
      archived INTEGER NOT NULL DEFAULT 0,
      unread INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE chat_session_messages (
      session_id TEXT NOT NULL,
      message_id TEXT NOT NULL,
      sequence INTEGER NOT NULL DEFAULT 0,
      payload_json TEXT NOT NULL DEFAULT '{}',
      status TEXT NOT NULL DEFAULT 'completed',
      source TEXT NOT NULL DEFAULT 'assistant',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      role TEXT,
      turn_total_tokens INTEGER,
      turn_credits REAL,
      PRIMARY KEY (session_id, message_id)
    );
  `);

  const insertSession = db.prepare(
    `INSERT OR IGNORE INTO chat_sessions (session_id, title, cwd, model, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  );
  const insertMsg = db.prepare(
    `INSERT INTO chat_session_messages
      (session_id, message_id, sequence, payload_json, status, source, created_at, updated_at, role, turn_total_tokens)
     VALUES (?, ?, 1, '{}', 'completed', 'assistant', ?, ?, 'assistant', ?)`,
  );

  for (const row of rows) {
    insertSession.run(
      row.sessionId,
      'demo',
      row.cwd ?? '/Users/demo/proj',
      row.model ?? 'mmodel_latest',
      row.createdAt,
      row.createdAt,
    );
    insertMsg.run(row.sessionId, row.messageId, row.createdAt, row.createdAt, row.tokens);
  }
  db.close();
}

test('parseQoderIncremental reads Desktop main.sqlite turn_total_tokens', async () => {
  const tempHome = await mkdtemp(join(tmpdir(), 'ai-usage-qoder-main-'));
  const dbDir = appSupportDir(tempHome, 'com.qoder.app.stable');
  await mkdir(dbDir, { recursive: true });
  seedMainDb(join(dbDir, 'main.sqlite'), [
    {
      sessionId: 'sess-main-1',
      messageId: 'msg-1',
      tokens: 1_748_932,
      createdAt: Date.parse('2026-12-19T03:20:44.000Z'),
      model: 'mmodel_latest',
      cwd: '/Users/demo/juejin-usage',
    },
  ]);

  const restoreEnv = pinHomeEnv(tempHome);
  try {
    const { result } = await parseQoderIncremental({}, '2020-01-01T00:00:00.000Z');
    assert.ok(result.eventsParsed >= 1);
    const bucket = result.buckets.find((b) => b.collector === QODER_COLLECTOR_IDE);
    assert.ok(bucket);
    assert.equal(bucket.total_tokens, 1_748_932);
    assert.equal(bucket.input_tokens, 1_748_932);
    assert.equal(bucket.output_tokens, 0);
    assert.equal(bucket.conversation_count, 0);
    assert.equal(bucket.model, 'mmodel_latest');
  } finally {
    restoreEnv();
  }
});

test('parseQoderIncremental skips main.sqlite when JSONL has detailed tokens', async () => {
  const tempHome = await mkdtemp(join(tmpdir(), 'ai-usage-qoder-main-dedup-'));
  const dbDir = appSupportDir(tempHome, 'com.qoder.app.stable');
  const sessionDir = join(tempHome, '.qoder', 'projects', '-Users-demo-dedup');
  await mkdir(dbDir, { recursive: true });
  await mkdir(sessionDir, { recursive: true });

  const sessionId = 'sess-detailed';
  seedMainDb(join(dbDir, 'main.sqlite'), [
    {
      sessionId,
      messageId: 'msg-ide',
      tokens: 999_999,
      createdAt: Date.parse('2026-12-19T04:00:00.000Z'),
      model: 'mmodel_latest',
    },
  ]);

  await writeFile(
    join(sessionDir, `${sessionId}.jsonl`),
    `${JSON.stringify({
      type: 'assistant',
      timestamp: '2026-12-19T04:00:00.000Z',
      sessionId,
      message: {
        id: 'msg-cli',
        model: 'open-workbuddy/glm-5.4',
        usage: {
          input_tokens: 100,
          output_tokens: 20,
          cache_read_input_tokens: 0,
          cache_creation_input_tokens: 0,
          credits: 1,
          billable: true,
        },
      },
    })}\n`,
  );

  const restoreEnv = pinHomeEnv(tempHome);
  try {
    const { result } = await parseQoderIncremental({}, '2020-01-01T00:00:00.000Z');
    const total = result.buckets.reduce((sum, b) => sum + b.total_tokens, 0);
    // Only JSONL detailed tokens — IDE rollup for the same session skipped.
    assert.equal(total, 120);
    assert.equal(
      result.buckets.some((b) => b.total_tokens === 999_999),
      false,
    );
  } finally {
    restoreEnv();
  }
});

test('parseQoderIncremental imports main.sqlite when JSONL is credit-only', async () => {
  const tempHome = await mkdtemp(join(tmpdir(), 'ai-usage-qoder-main-credit-'));
  const dbDir = appSupportDir(tempHome, 'com.qoder.app.stable');
  const sessionDir = join(tempHome, '.qoder', 'projects', '-Users-demo-credit');
  await mkdir(dbDir, { recursive: true });
  await mkdir(sessionDir, { recursive: true });

  const sessionId = 'sess-credit-only';
  seedMainDb(join(dbDir, 'main.sqlite'), [
    {
      sessionId,
      messageId: 'msg-ide-2',
      tokens: 500_000,
      createdAt: Date.parse('2026-12-19T05:00:00.000Z'),
      model: 'mmodel_latest',
    },
  ]);

  await writeFile(
    join(sessionDir, `${sessionId}.jsonl`),
    `${JSON.stringify({
      type: 'assistant',
      timestamp: '2026-12-19T05:00:00.000Z',
      sessionId,
      uuid: 'uuid-1',
      message: {
        id: 'msg-cli-credit',
        model: 'mmodel_latest',
        usage: {
          input_tokens: 0,
          output_tokens: 0,
          cache_read_input_tokens: 0,
          cache_creation_input_tokens: 0,
          credits: 2.5,
          billable: false,
        },
      },
    })}\n`,
  );

  const restoreEnv = pinHomeEnv(tempHome);
  try {
    const { result } = await parseQoderIncremental({}, '2020-01-01T00:00:00.000Z');
    const tokenBucket = result.buckets.find((b) => b.total_tokens > 0);
    assert.ok(tokenBucket);
    assert.equal(tokenBucket.total_tokens, 500_000);
    assert.equal(tokenBucket.collector, QODER_COLLECTOR_IDE);
  } finally {
    restoreEnv();
  }
});
