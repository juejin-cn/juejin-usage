import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { createJsonlLineReader } from './jsonl-tail.js';
import { stat } from 'node:fs/promises';

import type { CursorsFile, QueueBucket, TokenTotals } from '../types.js';
import type { CopilotFileCursor, CopilotUsageFields } from '../types.js';
import { resolveProjectName } from '../project-name.js';
import { copilotSessionStateDir } from '../paths.js';
import { toUtcHalfHourStart } from '../queue/keys.js';
import { validUsageFields } from '../local-metrics.js';
import {
  accumulateBucket,
  bucketsFromState,
  computeTotalTokens,
  type BucketAccumulator,
} from './shared.js';

export const COPILOT_COLLECTOR = 'copilot-cli';

// Keep recent ids bounded both per file and across files (~16 KB total cap in cursors.json);
// older entries and inactive files fold their max timestamp into `recentFloorMs`.
const RECENT_EVENT_LIMIT = 32;
const MAX_RECENT_FILES = 8;

type CopilotEventData = {
  context?: Record<string, unknown>;
  usage?: Record<string, unknown>;
  modelMetrics?: Record<string, { usage?: Record<string, unknown> }>;
};

type CopilotEvent = {
  type?: string;
  id?: unknown;
  timestamp?: unknown;
  data?: CopilotEventData;
};

interface CopilotScan {
  mode: 'legacy' | 'native';
  baselines: Record<string, CopilotUsageFields>;
  project: string;
  buckets: BucketAccumulator;
  events: number;
  bookedIds: Set<string>;
  // Only a reread from byte 0 can meet requests booked by an earlier poll.
  checkRecent: boolean;
  // Requests booked by an earlier poll, read from the cursor at the start.
  savedRecentIds: Set<string>;
  savedFloorMs?: number;
  // Native requests booked in this poll, in booking order.
  bookedRecent: Array<[string, number]>;
  // Timestamps of valid usage records replayed from a pre-upgrade prefix.
  replayFloorMs?: number;
}

function maxTimestamp(current: number | undefined, candidate: number): number {
  return current === undefined ? candidate : Math.max(current, candidate);
}

function getProjectFromContext(context: Record<string, unknown> | undefined): string {
  const projectPath = (context?.gitRoot ?? context?.cwd) as string | undefined;
  if (!projectPath) return 'unknown';
  return resolveProjectName(projectPath);
}

export function findCopilotEventFiles(
  baseDir = copilotSessionStateDir(),
): Array<{ filePath: string; sessionId: string }> {
  const results: Array<{ filePath: string; sessionId: string }> = [];
  if (!existsSync(baseDir)) return results;
  try {
    for (const entry of readdirSync(baseDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const eventsFile = join(baseDir, entry.name, 'events.jsonl');
      if (existsSync(eventsFile)) {
        results.push({ filePath: eventsFile, sessionId: entry.name });
      }
    }
  } catch {
    return results;
  }
  return results;
}

function normalizeUsage(usage: Record<string, unknown>): TokenTotals | null {
  const totalInput = Math.max(0, Math.floor(Number(usage.inputTokens) || 0));
  const cachedRead = Math.max(0, Math.floor(Number(usage.cacheReadTokens) || 0));
  const cacheWrite = Math.max(0, Math.floor(Number(usage.cacheWriteTokens) || 0));
  const output = Math.max(0, Math.floor(Number(usage.outputTokens) || 0));
  const delta = {
    input_tokens: Math.max(0, totalInput - cachedRead),
    output_tokens: output,
    cached_input_tokens: cachedRead,
    cache_creation_input_tokens: cacheWrite,
    reasoning_output_tokens: 0,
  };
  const total = computeTotalTokens(delta);
  if (total === 0) return null;
  return { ...delta, total_tokens: total, conversation_count: 1 };
}

function modelName(value: unknown): string {
  return typeof value === 'string' && value ? value : 'unknown';
}

function bookUsage(scan: CopilotScan, model: string, hourStart: string, delta: TokenTotals): void {
  accumulateBucket(scan.buckets, 'copilot', model, scan.project, hourStart, delta, COPILOT_COLLECTOR);
}

/** Returns `false` when the line is not valid JSON, so the caller can retry it. */
function applyCopilotLine(
  line: string,
  scan: CopilotScan,
  replay: boolean,
  sinceMs: number,
): false | void {
  let obj: CopilotEvent;
  try {
    obj = JSON.parse(line) as CopilotEvent;
  } catch {
    return false;
  }
  if (!obj || typeof obj !== 'object') return;

  if (obj.type === 'session.start' || obj.type === 'session.resume') {
    scan.project = getProjectFromContext(obj.data?.context);
    return;
  }

  if (obj.type === 'session.usage_record') {
    const id = obj.id;
    const stamp = obj.timestamp;
    const usage = obj.data?.usage;
    if (
      typeof id !== 'string' ||
      !id ||
      typeof stamp !== 'string' ||
      !usage ||
      typeof usage !== 'object' ||
      !validUsageFields(
        [usage.inputTokens, usage.outputTokens],
        [usage.cacheReadTokens, usage.cacheWriteTokens],
      )
    ) {
      return;
    }
    const hourStart = toUtcHalfHourStart(stamp);
    if (!hourStart) return;

    const stampMs = new Date(stamp).getTime();
    scan.mode = 'native';
    if (replay) {
      scan.replayFloorMs = maxTimestamp(scan.replayFloorMs, stampMs);
      return;
    }
    if (new Date(hourStart).getTime() < sinceMs) return;
    if (scan.bookedIds.has(id)) return;
    scan.bookedIds.add(id);
    if (scan.checkRecent) {
      if (scan.savedRecentIds.has(id)) return;
      if (scan.savedFloorMs !== undefined && stampMs <= scan.savedFloorMs) return;
    }
    const delta = normalizeUsage(usage);
    if (!delta) return;

    const model = modelName(usage.model);
    bookUsage(scan, model, hourStart, delta);
    scan.bookedRecent.push([id, stampMs]);
    scan.events += 1;
    return;
  }

  if (obj.type !== 'session.shutdown' || scan.mode === 'native') return;
  const stamp = obj.timestamp;
  if (typeof stamp !== 'string') return;
  const hourStart = toUtcHalfHourStart(stamp);
  if (!hourStart) return;
  const inWindow = new Date(hourStart).getTime() >= sinceMs;
  const modelMetrics = obj.data?.modelMetrics || {};

  for (const [model, metrics] of Object.entries(modelMetrics)) {
    const usage = metrics?.usage;
    if (!usage) continue;
    const current: CopilotUsageFields = {
      inputTokens: Math.max(0, Math.floor(Number(usage.inputTokens) || 0)),
      outputTokens: Math.max(0, Math.floor(Number(usage.outputTokens) || 0)),
      cacheReadTokens: Math.max(0, Math.floor(Number(usage.cacheReadTokens) || 0)),
      cacheWriteTokens: Math.max(0, Math.floor(Number(usage.cacheWriteTokens) || 0)),
    };
    const hasBaseline = Object.prototype.hasOwnProperty.call(scan.baselines, model);
    const baseline = hasBaseline ? scan.baselines[model] : undefined;
    const delta: Record<string, unknown> = { ...current };
    const next = { ...current };
    if (baseline) {
      for (const key of Object.keys(current) as Array<keyof CopilotUsageFields>) {
        delta[key] = Math.max(0, current[key] - baseline[key]);
        next[key] = Math.max(baseline[key], current[key]);
      }
    }
    scan.baselines[model] = next;
    if (replay || !inWindow) continue;

    const normalized = normalizeUsage(delta);
    if (!normalized) continue;
    bookUsage(scan, modelName(model), hourStart, normalized);
    scan.events += 1;
  }
}

export interface ParseCopilotResult {
  buckets: QueueBucket[];
  eventsParsed: number;
  filesProcessed: number;
  rebuildComplete: boolean;
  skipped?: boolean;
  error?: string;
}

function mergeBuckets(target: BucketAccumulator, source: BucketAccumulator): void {
  for (const bucket of source.values()) {
    accumulateBucket(target, 'copilot', bucket.model, bucket.project, bucket.hour_start, bucket, COPILOT_COLLECTOR);
  }
}

function pruneCopilotFileCursors(
  fileCursors: Record<string, CopilotFileCursor>,
  discoveredPaths: Set<string>,
  baseDir: string,
): void {
  if (existsSync(baseDir)) {
    for (const filePath of Object.keys(fileCursors)) {
      if (!discoveredPaths.has(filePath) && !existsSync(filePath)) {
        delete fileCursors[filePath];
      }
    }
  }

  const activeRecent: Array<{ cursor: CopilotFileCursor; latestMs: number }> = [];
  for (const cursor of Object.values(fileCursors)) {
    const events = cursor.recentEvents;
    if (!events || events.length === 0) continue;
    let latestMs = events[0][1];
    for (let index = 1; index < events.length; index += 1) {
      if (events[index][1] > latestMs) latestMs = events[index][1];
    }
    activeRecent.push({ cursor, latestMs });
  }
  if (activeRecent.length <= MAX_RECENT_FILES) return;

  activeRecent.sort((left, right) => right.latestMs - left.latestMs);
  for (const { cursor, latestMs } of activeRecent.slice(MAX_RECENT_FILES)) {
    cursor.recentFloorMs = maxTimestamp(cursor.recentFloorMs, latestMs);
    delete cursor.recentEvents;
  }
}

export async function parseCopilotIncremental(
  cursors: CursorsFile,
  statsSince: string,
): Promise<{ result: ParseCopilotResult; cursors: CursorsFile }> {
  const sinceMs = new Date(statsSince).getTime();
  if (!cursors.copilot) {
    cursors.copilot = { files: {} };
  }
  delete cursors.copilot.seenHashes;
  const fileCursors = cursors.copilot.files ?? (cursors.copilot.files = {});
  const bucketState: BucketAccumulator = new Map();
  const baseDir = copilotSessionStateDir();
  const discovered = findCopilotEventFiles(baseDir);
  const discoveredPaths = new Set(discovered.map(({ filePath }) => filePath));

  let eventsParsed = 0;
  let filesProcessed = 0;
  let rebuildComplete = true;

  for (const { filePath } of discovered) {
    const st = await stat(filePath).catch(() => null);
    if (!st?.isFile()) {
      rebuildComplete = false;
      continue;
    }

    const prev = fileCursors[filePath];
    const sameInode = !!prev && prev.inode === st.ino;
    const truncated = sameInode && (prev?.offset ?? 0) > st.size;
    const startOffset = sameInode && !truncated ? (prev?.offset ?? 0) : 0;
    if (sameInode && !truncated && startOffset >= st.size && prev?.mode) continue;

    // A cursor from before the mode split replays its booked prefix only to
    // recover mode and baselines; those lines must not be booked again.
    const replayTo = prev?.mode ? 0 : sameInode && !truncated ? startOffset : 0;
    const reader = createJsonlLineReader(filePath, replayTo > 0 ? 0 : startOffset);
    const savedRecent: Array<[string, number]> = prev?.recentEvents ?? [];
    const savedRecentIds = new Set<string>();
    for (const [id] of savedRecent) {
      savedRecentIds.add(id);
    }
    const scan: CopilotScan = {
      mode: prev?.mode ?? 'legacy',
      baselines: { ...(prev?.baselines ?? {}) },
      project: startOffset > 0 ? (prev?.project ?? 'unknown') : 'unknown',
      buckets: new Map(),
      events: 0,
      bookedIds: new Set(),
      checkRecent: startOffset === 0,
      savedRecentIds,
      savedFloorMs: prev?.recentFloorMs,
      bookedRecent: [],
    };

    let lineStart = reader.nextOffset;
    let failedLineStart: number | undefined;
    try {
      for await (const line of reader) {
        // The reader has already moved nextOffset to the end of this line.
        const replay = reader.nextOffset <= replayTo;
        if (applyCopilotLine(line, scan, replay, sinceMs) === false) {
          failedLineStart = lineStart;
        } else {
          failedLineStart = undefined;
        }
        lineStart = reader.nextOffset;
      }
    } catch {
      // Leave the cursor untouched so the next poll retries this file.
      rebuildComplete = false;
      continue;
    }
    const endOffset = failedLineStart ?? reader.nextOffset;

    const next: CopilotFileCursor = {
      inode: st.ino,
      offset: endOffset,
      project: scan.project,
      mode: scan.mode,
    };
    if (Object.keys(scan.baselines).length > 0) {
      next.baselines = scan.baselines;
    }
    const recentEvents = savedRecent.concat(scan.bookedRecent);
    recentEvents.sort((left, right) => left[1] - right[1]);
    const overflow = Math.max(0, recentEvents.length - RECENT_EVENT_LIMIT);
    let floorMs = scan.savedFloorMs;
    if (scan.replayFloorMs !== undefined) {
      floorMs = maxTimestamp(floorMs, scan.replayFloorMs);
    }
    for (let index = 0; index < overflow; index += 1) {
      floorMs = maxTimestamp(floorMs, recentEvents[index][1]);
    }
    const retainedRecent = recentEvents.slice(overflow);
    if (retainedRecent.length > 0) {
      next.recentEvents = retainedRecent;
    }
    if (floorMs !== undefined) {
      next.recentFloorMs = floorMs;
    }
    fileCursors[filePath] = next;

    mergeBuckets(bucketState, scan.buckets);
    eventsParsed += scan.events;
    filesProcessed += 1;
  }

  pruneCopilotFileCursors(fileCursors, discoveredPaths, baseDir);

  return {
    result: {
      buckets: bucketsFromState(bucketState, 'copilot'),
      eventsParsed,
      filesProcessed,
      rebuildComplete,
    },
    cursors,
  };
}
