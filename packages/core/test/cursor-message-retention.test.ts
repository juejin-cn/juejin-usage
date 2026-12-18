import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';

import { loadCursors, resetCursorsCache } from '../src/queue/index.js';
import { parseOpencodeIncremental } from '../src/parsers/opencode.js';
import { parseMimoIncremental } from '../src/parsers/mimo.js';
import { parseDevecoIncremental } from '../src/parsers/deveco.js';
import { pruneUnseenCursorMessages } from '../src/parsers/shared.js';
import { isolateAgentHome } from './platform-fixtures.js';

const SINCE = '2026-01-01T00:00:00.000Z';
const CREATED = Date.parse('2026-07-22T12:05:00.000Z');

function snapshot(input: number) {
  return {
    lastTotals: {
      input_tokens: input,
      cached_input_tokens: 0,
      cache_creation_input_tokens: 0,
      output_tokens: 0,
      reasoning_output_tokens: 0,
      total_tokens: input,
    },
  };
}

test('pruneUnseenCursorMessages drops only keys missing from the live source', () => {
  const messages = {
    'ses|keep': snapshot(10),
    'ses|gone': snapshot(20),
  };
  pruneUnseenCursorMessages(messages, new Set(['ses|keep']));
  assert.deepEqual(Object.keys(messages), ['ses|keep']);
});

test('pruneUnseenCursorMessages never evicts a live key just because the map is large', () => {
  const messages: Record<string, ReturnType<typeof snapshot>> = {};
  const seen = new Set<string>();
  for (let i = 0; i < 50_010; i += 1) {
    const key = `ses|msg-${i}`;
    messages[key] = snapshot(i);
    seen.add(key);
  }
  pruneUnseenCursorMessages(messages, seen);
  assert.equal(Object.keys(messages).length, 50_010);
  assert.ok(messages['ses|msg-0']);
});

test('an empty live set leaves existing snapshots untouched', () => {
  const messages = { 'ses|keep': snapshot(10) };
  pruneUnseenCursorMessages(messages, new Set());
  assert.deepEqual(Object.keys(messages), ['ses|keep']);
});

test('missing opencode source leaves existing message snapshots untouched', async () => {
  const home = await mkdtemp(join(tmpdir(), 'ai-usage-opencode-retention-'));
  const restore = isolateAgentHome(home);
  try {
    const cursors = { opencode: { messages: { 'ses|keep': snapshot(10), 'ses|gone': snapshot(20) } } };
    const result = await parseOpencodeIncremental(cursors as never, SINCE);
    assert.deepEqual(Object.keys((result.cursors as typeof cursors).opencode.messages).sort(), [
      'ses|gone',
      'ses|keep',
    ]);
    assert.equal(result.result.eventsParsed, 0);
  } finally {
    restore();
    await rm(home, { recursive: true, force: true });
  }
});

test('opencode keeps live snapshots across rescans and drops deleted messages', async () => {
  const home = await mkdtemp(join(tmpdir(), 'ai-usage-opencode-live-'));
  const restore = isolateAgentHome(home);
  process.env.OPENCODE_HOME = home;
  try {
    await mkdir(home, { recursive: true });
    const dbPath = join(home, 'opencode.db');
    const db = new DatabaseSync(dbPath);
    db.exec(`CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT, data TEXT)`);
    const payload = {
      role: 'assistant',
      time: { created: CREATED },
      modelID: 'claude-sonnet-4',
      tokens: { input: 100, output: 50, reasoning: 0, cache: { read: 0, write: 0 } },
      path: { root: '/Users/me/opencode-app' },
    };
    db.prepare('INSERT INTO message (id, session_id, data) VALUES (?, ?, ?)').run(
      'msg_a',
      'ses_a',
      JSON.stringify(payload),
    );
    db.prepare('INSERT INTO message (id, session_id, data) VALUES (?, ?, ?)').run(
      'msg_b',
      'ses_a',
      JSON.stringify(payload),
    );
    db.prepare('INSERT INTO message (id, session_id, data) VALUES (?, ?, ?)').run(
      'msg_user',
      'ses_a',
      JSON.stringify({ ...payload, role: 'user' }),
    );
    db.close();

    const first = await parseOpencodeIncremental({}, SINCE);
    assert.equal(first.result.buckets[0]!.total_tokens, 300);
    first.cursors.opencode!.messages['ses_a|gone'] = snapshot(999);

    const second = await parseOpencodeIncremental(first.cursors, SINCE);
    assert.equal(second.result.eventsParsed, 0);
    assert.equal(second.result.buckets.length, 0);
    assert.ok(second.cursors.opencode!.messages['ses_a|msg_a']);
    assert.ok(second.cursors.opencode!.messages['ses_a|msg_b']);
    assert.equal(second.cursors.opencode!.messages['ses_a|gone'], undefined);

    const db2 = new DatabaseSync(dbPath);
    db2.prepare('DELETE FROM message WHERE id = ?').run('msg_b');
    db2.close();
    const third = await parseOpencodeIncremental(second.cursors, SINCE);
    assert.equal(third.result.eventsParsed, 0);
    assert.ok(third.cursors.opencode!.messages['ses_a|msg_a']);
    assert.equal(third.cursors.opencode!.messages['ses_a|msg_b'], undefined);
    const db3 = new DatabaseSync(dbPath);
    db3.prepare('INSERT INTO message (id, session_id, data) VALUES (?, ?, ?)').run(
      'msg_b', 'ses_a', JSON.stringify(payload),
    );
    db3.close();
    const fourth = await parseOpencodeIncremental(third.cursors, SINCE);
    assert.equal(fourth.result.eventsParsed, 0);
    assert.ok(fourth.cursors.opencode!.messages['ses_a|msg_b']);
  } finally {
    restore();
    await rm(home, { recursive: true, force: true });
  }
});

test('an unreadable opencode database leaves existing snapshots untouched', async () => {
  const home = await mkdtemp(join(tmpdir(), 'ai-usage-opencode-bad-db-'));
  const restore = isolateAgentHome(home);
  process.env.OPENCODE_HOME = home;
  try {
    await mkdir(home, { recursive: true });
    await writeFile(join(home, 'opencode.db'), 'not a sqlite database', 'utf8');
    const cursors = { opencode: { messages: { 'ses_a|msg_a': snapshot(150) } } };
    const result = await parseOpencodeIncremental(cursors as never, SINCE);
    assert.ok((result.cursors as typeof cursors).opencode.messages['ses_a|msg_a']);
    assert.equal(result.result.eventsParsed, 0);
  } finally {
    restore();
    await rm(home, { recursive: true, force: true });
  }
});

test('mimo keeps live snapshots and ignores a missing database', async () => {
  const home = await mkdtemp(join(tmpdir(), 'ai-usage-mimo-retention-'));
  const restore = isolateAgentHome(home);
  try {
    const stale = { mimo: { messages: { 'ses1|m1': snapshot(40), 'ses1|gone': snapshot(9) } } };
    const missing = await parseMimoIncremental(stale as never, SINCE);
    assert.deepEqual(Object.keys((missing.cursors as typeof stale).mimo.messages).sort(), [
      'ses1|gone',
      'ses1|m1',
    ]);

    const dbPath = join(home, 'mimocode.db');
    process.env.MIMO_DB_PATH = dbPath;
    const db = new DatabaseSync(dbPath);
    db.exec(`CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT, data TEXT)`);
    db.prepare('INSERT INTO message VALUES (?, ?, ?)').run(
      'm1',
      'ses1',
      JSON.stringify({
        role: 'assistant',
        providerID: 'mimo',
        modelID: 'mimo-v2',
        time: { created: CREATED },
        tokens: { input: 30, output: 10, reasoning: 0, cache: { read: 0, write: 0 } },
        path: { root: '/tmp/mimo' },
      }),
    );
    db.close();

    const first = await parseMimoIncremental({}, SINCE);
    assert.equal(first.result.buckets[0]!.total_tokens, 40);
    const mimoMessages = first.cursors.mimo?.messages;
    assert.ok(mimoMessages);
    mimoMessages['ses1|gone'] = snapshot(9);
    const second = await parseMimoIncremental(first.cursors, SINCE);
    assert.equal(second.result.eventsParsed, 0);
    assert.ok(second.cursors.mimo?.messages?.['ses1|m1']);
    assert.equal(second.cursors.mimo?.messages?.['ses1|gone'], undefined);
  } finally {
    restore();
    await rm(home, { recursive: true, force: true });
  }
});

test('deveco keeps live snapshots and ignores a missing database', async () => {
  const home = await mkdtemp(join(tmpdir(), 'ai-usage-deveco-retention-'));
  const restore = isolateAgentHome(home);
  try {
    const stale = { deveco: { messages: { 'ses_a|msg_a': snapshot(12), 'ses_a|gone': snapshot(3) } } };
    const missing = await parseDevecoIncremental(stale as never, SINCE);
    assert.deepEqual(Object.keys((missing.cursors as typeof stale).deveco.messages).sort(), [
      'ses_a|gone',
      'ses_a|msg_a',
    ]);

    process.env.AI_USAGE_DEVECO_HOME = home;
    await mkdir(home, { recursive: true });
    const db = new DatabaseSync(join(home, 'deveco.db'));
    db.exec(`CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT, data TEXT);
      CREATE TABLE session (id TEXT PRIMARY KEY, directory TEXT, path TEXT);`);
    db.prepare('INSERT INTO session VALUES (?, ?, ?)').run('ses_a', '/projects/harmony-app', '');
    db.prepare('INSERT INTO message VALUES (?, ?, ?)').run(
      'msg_a',
      'ses_a',
      JSON.stringify({
        role: 'assistant',
        modelID: 'deepseek-flash',
        time: { created: CREATED, completed: CREATED + 1000 },
        tokens: { input: 10, output: 2, reasoning: 0, cache: { read: 0, write: 0 } },
      }),
    );
    db.close();

    const first = await parseDevecoIncremental({}, SINCE);
    assert.equal(first.result.buckets[0]!.total_tokens, 12);
    first.cursors.deveco!.messages['ses_a|gone'] = snapshot(3);
    const second = await parseDevecoIncremental(first.cursors, SINCE);
    assert.equal(second.result.eventsParsed, 0);
    assert.ok(second.cursors.deveco!.messages['ses_a|msg_a']);
    assert.equal(second.cursors.deveco!.messages['ses_a|gone'], undefined);
  } finally {
    restore();
    await rm(home, { recursive: true, force: true });
  }
});

test('loadCursors sweeps stale temp files but keeps a recent one', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'tud-cursors-temps-'));
  resetCursorsCache(dir);
  try {
    await mkdir(join(dir, 'cursors'), { recursive: true });
    const stale = join(dir, 'cursors', `claude.json.${process.pid}.tmp`);
    const legacy = join(dir, 'cursors.json.4242.tmp');
    const fresh = join(dir, 'cursors.json.4343.tmp');
    await writeFile(stale, '{}', 'utf8');
    await writeFile(legacy, '{}', 'utf8');
    await writeFile(fresh, '{}', 'utf8');
    const twoHoursAgo = new Date(Date.now() - 2 * 60 * 60 * 1000);
    await utimes(stale, twoHoursAgo, twoHoursAgo);
    await utimes(legacy, twoHoursAgo, twoHoursAgo);

    await loadCursors(dir);

    assert.equal(existsSync(stale), false);
    assert.equal(existsSync(legacy), false);
    assert.equal(existsSync(fresh), true);
  } finally {
    resetCursorsCache(dir);
    await rm(dir, { recursive: true, force: true });
  }
});

test('restored OpenCode messages only contribute increases after an intervening scan', async () => {
  const home = await mkdtemp(join(tmpdir(), 'ai-usage-opencode-return-'));
  const restore = isolateAgentHome(home);
  process.env.OPENCODE_HOME = home;
  try {
    const dir = join(home, 'storage', 'message', 'session');
    await mkdir(dir, { recursive: true });
    const put = (id: string, input: number) => writeFile(join(dir, id + '.json'), JSON.stringify({
      role: 'assistant', sessionID: 's', id, time: { created: CREATED }, tokens: { input },
    }));
    await put('one', 100);
    await put('two', 100);
    const first = await parseOpencodeIncremental({}, SINCE);
    assert.equal(first.result.buckets[0]?.total_tokens, 200);
    await rm(join(dir, 'two.json'));
    const second = await parseOpencodeIncremental(first.cursors, SINCE);
    assert.equal(second.result.eventsParsed, 0);
    assert.equal(second.cursors.opencode!.messages['s|two'], undefined);
    await put('two', 100);
    const restored = await parseOpencodeIncremental(JSON.parse(JSON.stringify(second.cursors)), SINCE);
    assert.equal(restored.result.eventsParsed, 0);
    await put('two', 130);
    const next = await parseOpencodeIncremental(restored.cursors, SINCE);
    assert.equal(next.result.buckets[0]?.total_tokens, 30);
  } finally {
    restore();
    await rm(home, { recursive: true, force: true });
  }
});
