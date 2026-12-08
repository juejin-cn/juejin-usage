import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { cursorsShardPath, loadCursors, resetCursorsCache, saveCursors } from '../src/queue/index.js';

test('saveCursors replaces a cursor shard without leaving a temp file behind', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'tud-cursors-atomic-'));
  resetCursorsCache(dir);
  try {
    await saveCursors(dir, { claude: { files: {}, seenHashes: ['a'], seenUsage: {} } });
    await saveCursors(dir, { claude: { files: {}, seenHashes: ['b'], seenUsage: {} } });
    const raw = await readFile(cursorsShardPath(dir, 'claude'), 'utf8');
    assert.deepEqual(JSON.parse(raw).seenHashes, ['b']);
    assert.deepEqual(await readdir(dir), ['cursors']);
    assert.deepEqual(await readdir(join(dir, 'cursors')), ['claude.json']);
  } finally {
    resetCursorsCache(dir);
    await rm(dir, { recursive: true, force: true });
  }
});

test('saveCursors still persists when the temp file cannot be created', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'tud-cursors-fallback-'));
  resetCursorsCache(dir);
  try {
    // A directory squatting on the temp path makes the temp write fail.
    await mkdir(join(dir, 'cursors', `claude.json.${process.pid}.tmp`), { recursive: true });
    await saveCursors(dir, { claude: { files: {}, seenHashes: ['c'], seenUsage: {} } });
    const raw = await readFile(cursorsShardPath(dir, 'claude'), 'utf8');
    assert.deepEqual(JSON.parse(raw).seenHashes, ['c']);
  } finally {
    resetCursorsCache(dir);
    await rm(dir, { recursive: true, force: true });
  }
});

test('saveCursors only rewrites the shards whose source changed', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'tud-cursors-shards-'));
  resetCursorsCache(dir);
  try {
    const claude = { files: {}, seenHashes: ['a'], seenUsage: {} };
    const codex = { files: {}, seenHashes: ['x'], sessionIndex: {} };
    await saveCursors(dir, { claude, codex });
    const codexBefore = await readFile(cursorsShardPath(dir, 'codex'), 'utf8');

    const cursors = await loadCursors(dir);
    cursors.claude!.seenHashes!.push('b');
    await saveCursors(dir, cursors);

    assert.deepEqual(JSON.parse(await readFile(cursorsShardPath(dir, 'claude'), 'utf8')).seenHashes, ['a', 'b']);
    assert.equal(await readFile(cursorsShardPath(dir, 'codex'), 'utf8'), codexBefore);
  } finally {
    resetCursorsCache(dir);
    await rm(dir, { recursive: true, force: true });
  }
});
