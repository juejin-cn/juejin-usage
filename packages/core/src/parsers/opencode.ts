import {
  localEvidence,
  measureSpeed,
  validUsageFields,
  withSpeedEvidence,
} from '../local-metrics.js';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';

import type { CursorsFile, QueueBucket, TokenTotals } from '../types.js';
import {
  opencodeDataDir,
  opencodeDbPath,
  opencodeMessagesDir,
} from '../paths.js';
import { resolveProjectName } from '../project-name.js';
import { toUtcHalfHourStart } from '../queue/keys.js';
import {
  accumulateBucket,
  bucketsFromState,
  pruneUnseenCursorMessages,
  type BucketAccumulator,
} from './shared.js';
import { queryDbJson } from './sqlite.js';
import { diffGeminiTotals, sameGeminiTotals } from './gemini.js';

export const OPENCODE_COLLECTOR = 'opencode';

type OpencodeTotals = Omit<TokenTotals, 'conversation_count'>;

interface OpencodeMessageSnapshot {
  lastTotals: OpencodeTotals;
  /** True once this message's speed evidence was emitted. */
  speedRecorded?: boolean;
}

export function normalizeOpencodeTokens(
  tokens: Record<string, unknown> | null | undefined,
): OpencodeTotals | null {
  if (!tokens || typeof tokens !== 'object') return null;
  const input = Math.max(0, Math.floor(Number(tokens.input) || 0));
  const output = Math.max(0, Math.floor(Number(tokens.output) || 0));
  const reasoning = Math.max(0, Math.floor(Number(tokens.reasoning) || 0));
  const cache = tokens.cache as { read?: number; write?: number } | undefined;
  const cached = Math.max(0, Math.floor(Number(cache?.read) || 0));
  const cacheWrite = Math.max(0, Math.floor(Number(cache?.write) || 0));
  const total = input + output + reasoning + cached + cacheWrite;
  if (total === 0) return null;
  return {
    input_tokens: input,
    cached_input_tokens: cached,
    cache_creation_input_tokens: cacheWrite,
    output_tokens: output,
    reasoning_output_tokens: reasoning,
    total_tokens: total,
    local_metrics: localEvidence(
      0,
      false,
      validUsageFields([tokens.input], [cache?.read, cache?.write]),
      validUsageFields([tokens.input], [cache?.read, cache?.write]),
    ),
  };
}

export function deriveOpencodeMessageKey(
  sessionId: string | null | undefined,
  msgId: string | null | undefined,
): string | null {
  if (!sessionId || !msgId) return null;
  return `${sessionId}|${msgId}`;
}

function coerceEpochMs(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value < 1e12 ? value * 1000 : value;
  }
  if (typeof value === 'string' && value.trim()) {
    const n = Number(value);
    if (Number.isFinite(n)) return n < 1e12 ? n * 1000 : n;
    const d = Date.parse(value);
    if (!Number.isNaN(d)) return d;
  }
  return null;
}

function projectFromRoot(...rootPaths: unknown[]): string {
  for (const rootPath of rootPaths) {
    if (typeof rootPath !== 'string' || !rootPath.trim()) continue;
    const name = resolveProjectName(rootPath);
    if (name !== 'unknown') return name;
  }
  return 'unknown';
}

function stringField(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

/** V1 stores a model id string. V2 stores `{ id, providerID, variant }` on `$.model`. */
export function opencodeModelName(row: Record<string, unknown>): string {
  const direct =
    stringField(row.modelID) || stringField(row.modelObjectId) || stringField(row.modelId);
  if (direct) return direct;

  const model = row.model;
  if (model && typeof model === 'object') {
    const rec = model as { id?: unknown; modelID?: unknown };
    return stringField(rec.id) || stringField(rec.modelID) || 'unknown';
  }
  if (typeof model !== 'string' || !model.trim()) return 'unknown';
  const trimmed = model.trim();
  if (!trimmed.startsWith('{')) return trimmed;
  try {
    const parsed = JSON.parse(trimmed) as { id?: unknown; modelID?: unknown };
    return stringField(parsed.id) || stringField(parsed.modelID) || 'unknown';
  } catch {
    return 'unknown';
  }
}

function ingestMessage(
  opts: {
    messageKey: string | null;
    currentTotals: OpencodeTotals;
    model: string;
    project: string;
    timestampMs: number | null;
    /** `time.completed - time.created` when both timestamps exist. */
    durationMs?: number | null;
    sinceMs: number;
    messageIndex: Record<string, OpencodeMessageSnapshot>;
    bucketState: BucketAccumulator;
  },
): number {
  const {
    messageKey,
    currentTotals,
    model,
    project,
    timestampMs,
    durationMs,
    sinceMs,
    messageIndex,
    bucketState,
  } = opts;

  const entry = messageKey ? messageIndex[messageKey] : undefined;
  const prev = entry?.lastTotals;
  const delta = diffGeminiTotals(currentTotals, prev);
  if (!delta) return 0;
  if (!timestampMs) return 0;

  const tsIso = new Date(timestampMs).toISOString();
  const hourStart = toUtcHalfHourStart(tsIso);
  if (!hourStart) return 0;
  // Message rows are updated in place. Keep the totals pending until the row
  // has a usable timestamp so a later completion update is still collectable.
  if (messageKey && !sameGeminiTotals(currentTotals, prev)) {
    messageIndex[messageKey] = {
      lastTotals: currentTotals,
      ...(entry?.speedRecorded ? { speedRecorded: true } : {}),
    };
  }
  if (new Date(hourStart).getTime() < sinceMs) return 0;

  let localMetrics = localEvidence(
    messageKey && !prev ? 1 : 0,
    !!messageKey,
    currentTotals.local_metrics?.cacheReadComplete ?? false,
    currentTotals.local_metrics?.cacheWriteComplete ?? false,
  );
  // `time.created` → `time.completed` is the exact request duration. Record
  // it once per message, using the final (completed) output token totals.
  const recorded = messageKey ? messageIndex[messageKey]?.speedRecorded : false;
  const speed =
    !recorded && durationMs != null
      ? measureSpeed(
          currentTotals.output_tokens + currentTotals.reasoning_output_tokens,
          0,
          durationMs,
        )
      : null;
  if (speed) {
    localMetrics = withSpeedEvidence(localMetrics, speed);
    if (messageKey && messageIndex[messageKey]) {
      messageIndex[messageKey]!.speedRecorded = true;
    }
  }

  accumulateBucket(
    bucketState,
    'opencode',
    model || 'unknown',
    project,
    hourStart,
    {
      ...delta,
      conversation_count: 1,
      local_metrics: localMetrics,
    },
    OPENCODE_COLLECTOR,
  );
  return 1;
}

function messageSelect(alias: string, sessionExpr: string, typeExpr = 'NULL'): string {
  return `SELECT
    ${alias}.id as id,
    ${alias}.session_id as sessionID,
    json_extract(${alias}.data, '$.role') as role,
    ${typeExpr} as messageType,
    json_extract(${alias}.data, '$.time.created') as created,
    json_extract(${alias}.data, '$.time.completed') as completed,
    json_extract(${alias}.data, '$.modelID') as modelID,
    json_extract(${alias}.data, '$.model.id') as modelObjectId,
    json_extract(${alias}.data, '$.model') as model,
    json_extract(${alias}.data, '$.modelId') as modelId,
    json_extract(${alias}.data, '$.tokens') as tokens,
    json_extract(${alias}.data, '$.path.root') as rootPath,
    json_extract(${alias}.data, '$.path.cwd') as cwdPath,
    ${sessionExpr}`;
}

function isOpencodeUsageRow(row: Record<string, unknown>): boolean {
  if (typeof row.messageType === 'string' && row.messageType) {
    return row.messageType === 'assistant' || row.messageType === 'compaction';
  }
  return row.role === 'assistant';
}

function legacyMessageQuery(): string {
  return `${messageSelect('message', 'NULL as sessionDirectory, NULL as sessionPath')}
    FROM message`;
}

/**
 * OpenCode 2.x records each model call in `session_message` (`assistant` and
 * `compaction`). `session_v2.tokens_*` repeats those totals, so only message
 * rows are summed. A legacy `message` id is read only when it was never
 * projected into `session_message`.
 */
function v2MessageQuery(hasSessionV2: boolean, hasLegacyMessage: boolean): string {
  const sessionExpr = hasSessionV2
    ? 'sv.directory as sessionDirectory, sv.path as sessionPath'
    : 'NULL as sessionDirectory, NULL as sessionPath';
  const join = hasSessionV2 ? 'LEFT JOIN session_v2 sv ON sv.id = sm.session_id' : '';
  const v2 = `${messageSelect('sm', sessionExpr, 'sm.type')}
    FROM session_message sm
    ${join}`;
  if (!hasLegacyMessage) return v2;
  const legacy = `${messageSelect('m', 'NULL as sessionDirectory, NULL as sessionPath')}
    FROM message m
    WHERE NOT EXISTS (SELECT 1 FROM session_message seen WHERE seen.id = m.id)`;
  return `${v2} UNION ALL ${legacy}`;
}

function opencodeTableNames(dbPath: string): Set<string> {
  const rows = queryDbJson(
    dbPath,
    `SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('message', 'session_message', 'session_v2')`,
  );
  const names = new Set<string>();
  for (const row of rows) {
    if (typeof row.name === 'string') names.add(row.name);
  }
  return names;
}

function opencodeUsageQuery(dbPath: string): string {
  const tables = opencodeTableNames(dbPath);
  if (tables.has('session_message')) {
    return v2MessageQuery(tables.has('session_v2'), tables.has('message'));
  }
  return legacyMessageQuery();
}

function ingestSqliteRows(
  rows: Record<string, unknown>[],
  sinceMs: number,
  messageIndex: Record<string, OpencodeMessageSnapshot>,
  bucketState: BucketAccumulator,
  markSeen: (key: string) => void,
): number {
  let eventsParsed = 0;
  for (const row of rows) {
    const sessionId = typeof row.sessionID === 'string' ? row.sessionID : null;
    const msgId = typeof row.id === 'string' ? row.id : null;
    const messageKey = deriveOpencodeMessageKey(sessionId, msgId);
    // Keep the snapshot even when this round cannot parse tokens, so a later
    // successful read still diffs against the previous totals.
    if (messageKey) markSeen(messageKey);
    if (!isOpencodeUsageRow(row)) continue;

    let tokens: Record<string, unknown> | null = null;
    try {
      tokens =
        typeof row.tokens === 'string'
          ? (JSON.parse(row.tokens) as Record<string, unknown>)
          : (row.tokens as Record<string, unknown> | null);
    } catch {
      continue;
    }
    const currentTotals = normalizeOpencodeTokens(tokens);
    if (!currentTotals) continue;

    const project = projectFromRoot(
      row.rootPath,
      row.cwdPath,
      row.sessionDirectory,
      row.sessionPath,
    );
    const timestampMs = coerceEpochMs(row.completed) || coerceEpochMs(row.created);
    const createdMs = coerceEpochMs(row.created);
    const completedMs = coerceEpochMs(row.completed);
    const durationMs =
      createdMs != null && completedMs != null ? completedMs - createdMs : null;

    eventsParsed += ingestMessage({
      messageKey,
      currentTotals,
      model: opencodeModelName(row),
      project,
      timestampMs,
      durationMs,
      sinceMs,
      messageIndex,
      bucketState,
    });
  }
  return eventsParsed;
}

function parseFromSqlite(
  dbPath: string,
  sinceMs: number,
  messageIndex: Record<string, OpencodeMessageSnapshot>,
  bucketState: BucketAccumulator,
  markSeen: (key: string) => void,
): { eventsParsed: number; filesProcessed: number } {
  let rows: Record<string, unknown>[];
  try {
    rows = queryDbJson(dbPath, opencodeUsageQuery(dbPath));
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (/ENOENT|sqlite3 CLI not found/i.test(msg)) {
      throw new Error(
        'sqlite3 CLI not found. Install sqlite3 (or use Node >= 22.5) to sync opencode data.',
      );
    }
    throw err;
  }

  return {
    eventsParsed: ingestSqliteRows(rows, sinceMs, messageIndex, bucketState, markSeen),
    filesProcessed: rows.length > 0 ? 1 : 0,
  };
}

function walkMessageFiles(dir: string, out: string[]): boolean {
  if (!existsSync(dir)) return true;
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return false;
  }
  let complete = true;
  for (const e of entries) {
    const full = join(dir, e.name);
    if (e.isDirectory()) {
      if (!walkMessageFiles(full, out)) complete = false;
    } else if (e.name.endsWith('.json') && (e.name.startsWith('msg_') || e.name.includes('msg'))) {
      out.push(full);
    } else if (e.name.endsWith('.json')) {
      out.push(full);
    }
  }
  return complete;
}

function parseFromJson(
  messagesDir: string,
  sinceMs: number,
  messageIndex: Record<string, OpencodeMessageSnapshot>,
  bucketState: BucketAccumulator,
  markSeen: (key: string) => void,
): { eventsParsed: number; filesProcessed: number; scanned: boolean } {
  if (!existsSync(messagesDir)) return { eventsParsed: 0, filesProcessed: 0, scanned: false };

  const files: string[] = [];
  let complete = walkMessageFiles(messagesDir, files);

  let eventsParsed = 0;
  let filesProcessed = 0;

  for (const filePath of files) {
    const fallbackSession = basename(join(filePath, '..'));
    const fallbackMsg = basename(filePath, '.json');
    let data: Record<string, unknown>;
    try {
      data = JSON.parse(readFileSync(filePath, 'utf-8')) as Record<string, unknown>;
    } catch {
      // File still exists, but the stored key may come from JSON ids rather
      // than the filename. Skip pruning this round instead of guessing.
      complete = false;
      continue;
    }
    filesProcessed += 1;

    const sessionId =
      (typeof data.sessionID === 'string' && data.sessionID) ||
      (typeof data.sessionId === 'string' && data.sessionId) ||
      fallbackSession;
    const msgId =
      (typeof data.id === 'string' && data.id) || fallbackMsg;
    const messageKey = deriveOpencodeMessageKey(sessionId, msgId);
    if (messageKey) markSeen(messageKey);
    if (data.role !== 'assistant') continue;

    const currentTotals = normalizeOpencodeTokens(
      data.tokens as Record<string, unknown> | undefined,
    );
    if (!currentTotals) continue;

    const model =
      (typeof data.modelID === 'string' && data.modelID) ||
      (typeof data.model === 'string' && data.model) ||
      (typeof data.modelId === 'string' && data.modelId) ||
      'unknown';
    const pathObj = data.path as { root?: string; cwd?: string } | undefined;
    const project = projectFromRoot(pathObj?.root, pathObj?.cwd);
    const time = data.time as { created?: unknown; completed?: unknown } | undefined;
    const timestampMs = coerceEpochMs(time?.completed) || coerceEpochMs(time?.created);
    const createdMs = coerceEpochMs(time?.created);
    const completedMs = coerceEpochMs(time?.completed);
    const durationMs =
      createdMs != null && completedMs != null ? completedMs - createdMs : null;

    eventsParsed += ingestMessage({
      messageKey,
      currentTotals,
      model,
      project,
      timestampMs,
      durationMs,
      sinceMs,
      messageIndex,
      bucketState,
    });
  }

  return { eventsParsed, filesProcessed, scanned: complete };
}

export interface ParseOpencodeResult {
  buckets: QueueBucket[];
  eventsParsed: number;
  filesProcessed: number;
  skipped?: boolean;
  error?: string;
}

export async function parseOpencodeIncremental(
  cursors: CursorsFile,
  statsSince: string,
): Promise<{ result: ParseOpencodeResult; cursors: CursorsFile }> {
  const sinceMs = new Date(statsSince).getTime();
  if (!cursors.opencode) {
    cursors.opencode = { messages: {} };
  }
  const messageIndex = cursors.opencode.messages;
  const bucketState: BucketAccumulator = new Map();

  let eventsParsed = 0;
  let filesProcessed = 0;
  const seen = new Set<string>();
  // The queue retains deleted messages. Restore their last totals before
  // diffing a reappearing row, including after a JSON / SQLite switch.
  const missing = new Map(cursors.opencode.recentlyMissing);
  const markSeen = (key: string) => {
    seen.add(key);
    const previous = missing.get(key);
    if (previous) {
      messageIndex[key] ??= previous;
      missing.delete(key);
    }
  };
  let scanned = false;

  const dbPath = opencodeDbPath();
  const dataDir = opencodeDataDir();
  void dataDir;

  if (existsSync(dbPath)) {
    try {
      const parsed = parseFromSqlite(dbPath, sinceMs, messageIndex, bucketState, markSeen);
      eventsParsed += parsed.eventsParsed;
      filesProcessed += parsed.filesProcessed;
      scanned = true;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      // Fall through to JSON if DB unreadable; surface sqlite-missing as skip.
      if (/sqlite3 CLI not found/i.test(msg)) {
        return {
          result: {
            buckets: [],
            eventsParsed: 0,
            filesProcessed: 0,
            skipped: true,
            error: msg,
          },
          cursors,
        };
      }
      const json = parseFromJson(opencodeMessagesDir(), sinceMs, messageIndex, bucketState, markSeen);
      eventsParsed += json.eventsParsed;
      filesProcessed += json.filesProcessed;
      // SQLite failed, so JSON is only a fallback read. Do not treat it as a
      // complete replacement of the snapshots collected from the database.
      scanned = false;
    }
  } else {
    const json = parseFromJson(opencodeMessagesDir(), sinceMs, messageIndex, bucketState, markSeen);
    eventsParsed += json.eventsParsed;
    filesProcessed += json.filesProcessed;
    scanned = json.scanned;
  }

  // Only drop snapshots after a complete source scan. A missing DB/JSON tree
  // must keep existing totals so the next successful read cannot recount them.
  if (scanned) {
    pruneUnseenCursorMessages(messageIndex, seen, (key, snapshot) => {
      missing.set(key, snapshot);
      // Limit only retired snapshots. Live messages must never age out.
      if (missing.size > 2048) missing.delete(missing.keys().next().value!);
    });
  }
  if (missing.size) cursors.opencode.recentlyMissing = Array.from(missing);
  else delete cursors.opencode.recentlyMissing;

  return {
    result: {
      buckets: bucketsFromState(bucketState, 'opencode'),
      eventsParsed,
      filesProcessed,
    },
    cursors,
  };
}
