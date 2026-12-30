/**
 * Goose (Block AI agent) passive reader — source `goose`, collector `goose`.
 *
 * SQLite sessions table with cumulative accumulated_* token columns.
 */
import { existsSync } from 'node:fs';
import { homedir, platform } from 'node:os';
import { join } from 'node:path';

import type { CursorsFile, QueueBucket, TokenTotals } from '../types.js';
import { toUtcHalfHourStart } from '../queue/keys.js';
import {
  accumulateBucket,
  bucketsFromState,
  computeTotalTokens,
  type BucketAccumulator,
} from './shared.js';
import {
  queryDbJson,
  readSqliteWithSnapshot,
  sqliteFileFingerprint,
} from './sqlite.js';

export const GOOSE_COLLECTOR = 'goose';

function expandHome(p: string): string {
  return p.startsWith('~') ? join(homedir(), p.slice(1)) : p;
}

/** Resolve Goose sessions.db (env overrides first). */
export function gooseDbPath(env: NodeJS.ProcessEnv = process.env): string | null {
  const explicit = env.AI_USAGE_GOOSE_DB?.trim();
  if (explicit) return expandHome(explicit);

  const root = env.GOOSE_PATH_ROOT?.trim();
  if (root) return join(expandHome(root), 'data', 'sessions', 'sessions.db');

  const home = env.HOME?.trim() || homedir();
  const plat = platform();
  const candidates: string[] = [];

  if (plat === 'darwin') {
    candidates.push(
      join(home, 'Library', 'Application Support', 'goose', 'sessions', 'sessions.db'),
    );
  } else if (plat === 'win32') {
    const appData = env.APPDATA?.trim() || join(home, 'AppData', 'Roaming');
    candidates.push(join(appData, 'goose', 'sessions', 'sessions.db'));
  } else {
    const xdg = env.XDG_DATA_HOME?.trim() || join(home, '.local', 'share');
    candidates.push(
      join(xdg, 'goose', 'sessions', 'sessions.db'),
      join(xdg, 'Block', 'goose', 'sessions', 'sessions.db'),
    );
  }

  for (const c of candidates) {
    if (existsSync(c)) return c;
  }
  return candidates[0] ?? null;
}

export function parseGooseModelName(modelConfigJson: unknown): string | null {
  if (typeof modelConfigJson !== 'string' || !modelConfigJson.trim()) return null;
  try {
    const obj = JSON.parse(modelConfigJson) as { model_name?: unknown };
    if (obj && typeof obj.model_name === 'string') {
      const trimmed = obj.model_name.trim();
      return trimmed || null;
    }
  } catch {
    /* ignore */
  }
  return null;
}

/** Goose created_at → ISO 8601 (naive UTC before generic Date parse). */
export function parseGooseCreatedAt(s: unknown): string | null {
  if (typeof s !== 'string' || !s.trim()) return null;
  const trimmed = s.trim();
  const dt = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2}):(\d{2})$/.exec(trimmed);
  if (dt) {
    const d = new Date(Date.UTC(+dt[1]!, +dt[2]! - 1, +dt[3]!, +dt[4]!, +dt[5]!, +dt[6]!));
    return d.toISOString();
  }
  const dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
  if (dateOnly) {
    const d = new Date(Date.UTC(+dateOnly[1]!, +dateOnly[2]! - 1, +dateOnly[3]!));
    return d.toISOString();
  }
  const iso = new Date(trimmed);
  if (!Number.isNaN(iso.getTime())) return iso.toISOString();
  return null;
}

function readGooseSessionsFromSqlite(dbPath: string): Record<string, unknown>[] {
  const pragmaRows = queryDbJson(dbPath, 'PRAGMA table_info(sessions)', {
    maxBuffer: 4 * 1024 * 1024,
    timeout: 10_000,
  });
  const columns = new Set(
    pragmaRows.map((row) => row?.name).filter((name): name is string => typeof name === 'string'),
  );
  const optional = (col: string) => (columns.has(col) ? col : `NULL AS ${col}`);
  const sql = `
    SELECT
      id,
      model_config_json,
      ${optional('provider_name')},
      created_at,
      ${optional('total_tokens')},
      ${optional('input_tokens')},
      ${optional('output_tokens')},
      ${optional('accumulated_total_tokens')},
      ${optional('accumulated_input_tokens')},
      ${optional('accumulated_output_tokens')}
    FROM sessions
    WHERE model_config_json IS NOT NULL
      AND TRIM(model_config_json) != ''
  `.trim();
  return queryDbJson(dbPath, sql, { maxBuffer: 64 * 1024 * 1024, timeout: 60_000 });
}

function parseGooseRows(
  rows: Record<string, unknown>[],
  sinceMs: number,
  bucketState: BucketAccumulator,
): number {
  let eventsParsed = 0;

  for (const row of rows) {
    if (!row || typeof row.id !== 'string') continue;

    const model = parseGooseModelName(row.model_config_json);
    if (!model) continue;

    const totalNow = Math.max(
      0,
      Number(row.accumulated_total_tokens ?? row.total_tokens ?? 0) || 0,
    );
    const inputNow = Math.max(
      0,
      Number(row.accumulated_input_tokens ?? row.input_tokens ?? 0) || 0,
    );
    const outputNow = Math.max(
      0,
      Number(row.accumulated_output_tokens ?? row.output_tokens ?? 0) || 0,
    );
    if (totalNow === 0 && inputNow === 0 && outputNow === 0) continue;

    const tsIso = parseGooseCreatedAt(row.created_at) || new Date().toISOString();
    const hourStart = toUtcHalfHourStart(tsIso);
    if (!hourStart || new Date(hourStart).getTime() < sinceMs) continue;

    // Session created_at is stable, so the full cumulative total belongs in
    // that half-hour. Snapshot replace then heals any previously inflated row.
    const body = {
      input_tokens: inputNow,
      cached_input_tokens: 0,
      cache_creation_input_tokens: 0,
      output_tokens: outputNow,
      reasoning_output_tokens: Math.max(0, totalNow - inputNow - outputNow),
    };
    const totals: TokenTotals = {
      ...body,
      total_tokens: computeTotalTokens(body),
      conversation_count: 1,
    };

    accumulateBucket(bucketState, 'goose', model, 'unknown', hourStart, totals, GOOSE_COLLECTOR);
    eventsParsed += 1;
  }

  return eventsParsed;
}

export interface ParseGooseResult {
  buckets: QueueBucket[];
  eventsParsed: number;
  filesProcessed: number;
  snapshot?: boolean;
  snapshotCollectors?: string[];
  skipped?: boolean;
  error?: string;
}

export async function parseGooseIncremental(
  cursors: CursorsFile,
  statsSince: string,
): Promise<{ result: ParseGooseResult; cursors: CursorsFile }> {
  const sinceMs = new Date(statsSince).getTime();
  if (!cursors.goose) cursors.goose = {};

  const resolvedDb = gooseDbPath();
  if (!resolvedDb) {
    cursors.goose.updatedAt = new Date().toISOString();
    return { result: { buckets: [], eventsParsed: 0, filesProcessed: 0 }, cursors };
  }

  const fp = sqliteFileFingerprint(resolvedDb);
  if (!fp) {
    cursors.goose.updatedAt = new Date().toISOString();
    return { result: { buckets: [], eventsParsed: 0, filesProcessed: 0 }, cursors };
  }

  if (cursors.goose.cursorCapHealed === true && cursors.goose.dbFingerprint === fp) {
    cursors.goose.updatedAt = new Date().toISOString();
    return {
      result: { buckets: [], eventsParsed: 0, filesProcessed: 0, skipped: true },
      cursors,
    };
  }

  const bucketState: BucketAccumulator = new Map();
  let eventsParsed = 0;
  let filesProcessed = 0;

  try {
    const rows = readSqliteWithSnapshot(resolvedDb, (snap) => readGooseSessionsFromSqlite(snap));
    filesProcessed = rows.length > 0 ? 1 : 0;
    eventsParsed = parseGooseRows(rows, sinceMs, bucketState);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (/ENOENT|sqlite3 CLI not found/i.test(msg)) {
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
    throw err;
  }

  cursors.goose.dbFingerprint = fp;
  cursors.goose.cursorCapHealed = true;
  delete cursors.goose.sessionTotals;
  delete cursors.goose.lastDbMtimeMs;
  cursors.goose.updatedAt = new Date().toISOString();

  return {
    result: {
      buckets: bucketsFromState(bucketState, 'goose'),
      eventsParsed,
      filesProcessed,
      snapshot: true,
      snapshotCollectors: [GOOSE_COLLECTOR],
    },
    cursors,
  };
}
