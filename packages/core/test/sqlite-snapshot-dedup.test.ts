import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { parseKiroIncremental } from '../src/parsers/kiro.js';
import { parseTraeIncremental } from '../src/parsers/trae.js';
import { sqliteFileFingerprint } from '../src/parsers/sqlite.js';
import { syncCodebuddy, syncGoose, syncKiro, syncTrae, syncWarp, syncZcode, syncZed } from '../src/sync/index.js';
import { appendBuckets, loadBucketsForRange, saveCursors } from '../src/queue/index.js';
import type { CursorsFile, TudConfig } from '../src/types.js';

const SINCE = '2026-01-01T00:00:00.000Z';

test('sqliteFileFingerprint detects WAL sidecar writes even if main db is untouched', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'tud-wal-fp-'));
  try {
    const dbPath = join(dir, 'test.sqlite');
    await writeFile(dbPath, 'main-db');
    const fp1 = sqliteFileFingerprint(dbPath);
    assert.ok(fp1);

    await writeFile(`${dbPath}-wal`, 'wal-frame-1');
    const fp2 = sqliteFileFingerprint(dbPath);
    assert.ok(fp2);
    assert.notEqual(fp2, fp1);

    await writeFile(`${dbPath}-wal`, 'wal-frame-1-plus-more');
    const fp3 = sqliteFileFingerprint(dbPath);
    assert.ok(fp3);
    assert.notEqual(fp3, fp2);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('syncZcode does not double-count >50,000 rows, self-heals inflated buckets, and retracts stale unknown rows', async () => {
  const tmp = await mkdtemp(join(tmpdir(), 'tud-zcode-50k-'));
  const dataDir = join(tmp, 'data');
  const zcodeHome = join(tmp, 'zcode');
  const dbDir = join(zcodeHome, 'cli', 'db');
  const prevZcodeHome = process.env.ZCODE_HOME;
  process.env.ZCODE_HOME = zcodeHome;

  try {
    await mkdir(dataDir, { recursive: true });
    await mkdir(dbDir, { recursive: true });

    const dbPath = join(dbDir, 'db.sqlite');
    const db = new DatabaseSync(dbPath);
    db.exec(`
      CREATE TABLE message (id TEXT PRIMARY KEY, data TEXT);
      CREATE TABLE model_usage (
        id TEXT PRIMARY KEY,
        session_id TEXT,
        assistant_message_id TEXT,
        model_id TEXT,
        started_at INTEGER,
        completed_at INTEGER,
        input_tokens INTEGER,
        output_tokens INTEGER,
        reasoning_tokens INTEGER,
        cache_creation_input_tokens INTEGER,
        cache_read_input_tokens INTEGER,
        computed_total_tokens INTEGER
      );
    `);
    db.exec('BEGIN');
    const insert = db.prepare(`
      INSERT INTO model_usage VALUES (?, ?, NULL, ?, ?, ?, ?, ?, 0, 0, 0, ?)
    `);
    const ts = Date.parse('2026-12-29T10:00:00.000Z');
    for (let i = 1; i <= 50_001; i++) {
      insert.run(`u-${i}`, 's-1', 'glm-4.7', ts, ts, 80, 20, 100);
    }
    db.exec('COMMIT');
    db.close();

    // Seed both an inflated glm-4.7 bucket and a stale unknown bucket in the
    // same half-hour group; snapshot sync must replace glm-4.7 and retract
    // unknown without adding unknown's tokens onto glm-4.7.
    await appendBuckets(dataDir, [
      {
        source: 'zcode',
        collector: 'zcode',
        model: 'glm-4.7',
        project: 'unknown',
        hour_start: '2026-12-29T10:00:00.000Z',
        input_tokens: 8_000_000,
        cached_input_tokens: 0,
        cache_creation_input_tokens: 0,
        output_tokens: 2_000_000,
        reasoning_output_tokens: 0,
        total_tokens: 10_000_000,
        conversation_count: 100_000,
      },
      {
        source: 'zcode',
        collector: 'zcode',
        model: 'unknown',
        project: 'unknown',
        hour_start: '2026-12-29T10:00:00.000Z',
        input_tokens: 500,
        cached_input_tokens: 0,
        cache_creation_input_tokens: 0,
        output_tokens: 500,
        reasoning_output_tokens: 0,
        total_tokens: 1_000,
        conversation_count: 10,
      },
    ]);
    await saveCursors(dataDir, { zcode: { messages: {} } } as CursorsFile);

    const config = {
      deviceId: '00000000-0000-4000-8000-000000000001',
      statsSince: SINCE,
      localCollectSince: SINCE,
      hostname: 'test',
      dataDir,
      juejin: { enabled: false, apiUrl: '', authMode: 'tbd' },
      serverPort: 0,
    } as TudConfig;

    // Round 1: self-heals to exact 5,000,100 (NOT 5,001,100 from stale unknown).
    const r1 = await syncZcode(dataDir, config);
    assert.equal(r1.eventsParsed, 50_001);
    let rows = await loadBucketsForRange(dataDir, SINCE);
    const glmRow = rows.find((r) => r.model === 'glm-4.7');
    const unknownRow = rows.find((r) => r.model === 'unknown');
    assert.ok(glmRow);
    assert.equal(glmRow.total_tokens, 5_000_100);
    assert.equal(glmRow.conversation_count, 50_001);
    assert.equal(unknownRow?.total_tokens ?? 0, 0);

    // Rounds 2-4: unchanged DB -> 0 events parsed, total stays exact 5,000,100.
    for (let round = 2; round <= 4; round++) {
      const r = await syncZcode(dataDir, config);
      assert.equal(r.eventsParsed, 0);
      assert.equal(r.bucketsWritten, 0);
    }

    // Add 1 more row -> snapshot replaces cleanly to 5,000,200.
    const db2 = new DatabaseSync(dbPath);
    db2
      .prepare('INSERT INTO model_usage VALUES (?, ?, NULL, ?, ?, ?, ?, ?, 0, 0, 0, ?)')
      .run('u-50002', 's-1', 'glm-4.7', ts, ts, 80, 20, 100);
    db2.close();

    const r5 = await syncZcode(dataDir, config);
    assert.equal(r5.eventsParsed, 50_002);
    rows = await loadBucketsForRange(dataDir, SINCE);
    assert.equal(rows.find((r) => r.model === 'glm-4.7')!.total_tokens, 5_000_200);
  } finally {
    if (prevZcodeHome === undefined) delete process.env.ZCODE_HOME;
    else process.env.ZCODE_HOME = prevZcodeHome;
    await rm(tmp, { recursive: true, force: true });
  }
});

test('parseTraeIncremental skips unchanged DB without snapshot flag and preserves errors', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'tud-trae-fp-'));
  const prevEnv = process.env.TRAE_DECRYPTED_DB_TRAE_CN_IDE;
  try {
    const dbPath = join(dir, 'trae.sqlite');
    const db = new DatabaseSync(dbPath);
    db.exec('CREATE TABLE chat_turn (id TEXT PRIMARY KEY, context TEXT, created_at TEXT, project_path TEXT)');
    db.prepare('INSERT INTO chat_turn VALUES (?, ?, ?, ?)').run(
      't-1',
      JSON.stringify({
        token_usage: { prompt_tokens: 60, completion_tokens: 40 },
        persist_user_message_context: { model_info: { config_name: 'doubao-1.5' } },
      }),
      '2026-12-29T10:00:00.000Z',
      '/tmp/demo',
    );
    db.close();

    process.env.TRAE_DECRYPTED_DB_TRAE_CN_IDE = dbPath;
    const first = await parseTraeIncremental({ trae: { seenHashes: ['legacy'] } }, SINCE, {
      dataDir: dir,
      skipGlobal: true,
    });
    assert.equal(first.result.eventsParsed, 1);
    assert.equal(first.result.snapshot, true);
    assert.equal(first.cursors.trae?.seenHashes, undefined);

    const second = await parseTraeIncremental(first.cursors, SINCE, {
      dataDir: dir,
      skipGlobal: true,
    });
    assert.equal(second.result.eventsParsed, 0);
    assert.equal(second.result.filesProcessed, 0);
    assert.equal(second.result.snapshot, undefined);
  } finally {
    if (prevEnv === undefined) delete process.env.TRAE_DECRYPTED_DB_TRAE_CN_IDE;
    else process.env.TRAE_DECRYPTED_DB_TRAE_CN_IDE = prevEnv;
    await rm(dir, { recursive: true, force: true });
  }
});

test('syncTrae preserves partial error in SyncResult when one DB is unchanged and another misses key', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'tud-trae-partial-err-'));
  const dataDir = join(dir, 'data');
  const homeDir = join(dir, 'home');
  const prevEnv = process.env.TRAE_DECRYPTED_DB_TRAE_CN_IDE;
  const prevHome = process.env.HOME;
  const prevAppData = process.env.APPDATA;
  const prevXdg = process.env.XDG_CONFIG_HOME;

  try {
    await mkdir(dataDir, { recursive: true });
    await mkdir(homeDir, { recursive: true });

    const plainPath = join(dir, 'trae-cn.sqlite');
    const db = new DatabaseSync(plainPath);
    db.exec('CREATE TABLE chat_turn (id TEXT PRIMARY KEY, context TEXT, created_at TEXT, project_path TEXT)');
    db.prepare('INSERT INTO chat_turn VALUES (?, ?, ?, ?)').run(
      't-1',
      JSON.stringify({
        token_usage: { prompt_tokens: 60, completion_tokens: 40 },
        persist_user_message_context: { model_info: { config_name: 'doubao-1.5' } },
      }),
      '2026-12-29T10:00:00.000Z',
      '/tmp/demo',
    );
    db.close();

    // Place a dummy encrypted global Trae DB without a SQLCipher key.
    const encryptedDir =
      process.platform === 'darwin'
        ? join(homeDir, 'Library', 'Application Support', 'Trae', 'ModularData', 'ai-agent')
        : process.platform === 'win32'
          ? join(homeDir, 'AppData', 'Roaming', 'Trae', 'ModularData', 'ai-agent')
          : join(homeDir, '.config', 'Trae', 'ModularData', 'ai-agent');
    await mkdir(encryptedDir, { recursive: true });
    await writeFile(join(encryptedDir, 'database.db'), 'not-a-valid-key-db');

    process.env.TRAE_DECRYPTED_DB_TRAE_CN_IDE = plainPath;
    process.env.HOME = homeDir;
    process.env.APPDATA = join(homeDir, 'AppData', 'Roaming');
    process.env.XDG_CONFIG_HOME = join(homeDir, '.config');

    const config = {
      deviceId: '00000000-0000-4000-8000-000000000002',
      statsSince: SINCE,
      localCollectSince: SINCE,
      hostname: 'test',
      dataDir,
      juejin: { enabled: false, apiUrl: '', authMode: 'tbd' },
      serverPort: 0,
    } as TudConfig;

    // Round 1: trae-cn-ide parses 1 event while trae-ide reports missing key.
    const r1 = await syncTrae(dataDir, config);
    assert.equal(r1.eventsParsed, 1);
    assert.equal(r1.skipped, undefined);
    assert.match(r1.error ?? '', /trae-ide/);

    // Round 2: trae-cn-ide is unchanged (0 buckets) while trae-ide still misses key.
    const r2 = await syncTrae(dataDir, config);
    assert.equal(r2.eventsParsed, 0);
    assert.equal(r2.bucketsWritten, 0);
    assert.match(r2.error ?? '', /trae-ide/);
  } finally {
    if (prevEnv === undefined) delete process.env.TRAE_DECRYPTED_DB_TRAE_CN_IDE;
    else process.env.TRAE_DECRYPTED_DB_TRAE_CN_IDE = prevEnv;
    if (prevHome === undefined) delete process.env.HOME;
    else process.env.HOME = prevHome;
    if (prevAppData === undefined) delete process.env.APPDATA;
    else process.env.APPDATA = prevAppData;
    if (prevXdg === undefined) delete process.env.XDG_CONFIG_HOME;
    else process.env.XDG_CONFIG_HOME = prevXdg;
    await rm(dir, { recursive: true, force: true });
  }
});

test('parseKiroIncremental does not cache dbFingerprint on missing table and does not copy JSONL seenHashes on empty sqlite', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'tud-kiro-fp-'));
  const prevDb = process.env.KIRO_CLI_DB_PATH;
  const prevSessions = process.env.KIRO_CLI_SESSIONS_DIR;
  try {
    const dbPath = join(dir, 'kiro.sqlite');
    const db = new DatabaseSync(dbPath);
    db.exec('CREATE TABLE unrelated (id TEXT PRIMARY KEY)');
    db.close();

    process.env.KIRO_CLI_DB_PATH = dbPath;
    process.env.KIRO_CLI_SESSIONS_DIR = join(dir, 'no-sessions');

    const cursors: CursorsFile = {
      kiro: { seenHashes: ['jsonl-hash-1', 'jsonl-hash-2'] },
    };

    // Missing `conversations_v2` table -> liveRequestIds is null. A cap heal
    // must not snapshot a partial read, so the JSONL cursor stays put.
    await parseKiroIncremental(cursors, SINCE);
    assert.equal(cursors.kiro?.dbFingerprint, undefined);
    assert.equal(cursors.kiro?.sqliteSeenHashes, undefined);
    assert.equal(cursors.kiro?.cursorCapHealed, undefined);
    assert.deepEqual(cursors.kiro?.seenHashes, ['jsonl-hash-1', 'jsonl-hash-2']);

    // Create empty `conversations_v2` table -> must cache dbFingerprint, but must NOT copy JSONL hashes.
    const db2 = new DatabaseSync(dbPath);
    db2.exec('CREATE TABLE conversations_v2 (conversation_id TEXT PRIMARY KEY, value TEXT)');
    db2.close();

    // The first successful scan is the cap-heal snapshot, so the empty table
    // records an empty sqlite seen set rather than copying JSONL hashes.
    await parseKiroIncremental(cursors, SINCE);
    assert.equal(typeof cursors.kiro?.dbFingerprint, 'string');
    assert.equal(cursors.kiro?.cursorCapHealed, true);
    assert.deepEqual(cursors.kiro?.sqliteSeenHashes ?? [], []);
  } finally {
    if (prevDb === undefined) delete process.env.KIRO_CLI_DB_PATH;
    else process.env.KIRO_CLI_DB_PATH = prevDb;
    if (prevSessions === undefined) delete process.env.KIRO_CLI_SESSIONS_DIR;
    else process.env.KIRO_CLI_SESSIONS_DIR = prevSessions;
    await rm(dir, { recursive: true, force: true });
  }
});

function testConfig(dataDir: string): TudConfig {
  return {
    deviceId: '00000000-0000-4000-8000-000000000099',
    statsSince: SINCE,
    localCollectSince: SINCE,
    hostname: 'test',
    dataDir,
    juejin: { enabled: false, apiUrl: '', authMode: 'tbd' },
    serverPort: 0,
  } as TudConfig;
}

function sourceTotal(rows: Array<{ source: string; total_tokens: number }>, source: string): number {
  return rows.filter((row) => row.source === source).reduce((sum, row) => sum + row.total_tokens, 0);
}

test('syncGoose snapshot heals a truncated session cursor without recounting', async () => {
  const tmp = await mkdtemp(join(tmpdir(), 'tud-goose-heal-'));
  const dataDir = join(tmp, 'data');
  const dbPath = join(tmp, 'sessions.db');
  const prev = process.env.AI_USAGE_GOOSE_DB;
  process.env.AI_USAGE_GOOSE_DB = dbPath;
  try {
    await mkdir(dataDir, { recursive: true });
    const db = new DatabaseSync(dbPath);
    db.exec(`CREATE TABLE sessions (
      id TEXT PRIMARY KEY, model_config_json TEXT, created_at TEXT,
      accumulated_total_tokens INTEGER, accumulated_input_tokens INTEGER, accumulated_output_tokens INTEGER
    )`);
    const insert = db.prepare('INSERT INTO sessions VALUES (?, ?, ?, ?, ?, ?)');
    insert.run('s1', JSON.stringify({ model_name: 'gpt-4' }), '2026-12-29T10:00:00Z', 150, 100, 50);
    insert.run('s2', JSON.stringify({ model_name: 'gpt-4' }), '2026-12-29T10:00:00Z', 150, 100, 50);
    db.close();

    await saveCursors(dataDir, {
      goose: {
        sessionTotals: { s2: { input: 100, output: 50, total: 150 } },
        dbFingerprint: 'stale',
      },
    } as CursorsFile);
    await appendBuckets(dataDir, [{
      source: 'goose', collector: 'goose', model: 'gpt-4', project: 'unknown',
      hour_start: '2026-12-29T10:00:00.000Z',
      input_tokens: 400, cached_input_tokens: 0, cache_creation_input_tokens: 0,
      output_tokens: 200, reasoning_output_tokens: 0, total_tokens: 600, conversation_count: 4,
    }]);

    await syncGoose(dataDir, testConfig(dataDir));
    assert.equal(sourceTotal(await loadBucketsForRange(dataDir, SINCE), 'goose'), 300);
    await syncGoose(dataDir, testConfig(dataDir));
    assert.equal(sourceTotal(await loadBucketsForRange(dataDir, SINCE), 'goose'), 300);
  } finally {
    if (prev === undefined) delete process.env.AI_USAGE_GOOSE_DB;
    else process.env.AI_USAGE_GOOSE_DB = prev;
    await rm(tmp, { recursive: true, force: true });
  }
});

test('syncWarp heals a truncated conversation cursor once, then stays incremental', async () => {
  const tmp = await mkdtemp(join(tmpdir(), 'tud-warp-heal-'));
  const dataDir = join(tmp, 'data');
  const dbPath = join(tmp, 'warp.sqlite');
  const prev = process.env.AI_USAGE_WARP_DB;
  process.env.AI_USAGE_WARP_DB = dbPath;
  const data = (tokens: number) => JSON.stringify({
    conversation_usage_metadata: { token_usage: [{ model_id: 'claude', warp_tokens: tokens, byok_tokens: 0 }] },
  });
  try {
    await mkdir(dataDir, { recursive: true });
    const db = new DatabaseSync(dbPath);
    db.exec(`CREATE TABLE agent_conversations (conversation_id TEXT, conversation_data TEXT, last_modified_at TEXT);
             CREATE TABLE ai_queries (conversation_id TEXT, start_ts TEXT, working_directory TEXT);`);
    db.prepare('INSERT INTO agent_conversations VALUES (?, ?, ?)').run('c1', data(100), '2026-12-29 10:00:00');
    db.prepare('INSERT INTO agent_conversations VALUES (?, ?, ?)').run('c2', data(100), '2026-12-29 10:00:00');
    db.prepare('INSERT INTO ai_queries VALUES (?, ?, ?)').run('c1', '2026-12-29 10:00:00', '/tmp/p');
    db.prepare('INSERT INTO ai_queries VALUES (?, ?, ?)').run('c2', '2026-12-29 10:00:00', '/tmp/p');
    db.close();

    await saveCursors(dataDir, {
      warp: { conversationTotals: { 'c2|claude': { tokens: 100 } } },
    } as CursorsFile);
    await appendBuckets(dataDir, [{
      source: 'warp', collector: 'warp', model: 'claude', project: 'p',
      hour_start: '2026-12-29T10:00:00.000Z',
      input_tokens: 400, cached_input_tokens: 0, cache_creation_input_tokens: 0,
      output_tokens: 0, reasoning_output_tokens: 0, total_tokens: 400, conversation_count: 4,
    }]);

    await syncWarp(dataDir, testConfig(dataDir));
    assert.equal(sourceTotal(await loadBucketsForRange(dataDir, SINCE), 'warp'), 200);

    const db2 = new DatabaseSync(dbPath);
    db2.prepare('UPDATE agent_conversations SET conversation_data = ?, last_modified_at = ? WHERE conversation_id = ?')
      .run(data(140), '2026-12-29 11:00:00', 'c1');
    db2.close();
    await syncWarp(dataDir, testConfig(dataDir));
    assert.equal(sourceTotal(await loadBucketsForRange(dataDir, SINCE), 'warp'), 240);
  } finally {
    if (prev === undefined) delete process.env.AI_USAGE_WARP_DB;
    else process.env.AI_USAGE_WARP_DB = prev;
    await rm(tmp, { recursive: true, force: true });
  }
});

test('syncZed heals a dropped thread total and does not recount the later delta', async () => {
  const tmp = await mkdtemp(join(tmpdir(), 'tud-zed-heal-'));
  const dataDir = join(tmp, 'data');
  const dbPath = join(tmp, 'threads.db');
  const prev = process.env.AI_USAGE_ZED_DB;
  process.env.AI_USAGE_ZED_DB = dbPath;
  const blob = (input: number, updated: string) => Buffer.from(JSON.stringify({
    model: { model: 'claude-sonnet-4' },
    cumulative_token_usage: {
      input_tokens: input, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0,
    },
    updated_at: updated,
  }));
  try {
    await mkdir(dataDir, { recursive: true });
    const db = new DatabaseSync(dbPath);
    db.exec('CREATE TABLE threads (id TEXT PRIMARY KEY, updated_at TEXT, created_at TEXT, data_type TEXT, data BLOB)');
    db.prepare('INSERT INTO threads VALUES (?, ?, ?, ?, ?)').run(
      't1', '2026-12-29T10:00:00.000Z', '2026-12-29T10:00:00.000Z', 'json', blob(100, '2026-12-29T10:00:00.000Z'),
    );
    db.prepare('INSERT INTO threads VALUES (?, ?, ?, ?, ?)').run(
      't2', '2026-12-29T11:00:00.000Z', '2026-12-29T11:00:00.000Z', 'json', blob(100, '2026-12-29T11:00:00.000Z'),
    );
    db.close();

    await saveCursors(dataDir, {
      zed: {
        threadTotals: { t2: { input: 100, output: 0, cache_read: 0, cache_write: 0 } },
        lastUpdatedAt: '2026-12-29T11:00:00.000Z',
        dbFingerprint: 'stale',
      },
    } as CursorsFile);
    await appendBuckets(dataDir, [
      {
        source: 'zed', collector: 'zed', model: 'claude-sonnet-4', project: 'unknown',
        hour_start: '2026-12-29T10:00:00.000Z',
        input_tokens: 100, cached_input_tokens: 0, cache_creation_input_tokens: 0,
        output_tokens: 0, reasoning_output_tokens: 0, total_tokens: 100, conversation_count: 1,
      },
      {
        source: 'zed', collector: 'zed', model: 'claude-sonnet-4', project: 'unknown',
        hour_start: '2026-12-29T11:00:00.000Z',
        input_tokens: 100, cached_input_tokens: 0, cache_creation_input_tokens: 0,
        output_tokens: 0, reasoning_output_tokens: 0, total_tokens: 100, conversation_count: 1,
      },
    ]);

    await syncZed(dataDir, testConfig(dataDir));
    assert.equal(sourceTotal(await loadBucketsForRange(dataDir, SINCE), 'zed'), 200);

    const db2 = new DatabaseSync(dbPath);
    db2.prepare('UPDATE threads SET updated_at = ?, data = ? WHERE id = ?')
      .run('2026-12-29T12:00:00.000Z', blob(130, '2026-12-29T12:00:00.000Z'), 't1');
    db2.close();
    await syncZed(dataDir, testConfig(dataDir));
    assert.equal(sourceTotal(await loadBucketsForRange(dataDir, SINCE), 'zed'), 230);
  } finally {
    if (prev === undefined) delete process.env.AI_USAGE_ZED_DB;
    else process.env.AI_USAGE_ZED_DB = prev;
    await rm(tmp, { recursive: true, force: true });
  }
});

test('syncKiro heals a truncated sqlite seen set without recounting', async () => {
  const tmp = await mkdtemp(join(tmpdir(), 'tud-kiro-heal-'));
  const dataDir = join(tmp, 'data');
  const dbPath = join(tmp, 'kiro.sqlite');
  const prevDb = process.env.KIRO_CLI_DB_PATH;
  const prevSessions = process.env.KIRO_CLI_SESSIONS_DIR;
  process.env.KIRO_CLI_DB_PATH = dbPath;
  process.env.KIRO_CLI_SESSIONS_DIR = join(tmp, 'no-sessions');
  try {
    await mkdir(dataDir, { recursive: true });
    const value = JSON.stringify({
      model_info: { model_id: 'claude' },
      user_turn_metadata: {
        requests: ['r1', 'r2'].map((id) => ({
          request_id: id,
          input_token_count: 10,
          output_token_count: 5,
          request_start_timestamp_ms: Date.parse('2026-12-29T10:00:00Z'),
        })),
      },
    });
    const db = new DatabaseSync(dbPath);
    db.exec('CREATE TABLE conversations_v2 (conversation_id TEXT PRIMARY KEY, value TEXT)');
    db.prepare('INSERT INTO conversations_v2 VALUES (?, ?)').run('conv', value);
    db.close();

    await saveCursors(dataDir, {
      kiro: { seenHashes: [], sqliteSeenHashes: ['r2'], dbFingerprint: 'stale' },
    } as CursorsFile);
    await appendBuckets(dataDir, [{
      source: 'kiro', collector: 'kiro-cli', model: 'claude', project: 'conv',
      hour_start: '2026-12-29T10:00:00.000Z',
      input_tokens: 20, cached_input_tokens: 0, cache_creation_input_tokens: 0,
      output_tokens: 10, reasoning_output_tokens: 0, total_tokens: 30, conversation_count: 2,
    }]);

    await syncKiro(dataDir, testConfig(dataDir));
    assert.equal(sourceTotal(await loadBucketsForRange(dataDir, SINCE), 'kiro'), 30);
    await syncKiro(dataDir, testConfig(dataDir));
    assert.equal(sourceTotal(await loadBucketsForRange(dataDir, SINCE), 'kiro'), 30);
  } finally {
    if (prevDb === undefined) delete process.env.KIRO_CLI_DB_PATH;
    else process.env.KIRO_CLI_DB_PATH = prevDb;
    if (prevSessions === undefined) delete process.env.KIRO_CLI_SESSIONS_DIR;
    else process.env.KIRO_CLI_SESSIONS_DIR = prevSessions;
    await rm(tmp, { recursive: true, force: true });
  }
});

test('syncCodebuddy heals truncated extension cursors without recounting', async () => {
  const tmp = await mkdtemp(join(tmpdir(), 'tud-cb-heal-'));
  const dataDir = join(tmp, 'data');
  const root = join(tmp, 'ext');
  const msgDir = join(root, 'user1', 'CodeBuddy', 'user1', 'history', 'ws1', 'sess1', 'messages');
  const prevExt = process.env.CODEBUDDY_EXTENSION_ROOTS;
  const prevCli = process.env.CODEBUDDY_PROJECT_ROOTS;
  process.env.CODEBUDDY_EXTENSION_ROOTS = root;
  process.env.CODEBUDDY_PROJECT_ROOTS = join(tmp, 'no-cli');
  try {
    await mkdir(dataDir, { recursive: true });
    await mkdir(msgDir, { recursive: true });
    const writeMsg = async (id: string, tokens: number) => {
      await writeFile(join(msgDir, `${id}.json`), JSON.stringify({
        id, role: 'assistant', createdAt: '2026-12-29T10:00:00.000Z',
        extra: { modelId: 'gpt', statsSnapshot: { inputTokens: tokens, outputTokens: 0 } },
      }));
    };
    await writeMsg('m1', 11);
    await writeMsg('m2', 22);

    await saveCursors(dataDir, {
      codebuddy: { seenIds: [], fileOffsets: {}, stepUsage: true, extSeenIds: ['m2'], extFileMtimes: {} },
    } as CursorsFile);
    await appendBuckets(dataDir, [
      {
        source: 'codebuddy', collector: 'codebuddy', model: 'gpt', project: 'unknown',
        hour_start: '2026-12-29T10:00:00.000Z',
        input_tokens: 33, cached_input_tokens: 0, cache_creation_input_tokens: 0,
        output_tokens: 0, reasoning_output_tokens: 0, total_tokens: 33, conversation_count: 2,
      },
      {
        source: 'codebuddy', collector: 'codebuddy', model: 'gpt', project: 'unknown',
        hour_start: '2026-11-02T10:00:00.000Z',
        input_tokens: 40, cached_input_tokens: 0, cache_creation_input_tokens: 0,
        output_tokens: 0, reasoning_output_tokens: 0, total_tokens: 40, conversation_count: 1,
      },
    ]);

    await syncCodebuddy(dataDir, testConfig(dataDir));
    assert.equal(sourceTotal(await loadBucketsForRange(dataDir, SINCE), 'codebuddy'), 33);
    await syncCodebuddy(dataDir, testConfig(dataDir));
    assert.equal(sourceTotal(await loadBucketsForRange(dataDir, SINCE), 'codebuddy'), 33);
  } finally {
    if (prevExt === undefined) delete process.env.CODEBUDDY_EXTENSION_ROOTS;
    else process.env.CODEBUDDY_EXTENSION_ROOTS = prevExt;
    if (prevCli === undefined) delete process.env.CODEBUDDY_PROJECT_ROOTS;
    else process.env.CODEBUDDY_PROJECT_ROOTS = prevCli;
    await rm(tmp, { recursive: true, force: true });
  }
});
