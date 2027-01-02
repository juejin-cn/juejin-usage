import {
  localEvidence,
  measureSpeed,
  validUsageFields,
  withSpeedEvidence,
} from '../local-metrics.js';
import { createReadStream, statSync, type Stats } from 'node:fs';
import { createInterface } from 'node:readline';
import { readFile, stat } from 'node:fs/promises';
import { decompress as fzstdDecompress } from 'fzstd';
import type {
  CodexFileCursor,
  CodexSessionFileMeta,
  CursorsFile,
  QueueBucket,
  TokenTotals,
} from '../types.js';
import { codexSessionsDirs } from '../paths.js';
import { resolveProjectName } from '../project-name.js';
import { toUtcHalfHourStart } from '../queue/keys.js';
import { createJsonlLineReader } from './jsonl-tail.js';
import {
  billingModelForServiceTier,
  modelFromRolloutEvent,
  readModel,
  recoverRolloutSettingsBeforeOffset,
  serviceTierFromRolloutEvent,
} from './rollout-model.js';
import {
  accumulateBucket,
  bucketsFromState,
  computeTotalTokens,
  findJsonlFilesWithZst,
  type BucketAccumulator,
} from './shared.js';
import {
  applyCodexLedger,
  codexLedgerDbPaths,
  normalizeCodexRolloutName,
  type CodexRolloutScan,
} from './codex-ledger.js';

const MAX_SEEN_HASHES = 50_000;
const MAX_ZST_DECODED_BYTES = 128 * 1024 * 1024;
const MAX_ZST_CACHE_BYTES = 32 * 1024 * 1024;
const ZSTD_MAGIC = 0xfd2fb528;

export function isCodexZstFile(filePath: string): boolean {
  return filePath.toLowerCase().endsWith('.jsonl.zst');
}

function yieldEventLoop(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

function readU24LE(buf: Buffer, offset: number): number {
  return buf[offset]! | (buf[offset + 1]! << 8) | (buf[offset + 2]! << 16);
}

/**
 * Parse one zstd frame boundary (RFC 8878) without decoding payloads.
 * Used as a fallback to salvage completed frames if a file has a truncated tail frame.
 */
function zstdFrameEnd(buf: Buffer, start: number): number {
  if (start + 5 > buf.length) return -1;
  if (buf.readUInt32LE(start) !== ZSTD_MAGIC) return -1;
  const desc = buf[start + 4]!;
  const fcsFlag = (desc >> 6) & 3;
  const singleSegment = (desc >> 5) & 1;
  const hasChecksum = ((desc >> 2) & 1) === 1;
  const dictFlag = desc & 3;
  let offset = start + 5;
  if (!singleSegment) {
    if (offset >= buf.length) return -1;
    offset += 1;
  }
  offset += [0, 1, 2, 4][dictFlag]!;
  offset += (singleSegment ? [1, 2, 4, 8] : [0, 2, 4, 8])[fcsFlag]!;
  if (offset > buf.length) return -1;

  for (;;) {
    if (offset + 3 > buf.length) return -1;
    const blockHeader = readU24LE(buf, offset);
    const lastBlock = (blockHeader & 1) === 1;
    const blockType = (blockHeader >> 1) & 3;
    if (blockType === 3) return -1;
    const blockSize = blockHeader >> 3;
    const payloadSize = blockType === 1 ? 1 : blockSize;
    offset += 3;
    if (offset + payloadSize > buf.length) return -1;
    offset += payloadSize;
    if (lastBlock) break;
  }
  if (hasChecksum) {
    if (offset + 4 > buf.length) return -1;
    offset += 4;
  }
  return offset;
}

function decodeCompletedZstFrames(compressed: Buffer): string | null {
  const chunks: Buffer[] = [];
  let offset = 0;
  let total = 0;
  let frames = 0;
  while (offset < compressed.length) {
    const end = zstdFrameEnd(compressed, offset);
    if (end <= offset) break;
    try {
      const out = fzstdDecompress(compressed.subarray(offset, end));
      total += out.length;
      if (total > MAX_ZST_DECODED_BYTES) return null;
      chunks.push(Buffer.from(out));
      frames += 1;
      offset = end;
    } catch {
      break;
    }
  }
  if (frames === 0) return null;
  return Buffer.concat(chunks).toString('utf8');
}

function decodeZstUtf8(compressed: Buffer): string | null {
  if (compressed.length === 0) return null;
  try {
    const out = fzstdDecompress(compressed);
    if (out.length === 0 || out.length > MAX_ZST_DECODED_BYTES) return null;
    return Buffer.from(out).toString('utf8');
  } catch {
    return decodeCompletedZstFrames(compressed);
  }
}

async function decodeCodexZstFile(filePath: string): Promise<string | null> {
  try {
    const compressed = await readFile(filePath);
    return decodeZstUtf8(compressed);
  } catch {
    return null;
  }
}

function* iterLines(text: string): Iterable<string> {
  let start = 0;
  while (start <= text.length) {
    const nl = text.indexOf('\n', start);
    if (nl === -1) {
      if (start < text.length) yield text.slice(start);
      break;
    }
    const end = nl > start && text.charCodeAt(nl - 1) === 13 ? nl - 1 : nl;
    yield text.slice(start, end);
    start = nl + 1;
  }
}

interface SessionMeta {
  id?: string;
  forked_from_id?: string | null;
  history_mode?: string | null;
  thread_source?: string | null;
  source?: unknown;
  cwd?: string;
  git?: { repository_url?: string };
}

function isNonReplayingMeta(meta: SessionMeta): boolean {
  if (meta.history_mode === 'paginated') return true;
  if (meta.thread_source === 'subagent') return true;
  if (
    typeof meta.source === 'object' &&
    meta.source !== null &&
    'subagent' in meta.source
  ) {
    return true;
  }
  return false;
}

/** Rotated Codex rollout segments use `rollout-<ts>-<sessionId>_<segmentId>.jsonl`. */
function extractRolloutSegmentId(rolloutName: string): string | null {
  const match = rolloutName.match(/_([0-9a-f-]{8,})\.jsonl$/i);
  return match ? match[1]! : null;
}

interface TokenUsage {
  input_tokens?: number;
  output_tokens?: number;
  cached_input_tokens?: number;
  cache_read_input_tokens?: number;
  cache_creation_input_tokens?: number;
  reasoning_output_tokens?: number;
  total_tokens?: number;
}

function extractProject(meta: SessionMeta): string {
  const url = meta.git?.repository_url;
  if (url) {
    const match = url.match(/([^/]+\/[^/]+?)(?:\.git)?$/);
    if (match) return match[1]!;
  }
  if (meta.cwd) {
    return resolveProjectName(meta.cwd);
  }
  return 'unknown';
}

function extractTokenCount(obj: Record<string, unknown>): { info: Record<string, unknown> | null; timestamp: string | null } | null {
  const payload = obj.payload as Record<string, unknown> | undefined;
  if (!payload) return null;
  if (payload.type === 'token_count') {
    const info = payload.info;
    return {
      info: info && typeof info === 'object' ? (info as Record<string, unknown>) : null,
      timestamp: (obj.timestamp as string) ?? null,
    };
  }
  const msg = payload.msg as Record<string, unknown> | undefined;
  if (msg?.type === 'token_count') {
    const info = msg.info;
    return {
      info: info && typeof info === 'object' ? (info as Record<string, unknown>) : null,
      timestamp: (obj.timestamp as string) ?? null,
    };
  }
  return null;
}

function recordTimestampMs(obj: Record<string, unknown>): number | null {
  const raw = obj.timestamp;
  if (typeof raw !== 'string' || !raw) return null;
  const ms = Date.parse(raw);
  return Number.isFinite(ms) ? ms : null;
}

/**
 * Timestamp at which the next model request starts: turn start, the user
 * message that triggered it, or the tool/agent output that fed back into it.
 */
function codexSpeedBoundaryMs(obj: Record<string, unknown>): number | null {
  const payload = obj.payload as Record<string, unknown> | undefined;
  if (!payload) return null;
  if (obj.type === 'event_msg') {
    if (payload.type === 'task_started') return recordTimestampMs(obj);
    if (payload.type === 'item_completed') {
      const item = payload.item as { type?: unknown } | undefined;
      if (item?.type === 'UserMessage') return recordTimestampMs(obj);
    }
    return null;
  }
  if (obj.type === 'response_item') {
    const ptype = payload.type;
    if (typeof ptype === 'string' && ptype.endsWith('_output')) {
      return recordTimestampMs(obj);
    }
    if (ptype === 'message' && payload.role === 'user') {
      return recordTimestampMs(obj);
    }
    if (ptype === 'agent_message') return recordTimestampMs(obj);
  }
  return null;
}

function codexUsageSignature(u: TokenUsage): string {
  return [
    u.input_tokens,
    u.cached_input_tokens ?? u.cache_read_input_tokens,
    u.cache_creation_input_tokens,
    u.output_tokens,
    u.reasoning_output_tokens,
    u.total_tokens,
  ]
    .map((value) => value ?? 0)
    .join('|');
}

/**
 * Newer rollouts write one `token_usage_record` at response completion; the
 * following `token_count` event repeats that usage once tool output is stored.
 * Only that pair gives a trustworthy generation end timestamp.
 */
function codexTokenUsageRecord(
  obj: Record<string, unknown>,
): { tsMs: number; signature: string } | null {
  if (obj.type !== 'token_usage_record') return null;
  const payload = obj.payload as Record<string, unknown> | undefined;
  const usage = payload?.usage as TokenUsage | undefined;
  const tsMs = recordTimestampMs(obj);
  if (!usage || tsMs == null) return null;
  return { tsMs, signature: codexUsageSignature(usage) };
}

function normalizeCodexUsage(u: TokenUsage): TokenTotals | null {
  const cached = Math.max(0, u.cached_input_tokens ?? u.cache_read_input_tokens ?? 0);
  const reasoning = Math.max(0, u.reasoning_output_tokens ?? 0);
  const input = Math.max(0, (u.input_tokens ?? 0) - cached);
  const output = Math.max(0, (u.output_tokens ?? 0) - reasoning);
  const cacheCreation = Math.max(0, u.cache_creation_input_tokens ?? 0);
  const totals = {
    input_tokens: input,
    output_tokens: output,
    cached_input_tokens: cached,
    cache_creation_input_tokens: cacheCreation,
    reasoning_output_tokens: reasoning,
  };
  const total = computeTotalTokens(totals);
  if (total === 0) return null;
  return { ...totals, total_tokens: total, conversation_count: 1 };
}

function pickDelta(
  lastUsage: TokenUsage | undefined,
  totalUsage: TokenUsage | undefined,
  prevTotals: TokenUsage | undefined,
): TokenUsage | null {
  if (lastUsage && Object.keys(lastUsage).length > 0) return lastUsage;
  if (totalUsage && prevTotals) {
    const delta: TokenUsage = {};
    for (const k of [
      'input_tokens',
      'cached_input_tokens',
      'cache_read_input_tokens',
      'cache_creation_input_tokens',
      'output_tokens',
      'reasoning_output_tokens',
      'total_tokens',
    ] as const) {
      const a = Number(totalUsage[k]);
      const b = Number(prevTotals[k]);
      if (Number.isFinite(a) && Number.isFinite(b)) delta[k] = Math.max(0, a - b);
    }
    return delta;
  }
  if (totalUsage && Object.keys(totalUsage).length > 0) return totalUsage;
  return null;
}

function indexSessionLines(lines: Iterable<string>): {
  sessionId: string | null;
  forkedFromId: string | null;
  noReplayHistory: boolean;
  sessionProject: string;
  tokenCountRecords: number;
} {
  let sessionId: string | null = null;
  let forkedFromId: string | null = null;
  let noReplayHistory = false;
  let sessionProject = 'unknown';
  let tokenCountRecords = 0;
  let hasSessionMeta = false;

  for (const line of lines) {
    if (!line.trim()) continue;
    try {
      const obj = JSON.parse(line) as Record<string, unknown>;
      if (obj.type === 'session_meta' && !hasSessionMeta) {
        const meta = obj.payload as SessionMeta;
        sessionId = meta.id ?? sessionId;
        forkedFromId = meta.forked_from_id ?? null;
        noReplayHistory = isNonReplayingMeta(meta);
        sessionProject = extractProject(meta);
        hasSessionMeta = true;
      } else if (extractTokenCount(obj)) {
        tokenCountRecords += 1;
      }
    } catch {
      continue;
    }
  }

  return { sessionId, forkedFromId, noReplayHistory, sessionProject, tokenCountRecords };
}

async function indexSessionFile(filePath: string): Promise<{
  sessionId: string | null;
  forkedFromId: string | null;
  noReplayHistory: boolean;
  sessionProject: string;
  tokenCountRecords: number;
}> {
  let sessionId: string | null = null;
  let forkedFromId: string | null = null;
  let noReplayHistory = false;
  let sessionProject = 'unknown';
  let tokenCountRecords = 0;
  let hasSessionMeta = false;

  const rl = createInterface({
    input: createReadStream(filePath),
    crlfDelay: Infinity,
  });

  for await (const line of rl) {
    if (!line.trim()) continue;
    try {
      const obj = JSON.parse(line) as Record<string, unknown>;
      if (obj.type === 'session_meta' && !hasSessionMeta) {
        const meta = obj.payload as SessionMeta;
        sessionId = meta.id ?? sessionId;
        forkedFromId = meta.forked_from_id ?? null;
        noReplayHistory = isNonReplayingMeta(meta);
        sessionProject = extractProject(meta);
        hasSessionMeta = true;
      } else if (extractTokenCount(obj)) {
        tokenCountRecords += 1;
      }
    } catch {
      continue;
    }
  }

  return { sessionId, forkedFromId, noReplayHistory, sessionProject, tokenCountRecords };
}

export async function listCodexRolloutFiles(): Promise<string[]> {
  const nested = await Promise.all(
    codexSessionsDirs().map((dir) => findJsonlFilesWithZst(dir)),
  );
  const unique = [...new Set(nested.flat())];
  const seenInodes = new Set<string>();
  const deduped: string[] = [];
  for (const filePath of unique) {
    try {
      const st = statSync(filePath);
      if (st.ino) {
        const key = `${st.dev}:${st.ino}`;
        if (seenInodes.has(key)) continue;
        seenInodes.add(key);
      }
    } catch {
      // Keep the path; the parser skips unreadable files later.
    }
    deduped.push(filePath);
  }
  const plainSet = new Set(deduped.filter((p) => !isCodexZstFile(p)));
  // If both foo.jsonl and foo.jsonl.zst coexist mid-compression, prefer the plain file.
  return deduped
    .filter((p) => !isCodexZstFile(p) || !plainSet.has(p.slice(0, -4)))
    .sort();
}

export interface ParseCodexResult {
  buckets: QueueBucket[];
  eventsParsed: number;
  filesProcessed: number;
}

export async function parseCodexIncremental(
  cursors: CursorsFile,
  statsSince: string,
): Promise<{ result: ParseCodexResult; cursors: CursorsFile }> {
  const files = await listCodexRolloutFiles();
  const sinceMs = new Date(statsSince).getTime();

  if (!cursors.codex) {
    cursors.codex = { files: {}, sessionIndex: {}, seenHashes: [] };
  }
  const codexCursor = cursors.codex;
  if (!codexCursor.sessionIndex) codexCursor.sessionIndex = {};
  if (!codexCursor.files) codexCursor.files = {};
  const seenHashes = new Set(codexCursor.seenHashes ?? []);
  const bucketState: BucketAccumulator = new Map();
  // Basenames already counted before this round. A file scanned now is not
  // "already counted" — that would seed away a same-round ledger tail.
  const priorRolloutNames = new Set(
    Object.keys(codexCursor.files).map((p) => normalizeCodexRolloutName(p)),
  );
  const rolloutScans = new Map<string, CodexRolloutScan>();

  const fileMeta = new Map<string, CodexSessionFileMeta>();
  const fileStats = new Map<string, Stats>();
  const zstDecoded = new Map<string, string>();
  const sessionTotalsThisRound = new Map<
    string,
    { tokenCount: number; forkedFrom: string | null }
  >();
  let zstCacheBytes = 0;

  for (const filePath of files) {
    const st = await stat(filePath).catch(() => null);
    if (!st?.isFile()) continue;
    fileStats.set(filePath, st);

    // Unchanged file (same inode, same size, and same mtime for `.jsonl.zst`):
    // reuse cached meta instead of re-reading/decompressing every poll round.
    const zst = isCodexZstFile(filePath);
    const prev = codexCursor.files[filePath];
    const cached = prev?.meta;
    const zstMtimeMatches =
      !zst || prev?.mtimeMs === undefined || prev.mtimeMs === st.mtimeMs;
    let meta: CodexSessionFileMeta;
    if (
      cached &&
      prev.inode === st.ino &&
      cached.size === st.size &&
      zstMtimeMatches
    ) {
      meta = cached;
    } else if (zst) {
      await yieldEventLoop();
      const decoded = await decodeCodexZstFile(filePath);
      if (decoded === null) continue;
      if (zstCacheBytes + decoded.length <= MAX_ZST_CACHE_BYTES) {
        zstDecoded.set(filePath, decoded);
        zstCacheBytes += decoded.length;
      }
      meta = { ...indexSessionLines(iterLines(decoded)), size: st.size };
    } else {
      meta = { ...(await indexSessionFile(filePath)), size: st.size };
    }

    fileMeta.set(filePath, meta);
    if (prev && prev.inode === st.ino) prev.meta = meta;
    if (meta.sessionId) {
      const agg = sessionTotalsThisRound.get(meta.sessionId) ?? {
        tokenCount: 0,
        forkedFrom: null,
      };
      agg.tokenCount += meta.tokenCountRecords;
      if (!agg.forkedFrom && meta.forkedFromId) {
        agg.forkedFrom = meta.forkedFromId;
      }
      sessionTotalsThisRound.set(meta.sessionId, agg);
      codexCursor.sessionIndex[meta.sessionId] = {
        tokenCount: agg.tokenCount,
        forkedFrom: agg.forkedFrom,
      };
    }
  }

  let eventsParsed = 0;
  let filesProcessed = 0;

  for (const filePath of files) {
    const st = fileStats.get(filePath);
    if (!st) continue;

    const meta = fileMeta.get(filePath);
    if (!meta) continue;

    const zst = isCodexZstFile(filePath);
    const prev = codexCursor.files[filePath];
    const inode = st.ino;
    const sameInode = Boolean(prev && prev.inode === inode);
    const truncated = sameInode && (prev!.offset ?? 0) > st.size;
    const zstRewritten =
      zst &&
      sameInode &&
      prev!.mtimeMs !== undefined &&
      prev!.mtimeMs !== st.mtimeMs;
    const startOffset =
      !zst && sameInode && !truncated ? (prev!.offset ?? 0) : 0;

    if (
      sameInode &&
      !truncated &&
      !zstRewritten &&
      (prev!.offset ?? 0) >= st.size
    ) {
      zstDecoded.delete(filePath);
      continue;
    }

    const plainPath = zst ? filePath.slice(0, -4) : null;
    const priorPlain = plainPath ? codexCursor.files[plainPath] : undefined;
    const sameSessionAsPrev =
      !prev?.meta?.sessionId ||
      !meta.sessionId ||
      prev.meta.sessionId === meta.sessionId;
    const prevCounted =
      zst &&
      sameSessionAsPrev &&
      meta.tokenCountRecords >= (prev?.tokenCountSeen ?? 0)
        ? (prev?.tokenCountSeen ?? 0)
        : 0;
    const sameSessionAsPlain =
      !priorPlain?.meta?.sessionId ||
      !meta.sessionId ||
      priorPlain.meta.sessionId === meta.sessionId;
    const plainCounted =
      zst &&
      sameSessionAsPlain &&
      meta.tokenCountRecords >= (priorPlain?.tokenCountSeen ?? 0)
        ? (priorPlain?.tokenCountSeen ?? 0)
        : 0;
    const alreadyEmittedToSkip = Math.max(prevCounted, plainCounted);

    let tokenCountSeen =
      !zst && sameInode && !truncated ? (prev!.tokenCountSeen ?? 0) : 0;
    const prevTotalMap = new Map<string, TokenUsage>(
      !zst && sameInode && !truncated && prev?.prevTotal
        ? Object.entries(prev.prevTotal).map(([k, v]) => [k, v as TokenUsage])
        : [],
    );

    let zstText: string | null = null;
    if (zst) {
      const cachedText = zstDecoded.get(filePath);
      zstDecoded.delete(filePath);
      if (cachedText !== undefined) {
        zstText = cachedText;
      } else {
        await yieldEventLoop();
        zstText = await decodeCodexZstFile(filePath);
      }
      if (zstText === null) continue;
    }

    const rolloutName = normalizeCodexRolloutName(filePath);
    const segmentId = extractRolloutSegmentId(rolloutName);
    const scan: CodexRolloutScan = {
      emitted: 0,
      lifetime: null,
      observed: 0,
      sessionId: meta.sessionId,
      forkedFromId: meta.forkedFromId,
    };
    rolloutScans.set(rolloutName, scan);

    const replayTokenCountToSkip =
      meta.forkedFromId && !meta.noReplayHistory
        ? (codexCursor.sessionIndex[meta.forkedFromId]?.tokenCount ?? 0)
        : 0;

    let lastUsageSnapshot =
      startOffset > 0 ? prev?.lastUsageSnapshot : undefined;

    let turnContextModel =
      !zst && sameInode && !truncated
        ? (readModel(prev?.lastModel) ?? 'unknown')
        : 'unknown';
    // `undefined` marks a cursor written before tier tracking: rescan the
    // already-parsed prefix once so the tail keeps billing fast / flex usage
    // at its own price instead of silently reverting to the base model.
    let turnContextServiceTier: string | null =
      sameInode && !truncated ? (prev?.lastServiceTier ?? null) : null;
    if (
      !zst &&
      sameInode &&
      !truncated &&
      startOffset > 0 &&
      (!readModel(prev?.lastModel) || prev?.lastServiceTier === undefined)
    ) {
      const recovered = await recoverRolloutSettingsBeforeOffset(
        filePath,
        startOffset,
      );
      if (recovered.model && !readModel(prev?.lastModel)) turnContextModel = recovered.model;
      if (recovered.serviceTier) turnContextServiceTier = recovered.serviceTier;
    }
    let sessionUuid: string | null = meta.sessionId;
    // Speed evidence carries across incremental rounds: the request start
    // boundary or `token_usage_record` may land in the previous chunk.
    const restoringSpeed = sameInode && !truncated && startOffset > 0;
    let lastBoundaryTsMs = restoringSpeed ? prev?.lastBoundaryTsMs : undefined;
    let lastTokenUsageRecord = restoringSpeed
      ? prev?.lastTokenUsageRecord
      : undefined;

    const reader = zst ? null : createJsonlLineReader(filePath, startOffset);
    const lines: AsyncIterable<string> | Iterable<string> = zst
      ? iterLines(zstText!)
      : reader!;

    for await (const line of lines) {
      if (!line.trim()) continue;
      let obj: Record<string, unknown>;
      try {
        obj = JSON.parse(line) as Record<string, unknown>;
      } catch {
        continue;
      }

      // Keep the rollout's own leading session_meta; subagent/fork rollouts
      // embed the parent's session_meta on a later line as context.
      if (obj.type === 'session_meta' && !sessionUuid) {
        const payload = obj.payload as SessionMeta;
        sessionUuid = payload.id ?? sessionUuid;
      }

      const boundaryTsMs = codexSpeedBoundaryMs(obj);
      if (boundaryTsMs != null) lastBoundaryTsMs = boundaryTsMs;
      const usageRecord = codexTokenUsageRecord(obj);
      if (usageRecord) {
        // Snapshot the start anchor now: tool output records written after the
        // response must not shift the start of this request.
        lastTokenUsageRecord = {
          ...usageRecord,
          ...(lastBoundaryTsMs != null ? { startMs: lastBoundaryTsMs } : {}),
        };
      }

      if (
        obj.type === 'turn_context' ||
        obj.type === 'thread_settings_applied' ||
        obj.type === 'world_state'
      ) {
        const model = modelFromRolloutEvent(obj);
        if (model) turnContextModel = model;
        const serviceTier = serviceTierFromRolloutEvent(obj);
        if (serviceTier) turnContextServiceTier = serviceTier;
        continue;
      }

      const tokenEvent = extractTokenCount(obj);
      if (!tokenEvent?.info) continue;

      const info = tokenEvent.info;
      const lastUsage = info.last_token_usage as TokenUsage | undefined;
      const totalUsage = info.total_token_usage as TokenUsage | undefined;
      const modelKey = readModel(info.model) ?? turnContextModel;
      const prevTotals = prevTotalMap.get(modelKey);
      const rawUsage = pickDelta(lastUsage, totalUsage, prevTotals);
      const cumulative = Number(totalUsage?.total_tokens);
      if (Number.isFinite(cumulative) && cumulative > 0) {
        scan.lifetime = scan.lifetime == null ? cumulative : Math.max(scan.lifetime, cumulative);
      }

      const isReplayedHistory = tokenCountSeen < replayTokenCountToSkip;
      const isAlreadyEmitted = tokenCountSeen < alreadyEmittedToSkip;
      tokenCountSeen += 1;

      const snapshot = totalUsage
        ? [
            totalUsage.input_tokens,
            totalUsage.cached_input_tokens ??
              totalUsage.cache_read_input_tokens,
            totalUsage.cache_creation_input_tokens,
            totalUsage.output_tokens,
            totalUsage.reasoning_output_tokens,
            totalUsage.total_tokens,
          ]
            .map((value) => value ?? 0)
            .join('|') +
          ':' +
          modelKey
        : undefined;
      const repeated = snapshot !== undefined && snapshot === lastUsageSnapshot;
      if (isReplayedHistory || isAlreadyEmitted || !rawUsage || repeated) {
        // Fork replay is the parent's usage; already-emitted events were counted
        // before a `.jsonl` -> `.jsonl.zst` compression or zst rewrite. Count
        // them as seen so the ledger does not report them again, without re-emitting.
        if (isReplayedHistory && rawUsage) {
          if (totalUsage) prevTotalMap.set(modelKey, { ...totalUsage });
          lastUsageSnapshot = snapshot;
          const skipped = normalizeCodexUsage(rawUsage);
          if (skipped) scan.observed += skipped.total_tokens;
        } else if (
          isAlreadyEmitted &&
          rawUsage &&
          !repeated &&
          tokenEvent.timestamp &&
          toUtcHalfHourStart(tokenEvent.timestamp)
        ) {
          if (totalUsage) prevTotalMap.set(modelKey, { ...totalUsage });
          lastUsageSnapshot = snapshot;
          const skipped = normalizeCodexUsage(rawUsage);
          if (skipped) scan.observed += skipped.total_tokens;
        }
        continue;
      }

      const delta = normalizeCodexUsage(rawUsage);
      if (!delta) continue;

      const ts = tokenEvent.timestamp;
      if (!ts) continue;
      const hourStart = toUtcHalfHourStart(ts);
      if (!hourStart) continue;
      // Keep incomplete cumulative records pending until a later event has a
      // usable timestamp. Otherwise the later record diffs to zero and the
      // complete usage is permanently skipped.
      if (totalUsage) prevTotalMap.set(modelKey, { ...totalUsage });
      lastUsageSnapshot = snapshot;
      scan.observed += delta.total_tokens;
      if (new Date(hourStart).getTime() < sinceMs) continue;

      const dedupKey =
        sessionUuid && ts
          ? segmentId
            ? `${sessionUuid}:${segmentId}:event:${tokenCountSeen}`
            : `${sessionUuid}:event:${tokenCountSeen}`
          : null;
      if (
        dedupKey &&
        (seenHashes.has(dedupKey) ||
          (startOffset === 0 && seenHashes.has(`${sessionUuid}:${ts}`)))
      )
        continue;
      if (dedupKey) seenHashes.add(dedupKey);

      const identifiable =
        !!lastUsage && Object.keys(lastUsage).length > 0 && !!sessionUuid;
      const validCache =
        validUsageFields(
          [rawUsage.input_tokens],
          [
            rawUsage.cached_input_tokens,
            rawUsage.cache_read_input_tokens,
            rawUsage.cache_creation_input_tokens,
          ],
        ) &&
        (rawUsage.cached_input_tokens ??
          rawUsage.cache_read_input_tokens ??
          0) <= rawUsage.input_tokens!;
      delta.local_metrics = localEvidence(
        identifiable ? 1 : 0,
        identifiable,
        validCache,
        validCache,
      );
      const speed =
        lastTokenUsageRecord &&
        lastTokenUsageRecord.startMs != null &&
        lastTokenUsageRecord.signature === codexUsageSignature(rawUsage)
          ? measureSpeed(
              delta.output_tokens + delta.reasoning_output_tokens,
              lastTokenUsageRecord.startMs,
              lastTokenUsageRecord.tsMs,
            )
          : null;
      if (speed) {
        delta.local_metrics = withSpeedEvidence(delta.local_metrics, speed);
      }
      const model = readModel(info.model) ?? turnContextModel;
      accumulateBucket(
        bucketState,
        'codex',
        billingModelForServiceTier(model, turnContextServiceTier),
        meta.sessionProject,
        hourStart,
        delta,
      );
      scan.emitted += delta.total_tokens;
      eventsParsed += 1;
    }

    scan.sessionId = sessionUuid ?? scan.sessionId;

    const prevTotalSave: CodexFileCursor['prevTotal'] = {};
    for (const [k, v] of prevTotalMap.entries()) {
      prevTotalSave[k] = { ...v };
    }

    codexCursor.files[filePath] = {
      inode,
      offset: zst ? st.size : reader!.nextOffset,
      ...(zst ? { mtimeMs: st.mtimeMs } : {}),
      tokenCountSeen,
      lastUsageSnapshot,
      prevTotal: prevTotalSave,
      lastModel: turnContextModel,
      lastServiceTier: turnContextServiceTier,
      ...(lastBoundaryTsMs != null ? { lastBoundaryTsMs } : {}),
      ...(lastTokenUsageRecord ? { lastTokenUsageRecord } : {}),
      meta,
    };
    if (plainPath && priorPlain) {
      delete codexCursor.files[plainPath];
    }
    filesProcessed += 1;
  }

  codexCursor.seenHashes = Array.from(seenHashes).slice(-MAX_SEEN_HASHES);

  // No ledger file: leave the cursor untouched so existing JSONL syncs stay
  // byte-identical aside from the buckets they already produced.
  if (codexLedgerDbPaths().length > 0) {
    if (!codexCursor.ledgerTotals) codexCursor.ledgerTotals = {};
    if (!codexCursor.ledgerDbTokens) codexCursor.ledgerDbTokens = {};
    if (!codexCursor.dbMtimes) codexCursor.dbMtimes = {};
    const ledger = applyCodexLedger({
      dbMtimes: codexCursor.dbMtimes,
      ledgerTotals: codexCursor.ledgerTotals,
      ledgerDbTokens: codexCursor.ledgerDbTokens,
      priorRolloutNames,
      scans: rolloutScans,
      sinceMs,
      bucketState,
    });
    eventsParsed += ledger.eventsParsed;
    filesProcessed += ledger.filesProcessed;
  }

  const buckets = bucketsFromState(bucketState, 'codex');
  return {
    result: { buckets, eventsParsed, filesProcessed },
    cursors,
  };
}
