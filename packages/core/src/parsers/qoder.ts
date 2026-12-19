import { existsSync } from 'node:fs';
import { createJsonlLineReader } from './jsonl-tail.js';
import { stat } from 'node:fs/promises';
import { sep } from 'node:path';

import type { CursorsFile, QueueBucket, TokenTotals } from '../types.js';
import {
  qoderCliProjectsDirs,
  qoderDesktopMainDbEntries,
  qoderIdeLocalDbEntries,
  qoderWorkProjectsDirs,
} from '../paths.js';
import { resolveProjectName } from '../project-name.js';
import { toUtcHalfHourStart } from '../queue/keys.js';
import {
  accumulateBucket,
  bucketsFromState,
  computeTotalTokens,
  findJsonlFiles,
  type BucketAccumulator,
} from './shared.js';
import { queryDbJson, readSqliteWithSnapshot } from './sqlite.js';

export const QODER_COLLECTOR_IDE = 'qoder-ide';
export const QODER_COLLECTOR_CN_IDE = 'qoder-cn-ide';
export const QODER_COLLECTOR_CLI = 'qoder-cli';
export const QODER_COLLECTOR_WORK = 'qoder-work';

interface IdeTokenInfo {
  prompt_tokens?: number;
  completion_tokens?: number;
  cached_tokens?: number;
}

interface IdeModelInfo {
  model_key?: string;
  model?: string;
  config_name?: string;
}

function normalizeIdeTokenInfo(info: IdeTokenInfo): TokenTotals | null {
  const prompt = Math.max(0, Number(info.prompt_tokens) || 0);
  const completion = Math.max(0, Number(info.completion_tokens) || 0);
  const cached = Math.max(0, Number(info.cached_tokens) || 0);
  const input = Math.max(0, prompt - cached);
  const delta = {
    input_tokens: input,
    output_tokens: completion,
    cached_input_tokens: cached,
    cache_creation_input_tokens: 0,
    reasoning_output_tokens: 0,
  };
  const total = computeTotalTokens(delta);
  if (total === 0) return null;
  return { ...delta, total_tokens: total, conversation_count: 1 };
}

/** Align with TokenTracker: float noise below this is not real credit activity. */
const MIN_QODER_CREDIT_ACTIVITY = 1e-6;

type QoderUsage = Record<string, unknown>;

/**
 * Nominal credits for one transcript row. Prefer the larger of `credits` and
 * `original_credits` — `??` would keep a present-but-zero `credits`.
 */
export function readQoderNominalCredits(usage: QoderUsage | null | undefined): number {
  if (!usage || typeof usage !== 'object') return 0;
  let max = 0;
  for (const raw of [usage.credits, usage.original_credits]) {
    if (typeof raw !== 'number' || !Number.isFinite(raw)) continue;
    if (raw > max) max = raw;
  }
  return max >= MIN_QODER_CREDIT_ACTIVITY ? max : 0;
}

function isQoderCacheInclusiveUsage(usage: QoderUsage): boolean {
  const ratio = usage.context_usage_ratio;
  return typeof ratio === 'number' && Number.isFinite(ratio);
}

/**
 * Authoritative token fields only. Credit-only rows return null — callers still
 * admit them via billable / nominal credits as conversation activity.
 * Does not invent credit→token conversion.
 */
export function normalizeQoderUsage(usage: QoderUsage | null | undefined): TokenTotals | null {
  if (!usage || typeof usage !== 'object') return null;

  let input = Number(usage.input_tokens ?? 0);
  let cached = Number(usage.cache_read_input_tokens ?? usage.cached_tokens ?? 0);
  let cacheCreation = Number(usage.cache_creation_input_tokens ?? 0);
  let output = Number(usage.output_tokens ?? 0);
  if (!Number.isFinite(input) || input < 0) input = 0;
  if (!Number.isFinite(cached) || cached < 0) cached = 0;
  if (!Number.isFinite(cacheCreation) || cacheCreation < 0) cacheCreation = 0;
  if (!Number.isFinite(output) || output < 0) output = 0;

  if (input <= 0 && cached <= 0 && cacheCreation <= 0 && output <= 0) return null;

  const inp = Math.max(0, Math.trunc(input));
  const cach = Math.max(0, Math.trunc(cached));
  const cc = Math.max(0, Math.trunc(cacheCreation));
  const out = Math.max(0, Math.trunc(output));
  // Remote-chat route copies prompt_tokens into input_tokens (cache-inclusive)
  // and sets context_usage_ratio. Older Anthropic-shaped rows stay disjoint.
  const inclusive = isQoderCacheInclusiveUsage(usage) && cach + cc <= inp;
  const ordinary = inclusive ? inp - cach - cc : inp;
  const delta = {
    input_tokens: ordinary,
    output_tokens: out,
    cached_input_tokens: cach,
    cache_creation_input_tokens: cc,
    reasoning_output_tokens: 0,
  };
  const total = computeTotalTokens(delta);
  if (total === 0) return null;
  return { ...delta, total_tokens: total, conversation_count: 1 };
}

function isQoderMainSessionPath(filePath: string): boolean {
  return !/[\\/]subagents[\\/]/.test(filePath);
}

function zeroTokenConversation(conversationCount: number): TokenTotals {
  return {
    input_tokens: 0,
    output_tokens: 0,
    cached_input_tokens: 0,
    cache_creation_input_tokens: 0,
    reasoning_output_tokens: 0,
    total_tokens: 0,
    conversation_count: conversationCount,
  };
}

function qoderTranscriptDedupKey(
  collector: string,
  obj: {
    requestId?: string;
    uuid?: string;
    sessionId?: string;
    message?: { id?: string };
  },
): string | null {
  const msgId = obj.message?.id?.trim() || '';
  const requestId = obj.requestId?.trim() || '';
  const uuid = obj.uuid?.trim() || '';
  const sessionId = obj.sessionId?.trim() || '';
  if (msgId && requestId) return `${collector}:${msgId}:${requestId}`;
  if (msgId) return `${collector}:${msgId}`;
  if (sessionId && uuid) return `${collector}:${sessionId}|${uuid}`;
  if (uuid) return `${collector}:${uuid}`;
  return null;
}

function parseModelInfo(raw: unknown): string {
  if (typeof raw !== 'string' || !raw.trim()) return 'unknown';
  try {
    const obj = JSON.parse(raw) as IdeModelInfo;
    return obj.model_key || obj.model || obj.config_name || 'unknown';
  } catch {
    return 'unknown';
  }
}

function gmtCreateToIso(gmt: unknown): string | null {
  const n = typeof gmt === 'number' ? gmt : Number(gmt);
  if (!Number.isFinite(n) || n <= 0) return null;
  // Qoder uses unix ms; tolerate seconds.
  const ms = n < 1e12 ? n * 1000 : n;
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString();
}

function extractProjectFromPath(filePath: string, projectsDir: string): string {
  const prefix = projectsDir.endsWith(sep) ? projectsDir : projectsDir + sep;
  const relative = filePath.startsWith(prefix) ? filePath.slice(prefix.length) : '';
  const first = relative.split(sep)[0];
  if (!first) return 'unknown';
  const parts = first.split('-').filter(Boolean);
  return parts.length > 0 ? parts[parts.length - 1]! : first;
}

function parseIdeDb(
  dbPath: string,
  collector: string,
  sinceMs: number,
  seenHashes: Set<string>,
  bucketState: BucketAccumulator,
  watermark: number,
): { eventsParsed: number; nextWatermark: number } {
  let eventsParsed = 0;
  let nextWatermark = watermark;

  const sql = `
    SELECT
      m.id AS id,
      m.token_info AS token_info,
      m.model_info AS model_info,
      m.gmt_create AS gmt_create,
      s.project_name AS project_name,
      s.project_uri AS project_uri
    FROM chat_message m
    LEFT JOIN chat_session s ON m.session_id = s.session_id
    WHERE m.role = 'assistant'
      AND m.token_info IS NOT NULL
      AND length(m.token_info) > 2
      AND m.gmt_create > ${Math.max(0, Math.floor(watermark))}
    ORDER BY m.gmt_create ASC
  `;

  let rows: Record<string, unknown>[] = [];
  try {
    rows = readSqliteWithSnapshot(dbPath, (snap) => queryDbJson(snap, sql));
  } catch {
    return { eventsParsed: 0, nextWatermark };
  }

  for (const row of rows) {
    const id = typeof row.id === 'string' ? row.id : null;
    if (id && seenHashes.has(id)) continue;

    const tokenRaw = row.token_info;
    if (typeof tokenRaw !== 'string') continue;
    let tokenInfo: IdeTokenInfo;
    try {
      tokenInfo = JSON.parse(tokenRaw) as IdeTokenInfo;
    } catch {
      continue;
    }
    const delta = normalizeIdeTokenInfo(tokenInfo);
    if (!delta) continue;

    const iso = gmtCreateToIso(row.gmt_create);
    if (!iso) continue;
    const hourStart = toUtcHalfHourStart(iso);
    if (!hourStart) continue;
    if (new Date(hourStart).getTime() < sinceMs) continue;

    const model = parseModelInfo(row.model_info);
    const project =
      (typeof row.project_name === 'string' && row.project_name.trim()) ||
      (typeof row.project_uri === 'string' &&
        row.project_uri.trim() &&
        resolveProjectName(row.project_uri.trim())) ||
      'unknown';

    accumulateBucket(bucketState, 'qoder', model, project, hourStart, delta, collector);
    if (id) seenHashes.add(id);
    eventsParsed += 1;

    const gmt = typeof row.gmt_create === 'number' ? row.gmt_create : Number(row.gmt_create);
    if (Number.isFinite(gmt) && gmt > nextWatermark) nextWatermark = gmt;
  }

  return { eventsParsed, nextWatermark };
}

/**
 * Desktop 0.4+ `main.sqlite`: one row per assistant turn with
 * `turn_total_tokens` (no input/output/cache split). Community approach
 * (cc-switch#10584): book the total as fresh input so Token totals stay
 * accurate; never convert Credits to tokens or USD.
 */
function normalizeDesktopTurnTokens(total: number): TokenTotals | null {
  const tokens = Math.max(0, Math.trunc(Number(total) || 0));
  if (tokens <= 0) return null;
  return {
    input_tokens: tokens,
    output_tokens: 0,
    cached_input_tokens: 0,
    cache_creation_input_tokens: 0,
    reasoning_output_tokens: 0,
    total_tokens: tokens,
    conversation_count: 1,
  };
}

function parseDesktopMainDb(
  dbPath: string,
  collector: string,
  sinceMs: number,
  seenHashes: Set<string>,
  bucketState: BucketAccumulator,
  watermark: number,
  sessionsWithDetailedTokens: Set<string>,
): { eventsParsed: number; nextWatermark: number } {
  let eventsParsed = 0;
  let nextWatermark = watermark;

  const sql = `
    SELECT
      m.session_id AS session_id,
      m.message_id AS message_id,
      m.turn_total_tokens AS turn_total_tokens,
      m.created_at AS created_at,
      s.model AS model,
      s.cwd AS cwd,
      s.title AS title
    FROM chat_session_messages m
    LEFT JOIN chat_sessions s ON s.session_id = m.session_id
    WHERE m.role = 'assistant'
      AND m.turn_total_tokens IS NOT NULL
      AND m.turn_total_tokens > 0
      AND m.created_at > ${Math.max(0, Math.floor(watermark))}
    ORDER BY m.created_at ASC
  `;

  let rows: Record<string, unknown>[] = [];
  try {
    rows = readSqliteWithSnapshot(dbPath, (snap) => queryDbJson(snap, sql));
  } catch {
    return { eventsParsed: 0, nextWatermark };
  }

  for (const row of rows) {
    const sessionId = typeof row.session_id === 'string' ? row.session_id.trim() : '';
    // JSONL already has authoritative per-request tokens for this session.
    if (sessionId && sessionsWithDetailedTokens.has(sessionId)) continue;

    const messageId = typeof row.message_id === 'string' ? row.message_id.trim() : '';
    const dedup = messageId
      ? `main:${collector}:${sessionId || '_'}|${messageId}`
      : null;
    if (dedup && seenHashes.has(dedup)) continue;

    const tokenDelta = normalizeDesktopTurnTokens(Number(row.turn_total_tokens));
    if (!tokenDelta) continue;

    const iso = gmtCreateToIso(row.created_at);
    if (!iso) continue;
    const hourStart = toUtcHalfHourStart(iso);
    if (!hourStart) continue;
    if (new Date(hourStart).getTime() < sinceMs) continue;

    // Desktop mirrors sessions into ~/.qoder/projects JSONL; conversation is
    // already counted there (often credit-only). Only book tokens here.
    const delta: TokenTotals = { ...tokenDelta, conversation_count: 0 };

    const model =
      (typeof row.model === 'string' && row.model.trim()) || 'unknown';
    const project =
      (typeof row.cwd === 'string' &&
        row.cwd.trim() &&
        resolveProjectName(row.cwd.trim())) ||
      (typeof row.title === 'string' && row.title.trim()) ||
      'unknown';

    accumulateBucket(bucketState, 'qoder', model, project, hourStart, delta, collector);
    if (dedup) seenHashes.add(dedup);
    eventsParsed += 1;

    const created =
      typeof row.created_at === 'number' ? row.created_at : Number(row.created_at);
    if (Number.isFinite(created) && created > nextWatermark) nextWatermark = created;
  }

  return { eventsParsed, nextWatermark };
}

async function parseTranscriptFiles(
  roots: string[],
  collector: string,
  sinceMs: number,
  seenHashes: Set<string>,
  fileCursors: Record<string, { inode: number; offset: number }>,
  bucketState: BucketAccumulator,
  sessionsWithDetailedTokens: Set<string>,
  sessionsSeenInJsonl: Set<string>,
): Promise<{ eventsParsed: number; filesProcessed: number }> {
  let eventsParsed = 0;
  let filesProcessed = 0;

  for (const projectsDir of roots) {
    if (!existsSync(projectsDir)) continue;
    const files = await findJsonlFiles(projectsDir);
    for (const filePath of files) {
      const st = await stat(filePath).catch(() => null);
      if (!st?.isFile()) continue;

      const project = extractProjectFromPath(filePath, projectsDir);
      const prev = fileCursors[filePath];
      const inode = st.ino;
      const sameInode = prev && prev.inode === inode;
      const truncated = sameInode && (prev.offset ?? 0) > st.size;
      const startOffset = sameInode && !truncated ? (prev.offset ?? 0) : 0;
      if (sameInode && !truncated && startOffset >= st.size) continue;

      const reader = createJsonlLineReader(filePath, startOffset);
      const isMainSession = isQoderMainSessionPath(filePath);

      for await (const line of reader) {
        if (!line.includes('"usage"')) continue;
        let obj: {
          type?: string;
          timestamp?: string;
          requestId?: string;
          uuid?: string;
          sessionId?: string;
          message?: {
            id?: string;
            model?: string;
            role?: string;
            usage?: QoderUsage;
          };
        };
        try {
          obj = JSON.parse(line);
        } catch {
          continue;
        }
        if (obj.type !== 'assistant') continue;
        const usage = obj.message?.usage;
        if (!usage || typeof usage !== 'object') continue;

        // Three admission signals (TokenTracker-aligned). Drop only when none
        // apply: synthetic / cancelled / empty-call rows.
        const tokenDelta = normalizeQoderUsage(usage);
        const isBillable = usage.billable !== false;
        const nominalCredits = readQoderNominalCredits(usage);
        if (!tokenDelta && !isBillable && nominalCredits <= 0) continue;

        const dedup = qoderTranscriptDedupKey(collector, obj);
        if (dedup && seenHashes.has(dedup)) continue;

        const ts = obj.timestamp;
        if (!ts) continue;
        const hourStart = toUtcHalfHourStart(ts);
        if (!hourStart) continue;
        if (new Date(hourStart).getTime() < sinceMs) continue;

        const conversationCount = isMainSession ? 1 : 0;
        const delta: TokenTotals = tokenDelta
          ? { ...tokenDelta, conversation_count: conversationCount }
          : zeroTokenConversation(conversationCount);
        // Subagent with neither tokens nor conversation must not create a bucket.
        if (delta.total_tokens <= 0 && delta.conversation_count <= 0) continue;

        if (dedup) seenHashes.add(dedup);
        const sessionId = obj.sessionId?.trim() || '';
        if (sessionId) {
          sessionsSeenInJsonl.add(sessionId);
          if (tokenDelta && tokenDelta.total_tokens > 0) {
            sessionsWithDetailedTokens.add(sessionId);
          }
        }
        const model = obj.message?.model ?? 'unknown';
        accumulateBucket(
          bucketState,
          'qoder',
          model,
          project,
          hourStart,
          delta,
          collector,
        );
        eventsParsed += 1;
      }

      fileCursors[filePath] = { inode, offset: reader.nextOffset };
      filesProcessed += 1;
    }
  }

  return { eventsParsed, filesProcessed };
}

export interface ParseQoderResult {
  buckets: QueueBucket[];
  eventsParsed: number;
  filesProcessed: number;
  skipped?: boolean;
  error?: string;
}

async function discoverDetailedTokenSessions(roots: string[]): Promise<Set<string>> {
  const out = new Set<string>();
  for (const projectsDir of roots) {
    if (!existsSync(projectsDir)) continue;
    for (const filePath of await findJsonlFiles(projectsDir)) {
      const reader = createJsonlLineReader(filePath, 0);
      for await (const line of reader) {
        if (!line.includes('"usage"') || !line.includes('sessionId')) continue;
        let obj: { type?: string; sessionId?: string; message?: { usage?: QoderUsage } };
        try {
          obj = JSON.parse(line);
        } catch {
          continue;
        }
        if (obj.type !== 'assistant') continue;
        const sessionId = obj.sessionId?.trim();
        if (!sessionId) continue;
        const delta = normalizeQoderUsage(obj.message?.usage);
        if (delta && delta.total_tokens > 0) out.add(sessionId);
      }
    }
  }
  return out;
}

export async function parseQoderIncremental(
  cursors: CursorsFile,
  statsSince: string,
): Promise<{ result: ParseQoderResult; cursors: CursorsFile }> {
  const sinceMs = new Date(statsSince).getTime();
  if (!cursors.qoder) {
    cursors.qoder = { seenHashes: [], files: {}, ideWatermarks: {} };
  }
  const qoder = cursors.qoder;
  if (!qoder.files) qoder.files = {};
  if (!qoder.ideWatermarks) qoder.ideWatermarks = {};
  const seenHashes = new Set(qoder.seenHashes ?? []);
  const bucketState: BucketAccumulator = new Map();
  const transcriptRoots = [...qoderCliProjectsDirs(), ...qoderWorkProjectsDirs()];
  // Bootstrap once so incremental JSONL cursors do not hide detailed sessions
  // from main.sqlite suppression on the first Desktop import.
  if (!qoder.detailedTokenSessions) {
    const discovered = await discoverDetailedTokenSessions(transcriptRoots);
    qoder.detailedTokenSessions = Array.from(discovered);
  }
  const sessionsWithDetailedTokens = new Set(qoder.detailedTokenSessions);
  // Retained for transcript bookkeeping; Desktop rollups no longer need it.
  const sessionsSeenInJsonl = new Set<string>();

  let eventsParsed = 0;
  let filesProcessed = 0;

  for (const entry of qoderIdeLocalDbEntries()) {
    if (!existsSync(entry.dbPath)) continue;
    const watermark = qoder.ideWatermarks[entry.dbPath] ?? 0;
    const parsed = parseIdeDb(
      entry.dbPath,
      entry.collector,
      sinceMs,
      seenHashes,
      bucketState,
      watermark,
    );
    eventsParsed += parsed.eventsParsed;
    qoder.ideWatermarks[entry.dbPath] = parsed.nextWatermark;
    if (parsed.eventsParsed > 0 || watermark > 0) filesProcessed += 1;
    else if (existsSync(entry.dbPath)) filesProcessed += 1;
  }

  // JSONL before main.sqlite so detailed-token sessions can suppress IDE rollups.
  const cli = await parseTranscriptFiles(
    qoderCliProjectsDirs(),
    QODER_COLLECTOR_CLI,
    sinceMs,
    seenHashes,
    qoder.files,
    bucketState,
    sessionsWithDetailedTokens,
    sessionsSeenInJsonl,
  );
  eventsParsed += cli.eventsParsed;
  filesProcessed += cli.filesProcessed;

  const work = await parseTranscriptFiles(
    qoderWorkProjectsDirs(),
    QODER_COLLECTOR_WORK,
    sinceMs,
    seenHashes,
    qoder.files,
    bucketState,
    sessionsWithDetailedTokens,
    sessionsSeenInJsonl,
  );
  eventsParsed += work.eventsParsed;
  filesProcessed += work.filesProcessed;

  for (const entry of qoderDesktopMainDbEntries()) {
    if (!existsSync(entry.dbPath)) continue;
    const watermark = qoder.ideWatermarks[entry.dbPath] ?? 0;
    const parsed = parseDesktopMainDb(
      entry.dbPath,
      entry.collector,
      sinceMs,
      seenHashes,
      bucketState,
      watermark,
      sessionsWithDetailedTokens,
    );
    eventsParsed += parsed.eventsParsed;
    qoder.ideWatermarks[entry.dbPath] = parsed.nextWatermark;
    if (parsed.eventsParsed > 0 || watermark > 0) filesProcessed += 1;
    else filesProcessed += 1;
  }

  qoder.detailedTokenSessions = Array.from(sessionsWithDetailedTokens).slice(-10_000);
  qoder.seenHashes = Array.from(seenHashes).slice(-50_000);

  return {
    result: {
      buckets: bucketsFromState(bucketState, 'qoder'),
      eventsParsed,
      filesProcessed,
    },
    cursors,
  };
}
