import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test, { type TestContext } from 'node:test';

import { homedir } from 'node:os';

import { findEnabledTool } from '../src/tool-catalog.js';
import { devinCliDbCandidates, parseDevinIncremental } from '../src/parsers/devin.js';
import { normalizeSyncSource } from '../src/sync/index.js';
import { bucketToIngestEvent } from '../src/upload/events.js';

const SINCE = '2026-07-01T00:00:00.000Z';
const DEVICE_ID = '550e8400-e29b-41d4-a716-446655440000';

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

async function fixture(t: TestContext): Promise<{ dbPath: string; db: DatabaseSync }> {
  const dir = await mkdtemp(join(tmpdir(), 'jusage-devin-'));
  const dbPath = join(dir, 'sessions.db');
  overrideEnv(t, { DEVIN_CLI_DB: dbPath });
  const db = new DatabaseSync(dbPath);
  db.exec(`CREATE TABLE sessions (
    id TEXT PRIMARY KEY,
    working_directory TEXT NOT NULL,
    backend_type TEXT NOT NULL,
    model TEXT NOT NULL,
    agent_mode TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL,
    last_activity_at INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE message_nodes (
    row_id INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id TEXT NOT NULL,
    node_id INTEGER NOT NULL,
    parent_node_id INTEGER,
    chat_message TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    metadata TEXT
  );`);
  t.after(async () => {
    db.close();
    await rm(dir, { recursive: true, force: true });
  });
  return { dbPath, db };
}

function insertNode(
  db: DatabaseSync,
  sessionId: string,
  nodeId: number,
  message: Record<string, unknown>,
  createdAt = Date.parse('2026-07-25T09:00:00.000Z'),
): void {
  db.prepare(
    'INSERT INTO message_nodes (session_id, node_id, chat_message, created_at) VALUES (?, ?, ?, ?)',
  ).run(sessionId, nodeId, JSON.stringify(message), createdAt);
}

function assistantMessage(
  messageId: string,
  requestId: string,
  metrics: Record<string, unknown>,
  createdAt = '2026-07-25T09:00:00.000Z',
): Record<string, unknown> {
  return {
    message_id: messageId,
    role: 'assistant',
    content: 'answer',
    metadata: { request_id: requestId, metrics, created_at: createdAt },
  };
}

test('Devin parser reads per-request metrics, dedupes tree nodes, and advances incrementally', async (t) => {
  const { db } = await fixture(t);
  db.prepare(
    'INSERT INTO sessions (id, working_directory, backend_type, model, created_at) VALUES (?, ?, ?, ?, ?)',
  ).run('s1', '/work/alpha', 'windsurf', 'swe-2-1-high', 1785000000);
  db.prepare(
    'INSERT INTO sessions (id, working_directory, backend_type, model, created_at) VALUES (?, ?, ?, ?, ?)',
  ).run('s2', '/work/beta', 'windsurf', 'swe-2-high', 1785000000);

  insertNode(
    db,
    's1',
    1,
    assistantMessage('m1', 'r1', {
      input_tokens: 100,
      output_tokens: 20,
      cache_read_tokens: 1000,
      cache_creation_tokens: 5,
    }),
  );
  // Same message/request stored again as a duplicate tree node.
  insertNode(
    db,
    's1',
    2,
    assistantMessage('m1', 'r1', {
      input_tokens: 100,
      output_tokens: 20,
      cache_read_tokens: 1000,
      cache_creation_tokens: 5,
    }),
  );
  insertNode(
    db,
    's1',
    3,
    assistantMessage(
      'm2',
      'r2',
      { input_tokens: 10, output_tokens: 5, cache_read_tokens: null, cache_creation_tokens: null },
      '2026-07-25T09:31:00.000Z',
    ),
  );
  insertNode(db, 's1', 4, {
    message_id: 'm3',
    role: 'user',
    content: 'question',
    metadata: { request_id: null, metrics: null, created_at: '2026-07-25T09:32:00.000Z' },
  });
  insertNode(
    db,
    's2',
    1,
    assistantMessage(
      'm4',
      'r4',
      { input_tokens: 1, output_tokens: 1, cache_read_tokens: 0 },
      '2026-06-01T00:00:00.000Z',
    ),
    Date.parse('2026-06-01T00:00:00.000Z'),
  );

  const first = await parseDevinIncremental({}, SINCE);
  assert.equal(first.result.skipped, undefined);
  assert.equal(first.result.eventsParsed, 2);
  assert.equal(first.result.filesProcessed, 1);
  assert.equal(first.result.buckets.length, 2);
  const hour1 = first.result.buckets.find((b) => b.hour_start === '2026-07-25T09:00:00.000Z');
  assert.ok(hour1);
  assert.equal(hour1.source, 'devin');
  assert.equal(hour1.collector, 'devin');
  assert.equal(hour1.model, 'swe-2-1-high');
  assert.equal(hour1.project, 'alpha');
  assert.equal(hour1.input_tokens, 100);
  assert.equal(hour1.output_tokens, 20);
  assert.equal(hour1.cached_input_tokens, 1000);
  assert.equal(hour1.cache_creation_input_tokens, 5);
  assert.equal(hour1.total_tokens, 1125);
  assert.equal(hour1.conversation_count, 1);
  const hour2 = first.result.buckets.find((b) => b.hour_start === '2026-07-25T09:30:00.000Z');
  assert.ok(hour2);
  assert.equal(hour2.total_tokens, 15);

  const second = await parseDevinIncremental(first.cursors, SINCE);
  assert.equal(second.result.eventsParsed, 0);
  assert.equal(second.result.buckets.length, 0);

  insertNode(
    db,
    's2',
    2,
    assistantMessage(
      'm5',
      'r5',
      { input_tokens: 7, output_tokens: 3, cache_read_tokens: 2 },
      '2026-07-26T10:00:00.000Z',
    ),
    Date.parse('2026-07-26T10:00:00.000Z'),
  );
  const third = await parseDevinIncremental(second.cursors, SINCE);
  assert.equal(third.result.eventsParsed, 1);
  assert.equal(third.result.buckets[0]?.model, 'swe-2-high');
  assert.equal(third.result.buckets[0]?.project, 'beta');
  assert.equal(third.result.buckets[0]?.total_tokens, 12);

  // A fresh cursor re-reads the full window for range widening / snapshot replace.
  const rescan = await parseDevinIncremental({}, SINCE);
  assert.equal(rescan.result.eventsParsed, 3);
  assert.equal(rescan.result.buckets.reduce((sum, b) => sum + b.total_tokens, 0), 1152);

  assert.equal(normalizeSyncSource('devin'), 'devin');
  assert.equal(findEnabledTool('devin')?.displayName, 'Devin');
  const event = bucketToIngestEvent(hour1, DEVICE_ID);
  assert.equal(event?.integration, 'devin');
  assert.equal(event?.collector, 'devin');
  assert.equal(event?.usage.input_tokens, 100);
});

test('Devin parser skips cleanly when sessions.db is absent', async (t) => {
  overrideEnv(t, { DEVIN_CLI_DB: join(tmpdir(), `missing-devin-${process.pid}`, 'sessions.db') });
  const parsed = await parseDevinIncremental({}, SINCE);
  assert.equal(parsed.result.skipped, true);
  assert.equal(parsed.result.buckets.length, 0);
});

test('Devin default candidates include the XDG data directory', (t) => {
  overrideEnv(t, {
    DEVIN_CLI_DB: undefined,
    DEVIN_SESSIONS_DIR: undefined,
    DEVIN_DATA_DIR: undefined,
    XDG_DATA_HOME: undefined,
  });
  const candidates = devinCliDbCandidates();
  assert.ok(candidates.includes(join(homedir(), '.local', 'share', 'devin', 'cli', 'sessions.db')));
});

test('Devin counts a forked request once and keeps the generation model', async (t) => {
  const { db } = await fixture(t);
  db.prepare(
    'INSERT INTO sessions (id, working_directory, backend_type, model, created_at) VALUES (?, ?, ?, ?, ?)',
  ).run('s1', '/work/alpha', 'windsurf', 'swe-2', 1785000000);
  db.prepare(
    'INSERT INTO sessions (id, working_directory, backend_type, model, created_at) VALUES (?, ?, ?, ?, ?)',
  ).run('s2', '/work/alpha', 'windsurf', 'swe-2-high', 1785000000);
  const message = assistantMessage('m1', 'fork-1', {
    input_tokens: 10,
    output_tokens: 2,
    cache_read_tokens: 0,
    cache_creation_tokens: 0,
  });
  (message.metadata as Record<string, unknown>).generation_model = 'compactor';
  insertNode(db, 's1', 1, message);
  insertNode(db, 's2', 1, message);

  const parsed = await parseDevinIncremental({}, SINCE);
  assert.equal(parsed.result.eventsParsed, 1);
  assert.equal(parsed.result.buckets.length, 1);
  assert.equal(parsed.result.buckets[0]?.model, 'compactor');
  assert.equal(parsed.result.buckets[0]?.total_tokens, 12);
});

test('Devin skips a malformed row and counts metrics filled in later', async (t) => {
  const { db } = await fixture(t);
  db.prepare(
    'INSERT INTO sessions (id, working_directory, backend_type, model, created_at) VALUES (?, ?, ?, ?, ?)',
  ).run('s1', '/work/alpha', 'windsurf', 'swe-2', 1785000000);
  db.prepare(
    'INSERT INTO message_nodes (session_id, node_id, chat_message, created_at) VALUES (?, ?, ?, ?)',
  ).run('s1', 1, '{not json', Date.parse('2026-07-25T09:00:00.000Z'));
  insertNode(db, 's1', 2, {
    message_id: 'pending',
    role: 'assistant',
    metadata: { request_id: 'pending-1', metrics: null, created_at: '2026-07-25T09:00:00.000Z' },
  });

  const first = await parseDevinIncremental({}, SINCE);
  assert.equal(first.result.skipped, undefined);
  assert.equal(first.result.eventsParsed, 0);

  db.prepare('UPDATE message_nodes SET chat_message = ? WHERE node_id = 2').run(
    JSON.stringify(
      assistantMessage('pending', 'pending-1', {
        input_tokens: 4,
        output_tokens: 1,
        cache_read_tokens: 0,
        cache_creation_tokens: 0,
      }),
    ),
  );
  const second = await parseDevinIncremental(first.cursors, SINCE);
  assert.equal(second.result.eventsParsed, 1);
  assert.equal(second.result.buckets[0]?.total_tokens, 5);
});

test('Devin does not recount retained requests after the database shrinks', async (t) => {
  const { db, dbPath } = await fixture(t);
  db.prepare(
    'INSERT INTO sessions (id, working_directory, backend_type, model, created_at) VALUES (?, ?, ?, ?, ?)',
  ).run('s1', '/work/alpha', 'windsurf', 'swe-2', 1785000000);
  insertNode(
    db,
    's1',
    1,
    assistantMessage('m1', 'keep-1', {
      input_tokens: 8,
      output_tokens: 0,
      cache_read_tokens: 0,
      cache_creation_tokens: 0,
    }),
  );
  const first = await parseDevinIncremental({}, SINCE);
  assert.equal(first.result.buckets[0]?.total_tokens, 8);

  db.exec('DELETE FROM message_nodes');
  insertNode(
    db,
    's1',
    1,
    assistantMessage('m1', 'keep-1', {
      input_tokens: 8,
      output_tokens: 0,
      cache_read_tokens: 0,
      cache_creation_tokens: 0,
    }),
  );
  const second = await parseDevinIncremental(first.cursors, SINCE);
  assert.equal(second.result.eventsParsed, 0);
  assert.equal(second.result.buckets.length, 0);
  assert.ok(dbPath);
});
