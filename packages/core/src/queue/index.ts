import { createReadStream, existsSync, statSync } from 'node:fs';
import { readdir, readFile, writeFile, appendFile, mkdir, rename, stat, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

import type { ManifestFile, QueueBucket } from '../types.js';
import { bucketKey, monthFromHourStart, toUtcHalfHourStart } from './keys.js';
import { cursorsDir, cursorsPath, manifestPath, queueDir } from '../paths.js';
import { matchesCursorJson } from './cursor-json.js';
import { pruneMissingCursorFiles } from './prune-cursor-files.js';

async function visitJsonlFile(
  filePath: string,
  visitor: (row: QueueBucket) => void,
): Promise<void> {
  if (!existsSync(filePath)) return;
  const input = createReadStream(filePath, { encoding: 'utf8' });
  const lines = createInterface({ input, crlfDelay: Infinity });
  for await (const line of lines) {
    if (!line.trim()) continue;
    try {
      visitor(JSON.parse(line) as QueueBucket);
    } catch {
      // skip bad lines
    }
  }
}

export async function readJsonlFile(filePath: string): Promise<QueueBucket[]> {
  const rows: QueueBucket[] = [];
  await visitJsonlFile(filePath, (row) => rows.push(row));
  return rows;
}

export function dedupeBuckets(rows: QueueBucket[]): QueueBucket[] {
  const seen = new Map<string, QueueBucket>();
  for (const row of rows) {
    seen.set(bucketKey(row), row);
  }
  return Array.from(seen.values());
}

export function filterSince(rows: QueueBucket[], statsSince: string): QueueBucket[] {
  const since = new Date(statsSince).getTime();
  return rows.filter((r) => new Date(r.hour_start).getTime() >= since);
}

export async function listQueueMonths(dataDir: string): Promise<string[]> {
  const dir = queueDir(dataDir);
  if (!existsSync(dir)) return [];
  const entries = await readdir(dir);
  return entries
    .filter((f) => f.endsWith('.jsonl'))
    .map((f) => f.replace('.jsonl', ''))
    .sort();
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** Floor a timestamp down to UTC midnight (used by day-granular sources). */
function floorUtcDayMs(ms: number): number {
  return Number.isFinite(ms) ? Math.floor(ms / DAY_MS) * DAY_MS : ms;
}

export async function loadBucketsForRange(
  dataDir: string,
  statsSince: string,
  months?: string[],
  options?: { includePartialCursor?: boolean; includePartialCodebuddy?: boolean },
): Promise<QueueBucket[]> {
  const monthList = months ?? (await listQueueMonths(dataDir));
  const since = new Date(statsSince).getTime();
  // Only opt in for parsers that clip individual events before bucketing.
  // Keep cloud and calibration ranges strict.
  const partialSince = options?.includePartialCursor || options?.includePartialCodebuddy
    ? Date.parse(toUtcHalfHourStart(statsSince) ?? statsSince)
    : since;
  // Day-granular sources (cindy) bucket a whole UTC day at its midnight; keep
  // the day containing statsSince so a mid-day floor does not drop it.
  const daySince = floorUtcDayMs(since);
  const seen = new Map<string, QueueBucket>();
  for (const month of monthList) {
    await visitJsonlFile(
      join(queueDir(dataDir), `${month}.jsonl`),
      (row) => {
        const clipped = (row.source === 'cursor' && options?.includePartialCursor) ||
          (row.source === 'codebuddy' && options?.includePartialCodebuddy);
        const rowSince = clipped
          ? partialSince
          : row.source === 'cindy' ? daySince : since;
        if (Date.parse(row.hour_start) < rowSince) return;
        seen.set(bucketKey(row), row);
      },
    );
  }
  return Array.from(seen.values());
}

export async function loadRecentBuckets(
  dataDir: string,
  statsSince: string,
): Promise<QueueBucket[]> {
  // Load every month from the collect floor through now (today/7D/30D/90D).
  return loadBucketsForRange(dataDir, statsSince, undefined, { includePartialCursor: true, includePartialCodebuddy: true });
}

export async function clearQueueBuckets(dataDir: string): Promise<void> {
  const dir = queueDir(dataDir);
  if (!existsSync(dir)) return;
  const entries = await readdir(dir);
  for (const name of entries) {
    if (!name.endsWith('.jsonl')) continue;
    await unlink(join(dir, name)).catch(() => undefined);
  }
  await rebuildManifest(dataDir);
}

export async function clearCursors(dataDir: string): Promise<void> {
  const dir = cursorsDir(dataDir);
  if (isDirectory(dir)) {
    const names = await readdir(dir).catch(() => [] as string[]);
    for (const name of names) {
      await unlink(join(dir, name)).catch(() => undefined);
    }
  }
  await mkdir(dir, { recursive: true }).catch(() => undefined);
  // Keep an empty legacy file so a downgrade does not re-read stale offsets.
  await writeFile(cursorsPath(dataDir), '{}\n', 'utf8');
  cursorsCache.set(dataDir, { value: {}, serialized: new Map() });
}

/** Reset incremental cursors + local queue so the next sync can re-collect. */
export async function resetLocalUsageCache(dataDir: string): Promise<void> {
  await clearCursors(dataDir);
  await clearQueueBuckets(dataDir);
}

export async function appendBuckets(
  dataDir: string,
  buckets: QueueBucket[],
): Promise<void> {
  if (buckets.length === 0) return;
  const byMonth = new Map<string, QueueBucket[]>();
  for (const b of buckets) {
    const month = monthFromHourStart(b.hour_start);
    if (!byMonth.has(month)) byMonth.set(month, []);
    byMonth.get(month)!.push(b);
  }
  for (const [month, rows] of byMonth) {
    const file = join(queueDir(dataDir), `${month}.jsonl`);
    await mkdir(queueDir(dataDir), { recursive: true });
    const lines = rows.map((r) => JSON.stringify(r)).join('\n') + '\n';
    await appendFile(file, lines, 'utf8');
    // The queue is append-only, so a busy half-hour keeps rewriting itself into
    // new lines. Fold the month back to one line per bucket once it gets big.
    await compactQueueMonth(dataDir, month).catch(() => null);
  }
  await updateManifest(dataDir, Array.from(byMonth.keys()), byMonth);
}

/** Month files below this size are not worth a rewrite pass. */
const QUEUE_COMPACT_MIN_BYTES = 8 * 1024 * 1024;

export interface QueueMonthCompaction {
  month: string;
  beforeBytes: number;
  afterBytes: number;
  beforeRows: number;
  afterRows: number;
}

/**
 * Collapse a month file to one line per bucket (the last line wins), which is
 * exactly what `loadBucketsForRange` already resolves it to. Rewriting is
 * lossless — every reader and the uploader only ever see the newest row for a
 * bucket key — but it keeps month files from growing with every sync round.
 * Returns `null` when the file is missing, small enough, or already compact.
 */
export async function compactQueueMonth(
  dataDir: string,
  month: string,
  minBytes = QUEUE_COMPACT_MIN_BYTES,
): Promise<QueueMonthCompaction | null> {
  const file = join(queueDir(dataDir), `${month}.jsonl`);
  let beforeBytes: number;
  try {
    beforeBytes = (await stat(file)).size;
  } catch {
    return null;
  }
  if (beforeBytes < minBytes) return null;

  const latest = new Map<string, QueueBucket>();
  let beforeRows = 0;
  await visitJsonlFile(file, (row) => {
    beforeRows += 1;
    // Re-setting keeps the key's original insertion position and swaps in the
    // newest value, so the rewritten order still resolves last-wins.
    latest.set(bucketKey(row), row);
  });
  if (latest.size === beforeRows) return null;

  const payload = Array.from(latest.values()).map((row) => JSON.stringify(row)).join('\n') + '\n';
  await writeFileAtomic(file, payload);
  return {
    month,
    beforeBytes,
    afterBytes: Buffer.byteLength(payload),
    beforeRows,
    afterRows: latest.size,
  };
}

/**
 * Sweep every oversized month once per sync round. Catches files left bloated
 * by earlier versions, which no longer receive appends (old months).
 */
export async function compactQueueMonths(
  dataDir: string,
  minBytes = QUEUE_COMPACT_MIN_BYTES,
): Promise<QueueMonthCompaction[]> {
  const compacted: QueueMonthCompaction[] = [];
  for (const month of await listQueueMonths(dataDir)) {
    const result = await compactQueueMonth(dataDir, month, minBytes).catch(() => null);
    if (result) compacted.push(result);
  }
  return compacted;
}

/** Full rebuild — used after clear or when manifest is missing/corrupt. */
export async function rebuildManifest(dataDir: string): Promise<void> {
  const months = await listQueueMonths(dataDir);
  const files = [];
  for (const month of months) {
    const path = `queue/${month}.jsonl`;
    const rows = await readJsonlFile(join(dataDir, path));
    const deduped = dedupeBuckets(rows);
    let firstHour: string | null = null;
    let lastHour: string | null = null;
    for (const r of deduped) {
      if (!firstHour || r.hour_start < firstHour) firstHour = r.hour_start;
      if (!lastHour || r.hour_start > lastHour) lastHour = r.hour_start;
    }
    files.push({ month, path, firstHour, lastHour });
  }
  const activeMonth = months.at(-1) ?? monthFromHourStart(new Date().toISOString());
  const manifest: ManifestFile = { activeMonth, files };
  await writeFile(manifestPath(dataDir), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
}

/**
 * Incremental manifest update: only touch months that received appends.
 * Avoids re-reading every historical jsonl on each small write.
 */
async function updateManifest(
  dataDir: string,
  touchedMonths?: string[],
  appendedByMonth?: Map<string, QueueBucket[]>,
): Promise<void> {
  if (!touchedMonths || touchedMonths.length === 0) {
    await rebuildManifest(dataDir);
    return;
  }

  let existing: ManifestFile | null = null;
  const path = manifestPath(dataDir);
  if (existsSync(path)) {
    try {
      existing = JSON.parse(await readFile(path, 'utf8')) as ManifestFile;
    } catch {
      existing = null;
    }
  }
  if (!existing?.files) {
    await rebuildManifest(dataDir);
    return;
  }

  const byMonth = new Map(existing.files.map((f) => [f.month, { ...f }]));
  for (const month of touchedMonths) {
    const prev = byMonth.get(month) ?? {
      month,
      path: `queue/${month}.jsonl`,
      firstHour: null as string | null,
      lastHour: null as string | null,
    };
    const appended = appendedByMonth?.get(month) ?? [];
    for (const row of appended) {
      if (!prev.firstHour || row.hour_start < prev.firstHour) {
        prev.firstHour = row.hour_start;
      }
      if (!prev.lastHour || row.hour_start > prev.lastHour) {
        prev.lastHour = row.hour_start;
      }
    }
    // If month file exists but we have no prior bounds, sample from append only
    // (already done). Do not re-read the full jsonl.
    byMonth.set(month, prev);
  }

  const files = Array.from(byMonth.values()).sort((a, b) =>
    a.month.localeCompare(b.month),
  );
  const months = files.map((f) => f.month);
  const activeMonth =
    months.at(-1) ?? monthFromHourStart(new Date().toISOString());
  const manifest: ManifestFile = { activeMonth, files };
  await writeFile(path, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
}

interface CursorsCacheEntry {
  value: import('../types.js').CursorsFile;
  /** Last serialised payload per source, kept to skip unchanged shards. */
  serialized: Map<string, string>;
}

const cursorsCache = new Map<string, CursorsCacheEntry>();

/** Test seam: drop the in-memory cursors cache (does not touch disk). */
export function resetCursorsCache(dataDir?: string): void {
  if (dataDir) cursorsCache.delete(dataDir);
  else cursorsCache.clear();
}

/** Shard file name for one parser source. Source ids are static, filesystem-safe keys. */
export function cursorsShardPath(dataDir: string, source: string): string {
  return join(cursorsDir(dataDir), `${source}.json`);
}

type CursorsFile = import('../types.js').CursorsFile;

function isStateObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** Temp files older than this are write leftovers from a crashed process. */
const STALE_CURSOR_TEMP_MS = 60 * 60 * 1000;

/**
 * A killed process can leave `cursors.json.<pid>.tmp` (legacy layout) or
 * `cursors/<source>.json.<pid>.tmp` (sharded layout) behind. They are never
 * read again, so sweep the old ones instead of letting them hold megabytes on
 * disk forever. Recent temps are left alone in case another runtime is writing.
 */
async function pruneStaleCursorTemps(dataDir: string): Promise<void> {
  const now = Date.now();
  const sweep = async (path: string): Promise<void> => {
    try {
      const info = await stat(path);
      if (now - info.mtimeMs > STALE_CURSOR_TEMP_MS) await unlink(path);
    } catch {
      // Another process already removed it, or it is not ours to touch.
    }
  };
  const shardDir = cursorsDir(dataDir);
  for (const name of await readdir(shardDir).catch(() => [] as string[])) {
    if (name.endsWith('.tmp')) await sweep(join(shardDir, name));
  }
  for (const name of await readdir(dataDir).catch(() => [] as string[])) {
    if (/^cursors\.json\.\d+(\.[0-9a-f-]+)?\.tmp$/i.test(name)) {
      await sweep(join(dataDir, name));
    }
  }
}

/** A squatting file must not be mistaken for the shard directory. */
function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

/** Observer reads must not migrate the owner's legacy file or cache stale shards. */
export async function readCursorSyncError(dataDir: string): Promise<string | null> {
  const sharded = isDirectory(cursorsDir(dataDir));
  const path = sharded ? cursorsShardPath(dataDir, 'cursor') : cursorsPath(dataDir);
  try {
    const parsed = JSON.parse(await readFile(path, 'utf8'));
    const error = (sharded ? parsed : parsed?.cursor)?.lastError;
    return typeof error === 'string' ? error : null;
  } catch {
    return null;
  }
}

export async function loadCursors(dataDir: string): Promise<CursorsFile> {
  const hit = cursorsCache.get(dataDir);
  if (hit) return hit.value;

  // One sweep per process: leftovers only accumulate across crashes/upgrades.
  await pruneStaleCursorTemps(dataDir);

  const value: CursorsFile = {};
  const serialized = new Map<string, string>();
  const dir = cursorsDir(dataDir);

  if (isDirectory(dir)) {
    const names = await readdir(dir).catch(() => [] as string[]);
    for (const name of names) {
      if (!name.endsWith('.json') || name.endsWith('.tmp')) continue;
      const source = name.slice(0, -'.json'.length);
      try {
        const raw = await readFile(join(dir, name), 'utf8');
        const parsed = JSON.parse(raw) as unknown;
        if (!isStateObject(parsed)) continue;
        (value as Record<string, unknown>)[source] = parsed;
        serialized.set(source, raw.trim());
      } catch {
        // One damaged shard only costs that source's dedup state; the other
        // sources keep theirs and the next sync rewrites this one.
      }
    }
    cursorsCache.set(dataDir, { value, serialized });
    return value;
  }

  const legacy = cursorsPath(dataDir);
  if (existsSync(legacy)) {
    let parsed: CursorsFile | null = null;
    try {
      const raw = await readFile(legacy, 'utf8');
      const json = JSON.parse(raw) as unknown;
      parsed = isStateObject(json) ? json as CursorsFile : null;
    } catch {
      parsed = null;
    }
    if (parsed) {
      Object.assign(value, parsed);
      for (const [source, state] of Object.entries(parsed)) {
        serialized.set(source, JSON.stringify(state));
      }
      cursorsCache.set(dataDir, { value, serialized });
      // Keep the legacy file until every shard is on disk: a failed migration
      // falls back to the old file on the next boot instead of re-scanning.
      await migrateLegacyCursors(dataDir, legacy, parsed);
      return value;
    }
  }

  cursorsCache.set(dataDir, { value, serialized });
  return value;
}

async function migrateLegacyCursors(dataDir: string, legacy: string, cursors: CursorsFile): Promise<void> {
  const dir = cursorsDir(dataDir);
  try {
    await mkdir(dir, { recursive: true });
    for (const [source, state] of Object.entries(cursors)) {
      await writeFileAtomic(cursorsShardPath(dataDir, source), `${JSON.stringify(state)}\n`);
    }
    // Shards now win over the legacy file; keep it as a rollback copy.
    await rename(legacy, `${legacy}.bak`).catch(() => undefined);
  } catch (error) {
    console.warn('cursors.json 迁移失败，保留旧文件:', error instanceof Error ? error.message : error);
  }
}

export async function saveCursors(dataDir: string, cursors: CursorsFile): Promise<void> {
  pruneMissingCursorFiles(cursors);
  const hit = cursorsCache.get(dataDir);
  const next = new Map<string, string>();
  const changed: Array<[string, string]> = [];
  // Per-source diff: unchanged sources keep their shard untouched, and
  // `matchesCursorJson` avoids allocating a fresh multi-MB string for them.
  for (const [source, state] of Object.entries(cursors)) {
    const cached = hit?.serialized.get(source);
    if (cached !== undefined && matchesCursorJson(state, cached)) {
      next.set(source, cached);
      continue;
    }
    const payload = JSON.stringify(state);
    next.set(source, payload);
    changed.push([source, payload]);
  }
  if (hit && changed.length === 0 && hit.serialized.size === next.size) {
    hit.value = cursors;
    return;
  }

  if (changed.length > 0) await mkdir(cursorsDir(dataDir), { recursive: true });
  for (const [source, payload] of changed) {
    await writeFileAtomic(cursorsShardPath(dataDir, source), `${payload}\n`);
  }

  // Sources dropped from the cursor object (renamed/removed parsers) must not
  // leave a shard behind that loadCursors would resurrect.
  if (hit) {
    for (const source of hit.serialized.keys()) {
      if (next.has(source)) continue;
      await unlink(cursorsShardPath(dataDir, source)).catch(() => undefined);
    }
  }

  cursorsCache.set(dataDir, { value: cursors, serialized: next });
}

/**
 * Write via temp file + rename so a crash mid-write cannot leave a truncated
 * cursors.json. A torn file fails to parse, `loadCursors` falls back to `{}`,
 * and every parser rescans its whole history with its dedup state gone.
 */
async function writeFileAtomic(path: string, data: string): Promise<void> {
  const tmp = `${path}.${process.pid}.tmp`;
  try {
    await writeFile(tmp, data, 'utf8');
    await rename(tmp, path);
  } catch {
    // Windows can refuse the rename while another process holds the target
    // open; fall back to the old in-place write rather than lose the round.
    await unlink(tmp).catch(() => {});
    await writeFile(path, data, 'utf8');
  }
}

export { pruneMissingCursorFiles } from './prune-cursor-files.js';

/** True when a sync round changed parser cursors and they must be persisted. */
export function syncMutatedCursors(
  results: Array<{ skipped?: boolean; filesProcessed: number; bucketsWritten: number }>,
): boolean {
  return results.some(
    (r) => !r.skipped && (r.filesProcessed > 0 || r.bucketsWritten > 0),
  );
}

/** Persist when parsers mutated cursors, or when stale file entries were dropped. */
export function shouldSaveCursorsAfterSync(
  results: Array<{ skipped?: boolean; filesProcessed: number; bucketsWritten: number }>,
  prunedFileCount: number,
): boolean {
  return prunedFileCount > 0 || syncMutatedCursors(results);
}
