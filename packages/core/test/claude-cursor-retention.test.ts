import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import test from 'node:test';

import type { CursorsFile, TokenTotals } from '../src/types.js';
import { parseClaudeIncremental } from '../src/parsers/claude.js';
import { resetProjectNameCache } from '../src/project-name.js';
import { pinHomeEnv } from './platform-fixtures.js';

const SINCE = '2026-01-01T00:00:00.000Z';

const ASSISTANT_LINE = JSON.stringify({
  type: 'assistant',
  timestamp: '2026-05-02T09:24:36.557Z',
  requestId: 'req_retention_1',
  message: {
    id: 'msg_retention_1',
    model: 'claude-sonnet-4-6',
    usage: {
      input_tokens: 100,
      output_tokens: 20,
      cache_creation_input_tokens: 0,
      cache_read_input_tokens: 50,
    },
  },
});

function usageSnapshot(): TokenTotals {
  return {
    input_tokens: 1,
    output_tokens: 1,
    cached_input_tokens: 0,
    cache_creation_input_tokens: 0,
    reasoning_output_tokens: 0,
    total_tokens: 2,
    conversation_count: 1,
  };
}

/** Temp HOME with one Claude CLI session file holding a single usage line. */
async function makeHome(): Promise<{ home: string; sessionFile: string; restore: () => void }> {
  const home = await mkdtemp(join(tmpdir(), 'ai-usage-claude-retention-'));
  const projectFolder = join(home, '.claude', 'projects', '-tmp-app');
  await mkdir(projectFolder, { recursive: true });
  const sessionFile = join(projectFolder, 'session.jsonl');
  await writeFile(sessionFile, `${ASSISTANT_LINE}\n`, 'utf8');

  const prevConfig = process.env.CLAUDE_CONFIG_DIR;
  delete process.env.CLAUDE_CONFIG_DIR;
  const restoreHome = pinHomeEnv(home);
  resetProjectNameCache();

  return {
    home,
    sessionFile,
    restore: () => {
      restoreHome();
      if (prevConfig === undefined) delete process.env.CLAUDE_CONFIG_DIR;
      else process.env.CLAUDE_CONFIG_DIR = prevConfig;
      resetProjectNameCache();
    },
  };
}

test('claude cursor caps seenUsage and keeps the newest snapshots', async () => {
  const { restore, sessionFile } = await makeHome();

  try {
    const seeded = 50_005;
    const seenUsage: Record<string, TokenTotals> = {};
    for (let i = 0; i < seeded; i += 1) seenUsage[`seed:${i}`] = usageSnapshot();
    const cursors: CursorsFile = {
      claude: { files: {}, seenHashes: [], seenUsage },
    };

    const { result, cursors: next } = await parseClaudeIncremental(cursors, SINCE);
    assert.equal(result.eventsParsed, 1);

    const keys = Object.keys(next.claude!.seenUsage!);
    assert.equal(keys.length, 50_000);
    // Oldest six snapshots fall off; the freshly parsed message stays.
    for (const dropped of ['seed:0', 'seed:1', 'seed:2', 'seed:3', 'seed:4', 'seed:5']) {
      assert.equal(next.claude!.seenUsage![dropped], undefined, `${dropped} should be evicted`);
    }
    assert.ok(next.claude!.seenUsage!['seed:6'], 'seed:6 should survive');
    const parsed = next.claude!.seenUsage!['msg_retention_1:req_retention_1'];
    assert.ok(parsed, 'parsed message snapshot should be recorded');
    assert.equal(parsed.input_tokens, 100);
    assert.equal(parsed.output_tokens, 20);
    assert.equal(parsed.cached_input_tokens, 50);
    assert.ok(keys.at(-1) === 'msg_retention_1:req_retention_1');
    assert.equal(next.claude!.files[sessionFile]?.offset, Buffer.byteLength(`${ASSISTANT_LINE}\n`));
  } finally {
    restore();
  }
});

test('claude cursor does not mirror seenUsage keys into seenHashes', async () => {
  const { restore } = await makeHome();

  try {
    const cursors: CursorsFile = {
      claude: {
        files: {},
        seenHashes: ['legacy:keep', 'seed:0'],
        seenUsage: { 'seed:0': usageSnapshot() },
      },
    };

    const { cursors: next } = await parseClaudeIncremental(cursors, SINCE);
    // Legacy key covered by seenUsage is redundant; the parsed message key is
    // only tracked once, in seenUsage.
    assert.deepEqual(next.claude!.seenHashes, ['legacy:keep']);
    assert.ok(next.claude!.seenUsage!['msg_retention_1:req_retention_1']);
  } finally {
    restore();
  }
});

test('claude cursor drops offsets for deleted session files', async () => {
  const { restore, sessionFile } = await makeHome();

  try {
    const ghost = join(tmpdir(), 'ai-usage-claude-retention-ghost', 'gone.jsonl');
    const cursors: CursorsFile = {
      claude: {
        files: {
          [ghost]: { inode: 1, offset: 42 },
          [sessionFile]: { inode: 999, offset: 0 },
        },
        seenHashes: [],
        seenUsage: {},
      },
    };

    const { cursors: next } = await parseClaudeIncremental(cursors, SINCE);
    assert.equal(next.claude!.files[ghost], undefined);
    assert.ok(next.claude!.files[sessionFile], 'live session file keeps its cursor');
  } finally {
    restore();
  }
});

test('claude incremental sync stays idempotent after the new bookkeeping', async () => {
  const { restore } = await makeHome();

  try {
    const first = await parseClaudeIncremental({}, SINCE);
    assert.equal(first.result.eventsParsed, 1);
    assert.equal(first.result.buckets.length, 1);

    const second = await parseClaudeIncremental(first.cursors, SINCE);
    assert.equal(second.result.eventsParsed, 0);
    assert.equal(second.result.buckets.length, 0);
    assert.deepEqual(second.cursors.claude!.seenHashes, []);
  } finally {
    restore();
  }
});
