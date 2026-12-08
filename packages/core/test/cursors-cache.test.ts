import assert from 'node:assert/strict';
import { access, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import {
  clearCursors,
  cursorsShardPath,
  loadCursors,
  resetCursorsCache,
  saveCursors,
  syncMutatedCursors,
} from '../src/queue/index.js';

async function exists(path: string): Promise<boolean> {
  try { await access(path); return true; } catch { return false; }
}

test('saveCursors skips rewrite when serialized content is unchanged', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'tud-cursors-'));
  resetCursorsCache(dir);
  try {
    const cursors = { claude: { files: {}, seenHashes: [], seenUsage: {} } };
    await saveCursors(dir, cursors);
    const path = cursorsShardPath(dir, 'claude');
    const before = await stat(path);

    await saveCursors(dir, cursors);
    const after = await stat(path);
    assert.equal(after.mtimeMs, before.mtimeMs);
  } finally {
    resetCursorsCache(dir);
    await rm(dir, { recursive: true, force: true });
  }
});

test('loadCursors returns the cached object without re-reading disk', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'tud-cursors-load-'));
  resetCursorsCache(dir);
  try {
    await saveCursors(dir, { claude: { files: {}, seenHashes: ['a'], seenUsage: {} } });
    const first = await loadCursors(dir);
    await writeFile(cursorsShardPath(dir, 'claude'), '{"tampered":true}\n', 'utf8');
    const second = await loadCursors(dir);
    assert.equal(first, second);
    assert.deepEqual(second.claude?.seenHashes, ['a']);
  } finally {
    resetCursorsCache(dir);
    await rm(dir, { recursive: true, force: true });
  }
});

test('saveCursors persists in-place nested mutations and deleted cursor state', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'tud-cursors-mutation-'));
  resetCursorsCache(dir);
  try {
    await saveCursors(dir, { claude: { files: {}, seenHashes: ['a'], seenUsage: {} } });
    const cursors = await loadCursors(dir);
    cursors.claude!.seenHashes!.push('b');
    await saveCursors(dir, cursors);
    assert.deepEqual(JSON.parse(await readFile(cursorsShardPath(dir, 'claude'), 'utf8')).seenHashes, ['a', 'b']);

    delete cursors.claude;
    await saveCursors(dir, cursors);
    assert.equal(await exists(cursorsShardPath(dir, 'claude')), false);
  } finally {
    resetCursorsCache(dir);
    await rm(dir, { recursive: true, force: true });
  }
});

test('loadCursors migrates a legacy cursors.json into per-source shards', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'tud-cursors-migrate-'));
  resetCursorsCache(dir);
  try {
    const legacy = {
      claude: { files: {}, seenHashes: ['a'], seenUsage: {} },
      codex: { files: {}, seenHashes: ['x'] },
    };
    await writeFile(join(dir, 'cursors.json'), `${JSON.stringify(legacy)}\n`, 'utf8');

    const cursors = await loadCursors(dir);
    assert.deepEqual(cursors.claude?.seenHashes, ['a']);
    assert.deepEqual(cursors.codex?.seenHashes, ['x']);

    // Shards mirror the legacy payload; the old file is kept as a rollback copy.
    assert.deepEqual(JSON.parse(await readFile(cursorsShardPath(dir, 'claude'), 'utf8')).seenHashes, ['a']);
    assert.deepEqual(JSON.parse(await readFile(cursorsShardPath(dir, 'codex'), 'utf8')).seenHashes, ['x']);
    assert.equal(await exists(join(dir, 'cursors.json')), false);
    assert.equal(await exists(join(dir, 'cursors.json.bak')), true);

    // A fresh process must read the shards, not fall back to an empty state.
    resetCursorsCache(dir);
    const reloaded = await loadCursors(dir);
    assert.deepEqual(reloaded.claude?.seenHashes, ['a']);
    assert.deepEqual(reloaded.codex?.seenHashes, ['x']);
  } finally {
    resetCursorsCache(dir);
    await rm(dir, { recursive: true, force: true });
  }
});

test('a failed migration keeps the legacy cursors.json intact', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'tud-cursors-migrate-fail-'));
  resetCursorsCache(dir);
  try {
    const legacy = { claude: { files: {}, seenHashes: ['a'], seenUsage: {} } };
    await writeFile(join(dir, 'cursors.json'), `${JSON.stringify(legacy)}\n`, 'utf8');
    // A file squatting on the shard directory makes mkdir fail.
    await writeFile(join(dir, 'cursors'), 'not a directory\n', 'utf8');

    const cursors = await loadCursors(dir);
    assert.deepEqual(cursors.claude?.seenHashes, ['a']);
    assert.equal(await exists(join(dir, 'cursors.json')), true);

    resetCursorsCache(dir);
    const reloaded = await loadCursors(dir);
    assert.deepEqual(reloaded.claude?.seenHashes, ['a']);
  } finally {
    resetCursorsCache(dir);
    await rm(dir, { recursive: true, force: true });
  }
});

test('clearCursors removes every shard so the next sync re-collects', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'tud-cursors-clear-'));
  resetCursorsCache(dir);
  try {
    await saveCursors(dir, {
      claude: { files: {}, seenHashes: ['a'], seenUsage: {} },
      codex: { files: {}, seenHashes: ['x'] },
    });
    await clearCursors(dir);
    assert.deepEqual(await loadCursors(dir), {});
    assert.equal(await exists(cursorsShardPath(dir, 'claude')), false);
    assert.equal(await exists(cursorsShardPath(dir, 'codex')), false);
  } finally {
    resetCursorsCache(dir);
    await rm(dir, { recursive: true, force: true });
  }
});

test('syncMutatedCursors is false for skipped or empty rounds', () => {
  assert.equal(
    syncMutatedCursors([
      { skipped: true, filesProcessed: 0, bucketsWritten: 0 },
      { filesProcessed: 0, bucketsWritten: 0 },
    ]),
    false,
  );
  assert.equal(
    syncMutatedCursors([{ filesProcessed: 1, bucketsWritten: 0 }]),
    true,
  );
});
