import { mergeLocalEvidence } from '../local-metrics.js';
import { readdir, stat } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

import type { QueueBucket, TokenTotals } from '../types.js';
import { normalizeProjectName } from '../project-label.js';
import { alignUnknownIntoDominant } from '../queue/align-unknown.js';

export type BucketAccumulator = Map<
  string,
  TokenTotals & {
    model: string;
    project: string;
    hour_start: string;
    collector?: string;
  }
>;

export function bucketStateKey(
  source: string,
  model: string,
  project: string,
  hourStart: string,
  collector = '',
): string {
  return `${source}|${collector}|${model}|${project}|${hourStart}`;
}

/**
 * Full-scan parsers (opencode / mimo / deveco) re-read every live message and
 * rely on this map for dedup. Drop only keys that disappeared from the source;
 * never evict a message that is still present, or the next round recounts it.
 */
export function pruneUnseenCursorMessages<T>(
  record: Record<string, T>,
  seen: ReadonlySet<string>,
  onDrop?: (key: string, snapshot: T) => void,
): void {
  // An empty live set is not proof the source is gone: a leftover empty
  // directory, a schema mismatch, or a filter that dropped every row would
  // otherwise wipe snapshots and recount on the next successful read.
  if (seen.size === 0 && Object.keys(record).length > 0) return;
  for (const key of Object.keys(record)) {
    if (seen.has(key)) continue;
    onDrop?.(key, record[key]!);
    delete record[key];
  }
}

interface JsonlWalkEntry {
  mtimeMs: number;
  jsonl: string[];
  jsonlZst: string[];
  subdirs: string[];
}

const jsonlWalkCache = new Map<string, JsonlWalkEntry>();

/** Test seam. */
export function resetJsonlWalkCache(): void {
  jsonlWalkCache.clear();
}

async function walkJsonlFiles(dir: string, includeZst: boolean): Promise<string[]> {
  const results: string[] = [];
  if (!existsSync(dir)) {
    jsonlWalkCache.delete(dir);
    return results;
  }
  let stMtime = 0;
  try {
    stMtime = (await stat(dir)).mtimeMs;
  } catch {
    jsonlWalkCache.delete(dir);
    return results;
  }

  const prev = jsonlWalkCache.get(dir);
  if (prev && prev.mtimeMs === stMtime) {
    results.push(...prev.jsonl);
    if (includeZst) results.push(...prev.jsonlZst);
    for (const sub of prev.subdirs) {
      results.push(...(await walkJsonlFiles(sub, includeZst)));
    }
    return results;
  }

  const jsonl: string[] = [];
  const jsonlZst: string[] = [];
  const subdirs: string[] = [];
  try {
    const entries = await readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        subdirs.push(full);
        results.push(...(await walkJsonlFiles(full, includeZst)));
      } else if (entry.name.endsWith('.jsonl')) {
        jsonl.push(full);
        results.push(full);
      } else if (entry.name.endsWith('.jsonl.zst')) {
        jsonlZst.push(full);
        if (includeZst) results.push(full);
      }
    }
  } catch {
    // ignore unreadable directories
  }
  jsonlWalkCache.set(dir, { mtimeMs: stMtime, jsonl, jsonlZst, subdirs });
  return results;
}

/**
 * Recursively list `*.jsonl` under `dir`.
 *
 * Directories whose mtime has not changed skip `readdir` and reuse the
 * cached child list; nested dirs are still visited so a new file in a
 * subdirectory is picked up when that subdirectory's mtime changes.
 */
export async function findJsonlFiles(dir: string): Promise<string[]> {
  return walkJsonlFiles(dir, false);
}

/**
 * Recursively list `*.jsonl` and `*.jsonl.zst` under `dir`, sharing the same
 * directory mtime walk cache as {@link findJsonlFiles}.
 */
export async function findJsonlFilesWithZst(dir: string): Promise<string[]> {
  return walkJsonlFiles(dir, true);
}

export function sumTokenTotals(a: TokenTotals, b: TokenTotals): TokenTotals {
  return {
    input_tokens: a.input_tokens + b.input_tokens,
    output_tokens: a.output_tokens + b.output_tokens,
    cached_input_tokens: a.cached_input_tokens + b.cached_input_tokens,
    cache_creation_input_tokens:
      a.cache_creation_input_tokens + b.cache_creation_input_tokens,
    reasoning_output_tokens:
      a.reasoning_output_tokens + b.reasoning_output_tokens,
    total_tokens: a.total_tokens + b.total_tokens,
    conversation_count: a.conversation_count + b.conversation_count,
    ...(a.local_metrics || b.local_metrics
      ? { local_metrics: mergeLocalEvidence(a.local_metrics, b.local_metrics) }
      : {}),
  };
}

export function computeTotalTokens(
  t: Omit<TokenTotals, 'total_tokens' | 'conversation_count'>,
): number {
  return (
    t.input_tokens +
    t.output_tokens +
    t.cached_input_tokens +
    t.cache_creation_input_tokens +
    t.reasoning_output_tokens
  );
}

export function accumulateBucket(
  state: BucketAccumulator,
  source: string,
  model: string,
  project: string,
  hourStart: string,
  delta: TokenTotals,
  collector?: string,
): void {
  const coll = collector?.trim() || '';
  const projectName = normalizeProjectName(project);
  const key = bucketStateKey(source, model, projectName, hourStart, coll);
  const existing = state.get(key);
  if (existing) {
    const merged = sumTokenTotals(existing, delta);
    state.set(key, {
      ...merged,
      model,
      project: projectName,
      hour_start: hourStart,
      ...(coll ? { collector: coll } : {}),
    });
  } else {
    state.set(key, {
      ...delta,
      model,
      project: projectName,
      hour_start: hourStart,
      ...(coll ? { collector: coll } : {}),
    });
  }
}

export function bucketsFromState(
  state: BucketAccumulator,
  source: string,
): QueueBucket[] {
  const buckets = Array.from(state.values()).map((b) => ({
    hour_start: b.hour_start,
    source,
    model: b.model,
    project: b.project,
    ...(b.collector ? { collector: b.collector } : {}),
    input_tokens: b.input_tokens,
    output_tokens: b.output_tokens,
    cached_input_tokens: b.cached_input_tokens,
    cache_creation_input_tokens: b.cache_creation_input_tokens,
    reasoning_output_tokens: b.reasoning_output_tokens,
    total_tokens: b.total_tokens,
    conversation_count: b.conversation_count,
    ...(b.local_metrics ? { local_metrics: b.local_metrics } : {}),
  }));
  return alignUnknownIntoDominant(buckets);
}

/** `~` / `~/x` relative to the current home directory; other paths unchanged. */
export function expandHomePath(value: string): string {
  const trimmed = value.trim();
  if (trimmed === '~') return homedir();
  if (trimmed.startsWith('~/') || trimmed.startsWith('~\\')) {
    return join(homedir(), trimmed.slice(2));
  }
  return trimmed;
}

/**
 * Split an `AI_USAGE_*_ROOTS` style override into paths.
 *
 * `:` is a separator on POSIX only. A Windows absolute path starts `C:\`, so
 * treating `:` as a separator there splits every entry at the drive letter and
 * the parser silently finds nothing.
 */
export function splitRootsEnv(value: string): string[] {
  const separators = process.platform === 'win32' ? /[;,]/ : /[:;,]/;
  return value
    .split(separators)
    .map((part) => expandHomePath(part))
    .filter(Boolean);
}
