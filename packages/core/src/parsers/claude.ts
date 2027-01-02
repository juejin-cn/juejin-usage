import {
  localEvidence,
  measureSpeed,
  validUsageFields,
  withSpeedEvidence,
} from '../local-metrics.js';
import { createReadStream, statSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { stat } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { sep } from 'node:path';

import type { CursorsFile, QueueBucket, TokenTotals } from '../types.js';
import {
  claudeCliProjectsDirs,
  claudeDesktopProjectsDirs,
  claudeProjectsDirs,
} from '../paths.js';
import { resolveProjectName } from '../project-name.js';
import { toUtcHalfHourStart } from '../queue/keys.js';
import { createJsonlLineReader } from './jsonl-tail.js';
import {
  accumulateBucket,
  bucketsFromState,
  computeTotalTokens,
  findJsonlFiles,
  type BucketAccumulator,
} from './shared.js';

export const CLAUDE_COLLECTOR_CLI = 'claude-code-cli';
export const CLAUDE_COLLECTOR_DESKTOP = 'claude-desktop';

/** Max lines to scan from file start for cwd (incremental sync may start mid-file). */
const CWD_PEEK_MAX_LINES = 80;

/**
 * Cap on remembered per-message usage snapshots (one entry per assistant
 * message, forever otherwise). Matches `MAX_SEEN_HASHES` in the codex parser and
 * `MAX_SEEN_USAGE` in command-code: dropping the oldest entries can only cost a
 * recount when a log is later truncated and replayed from the start.
 */
const MAX_SEEN_USAGE = 50_000;

interface ClaudeCacheCreation {
  ephemeral_5m_input_tokens?: number;
  ephemeral_1h_input_tokens?: number;
}

interface ClaudeUsage {
  input_tokens?: number;
  output_tokens?: number;
  cache_creation_input_tokens?: number;
  cache_read_input_tokens?: number;
  cache_creation?: ClaudeCacheCreation;
}

interface ClaudeMessage {
  type?: string;
  uuid?: string;
  timestamp?: string;
  requestId?: string;
  cwd?: string;
  message?: {
    id?: string;
    model?: string;
    usage?: ClaudeUsage;
    stop_reason?: string | null;
  };
}

function toCount(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/** Prefer the scalar total; fall back to 5m+1h TTL split when the scalar is missing. */
export function claudeCacheCreationTokens(usage: ClaudeUsage): number {
  const direct = toCount(usage.cache_creation_input_tokens);
  const breakdown = usage.cache_creation;
  const split = breakdown
    ? toCount(breakdown.ephemeral_5m_input_tokens) + toCount(breakdown.ephemeral_1h_input_tokens)
    : 0;
  return Math.max(direct, split);
}

export function claudeMessageDedupKey(obj: ClaudeMessage): string | null {
  const msgId = obj?.message?.id;
  if (!msgId) return null;
  const reqId = obj?.requestId;
  return reqId ? `${msgId}:${reqId}` : msgId;
}

export function normalizeClaudeUsage(u: ClaudeUsage): TokenTotals {
  const validCache = validUsageFields(
    [u.input_tokens],
    [
      u.cache_read_input_tokens,
      u.cache_creation_input_tokens,
      u.cache_creation?.ephemeral_5m_input_tokens,
      u.cache_creation?.ephemeral_1h_input_tokens,
    ],
  );
  const input = toCount(u.input_tokens);
  const output = toCount(u.output_tokens);
  const cacheCreation = claudeCacheCreationTokens(u);
  const cacheRead = toCount(u.cache_read_input_tokens);
  const body = {
    input_tokens: input,
    output_tokens: output,
    cached_input_tokens: cacheRead,
    cache_creation_input_tokens: cacheCreation,
    reasoning_output_tokens: 0,
  };
  return {
    ...body,
    total_tokens: computeTotalTokens(body),
    conversation_count: 1,
    local_metrics: localEvidence(1, true, validCache, validCache),
  };
}

function diffClaudeUsage(
  next: TokenTotals,
  prev: TokenTotals | undefined,
): TokenTotals | null {
  if (!prev) {
    return next.total_tokens > 0 ? { ...next, conversation_count: 1 } : null;
  }
  const body = {
    input_tokens: Math.max(0, next.input_tokens - prev.input_tokens),
    output_tokens: Math.max(0, next.output_tokens - prev.output_tokens),
    cached_input_tokens: Math.max(0, next.cached_input_tokens - prev.cached_input_tokens),
    cache_creation_input_tokens: Math.max(
      0,
      next.cache_creation_input_tokens - prev.cache_creation_input_tokens,
    ),
    reasoning_output_tokens: Math.max(
      0,
      next.reasoning_output_tokens - prev.reasoning_output_tokens,
    ),
  };
  const total = computeTotalTokens(body);
  if (total === 0) return null;
  return {
    ...body,
    total_tokens: total,
    conversation_count: 0,
    local_metrics: { ...next.local_metrics!, requestCount: 0 },
  };
}

function projectRelativePath(
  filePath: string,
  projectsDir: string,
): string | null {
  const prefix = projectsDir + sep;
  return filePath.startsWith(prefix) ? filePath.slice(prefix.length) : null;
}

function extractProject(relative: string | null): string {
  if (!relative) return 'unknown';
  const firstSeg = relative.split(sep)[0];
  if (!firstSeg) return 'unknown';
  const parts = firstSeg.split('-').filter(Boolean);
  return parts.length > 0 ? parts[parts.length - 1]! : 'unknown';
}

/**
 * Read cwd from the start of a Claude session JSONL (lossy folder encoding is
 * unreliable when path segments contain hyphens). Used even when incremental
 * usage parse starts at a non-zero offset.
 */
export async function peekClaudeCwd(filePath: string): Promise<string | null> {
  if (!existsSync(filePath)) return null;
  const stream = createReadStream(filePath, { encoding: 'utf8' });
  const rl = createInterface({ input: stream, crlfDelay: Infinity });
  let lines = 0;
  try {
    for await (const line of rl) {
      lines += 1;
      if (lines > CWD_PEEK_MAX_LINES) break;
      if (!line.includes('"cwd"')) continue;
      let obj: ClaudeMessage;
      try {
        obj = JSON.parse(line) as ClaudeMessage;
      } catch {
        continue;
      }
      const cwd = typeof obj.cwd === 'string' ? obj.cwd.trim() : '';
      if (cwd) return cwd;
    }
  } finally {
    rl.close();
    stream.destroy();
  }
  return null;
}

/** Prefer git toplevel from session cwd; fall back to encoded-path heuristic. */
export async function resolveClaudeProject(
  filePath: string,
  relative: string | null,
): Promise<string> {
  const cwd = await peekClaudeCwd(filePath);
  if (cwd) return resolveProjectName(cwd);
  return extractProject(relative);
}

interface PendingClaudeRow {
  model: string;
  project: string;
  collector: string;
  hourStart: string;
  totals: TokenTotals;
  /** Anchor timestamp (ms) of the user record before this message's first fragment. */
  speedStartMs?: number;
  /** Completion timestamp (ms); set only on the final streaming fragment. */
  speedEndMs?: number;
}

function toTimestampMs(value: unknown): number | null {
  if (typeof value !== 'string' || !value) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

/** Keep the newest `MAX_SEEN_USAGE` snapshots; JSON key order is insertion order. */
function capSeenUsage(
  seenUsage: Record<string, TokenTotals>,
): Record<string, TokenTotals> {
  const keys = Object.keys(seenUsage);
  if (keys.length <= MAX_SEEN_USAGE) return seenUsage;
  const next: Record<string, TokenTotals> = {};
  for (const key of keys.slice(keys.length - MAX_SEEN_USAGE)) {
    next[key] = seenUsage[key]!;
  }
  return next;
}

function underAnyRoot(filePath: string, roots: string[]): string | null {
  for (const root of roots) {
    const prefix = root.endsWith(sep) ? root : root + sep;
    if (filePath === root || filePath.startsWith(prefix)) return root;
  }
  return null;
}

/** Resolve collector from absolute JSONL path (CLI vs Desktop sandbox). */
export function claudeCollectorForFile(filePath: string): string {
  if (underAnyRoot(filePath, claudeDesktopProjectsDirs())) {
    return CLAUDE_COLLECTOR_DESKTOP;
  }
  if (underAnyRoot(filePath, claudeCliProjectsDirs())) {
    return CLAUDE_COLLECTOR_CLI;
  }
  // Fallback: treat as CLI if under any merged projects dir.
  return CLAUDE_COLLECTOR_CLI;
}

export async function listClaudeProjectFiles(): Promise<string[]> {
  const seen = new Set<string>();
  const seenInodes = new Set<string>();
  const files: string[] = [];
  for (const projectsDir of claudeProjectsDirs()) {
    for (const f of await findJsonlFiles(projectsDir)) {
      if (seen.has(f)) continue;
      try {
        const st = statSync(f);
        if (st.ino) {
          const key = `${st.dev}:${st.ino}`;
          if (seenInodes.has(key)) continue;
          seenInodes.add(key);
        }
      } catch {
        // Keep the path; the parser skips unreadable files later.
      }
      seen.add(f);
      files.push(f);
    }
  }
  return files.sort();
}

export interface ParseClaudeResult {
  buckets: QueueBucket[];
  eventsParsed: number;
  filesProcessed: number;
}

export async function parseClaudeIncremental(
  cursors: CursorsFile,
  statsSince: string,
): Promise<{ result: ParseClaudeResult; cursors: CursorsFile }> {
  const files = await listClaudeProjectFiles();
  const sinceMs = new Date(statsSince).getTime();
  const allProjectsDirs = claudeProjectsDirs();

  if (!cursors.claude) {
    cursors.claude = { files: {}, seenHashes: [], seenUsage: {} };
  }
  const claudeCursor = cursors.claude;
  if (!claudeCursor.seenUsage) claudeCursor.seenUsage = {};
  const seenUsage = claudeCursor.seenUsage;
  const legacyHashes = new Set(claudeCursor.seenHashes ?? []);
  const bucketState: BucketAccumulator = new Map();

  // Session logs are deleted/rotated; their offsets are dead weight once the
  // file is gone (a recreated path starts from 0 and re-syncs by itself).
  const presentFiles = new Set(files);
  for (const filePath of Object.keys(claudeCursor.files)) {
    if (!presentFiles.has(filePath)) delete claudeCursor.files[filePath];
  }

  let eventsParsed = 0;
  let filesProcessed = 0;

  const commitRow = (row: PendingClaudeRow, dedup: string | null): void => {
    if (dedup) {
      const prev = seenUsage[dedup];
      if (!prev && legacyHashes.has(dedup)) {
        // Already ingested under first-wins; seed last-wins from this snapshot.
        seenUsage[dedup] = row.totals;
        return;
      }
      const delta = diffClaudeUsage(row.totals, prev);
      // A truncated/replayed prefix must never move the saved usage backwards.
      const snapshot = { ...row.totals };
      if (prev) {
        for (const key of [
          'input_tokens',
          'output_tokens',
          'cached_input_tokens',
          'cache_creation_input_tokens',
          'reasoning_output_tokens',
          'total_tokens',
        ] as const) {
          snapshot[key] = Math.max(snapshot[key], prev[key]);
        }
      }
      seenUsage[dedup] = snapshot;
      if (!delta) return;
      const speed =
        row.speedStartMs != null && row.speedEndMs != null
          ? measureSpeed(
              row.totals.output_tokens + row.totals.reasoning_output_tokens,
              row.speedStartMs,
              row.speedEndMs,
            )
          : null;
      if (speed && delta.local_metrics) {
        delta.local_metrics = withSpeedEvidence(delta.local_metrics, speed);
      }
      accumulateBucket(
        bucketState,
        'claude',
        row.model,
        row.project,
        row.hourStart,
        delta,
        row.collector,
      );
      eventsParsed += 1;
      return;
    }
    row.totals.local_metrics = {
      ...row.totals.local_metrics!,
      requestCount: 0,
      requestCountComplete: false,
      missingReasons: [
        ...row.totals.local_metrics!.missingReasons,
        'ambiguous_request',
      ],
    };
    accumulateBucket(
      bucketState,
      'claude',
      row.model,
      row.project,
      row.hourStart,
      row.totals,
      row.collector,
    );
    eventsParsed += 1;
  };

  for (const filePath of files) {
    const st = await stat(filePath).catch(() => null);
    if (!st?.isFile()) continue;

    const prev = claudeCursor.files[filePath];
    const inode = st.ino;
    const sameInode = prev && prev.inode === inode;
    const truncated = sameInode && (prev.offset ?? 0) > st.size;
    const startOffset = sameInode && !truncated ? (prev.offset ?? 0) : 0;

    // Skip before resolving project: the cwd peek opens the file, which would
    // otherwise re-read every session file on every poll round.
    if (sameInode && !truncated && startOffset >= st.size) {
      continue;
    }

    const projectsDir = allProjectsDirs.find((d) => filePath.startsWith(d + sep));
    const relative = projectsDir ? projectRelativePath(filePath, projectsDir) : null;
    const project =
      sameInode && prev.project
        ? prev.project
        : await resolveClaudeProject(filePath, relative);
    const collector = claudeCollectorForFile(filePath);

    const reader = createJsonlLineReader(filePath, startOffset);
    const keyedRows = new Map<string, PendingClaudeRow>();
    const unkeyedRows: PendingClaudeRow[] = [];
    // Speed evidence state survives incremental rounds: a streamed response can
    // start in one poll round and finish in the next.
    let lastUserAtMs = sameInode ? prev.lastUserAtMs : undefined;
    let lastAssistantKey = sameInode ? prev.lastAssistantKey : undefined;
    let lastAssistantStartMs = sameInode ? prev.lastAssistantStartMs : undefined;

    for await (const line of reader) {
      const hasUsage = line.includes('"usage"');
      // Non-usage records are skipped without JSON.parse; only `user` records
      // (prompt / tool result) matter as the start anchor for the next turn.
      if (!hasUsage && !line.includes('"type":"user"')) continue;
      let obj: ClaudeMessage;
      try {
        obj = JSON.parse(line) as ClaudeMessage;
      } catch {
        continue;
      }
      if (obj.type === 'user') {
        const userMs = toTimestampMs(obj.timestamp);
        if (userMs != null) lastUserAtMs = userMs;
        continue;
      }
      if (obj.type !== 'assistant') continue;
      const usage = obj.message?.usage;
      if (!usage) continue;

      const ts = obj.timestamp;
      if (!ts) continue;
      const tsMs = toTimestampMs(ts);
      const hourStart = toUtcHalfHourStart(ts);
      if (!hourStart) continue;
      if (new Date(hourStart).getTime() < sinceMs) continue;

      const totals = normalizeClaudeUsage(usage);
      if (totals.total_tokens === 0) continue;

      const dedup = claudeMessageDedupKey(obj);
      if (dedup && dedup !== lastAssistantKey) {
        // First fragment of a new response: the user record before it marks
        // when the request started (streaming then ends at the final fragment).
        lastAssistantKey = dedup;
        lastAssistantStartMs = lastUserAtMs;
      }
      const isFinal = obj.message?.stop_reason != null;
      const pending: PendingClaudeRow = {
        model: obj.message?.model ?? 'unknown',
        hourStart,
        totals,
        project,
        collector,
        ...(dedup === lastAssistantKey && lastAssistantStartMs != null
          ? { speedStartMs: lastAssistantStartMs }
          : {}),
        ...(isFinal && tsMs != null ? { speedEndMs: tsMs } : {}),
      };
      if (dedup) {
        const first = keyedRows.get(dedup);
        const merged: PendingClaudeRow = {
          ...pending,
          hourStart: first?.hourStart ?? pending.hourStart,
          ...(first?.speedStartMs != null
            ? { speedStartMs: first.speedStartMs }
            : {}),
        };
        // A non-final tail fragment keeps the earlier (final) marker if any.
        if (merged.speedEndMs == null && first?.speedEndMs != null) {
          merged.speedEndMs = first.speedEndMs;
        }
        keyedRows.set(dedup, merged);
      } else {
        unkeyedRows.push(pending);
      }
    }

    for (const [dedup, row] of keyedRows) {
      commitRow(row, dedup);
    }
    for (const row of unkeyedRows) {
      commitRow(row, null);
    }

    claudeCursor.files[filePath] = {
      inode,
      offset: reader.nextOffset,
      project,
      ...(lastUserAtMs != null ? { lastUserAtMs } : {}),
      ...(lastAssistantKey ? { lastAssistantKey } : {}),
      ...(lastAssistantStartMs != null ? { lastAssistantStartMs } : {}),
    };
    filesProcessed += 1;
  }

  // Keep the newest snapshots only, and drop legacy first-wins keys that the
  // last-wins map now covers — mirroring every seen key here doubled the state.
  claudeCursor.seenUsage = capSeenUsage(seenUsage);
  claudeCursor.seenHashes = Array.from(legacyHashes).filter(
    (k) => !claudeCursor.seenUsage![k],
  );

  return {
    result: {
      buckets: bucketsFromState(bucketState, 'claude'),
      eventsParsed,
      filesProcessed,
    },
    cursors,
  };
}
