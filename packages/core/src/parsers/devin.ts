/**
 * Devin CLI passive reader — source devin, collector devin.
 *
 * Mainstream local collectors (TokenTracker, tokscale, codeburn, vibe-usage)
 * read Devin CLI's SQLite history at `$XDG_DATA_HOME/devin/cli/sessions.db`
 * (default `~/.local/share/devin/cli/sessions.db`). Each assistant
 * `message_nodes.chat_message` carries `metadata.metrics`; `input_tokens`
 * already excludes cache reads and writes. The same request is copied across
 * tree nodes and session forks, so usage is keyed by `metadata.request_id`.
 */
import { existsSync, statSync } from 'node:fs';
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
import {
  isSqliteLockError,
  queryDbJson,
  readSqliteWithSnapshot,
} from './sqlite.js';

export const DEVIN_COLLECTOR = 'devin';

const ROW_CHUNK = 2000;

function expandHome(value: string): string {
  if (value === '~') return homedir();
  if (value.startsWith('~/') || value.startsWith('~\\')) return join(homedir(), value.slice(2));
  return value;
}

function sessionsDbFromDir(dir: string): string {
  const trimmed = dir.replace(/[\\/]+$/, '');
  if (trimmed.endsWith('sessions.db')) return trimmed;
  return join(trimmed, 'sessions.db');
}

export function devinCliDbCandidates(): string[] {
  const explicit = process.env.DEVIN_CLI_DB?.trim();
  if (explicit) return [expandHome(explicit)];

  const sessionsDir = process.env.DEVIN_SESSIONS_DIR?.trim();
  if (sessionsDir) return [sessionsDbFromDir(expandHome(sessionsDir))];

  const dataDir = process.env.DEVIN_DATA_DIR?.trim();
  if (dataDir) {
    const resolved = expandHome(dataDir);
    return [sessionsDbFromDir(resolved.endsWith('sessions.db') ? resolved : join(resolved, 'cli'))];
  }

  const home = homedir();
  const appData = process.env.APPDATA?.trim() || join(home, 'AppData', 'Roaming');
  const xdgData = process.env.XDG_DATA_HOME?.trim() || join(home, '.local', 'share');
  const xdgConfig = process.env.XDG_CONFIG_HOME?.trim() || join(home, '.config');
  return [
    join(xdgData, 'devin', 'cli', 'sessions.db'),
    join(home, '.local', 'share', 'devin', 'cli', 'sessions.db'),
    join(appData, 'devin', 'cli', 'sessions.db'),
    join(appData, 'Devin', 'cli', 'sessions.db'),
    join(home, 'Library', 'Application Support', 'devin', 'cli', 'sessions.db'),
    join(home, 'Library', 'Application Support', 'Devin', 'cli', 'sessions.db'),
    join(xdgConfig, 'devin', 'cli', 'sessions.db'),
    join(xdgConfig, 'Devin', 'cli', 'sessions.db'),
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

function asMetrics(raw: unknown): Record<string, unknown> | null {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) return raw as Record<string, unknown>;
  if (typeof raw !== 'string' || !raw.trim()) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    return parsed as Record<string, unknown>;
  } catch {
    return null;
  }
}

function parseMetrics(raw: unknown): TokenTotals | null {
  const metrics = asMetrics(raw);
  if (!metrics) return null;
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

function loadSessions(dbPath: string): Map<string, DevinSession> {
  const sessions = new Map<string, DevinSession>();
  try {
    const rows = queryDbJson(dbPath, 'SELECT id, model, working_directory, created_at FROM sessions');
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

function textField(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function rememberSeen(seen: Set<string>, key: string): void {
  seen.add(key);
  const split = key.indexOf('|');
  if (split >= 0) seen.add(key.slice(split + 1));
}

function alreadySeen(seen: Set<string>, key: string): boolean {
  if (seen.has(key)) return true;
  const split = key.indexOf('|');
  return split >= 0 && seen.has(key.slice(split + 1));
}

function nodeQuery(fromRow: number, toRow: number): string {
  return `SELECT row_id, session_id, node_id,
      CASE WHEN json_valid(chat_message) THEN json_extract(chat_message, '$.message_id') END AS message_id,
      CASE WHEN json_valid(chat_message) THEN json_extract(chat_message, '$.metadata.request_id') END AS request_id,
      CASE WHEN json_valid(chat_message) THEN json_extract(chat_message, '$.metadata.metrics') END AS metrics,
      CASE WHEN json_valid(chat_message) THEN json_extract(chat_message, '$.metadata.generation_model') END AS generation_model,
      CASE WHEN json_valid(chat_message) THEN json_extract(chat_message, '$.metadata.started_generation_at') END AS started_generation_at,
      CASE WHEN json_valid(chat_message) THEN json_extract(chat_message, '$.metadata.created_at') END AS created_at,
      created_at AS node_created_at
    FROM message_nodes
    WHERE row_id > ${fromRow} AND row_id <= ${toRow}
      AND json_valid(chat_message)
      AND json_extract(chat_message, '$.role') = 'assistant'
      AND json_extract(chat_message, '$.metadata.metrics') IS NOT NULL
    ORDER BY row_id`;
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

  try {
    statSync(dbPath);
  } catch {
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

  try {
    return await readSqliteWithSnapshot(dbPath, async (snap) => {
      const maxRowRaw = queryDbJson(snap, 'SELECT max(row_id) AS maxRow FROM message_nodes')[0]?.maxRow;
      const maxRow = Number.isFinite(Number(maxRowRaw)) ? Math.max(0, Math.floor(Number(maxRowRaw))) : 0;
      const previous = cursors.devin;
      const seenOrder = Array.isArray(previous?.seenRequests)
        ? previous.seenRequests.filter((key): key is string => typeof key === 'string')
        : [];
      const seen = new Set<string>();
      for (const key of seenOrder) rememberSeen(seen, key);
      const sessions = loadSessions(snap);
      const sinceMs = Date.parse(statsSince);
      const bucketState: BucketAccumulator = new Map();
      let eventsParsed = 0;

      // Rescan retained rows and skip request ids already counted. A row_id
      // watermark misses metrics written onto an existing node, and resetting
      // the watermark after a smaller replacement database would count the
      // retained history again.
      for (let fromRow = 0; fromRow < maxRow; fromRow += ROW_CHUNK) {
        const toRow = Math.min(maxRow, fromRow + ROW_CHUNK);
        const rows = queryDbJson(snap, nodeQuery(fromRow, toRow));
        for (const row of rows) {
          const metrics = parseMetrics(row.metrics);
          if (!metrics) continue;
          const sessionId = typeof row.session_id === 'string' ? row.session_id : '';
          const dedupeKey =
            textField(row.request_id) ||
            textField(row.message_id) ||
            `node:${sessionId}:${String(row.node_id ?? '')}`;
          if (alreadySeen(seen, dedupeKey)) continue;
          rememberSeen(seen, dedupeKey);
          seenOrder.push(dedupeKey);

          const session = sessions.get(sessionId);
          const timestampMs =
            coerceEpochMs(row.started_generation_at) ??
            coerceEpochMs(row.created_at) ??
            coerceEpochMs(row.node_created_at) ??
            session?.createdAtMs ??
            null;
          if (timestampMs == null) continue;
          if (Number.isFinite(sinceMs) && timestampMs < sinceMs) continue;
          const hourStart = toUtcHalfHourStart(new Date(timestampMs).toISOString());
          if (!hourStart) continue;

          const model = textField(row.generation_model) || session?.model || 'unknown';
          accumulateBucket(
            bucketState,
            'devin',
            model,
            session?.project ?? 'unknown',
            hourStart,
            metrics,
            DEVIN_COLLECTOR,
          );
          eventsParsed += 1;
        }
        await new Promise<void>((resolve) => setImmediate(resolve));
      }

      const nextCursors: CursorsFile = {
        ...cursors,
        devin: { lastRowId: maxRow, seenRequests: seenOrder },
      };
      return {
        result: {
          buckets: bucketsFromState(bucketState, 'devin'),
          eventsParsed,
          filesProcessed: 1,
        },
        cursors: nextCursors,
      };
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const locked = isSqliteLockError(err);
    return {
      result: {
        buckets: [],
        eventsParsed: 0,
        filesProcessed: 0,
        skipped: true,
        error: locked ? 'sessions.db is locked by another process' : message,
      },
      cursors,
    };
  }
}
