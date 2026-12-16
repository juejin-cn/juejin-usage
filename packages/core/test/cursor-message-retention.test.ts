import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import test from 'node:test';

import { loadCursors, resetCursorsCache } from '../src/queue/index.js';
import { parseOpencodeIncremental } from '../src/parsers/opencode.js';
import { parseMimoIncremental } from '../src/parsers/mimo.js';
import { parseDevecoIncremental } from '../src/parsers/deveco.js';
import { capCursorMessages, MAX_CURSOR_MESSAGES } from '../src/parsers/shared.js';
import { pinHomeEnv } from './platform-fixtures.js';

const SINCE = '2026-01-01T00:00:00.000Z';

/** A per-message snapshot map with `count` entries, keyed oldest → newest. */
function manyMessages(count: number): Record<string, { lastTotals: { input_tokens: number } }> {
  const map: Record<string, { lastTotals: { input_tokens: number } }> = {};
  for (let i = 0; i < count; i += 1) {
    map[`msg-${i}`] = { lastTotals: { input_tokens: i } };
  }
  return map;
}

test('capCursorMessages keeps the newest entries and leaves small maps alone', () => {
  const small = manyMessages(3);
  capCursorMessages(small, 3);
  assert.deepEqual(Object.keys(small), ['msg-0', 'msg-1', 'msg-2']);

  const large = manyMessages(MAX_CURSOR_MESSAGES + 10);
  capCursorMessages(large);
  const keys = Object.keys(large);
  assert.equal(keys.length, MAX_CURSOR_MESSAGES);
  assert.equal(keys[0], 'msg-10');
  assert.equal(keys.at(-1), `msg-${MAX_CURSOR_MESSAGES + 9}`);
});

test('opencode cursor state is capped when no local database exists', async () => {
  const home = await mkdtemp(join(tmpdir(), 'ai-usage-opencode-retention-'));
  const restore = pinHomeEnv(home);
  try {
    const cursors = { opencode: { messages: manyMessages(MAX_CURSOR_MESSAGES + 5) } };
    const result = await parseOpencodeIncremental(cursors as never, SINCE);
    const keys = Object.keys((result.cursors as typeof cursors).opencode.messages);
    assert.equal(keys.length, MAX_CURSOR_MESSAGES);
    assert.equal(keys[0], 'msg-5');
  } finally {
    restore();
    await rm(home, { recursive: true, force: true });
  }
});

test('mimo cursor state is capped when no local database exists', async () => {
  const home = await mkdtemp(join(tmpdir(), 'ai-usage-mimo-retention-'));
  const restore = pinHomeEnv(home);
  try {
    const cursors = { mimo: { messages: manyMessages(MAX_CURSOR_MESSAGES + 5) } };
    const result = await parseMimoIncremental(cursors as never, SINCE);
    const keys = Object.keys((result.cursors as typeof cursors).mimo.messages);
    assert.equal(keys.length, MAX_CURSOR_MESSAGES);
    assert.equal(keys[0], 'msg-5');
  } finally {
    restore();
    await rm(home, { recursive: true, force: true });
  }
});

test('deveco cursor state is capped when no local database exists', async () => {
  const home = await mkdtemp(join(tmpdir(), 'ai-usage-deveco-retention-'));
  const restore = pinHomeEnv(home);
  try {
    const cursors = { deveco: { messages: manyMessages(MAX_CURSOR_MESSAGES + 5) } };
    const result = await parseDevecoIncremental(cursors as never, SINCE);
    const keys = Object.keys((result.cursors as typeof cursors).deveco.messages);
    assert.equal(keys.length, MAX_CURSOR_MESSAGES);
    assert.equal(keys[0], 'msg-5');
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
