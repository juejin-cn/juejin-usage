/**
 * Devin CLI / Desktop passive reader — source devin, collector devin.
 *
 * Data source: Devin CLI's SQLite `sessions.db` (Windows
 * `%APPDATA%/Devin/cli/sessions.db`, macOS
 * `~/Library/Application Support/Devin/cli/sessions.db`). Each assistant
 * `message_nodes.chat_message` JSON carries `metadata.metrics` with
 * `input_tokens`, `output_tokens`, `cache_read_tokens` and
 * `cache_creation_tokens`; the model and working directory live on `sessions`.
 *
 * The same assistant message can appear as multiple tree nodes (same
 * message_id / request_id), so requests are deduped. Rows are scanned by the
 * autoincrement `row_id` in small chunks and only rows with metrics are
 * returned from SQLite, keeping the multi-GB database from being loaded into
 * JS memory at once.
 */
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

import type { CursorsFile, QueueBucket, TokenTotals } from '../types.js';
import { resolveProjectName } from '../project-name.js';
import { toUtcHalfHourStart } from '../queue/keys.js';
import {
  accumulateBucket,
  bucketsFromState,
  type BucketAccumulator,
} from './shared.js';
import { isSqliteLockError, openSqliteReadOnly } from './sqlite.js';

export const DEVIN_COLLECTOR = 'devin';

const ROW_CHUNK = 2000;
const MAX_SEEN_REQUESTS = 5000;

function expandHome(value: string): string {
  if (value === '~') return homedir();
  if (value.startsWith('~/') || value.startsWith('~\\')) return join(homedir(), value.slice(2));
  return value;
}

export function devinCliDbCandidates(): string[] {
  const explicit = process.env.DEVIN_CLI_DB?.trim();
  if (explicit) return [expandHome(explicit)];
  const home = homedir();
  const appData = process.env.APPDATA?.trim() || join(home, 'AppData', 'Roaming');
  const xdg = process.env.XDG_CONFIG_HOME?.trim() || join(home, '.config');
  return [
    join(appData, 'Devin', 'cli', 'sessions.db'),
    join(appData, 'devin', 'cli', 'sessions.db'),
    join(home, 'Library', 'Application Support', 'Devin', 'cli', 'sessions.db'),
    join(xdg, 'Devin', 'cli', 'sessions.db'),
    join(xdg, 'devin', 'cli', 'sessions.db'),
    join(home, '.devin', 'cli', 'sessions.db'),
  ];
}

/** Resolved Devin sessions.db path, or null when not present. */
export function resolveDevinDbPath(): string | null {
  return devinCliDbCandidates().find((path) => existsSync(path)) ?? null;
}

function coerceEpochMs(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    return value < 1e12 ? Math.round(value * 1000) : Math.round(value);
  }
  if (typeof value === 'string' && value.trim()) {
    const trimmed = value.trim();
    if (/^\d+(\.\d+)?$/.test(trimmed)) {
      const n = Number(trimmed);
      return n > 0 ? (n < 1e12 ? Math.round(n * 1000) : Math.round(n)) : null;
    }
    const normalized = trimmed.replace(/(\.\d{3})\d+/, '$1');
    const ms = Date.parse(normalized);
    return Number.isNaN(ms) ? null : ms;
  }
  return null;
}

function nonNegative(value: unknown): number {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? Math.floor(number) : 0;
}

function parseMetrics(raw: unknown): TokenTotals | null {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const metrics = parsed as Record<string, unknown>;
  const input_tokens = nonNegative(metrics.input_tokens);
  const output_tokens = nonNegative(metrics.output_tokens);
  const cached_input_tokens = nonNegative(metrics.cache_read_tokens);
  const cache_creation_input_tokens = nonNegative(metrics.cache_creation_tokens);
  const total_tokens =
    input_tokens + output_tokens + cached_input_tokens + cache_creation_input_tokens;
  if (total_tokens <= 0) return null;
  return {
    input_tokens,
    output_tokens,
    cached_input_tokens,
    cache_creation_input_tokens,
    reasoning_output_tokens: 0,
    total_tokens,
    conversation_count: 1,
  };
}

interface DevinSession {
  model: string;
  project: string;
  createdAtMs: number | null;
}

function loadSessions(db: ReturnType<typeof openSqliteReadOnly>): Map<string, DevinSession> {
  const sessions = new Map<string, DevinSession>();
  if (!db) return sessions;
  try {
    const rows = db
      .prepare('SELECT id, model, working_directory, created_at FROM sessions')
      .all();
    for (const row of rows) {
      const id = typeof row.id === 'string' ? row.id : '';
      if (!id) continue;
      const workingDirectory =
        typeof row.working_directory === 'string' ? row.working_directory : '';
      sessions.set(id, {
        model: typeof row.model === 'string' && row.model.trim() ? row.model.trim() : 'unknown',
        project: workingDirectory.trim() ? resolveProjectName(workingDirectory) : 'unknown',
        createdAtMs: coerceEpochMs(row.created_at),
      });
    }
  } catch {
    // A newer / partial schema can miss optional columns; usage still reads.
  }
  return sessions;
}

export async function parseDevinIncremental(
  cursors: CursorsFile,
  statsSince: string,
): Promise<{
  result: {
    buckets: QueueBucket[];
    eventsParsed: number;
    filesProcessed: number;
    skipped?: boolean;
    error?: string;
  };
  cursors: CursorsFile;
}> {
  const dbPath = resolveDevinDbPath();
  if (!dbPath) {
    return {
      result: {
        buckets: [],
        eventsParsed: 0,
        filesProcessed: 0,
        skipped: true,
        error: 'not installed / no local data',
      },
      cursors,
    };
  }

  let db: ReturnType<typeof openSqliteReadOnly>;
  try {
    db = openSqliteReadOnly(dbPath);
  } catch (err) {
    if (isSqliteLockError(err)) {
      return {
        result: {
          buckets: [],
          eventsParsed: 0,
          filesProcessed: 0,
          skipped: true,
          error: 'sessions.db is locked by another process',
        },
        cursors,
      };
    }
    throw err;
  }
  if (!db) {
    return {
      result: {
        buckets: [],
        eventsParsed: 0,
        filesProcessed: 0,
        skipped: true,
        error: 'node:sqlite unavailable',
      },
      cursors,
    };
  }

  try {
    const maxRowRaw = db.prepare('SELECT max(row_id) AS maxRow FROM message_nodes').all()[0]?.maxRow;
    const maxRow = Number.isFinite(Number(maxRowRaw)) ? Math.max(0, Math.floor(Number(maxRowRaw))) : 0;
    const previous = cursors.devin;
    let lastRowId = Number.isFinite(Number(previous?.lastRowId))
      ? Math.max(0, Math.floor(Number(previous?.lastRowId)))
      : 0;
    let seenOrder = Array.isArray(previous?.seenRequests)
      ? previous.seenRequests.filter((key): key is string => typeof key === 'string')
      : [];
    if (maxRow < lastRowId) {
      lastRowId = 0;
      seenOrder = [];
    }
    const seen = new Set(seenOrder);
    const sessions = loadSessions(db);
    const sinceMs = Date.parse(statsSince);
    const bucketState: BucketAccumulator = new Map();

    const stmt = db.prepare(`SELECT row_id, session_id, node_id,
      json_extract(chat_message, '$.message_id') AS message_id,
      json_extract(chat_message, '$.metadata.request_id') AS request_id,
      json_extract(chat_message, '$.metadata.metrics') AS metrics,
      json_extract(chat_message, '$.metadata.created_at') AS created_at,
      created_at AS node_created_at
    FROM message_nodes
    WHERE row_id > ? AND row_id <= ?
      AND json_extract(chat_message, '$.metadata.metrics') IS NOT NULL
    ORDER BY row_id`);

    let eventsParsed = 0;
    let processedRowId = lastRowId;
    while (processedRowId < maxRow) {
      const next = Math.min(maxRow, processedRowId + ROW_CHUNK);
      const rows = stmt.all(processedRowId, next);
      for (const row of rows) {
        const metrics = parseMetrics(row.metrics);
        if (!metrics) continue;
        const sessionId = typeof row.session_id === 'string' ? row.session_id : '';
        const dedupeBase =
          (typeof row.request_id === 'string' && row.request_id.trim()) ||
          (typeof row.message_id === 'string' && row.message_id.trim()) ||
          `node:${String(row.node_id ?? '')}`;
        const dedupeKey = `${sessionId}|${dedupeBase}`;
        if (seen.has(dedupeKey)) continue;
        seen.add(dedupeKey);
        seenOrder.push(dedupeKey);

        const session = sessions.get(sessionId);
        const timestampMs =
          coerceEpochMs(row.created_at) ??
          coerceEpochMs(row.node_created_at) ??
          session?.createdAtMs ??
          null;
        if (timestampMs == null) continue;
        if (Number.isFinite(sinceMs) && timestampMs < sinceMs) continue;
        const hourStart = toUtcHalfHourStart(new Date(timestampMs).toISOString());
        if (!hourStart) continue;

        accumulateBucket(
          bucketState,
          'devin',
          session?.model ?? 'unknown',
          session?.project ?? 'unknown',
          hourStart,
          metrics,
          DEVIN_COLLECTOR,
        );
        eventsParsed += 1;
      }
      processedRowId = next;
      await new Promise<void>((resolve) => setImmediate(resolve));
    }

    const recentSeen = seenOrder.slice(-MAX_SEEN_REQUESTS);
    const nextCursors: CursorsFile = {
      ...cursors,
      devin: { lastRowId: processedRowId, seenRequests: recentSeen },
    };
    return {
      result: {
        buckets: bucketsFromState(bucketState, 'devin'),
        eventsParsed,
        filesProcessed: 1,
      },
      cursors: nextCursors,
    };
  } catch (err) {
    return {
      result: {
        buckets: [],
        eventsParsed: 0,
        filesProcessed: 0,
        skipped: true,
        error: err instanceof Error ? err.message : String(err),
      },
      cursors,
    };
  } finally {
    db.close();
  }
}
