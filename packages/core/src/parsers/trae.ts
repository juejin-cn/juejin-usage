import { existsSync } from 'node:fs';
import { unlink } from 'node:fs/promises';

import type { CursorsFile, QueueBucket, TokenTotals } from '../types.js';
import {
  DEFAULT_DATA_DIR,
  traeAgentDbEntries,
  traeSqlcipherKeyPath,
} from '../paths.js';
import { resolveProjectName } from '../project-name.js';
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
import {
  decryptTraeDatabaseToTemp,
  loadTraeSqlcipherKeyFile,
  verifyTraeSqlcipherKey,
} from './trae-decrypt.js';

export const TRAE_COLLECTOR_IDE = 'trae-ide';
export const TRAE_COLLECTOR_CN_IDE = 'trae-cn-ide';

interface TraeTokenUsage {
  prompt_tokens?: number;
  completion_tokens?: number;
  total_tokens?: number;
  reasoning_tokens?: number;
  cache_read_input_tokens?: number;
  cache_creation_input_tokens?: number;
}

interface TraeTurnContext {
  token_usage?: TraeTokenUsage;
  persist_user_message_context?: {
    model_info?: { config_name?: string; model?: string };
  };
  model_info?: { config_name?: string; model?: string };
}

function normalizeTraeUsage(u: TraeTokenUsage): TokenTotals | null {
  const cacheRead = Math.max(0, Number(u.cache_read_input_tokens) || 0);
  const cacheCreation = Math.max(0, Number(u.cache_creation_input_tokens) || 0);
  const prompt = Math.max(0, Number(u.prompt_tokens) || 0);
  // Trae prompt_tokens is full prompt (includes cache reads); non-cached input =
  // prompt - cache_read when that stays non-negative.
  const input = Math.max(0, prompt - cacheRead);
  const output = Math.max(0, Number(u.completion_tokens) || 0);
  const reasoning = Math.max(0, Number(u.reasoning_tokens) || 0);
  const delta = {
    input_tokens: input,
    output_tokens: output,
    cached_input_tokens: cacheRead,
    cache_creation_input_tokens: cacheCreation,
    reasoning_output_tokens: reasoning,
  };
  const total = computeTotalTokens(delta);
  if (total === 0) return null;
  return { ...delta, total_tokens: total, conversation_count: 1 };
}

function extractModel(ctx: TraeTurnContext): string {
  return (
    ctx.persist_user_message_context?.model_info?.config_name ||
    ctx.persist_user_message_context?.model_info?.model ||
    ctx.model_info?.config_name ||
    ctx.model_info?.model ||
    'unknown'
  );
}

function resolveTs(raw: unknown): string | null {
  if (typeof raw === 'string' && raw.trim()) {
    const d = new Date(raw);
    if (!Number.isNaN(d.getTime())) return d.toISOString();
  }
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    const ms = raw < 1e12 ? raw * 1000 : raw;
    const d = new Date(ms);
    if (!Number.isNaN(d.getTime())) return d.toISOString();
  }
  return null;
}

function parseTurnsFromPlainDb(
  dbPath: string,
  collector: string,
  sinceMs: number,
  bucketState: BucketAccumulator,
): number {
  const seenHashes = new Set<string>();
  // Keep SELECT to columns that exist across Trae builds; optional fields
  // are best-effort via follow-up queries if needed.
  const sqlVariants = [
    `SELECT id AS id, context AS context, created_at AS created_at, project_path AS project_path
     FROM chat_turn WHERE context IS NOT NULL AND length(context) > 2`,
    `SELECT id AS id, context AS context, gmt_create AS created_at, project_path AS project_path
     FROM chat_turn WHERE context IS NOT NULL AND length(context) > 2`,
    `SELECT id AS id, context AS context, created_at AS created_at
     FROM chat_turn WHERE context IS NOT NULL AND length(context) > 2`,
    `SELECT id AS id, context AS context, gmt_create AS created_at
     FROM chat_turn WHERE context IS NOT NULL AND length(context) > 2`,
  ];

  let rows: Record<string, unknown>[] | undefined;
  for (const sql of sqlVariants) {
    try {
      rows = readSqliteWithSnapshot(dbPath, (snap) => queryDbJson(snap, sql));
      break;
    } catch {
      // try next shape
    }
  }
  // An empty table is a successful read. Failure of every query is not.
  if (!rows) throw new Error('Cannot read Trae chat_turn table');

  let eventsParsed = 0;
  for (const row of rows) {
    const id = row.id != null ? String(row.id) : null;
    const dedup = id ? `${collector}:${id}` : null;
    if (dedup && seenHashes.has(dedup)) continue;

    const contextRaw = row.context;
    if (typeof contextRaw !== 'string') continue;
    let ctx: TraeTurnContext;
    try {
      ctx = JSON.parse(contextRaw) as TraeTurnContext;
    } catch {
      continue;
    }
    if (!ctx.token_usage) continue;
    const delta = normalizeTraeUsage(ctx.token_usage);
    if (!delta) continue;

    const iso = resolveTs(row.created_at) ?? resolveTs(row.gmt_create);
    if (!iso) continue;
    const hourStart = toUtcHalfHourStart(iso);
    if (!hourStart) continue;
    if (new Date(hourStart).getTime() < sinceMs) continue;

    const model = extractModel(ctx);
    const project =
      (typeof row.project_path === 'string' &&
        row.project_path &&
        resolveProjectName(row.project_path)) ||
      (typeof row.project_id === 'string' && row.project_id) ||
      'unknown';

    accumulateBucket(bucketState, 'trae', model, project, hourStart, delta, collector);
    if (dedup) seenHashes.add(dedup);
    eventsParsed += 1;
  }
  return eventsParsed;
}

/**
 * Optional override for tests / users who already decrypted:
 * `TRAE_DECRYPTED_DB_<COLLECTOR>` e.g. TRAE_DECRYPTED_DB_trae-cn-ide=/path/to.db
 */
function envDecryptedDbPath(collector: string): string | null {
  const key = `TRAE_DECRYPTED_DB_${collector.replace(/-/g, '_').toUpperCase()}`;
  const v = process.env[key]?.trim();
  return v || null;
}

export interface ParseTraeResult {
  buckets: QueueBucket[];
  eventsParsed: number;
  filesProcessed: number;
  traeCnIssue?: 'missing-key' | 'read-failed';
  snapshot?: boolean;
  snapshotCollectors?: string[];
  skipped?: boolean;
  error?: string;
}

export interface ParseTraeOptions {
  skipGlobal?: boolean;
  /** Skip the mainland database once the Trae CN official usage API owns it. */
  skipMainland?: boolean;
  /** Override data dir for key cache (defaults to ~/.ai-usage). */
  dataDir?: string;
}

export async function parseTraeIncremental(
  cursors: CursorsFile,
  statsSince: string,
  options?: ParseTraeOptions,
): Promise<{ result: ParseTraeResult; cursors: CursorsFile }> {
  const sinceMs = new Date(statsSince).getTime();
  const dataDir = options?.dataDir ?? DEFAULT_DATA_DIR;

  if (!cursors.trae) {
    cursors.trae = { dbFingerprints: {}, lastError: null };
  }
  const trae = cursors.trae;
  if (!trae.dbFingerprints) trae.dbFingerprints = {};
  const bucketState: BucketAccumulator = new Map();

  let eventsParsed = 0;
  let filesProcessed = 0;
  const snapshotCollectors: string[] = [];
  let anyUnchanged = false;
  let traeCnIssue: ParseTraeResult['traeCnIssue'];
  const missingKeys: string[] = [];
  const errors: string[] = [];

  for (const entry of traeAgentDbEntries()) {
    if (options?.skipGlobal && entry.collector === TRAE_COLLECTOR_IDE) continue;
    if (options?.skipMainland && entry.collector === TRAE_COLLECTOR_CN_IDE) continue;
    const envPath = envDecryptedDbPath(entry.collector);
    const hasEnvPlain = Boolean(envPath && existsSync(envPath));
    const sourcePath = hasEnvPlain ? envPath! : entry.dbPath;
    if (!hasEnvPlain && !existsSync(entry.dbPath)) continue;

    const fp = sqliteFileFingerprint(sourcePath);
    if (fp && trae.dbFingerprints[sourcePath] === fp) {
      anyUnchanged = true;
      continue;
    }

    let decryptedPath: string | null = null;
    try {
      let plainPath = sourcePath;
      if (!hasEnvPlain) {
        const key = loadTraeSqlcipherKeyFile(traeSqlcipherKeyPath(dataDir, entry.collector));
        if (!key) {
          missingKeys.push(entry.collector);
          if (entry.collector === TRAE_COLLECTOR_CN_IDE) traeCnIssue = 'missing-key';
          continue;
        }
        if (!verifyTraeSqlcipherKey(entry.dbPath, key)) {
          throw new Error('SQLCipher key failed verification');
        }
        decryptedPath = await decryptTraeDatabaseToTemp(entry.dbPath, key);
        plainPath = decryptedPath;
      }
      eventsParsed += parseTurnsFromPlainDb(
        plainPath,
        entry.collector,
        sinceMs,
        bucketState,
      );
      if (fp) trae.dbFingerprints[sourcePath] = fp;
      filesProcessed += 1;
      snapshotCollectors.push(entry.collector);
    } catch (err) {
      if (entry.collector === TRAE_COLLECTOR_CN_IDE) traeCnIssue = 'read-failed';
      errors.push(`${entry.collector}: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      if (decryptedPath) await unlink(decryptedPath).catch(() => undefined);
    }
  }

  if (errors.length === 0 && missingKeys.length === 0) {
    delete trae.seenHashes;
  }

  const diagnostics = [
    ...missingKeys.map(
      (c) =>
        `${c}: place SQLCipher key at ${traeSqlcipherKeyPath(dataDir, c)} (see trae-db-recovery)`,
    ),
    ...errors,
  ];
  trae.lastError = diagnostics.length ? diagnostics.join('; ') : null;

  return {
    result: {
      buckets: bucketsFromState(bucketState, 'trae'),
      eventsParsed,
      filesProcessed,
      ...(filesProcessed > 0 ? { snapshot: true, snapshotCollectors } : {}),
      ...(traeCnIssue ? { traeCnIssue } : {}),
      ...(trae.lastError ? { error: trae.lastError } : {}),
      ...(trae.lastError && !filesProcessed && !anyUnchanged ? { skipped: true } : {}),
    },
    cursors,
  };
}
