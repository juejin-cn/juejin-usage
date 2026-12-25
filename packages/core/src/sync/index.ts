import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { localEvidence, mergeLocalEvidence } from '../local-metrics.js';
import { resolveLocalCollectSince, setLastSyncAt } from '../config.js';
import type { CursorsFile, QueueBucket, TokenTotals, TudConfig } from '../types.js';
import {
  CURSOR_POLL_MIN_FETCH_INTERVAL_MS,
  SYNC_SOURCE_GAP_MS,
  TRAE_API_MIN_FETCH_INTERVAL_MS,
  syncLogPath,
} from '../paths.js';
import { appendJsonLog, measureCpuPhase } from '../debug-log.js';
import { isSyncSourcePresent } from './source-presence.js';
import { parseClaudeIncremental } from '../parsers/claude.js';
import { parseCommandCodeIncremental } from '../parsers/command-code.js';
import {
  isCodexZstFile,
  listCodexRolloutFiles,
  parseCodexIncremental,
} from '../parsers/codex.js';
import { CODEX_LEDGER_COLLECTOR } from '../parsers/codex-ledger.js';
import { parseCursorIncremental } from '../parsers/cursor.js';
import { parseQoderIncremental } from '../parsers/qoder.js';
import { syncTraeCnApi, syncTraeApi } from './trae-api.js';
import { parseTraeIncremental, type ParseTraeResult } from '../parsers/trae.js';
import { parseGeminiIncremental } from '../parsers/gemini.js';
import { parseOpencodeIncremental } from '../parsers/opencode.js';
import { parseDevecoIncremental } from '../parsers/deveco.js';
import {
  COPILOT_COLLECTOR,
  findCopilotEventFiles,
  parseCopilotIncremental,
} from '../parsers/copilot.js';
import { parseAntigravityIncremental } from '../parsers/antigravity.js';
import { parseOpenclawIncremental } from '../parsers/openclaw.js';
import { parseAutoclawIncremental } from '../parsers/autoclaw.js';
import { parseHermesIncremental } from '../parsers/hermes.js';
import { parseZcodeIncremental } from '../parsers/zcode.js';
import { parseDshIncremental } from '../parsers/dsh.js';
import { parseKinetaiosIncremental } from '../parsers/kinetaios.js';
import { parsePiIncremental } from '../parsers/pi.js';
import { parsePiDesktopIncremental } from '../parsers/pi-desktop.js';
import { parseKimiIncremental } from '../parsers/kimi.js';
import { parseRoocodeIncremental } from '../parsers/roocode.js';
import { parseDroidIncremental } from '../parsers/droid.js';
import { parseKiroIncremental } from '../parsers/kiro.js';
import { parseClineIncremental } from '../parsers/cline.js';
import { parseAmpIncremental } from '../parsers/amp.js';
import { parseQwenIncremental } from '../parsers/qwen.js';
import { parseCodebuddyIncremental } from '../parsers/codebuddy.js';
import { computeTotalTokens } from '../parsers/shared.js';
import { parseWorkbuddyIncremental } from '../parsers/workbuddy.js';
import { parseGrokBuildIncremental } from '../parsers/grok.js';
import { parseMimoIncremental } from '../parsers/mimo.js';
import { parseEveryCodeIncremental } from '../parsers/every-code.js';
import { parseOmpIncremental, ompAgentDirCollidesWithPi } from '../parsers/omp.js';
import { parseKiloCliIncremental } from '../parsers/kilo-cli.js';
import { parseKilocodeIncremental } from '../parsers/kilocode.js';
import { parseCodeartsAgentIncremental } from '../parsers/codearts-agent.js';
import { parseCindyIncremental } from '../parsers/cindy.js';
import { parseDevinIncremental } from '../parsers/devin.js';
import { capyApiKey, fetchCapyUsageBuckets } from '../parsers/capy.js';
import { parseAtomCodeIncremental } from '../parsers/atomcode.js';
import { parseGooseIncremental } from '../parsers/goose.js';
import { parseZedIncremental } from '../parsers/zed.js';
import { parseWarpIncremental } from '../parsers/warp.js';
import { parseTeleagentIncremental } from '../parsers/teleagent.js';
import { parseQwenworkIncremental } from '../parsers/qwenwork.js';
import { parseMiniMaxCodeIncremental } from '../parsers/minimax-code.js';
import { parseWpsComateIncremental } from '../parsers/wps-comate.js';
import {
  appendBuckets,
  compactQueueMonths,
  loadBucketsForRange,
  loadCursors,
  loadRecentBuckets,
  pruneMissingCursorFiles,
  saveCursors,
  shouldSaveCursorsAfterSync,
} from '../queue/index.js';
import { bucketKey, monthFromHourStart } from '../queue/keys.js';
import {
  alignUnknownIntoDominant,
  UNKNOWN_MODEL,
  unknownAlignGroupKey,
  zeroBucket,
} from '../queue/align-unknown.js';

export interface SyncResult {
  source: string;
  eventsParsed: number;
  filesProcessed: number;
  bucketsWritten: number;
  /** Buckets appended to queue this sync (latest row per key). */
  writtenBuckets: QueueBucket[];
  /** Safe for user feedback, unlike raw errors which may include local paths. */
  traeCnIssue?: ParseTraeResult['traeCnIssue'];
  skipped?: boolean;
  error?: string;
}

export interface SyncSourceOptions {
  /**
   * Cursors shared across a full sync round so cursors.json is loaded once
   * instead of per channel. The round owner is responsible for the final
   * save; sources that appended buckets still persist immediately to keep
   * the dedup-state crash window as narrow as before.
   */
  sharedCursors?: CursorsFile;
  /** Passed to the cursor channel: minimum interval between remote fetches. */
  cursorMinFetchIntervalMs?: number;
}

const COPILOT_HISTORY_REBUILD_FLOOR = '1970-01-01T00:00:00.000Z';
// Kept outside cursors.json: range backfills clear cursors.json and must not
// trigger another destructive rebuild when older Copilot logs were removed.
const COPILOT_ACCOUNTING_FILE = 'copilot-accounting.json';
const COPILOT_ACCOUNTING_VERSION = 1;

async function hasCopilotAccountingVersion(dataDir: string): Promise<boolean> {
  try {
    const raw = await readFile(join(dataDir, COPILOT_ACCOUNTING_FILE), 'utf8');
    const parsed = JSON.parse(raw) as { version?: unknown };
    return parsed?.version === COPILOT_ACCOUNTING_VERSION;
  } catch {
    return false;
  }
}

async function saveCopilotAccountingVersion(
  dataDir: string,
  status: 'rebuilt' | 'skipped',
): Promise<void> {
  const filePath = join(dataDir, COPILOT_ACCOUNTING_FILE);
  const data = `${JSON.stringify({ version: COPILOT_ACCOUNTING_VERSION, status })}\n`;
  const tmpPath = `${filePath}.${process.pid}.tmp`;
  await mkdir(dataDir, { recursive: true });
  try {
    await writeFile(tmpPath, data, 'utf8');
    await rename(tmpPath, filePath);
  } catch {
    await unlink(tmpPath).catch(() => {});
    await writeFile(filePath, data, 'utf8');
  }
}

function mergeBuckets(a: QueueBucket, b: QueueBucket): QueueBucket {
  return {
    hour_start: a.hour_start,
    source: a.source,
    model: a.model,
    project: a.project,
    ...(a.collector || b.collector
      ? { collector: a.collector || b.collector }
      : {}),
    input_tokens: a.input_tokens + b.input_tokens,
    output_tokens: a.output_tokens + b.output_tokens,
    cached_input_tokens: a.cached_input_tokens + b.cached_input_tokens,
    cache_creation_input_tokens:
      a.cache_creation_input_tokens + b.cache_creation_input_tokens,
    reasoning_output_tokens: a.reasoning_output_tokens + b.reasoning_output_tokens,
    total_tokens: a.total_tokens + b.total_tokens,
    conversation_count: a.conversation_count + b.conversation_count,
    ...(a.local_metrics || b.local_metrics
      ? { local_metrics: mergeLocalEvidence(a.local_metrics, b.local_metrics) }
      : {}),
    ...(a.reported_cost_usd != null || b.reported_cost_usd != null
      ? {
          reported_cost_usd:
            (a.reported_cost_usd ?? 0) + (b.reported_cost_usd ?? 0),
        }
      : {}),
  };
}

function bucketChanged(a: QueueBucket, b: QueueBucket): boolean {
  return (
    a.input_tokens !== b.input_tokens ||
    a.output_tokens !== b.output_tokens ||
    a.cached_input_tokens !== b.cached_input_tokens ||
    a.cache_creation_input_tokens !== b.cache_creation_input_tokens ||
    a.reasoning_output_tokens !== b.reasoning_output_tokens ||
    a.reported_cost_usd !== b.reported_cost_usd ||
    JSON.stringify(a.local_metrics) !== JSON.stringify(b.local_metrics) ||
    a.total_tokens !== b.total_tokens ||
    a.conversation_count !== b.conversation_count
  );
}

/**
 * True when a cursors.json slot still carries incremental state (file offsets,
 * dedup ids, cumulative watermarks). Empty shells a parser leaves behind when
 * it finds nothing (`{ files: {} }`) do not count as state.
 */
function hasCursorState(value: unknown): boolean {
  if (value == null) return false;
  if (Array.isArray(value)) return value.length > 0;
  if (typeof value !== 'object') return true;
  for (const key in value as Record<string, unknown>) {
    if (hasCursorState((value as Record<string, unknown>)[key])) return true;
  }
  return false;
}

function statefulCursorSlots(cursors: CursorsFile): Set<string> {
  const slots = new Set<string>();
  for (const [slot, value] of Object.entries(cursors)) {
    if (hasCursorState(value)) slots.add(slot);
  }
  return slots;
}

/**
 * A parser that started the round with an empty cursor slot re-read its source
 * from the beginning, so the buckets it returns are a full snapshot of the
 * collect window — not a delta on top of what the queue already holds.
 *
 * Detected from the slot the parse just filled instead of a source→slot table:
 * every parser owns its own top-level key in cursors.json, so new sources stay
 * covered without extra bookkeeping.
 */
function parsedFullRescan(before: Set<string>, after: CursorsFile): boolean {
  for (const [slot, value] of Object.entries(after)) {
    if (!before.has(slot) && hasCursorState(value)) return true;
  }
  return false;
}

async function syncSourceBuckets(
  dataDir: string,
  config: TudConfig,
  source: string,
  parseFn: (
    cursors: Awaited<ReturnType<typeof loadCursors>>,
    statsSince: string,
  ) => Promise<{
    result: {
      buckets: QueueBucket[];
      eventsParsed: number;
      filesProcessed: number;
      snapshot?: boolean;
      /** Collectors whose current buckets are fully represented by this snapshot. */
      snapshotCollectors?: string[];
      skipped?: boolean;
      error?: string;
    };
    cursors: Awaited<ReturnType<typeof loadCursors>>;
  }>,
  options?: { sharedCursors?: CursorsFile },
): Promise<SyncResult> {
  const collectSince = resolveLocalCollectSince(config);
  const shared = options?.sharedCursors;
  let cursors = shared ?? (await loadCursors(dataDir));
  const statefulBefore = statefulCursorSlots(cursors);
  const { result, cursors: nextCursors } = await parseFn(cursors, collectSince);
  cursors = nextCursors;

  if (result.skipped) {
    if (!shared) await saveCursors(dataDir, cursors);
    return {
      source,
      eventsParsed: result.eventsParsed,
      filesProcessed: result.filesProcessed,
      bucketsWritten: 0,
      writtenBuckets: [],
      skipped: true,
      error: result.error,
    };
  }

  // Full-DB snapshot parsers (and full rescans after clearing cursors) emit
  // complete bucket totals for their window, so snapshot rows replace existing
  // buckets instead of adding on top of them.
  const snapshot = Boolean(result.snapshot) || parsedFullRescan(statefulBefore, cursors);
  // Only a parser that declares its scan complete may retract keys it no longer
  // emits. A cursor clear also re-reads from the start, but logs that have
  // since disappeared must keep the history already in the queue.
  const retractMissing = Boolean(result.snapshot);
  const snapshotCollectors = new Set(
    (result.snapshotCollectors?.length
      ? result.snapshotCollectors
      : retractMissing
        ? result.buckets.map((bucket) => bucket.collector?.trim() || '')
        : []
    ).map((collector) => collector.trim()),
  );

  // No new buckets → skip queue merge/IO entirely (source fingerprint unchanged).
  // A snapshot that scanned a collector and found nothing still has to retract
  // that collector's leftover rows, otherwise a deleted source keeps counting.
  if (result.buckets.length === 0 && !(retractMissing && snapshotCollectors.size > 0)) {
    if (!shared) await saveCursors(dataDir, cursors);
    await setLastSyncAt(dataDir, config);
    return {
      source,
      eventsParsed: result.eventsParsed,
      filesProcessed: result.filesProcessed,
      bucketsWritten: 0,
      writtenBuckets: [],
      ...(result.error ? { error: result.error } : {}),
    };
  }

  // Snapshot replacement has to see every month in the collect window: a
  // conversation whose timestamp moved, or a previously inflated key the scan
  // no longer emits, can sit in a month this round's buckets do not touch.
  const touchedMonths = Array.from(
    new Set(result.buckets.map((bucket) => monthFromHourStart(bucket.hour_start))),
  );
  const existing = await loadBucketsForRange(
    dataDir,
    collectSince,
    retractMissing ? undefined : touchedMonths,
  );
  const existingMap = new Map(existing.map((r) => [bucketKey(r), r]));

  const toAppend: QueueBucket[] = [];
  const working = new Map(existingMap);
  const freshKeys = new Set<string>();
  for (const delta of result.buckets) {
    const key = bucketKey(delta);
    freshKeys.add(key);
    const prev = working.get(key);
    working.set(key, snapshot ? delta : prev ? mergeBuckets(prev, delta) : delta);
  }
  const touched = new Set(result.buckets.map((bucket) => unknownAlignGroupKey(bucket)));
  if (snapshot) {
    // A snapshot already includes the full truth for its touched groups; retract
    // any stale `unknown` row that disappeared so `alignUnknownIntoDominant`
    // does not add its old tokens on top of the replacement bucket.
    for (const [key, row] of working) {
      if (
        row.source === source &&
        row.model === UNKNOWN_MODEL &&
        !freshKeys.has(key) &&
        touched.has(unknownAlignGroupKey(row)) &&
        (row.total_tokens > 0 || row.conversation_count > 0)
      ) {
        working.set(key, {
          ...row,
          input_tokens: 0,
          output_tokens: 0,
          cached_input_tokens: 0,
          cache_creation_input_tokens: 0,
          reasoning_output_tokens: 0,
          total_tokens: 0,
          conversation_count: 0,
          ...(row.reported_cost_usd != null ? { reported_cost_usd: 0 } : {}),
        });
      }
    }
  }
  const everyCodeUnknownGroups = new Set<string>();
  if (source === 'codex') {
    for (const row of working.values()) {
      if (
        row.source === 'every-code' &&
        row.model === UNKNOWN_MODEL &&
        (row.total_tokens > 0 || row.conversation_count > 0)
      ) {
        everyCodeUnknownGroups.add(unknownAlignGroupKey(row));
      }
    }
  }
  const candidates = Array.from(working.values()).filter((row) => {
    if (row.source === source && touched.has(unknownAlignGroupKey(row))) return true;
    return source === 'codex' && everyCodeUnknownGroups.has(unknownAlignGroupKey(row));
  });
  const aligned = alignUnknownIntoDominant(candidates, {
    retractUnknown: true,
    contextBuckets: Array.from(working.values()),
  });
  for (const bucket of aligned) {
    const key = bucketKey(bucket);
    const prev = existingMap.get(key);
    if (!prev || bucketChanged(prev, bucket)) {
      toAppend.push(bucket);
      existingMap.set(key, bucket);
    }
  }

  // A snapshot is the full truth for the collectors it rescanned. Keys those
  // collectors no longer emit (moved timestamps, deleted sessions, leftover
  // inflation under an old model name) must stop counting. Collectors that
  // were not rescanned — Trae skipping an unchanged DB — stay untouched.
  if (retractMissing && snapshotCollectors.size > 0) {
    for (const row of existing) {
      if (row.source !== source) continue;
      const collector = row.collector?.trim() || '';
      if (!snapshotCollectors.has(collector)) continue;
      const key = bucketKey(row);
      if (freshKeys.has(key)) continue;
      const zeroed: QueueBucket = {
        ...row,
        input_tokens: 0,
        output_tokens: 0,
        cached_input_tokens: 0,
        cache_creation_input_tokens: 0,
        reasoning_output_tokens: 0,
        total_tokens: 0,
        conversation_count: 0,
        ...(row.reported_cost_usd != null ? { reported_cost_usd: 0 } : {}),
      };
      const prev = existingMap.get(key);
      if (!prev || bucketChanged(prev, zeroed)) {
        toAppend.push(zeroed);
        existingMap.set(key, zeroed);
      }
    }
  }

  if (toAppend.length > 0) {
    await appendBuckets(dataDir, toAppend);
    // Buckets are on disk now; persist dedup/offset state immediately even in
    // shared-cursors mode so a crash cannot double-count the appended rows.
    await saveCursors(dataDir, cursors);
  } else if (!shared) {
    await saveCursors(dataDir, cursors);
  }
  await setLastSyncAt(dataDir, config);

  return {
    source,
    eventsParsed: result.eventsParsed,
    filesProcessed: result.filesProcessed,
    bucketsWritten: toAppend.length,
    writtenBuckets: toAppend,
    ...(result.error ? { error: result.error } : {}),
  };
}

export async function syncClaude(
  dataDir: string,
  config: TudConfig,
  opts?: SyncSourceOptions,
): Promise<SyncResult> {
  return syncSourceBuckets(dataDir, config, 'claude', parseClaudeIncremental, {
    sharedCursors: opts?.sharedCursors,
  });
}

function codexLedgerRowsNeedZstMigration(
  rows: readonly QueueBucket[],
  collectSince: string,
): boolean {
  const sinceMs = new Date(collectSince).getTime();
  return rows.some(
    (row) =>
      row.source === 'codex' &&
      row.collector === CODEX_LEDGER_COLLECTOR &&
      row.total_tokens > 0 &&
      new Date(row.hour_start).getTime() >= sinceMs,
  );
}

function isCodexManagedBucket(row: QueueBucket): boolean {
  return (
    row.source === 'codex' &&
    (!row.collector || row.collector === CODEX_LEDGER_COLLECTOR)
  );
}

/**
 * Sync Codex sessions (`.jsonl` and `.jsonl.zst`) plus `state_*.sqlite` ledger.
 *
 * One-shot self-healing migration (`zstRollouts`): older versions ignored
 * `.jsonl.zst` rollouts, causing `codex-ledger` to record uncached lifetime
 * totals for them. When `.jsonl.zst` files and `codex-ledger` rows are both
 * present on an unmigrated cursor, rescan cleanly and retract stale buckets.
 */
export async function syncCodex(
  dataDir: string,
  config: TudConfig,
  opts?: SyncSourceOptions,
): Promise<SyncResult> {
  const collectSince = resolveLocalCollectSince(config);
  const shared = opts?.sharedCursors;
  let cursors = shared ?? (await loadCursors(dataDir));
  const statefulBefore = statefulCursorSlots(cursors);

  let zstMigration = false;
  let migrationExisting: QueueBucket[] | null = null;
  let cursorMarkerJustSet = false;

  const needsZstMigrationCheck =
    cursors.codex?.zstRollouts !== true ||
    (cursors.codex?.ledgerTotals != null &&
      cursors.codex?.ledgerDbTokens == null);

  if (needsZstMigrationCheck) {
    const hasZst = (await listCodexRolloutFiles()).some(isCodexZstFile);
    if (hasZst) {
      const recent = await loadRecentBuckets(dataDir, collectSince);
      if (codexLedgerRowsNeedZstMigration(recent, collectSince)) {
        zstMigration = true;
        migrationExisting = recent;
        delete cursors.codex;
      }
    }
  }

  const { result, cursors: nextCursors } = await parseCodexIncremental(
    cursors,
    collectSince,
  );
  cursors = nextCursors;

  if (
    cursors.codex &&
    ((cursors.codex.zstRollouts !== true &&
      (zstMigration || hasCursorState(cursors.codex))) ||
      (needsZstMigrationCheck && cursors.codex.ledgerDbTokens != null))
  ) {
    cursors.codex.zstRollouts = true;
    cursorMarkerJustSet = true;
  }

  if (!zstMigration && result.buckets.length === 0) {
    if (!shared || cursorMarkerJustSet) await saveCursors(dataDir, cursors);
    await setLastSyncAt(dataDir, config);
    return {
      source: 'codex',
      eventsParsed: result.eventsParsed,
      filesProcessed: result.filesProcessed,
      bucketsWritten: 0,
      writtenBuckets: [],
    };
  }

  const existing =
    zstMigration && migrationExisting
      ? migrationExisting
      : await loadBucketsForRange(
          dataDir,
          collectSince,
          Array.from(
            new Set(
              result.buckets.map((bucket) =>
                monthFromHourStart(bucket.hour_start),
              ),
            ),
          ),
        );
  const existingMap = new Map(existing.map((r) => [bucketKey(r), r]));

  const snapshot = zstMigration || parsedFullRescan(statefulBefore, cursors);

  const toAppend: QueueBucket[] = [];
  const working = new Map(existingMap);
  const freshKeys = new Set<string>();
  for (const delta of result.buckets) {
    const key = bucketKey(delta);
    freshKeys.add(key);
    const prev = working.get(key);
    working.set(
      key,
      snapshot ? delta : prev ? mergeBuckets(prev, delta) : delta,
    );
  }

  // Retract stale pre-migration `codex` / `codex-ledger` buckets before unknown
  // alignment so retired ledger rows cannot influence dominant-model context.
  const retractedRows: QueueBucket[] = [];
  if (zstMigration) {
    for (const row of existing) {
      if (!isCodexManagedBucket(row)) continue;
      const key = bucketKey(row);
      if (freshKeys.has(key)) continue;
      const { local_metrics: _removed, ...rest } = row;
      const zeroed: QueueBucket = {
        ...rest,
        input_tokens: 0,
        output_tokens: 0,
        cached_input_tokens: 0,
        cache_creation_input_tokens: 0,
        reasoning_output_tokens: 0,
        total_tokens: 0,
        conversation_count: 0,
      };
      working.set(key, zeroed);
      retractedRows.push(zeroed);
    }
  }

  const touched = new Set(
    result.buckets.map((bucket) => unknownAlignGroupKey(bucket)),
  );
  const everyCodeUnknownGroups = new Set<string>();
  for (const row of working.values()) {
    if (
      row.source === 'every-code' &&
      row.model === UNKNOWN_MODEL &&
      (row.total_tokens > 0 || row.conversation_count > 0)
    ) {
      everyCodeUnknownGroups.add(unknownAlignGroupKey(row));
    }
  }
  const candidates = Array.from(working.values()).filter((row) => {
    if (row.source === 'codex' && touched.has(unknownAlignGroupKey(row))) {
      return true;
    }
    return everyCodeUnknownGroups.has(unknownAlignGroupKey(row));
  });
  const aligned = alignUnknownIntoDominant(candidates, {
    retractUnknown: true,
    contextBuckets: Array.from(working.values()),
  });
  for (const bucket of aligned) {
    const key = bucketKey(bucket);
    const prev = existingMap.get(key);
    if (!prev || bucketChanged(prev, bucket)) {
      toAppend.push(bucket);
      existingMap.set(key, bucket);
    }
  }
  for (const zeroed of retractedRows) {
    const key = bucketKey(zeroed);
    const prev = existingMap.get(key);
    if (!prev || bucketChanged(prev, zeroed)) {
      toAppend.push(zeroed);
      existingMap.set(key, zeroed);
    }
  }

  if (toAppend.length > 0) {
    await appendBuckets(dataDir, toAppend);
    await saveCursors(dataDir, cursors);
  } else if (!shared || cursorMarkerJustSet) {
    await saveCursors(dataDir, cursors);
  }
  await setLastSyncAt(dataDir, config);

  return {
    source: 'codex',
    eventsParsed: result.eventsParsed,
    filesProcessed: result.filesProcessed,
    bucketsWritten: toAppend.length,
    writtenBuckets: toAppend,
  };
}

export async function syncQoder(dataDir: string, config: TudConfig, opts?: SyncSourceOptions): Promise<SyncResult> {
  return syncSourceBuckets(dataDir, config, 'qoder', parseQoderIncremental, { sharedCursors: opts?.sharedCursors });
}

export async function syncTrae(dataDir: string, config: TudConfig, opts?: SyncSourceOptions): Promise<SyncResult> {
  const cursors = opts?.sharedCursors ?? await loadCursors(dataDir);
  const collectSince = resolveLocalCollectSince(config);
  const minInterval = opts?.cursorMinFetchIntervalMs ? TRAE_API_MIN_FETCH_INTERVAL_MS : 0;
  const remote = await syncTraeApi(dataDir, collectSince, minInterval);
  const remoteCn = await syncTraeCnApi(dataDir, collectSince, minInterval);
  let traeCnIssue: ParseTraeResult['traeCnIssue'];
  const local = await syncSourceBuckets(
    dataDir, config, 'trae',
    async (cursors, statsSince) => {
      const parsed = await parseTraeIncremental(cursors, statsSince, {
        dataDir,
        skipGlobal: remote.ownsGlobal,
        skipMainland: remoteCn.ownsMainland,
      });
      traeCnIssue = parsed.result.traeCnIssue;
      return parsed;
    },
    { sharedCursors: cursors },
  );
  await saveCursors(dataDir, cursors);
  const remotes = [remote.result, remoteCn.result];
  return {
    source: 'trae',
    eventsParsed: local.eventsParsed + remotes.reduce((sum, item) => sum + item.eventsParsed, 0),
    filesProcessed: local.filesProcessed + remotes.reduce((sum, item) => sum + item.filesProcessed, 0),
    bucketsWritten: local.bucketsWritten + remotes.reduce((sum, item) => sum + item.bucketsWritten, 0),
    writtenBuckets: [...local.writtenBuckets, ...remotes.flatMap((item) => item.writtenBuckets)],
    ...(traeCnIssue ? { traeCnIssue } : {}),
    ...(local.error || remotes.some((item) => item.error)
      ? { error: [local.error, ...remotes.map((item) => item.error)].filter(Boolean).join('; ') }
      : {}),
  };
}

export async function syncGemini(dataDir: string, config: TudConfig, opts?: SyncSourceOptions): Promise<SyncResult> {
  return syncSourceBuckets(dataDir, config, 'gemini', parseGeminiIncremental, { sharedCursors: opts?.sharedCursors });
}

export async function syncDeveco(dataDir: string, config: TudConfig, opts?: SyncSourceOptions): Promise<SyncResult> {
  return syncSourceBuckets(dataDir, config, 'deveco', parseDevecoIncremental, { sharedCursors: opts?.sharedCursors });
}

export async function syncOpencode(dataDir: string, config: TudConfig, opts?: SyncSourceOptions): Promise<SyncResult> {
  return syncSourceBuckets(dataDir, config, 'opencode', parseOpencodeIncremental, { sharedCursors: opts?.sharedCursors });
}

export async function syncCodeartsAgent(dataDir: string, config: TudConfig, opts?: SyncSourceOptions): Promise<SyncResult> {
  return syncSourceBuckets(dataDir, config, 'codearts-agent', parseCodeartsAgentIncremental, { sharedCursors: opts?.sharedCursors });
}

export async function syncCindy(dataDir: string, config: TudConfig, opts?: SyncSourceOptions): Promise<SyncResult> {
  return syncSourceBuckets(dataDir, config, 'cindy', parseCindyIncremental, { sharedCursors: opts?.sharedCursors });
}

export async function syncDevin(dataDir: string, config: TudConfig, opts?: SyncSourceOptions): Promise<SyncResult> {
  return syncSourceBuckets(dataDir, config, 'devin', parseDevinIncremental, { sharedCursors: opts?.sharedCursors });
}

const CAPY_SYNC_MIN_INTERVAL_MS = 5 * 60_000;

function replaceSourceSnapshot(
  existing: QueueBucket[],
  fresh: QueueBucket[],
  source: string,
  since: string,
): QueueBucket[] {
  const replacement = new Map(fresh.map((row) => [bucketKey(row), row]));
  const changed: QueueBucket[] = [];
  for (const previous of existing) {
    if (previous.source !== source || previous.hour_start < since) continue;
    const next = replacement.get(bucketKey(previous)) ?? {
      ...previous,
      input_tokens: 0,
      output_tokens: 0,
      cached_input_tokens: 0,
      cache_creation_input_tokens: 0,
      reasoning_output_tokens: 0,
      total_tokens: 0,
      conversation_count: 0,
      ...(previous.reported_cost_usd != null ? { reported_cost_usd: 0 } : {}),
    };
    replacement.delete(bucketKey(previous));
    if (bucketChanged(previous, next)) changed.push(next);
  }
  return [...changed, ...replacement.values()];
}

export async function syncCapy(dataDir: string, config: TudConfig, _opts?: SyncSourceOptions): Promise<SyncResult> {
  const apiKey = capyApiKey();
  if (!apiKey) {
    return {
      source: 'capy',
      eventsParsed: 0,
      filesProcessed: 0,
      bucketsWritten: 0,
      writtenBuckets: [],
      skipped: true,
      error: 'CAPY_API_KEY 未配置',
    };
  }
  const collectSince = resolveLocalCollectSince(config);
  const statePath = join(dataDir, 'capy-usage-state.json');
  let previous: { lastFetchAt?: number; since?: string } | undefined;
  try {
    previous = JSON.parse(await readFile(statePath, 'utf8')) as { lastFetchAt?: number; since?: string };
  } catch {
    // first sync
  }
  if (
    !process.env.CAPY_SYNC_FORCE &&
    previous?.since === collectSince &&
    typeof previous.lastFetchAt === 'number' &&
    Date.now() - previous.lastFetchAt < CAPY_SYNC_MIN_INTERVAL_MS
  ) {
    return {
      source: 'capy',
      eventsParsed: 0,
      filesProcessed: 0,
      bucketsWritten: 0,
      writtenBuckets: [],
      skipped: true,
    };
  }
  try {
    const { buckets: fresh, itemsParsed } = await fetchCapyUsageBuckets({
      apiKey,
      sinceIso: collectSince,
    });
    const existing = await loadBucketsForRange(dataDir, collectSince);
    const changes = replaceSourceSnapshot(existing, fresh, 'capy', collectSince);
    if (changes.length > 0) await appendBuckets(dataDir, changes);
    await mkdir(dataDir, { recursive: true });
    const temporary = `${statePath}.${process.pid}.tmp`;
    await writeFile(temporary, JSON.stringify({ lastFetchAt: Date.now(), since: collectSince }), { mode: 0o600 });
    await rename(temporary, statePath);
    await setLastSyncAt(dataDir, config);
    return {
      source: 'capy',
      eventsParsed: itemsParsed,
      filesProcessed: 1,
      bucketsWritten: changes.length,
      writtenBuckets: changes,
    };
  } catch (err) {
    return {
      source: 'capy',
      eventsParsed: 0,
      filesProcessed: 0,
      bucketsWritten: 0,
      writtenBuckets: [],
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function syncAtomcode(dataDir: string, config: TudConfig, opts?: SyncSourceOptions): Promise<SyncResult> {
  return syncSourceBuckets(dataDir, config, 'atomcode', parseAtomCodeIncremental, { sharedCursors: opts?.sharedCursors });
}

export async function syncCopilot(dataDir: string, config: TudConfig, opts?: SyncSourceOptions): Promise<SyncResult> {
  const shared = opts?.sharedCursors;
  if (await hasCopilotAccountingVersion(dataDir)) {
    return syncSourceBuckets(dataDir, config, 'copilot', parseCopilotIncremental, { sharedCursors: shared });
  }
  const cursors = shared ?? (await loadCursors(dataDir));

  const availableFiles = findCopilotEventFiles();
  const availablePaths = new Set(availableFiles.map(({ filePath }) => filePath));
  const previousPaths = Object.keys(cursors.copilot?.files ?? {});
  if (previousPaths.some((filePath) => !availablePaths.has(filePath))) {
    await saveCopilotAccountingVersion(dataDir, 'skipped');
    return syncSourceBuckets(dataDir, config, 'copilot', parseCopilotIncremental, { sharedCursors: shared });
  }
  if (previousPaths.length === 0 && availableFiles.length === 0) {
    return syncSourceBuckets(dataDir, config, 'copilot', parseCopilotIncremental, { sharedCursors: shared });
  }

  const existing = await loadRecentBuckets(dataDir, COPILOT_HISTORY_REBUILD_FLOOR);
  const existingCopilot = existing.filter(
    (row) => row.source === 'copilot' && (!row.collector || row.collector === COPILOT_COLLECTOR),
  );
  if (previousPaths.length === 0) {
    if (existingCopilot.length > 0) {
      await saveCopilotAccountingVersion(dataDir, 'skipped');
      return syncSourceBuckets(dataDir, config, 'copilot', parseCopilotIncremental, { sharedCursors: shared });
    }
    const freshResult = await syncSourceBuckets(dataDir, config, 'copilot', parseCopilotIncremental, {
      sharedCursors: shared,
    });
    if (!freshResult.skipped) {
      await saveCopilotAccountingVersion(dataDir, 'rebuilt');
    }
    return freshResult;
  }

  const collectSince = resolveLocalCollectSince(config);
  const rebuildSince = existingCopilot.reduce(
    (since, row) => row.hour_start < since ? row.hour_start : since,
    collectSince,
  );
  const scanCursors: CursorsFile = {
    ...cursors,
    copilot: { files: {} },
  };
  const { result, cursors: rebuiltCursors } = await parseCopilotIncremental(scanCursors, rebuildSince);
  if (
    result.skipped ||
    !result.rebuildComplete ||
    result.filesProcessed !== availableFiles.length
  ) {
    return syncSourceBuckets(dataDir, config, 'copilot', parseCopilotIncremental, { sharedCursors: shared });
  }

  const previousByKey = new Map(existing.map((row) => [bucketKey(row), row]));
  const replacementByKey = new Map(result.buckets.map((row) => [bucketKey(row), row]));
  for (const row of existingCopilot) {
    const key = bucketKey(row);
    if (replacementByKey.has(key)) continue;
    replacementByKey.set(key, {
      ...row,
      input_tokens: 0,
      output_tokens: 0,
      cached_input_tokens: 0,
      cache_creation_input_tokens: 0,
      reasoning_output_tokens: 0,
      total_tokens: 0,
      conversation_count: 0,
      ...(row.local_metrics ? { local_metrics: localEvidence(0) } : {}),
      ...(row.reported_cost_usd != null ? { reported_cost_usd: 0 } : {}),
    });
  }

  const toAppend: QueueBucket[] = [];
  for (const [key, row] of replacementByKey) {
    const previous = previousByKey.get(key);
    if (!previous || bucketChanged(previous, row)) toAppend.push(row);
  }
  if (toAppend.length > 0) await appendBuckets(dataDir, toAppend);

  if (!rebuiltCursors.copilot) rebuiltCursors.copilot = { files: {} };
  if (shared) {
    shared.copilot = rebuiltCursors.copilot;
    await saveCursors(dataDir, shared);
  } else {
    await saveCursors(dataDir, rebuiltCursors);
  }
  await saveCopilotAccountingVersion(dataDir, 'rebuilt');
  await setLastSyncAt(dataDir, config);

  return {
    source: 'copilot',
    eventsParsed: result.eventsParsed,
    filesProcessed: result.filesProcessed,
    bucketsWritten: toAppend.length,
    writtenBuckets: toAppend,
  };
}

export async function syncAntigravity(dataDir: string, config: TudConfig, opts?: SyncSourceOptions): Promise<SyncResult> {
  const collectSince = resolveLocalCollectSince(config);
  const cursors = opts?.sharedCursors ?? await loadCursors(dataDir);
  const { result } = await parseAntigravityIncremental(cursors, collectSince);
  const toAppend: QueueBucket[] = [];
  if (result.replacedSessions.length) {
    // Rewritten exports and newly available native counters replace the same
    // session's estimates. Preserve history for sessions no longer on disk.
    // Orca moves a resumed CLI conversation into its own slot, so replacement
    // follows the conversation id rather than the previous collector.
    const sessionKey = (row: { project: string }) => row.project;
    const sessions = new Set(result.replacedSessions.map(sessionKey));
    // Only the first migration lacks old month ownership. Steady-state updates
    // read the union of old/new months, including retractions after a date edit.
    const months = result.replacedSessions.some((session) => !session.months) ? undefined
      : [...new Set(result.replacedSessions.flatMap((session) => session.months!))];
    const existing = await loadBucketsForRange(dataDir, collectSince, months);
    const previous = new Map(existing.map((row) => [bucketKey(row), row]));
    const snapshots = new Map(result.buckets.map((row) => [bucketKey(row), row]));
    for (const row of existing) {
      if (row.source !== 'antigravity' || !sessions.has(sessionKey(row)) || snapshots.has(bucketKey(row))) continue;
      snapshots.set(bucketKey(row), {
        ...row, input_tokens: 0, output_tokens: 0, cached_input_tokens: 0,
        cache_creation_input_tokens: 0, reasoning_output_tokens: 0,
        total_tokens: 0, conversation_count: 0,
      });
    }
    for (const [key, row] of snapshots) {
      const prev = previous.get(key);
      if (!prev || bucketChanged(prev, row)) toAppend.push(row);
    }
  }
  if (toAppend.length) await appendBuckets(dataDir, toAppend);
  if (toAppend.length || !opts?.sharedCursors) await saveCursors(dataDir, cursors);
  await setLastSyncAt(dataDir, config);
  return {
    source: 'antigravity', eventsParsed: result.eventsParsed, filesProcessed: result.filesProcessed,
    bucketsWritten: toAppend.length, writtenBuckets: toAppend,
  };
}

export async function syncOpenclaw(dataDir: string, config: TudConfig, opts?: SyncSourceOptions): Promise<SyncResult> {
  return syncSourceBuckets(dataDir, config, 'openclaw', parseOpenclawIncremental, { sharedCursors: opts?.sharedCursors });
}

/**
 * AutoClaw sync carries a one-shot migration: legacy cursor state attributed
 * events to the agent id, current state derives projects from tool-call paths
 * (agent display name as fallback). When the parser re-reads its sources for
 * that migration (`fullRescan`), its buckets are a full snapshot of the
 * collect window, so rows replace instead of merge and stale keys of any
 * legacy project value are zeroed.
 */
export async function syncAutoclaw(dataDir: string, config: TudConfig, opts?: SyncSourceOptions): Promise<SyncResult> {
  const collectSince = resolveLocalCollectSince(config);
  const shared = opts?.sharedCursors;
  let cursors = shared ?? (await loadCursors(dataDir));
  const statefulBefore = statefulCursorSlots(cursors);
  const { result, cursors: nextCursors } = await parseAutoclawIncremental(cursors, collectSince);
  cursors = nextCursors;

  if (result.skipped) {
    if (!shared) await saveCursors(dataDir, cursors);
    return {
      source: 'autoclaw',
      eventsParsed: result.eventsParsed,
      filesProcessed: result.filesProcessed,
      bucketsWritten: 0,
      writtenBuckets: [],
      skipped: true,
      error: result.error,
    };
  }

  if (result.buckets.length === 0) {
    if (!shared) await saveCursors(dataDir, cursors);
    await setLastSyncAt(dataDir, config);
    return {
      source: 'autoclaw',
      eventsParsed: result.eventsParsed,
      filesProcessed: result.filesProcessed,
      bucketsWritten: 0,
      writtenBuckets: [],
    };
  }

  const touchedMonths = Array.from(
    new Set(result.buckets.map((bucket) => monthFromHourStart(bucket.hour_start))),
  );
  const existing = await loadBucketsForRange(dataDir, collectSince, touchedMonths);
  const existingMap = new Map(existing.map((r) => [bucketKey(r), r]));

  const snapshot = result.fullRescan === true || parsedFullRescan(statefulBefore, cursors);

  const toAppend: QueueBucket[] = [];
  const working = new Map(existingMap);
  for (const delta of result.buckets) {
    const key = bucketKey(delta);
    const prev = working.get(key);
    working.set(key, snapshot ? delta : prev ? mergeBuckets(prev, delta) : delta);
  }
  const touched = new Set(result.buckets.map((bucket) => unknownAlignGroupKey(bucket)));
  const candidates = Array.from(working.values()).filter(
    (row) => row.source === 'autoclaw' && touched.has(unknownAlignGroupKey(row)),
  );
  const aligned = alignUnknownIntoDominant(candidates, {
    retractUnknown: true,
    contextBuckets: Array.from(working.values()),
  });
  for (const bucket of aligned) {
    const key = bucketKey(bucket);
    const prev = existingMap.get(key);
    if (!prev || bucketChanged(prev, bucket)) {
      toAppend.push(bucket);
      existingMap.set(key, bucket);
    }
  }

  // Retract pre-migration rows: the full rescan re-derives those events with
  // tool-path projects, so any old key (agent ids, earlier fallbacks) that the
  // fresh snapshot does not emit must not keep counting.
  if (result.fullRescan === true) {
    const freshKeys = new Set(result.buckets.map((bucket) => bucketKey(bucket)));
    for (const row of existing) {
      if (row.source !== 'autoclaw') continue;
      const key = bucketKey(row);
      if (freshKeys.has(key)) continue;
      const zeroed: QueueBucket = {
        ...row,
        input_tokens: 0,
        output_tokens: 0,
        cached_input_tokens: 0,
        cache_creation_input_tokens: 0,
        reasoning_output_tokens: 0,
        total_tokens: 0,
        conversation_count: 0,
      };
      const prev = existingMap.get(key);
      if (!prev || bucketChanged(prev, zeroed)) {
        toAppend.push(zeroed);
        existingMap.set(key, zeroed);
      }
    }
  }

  if (toAppend.length > 0) {
    await appendBuckets(dataDir, toAppend);
    await saveCursors(dataDir, cursors);
  } else if (!shared) {
    await saveCursors(dataDir, cursors);
  }
  await setLastSyncAt(dataDir, config);

  return {
    source: 'autoclaw',
    eventsParsed: result.eventsParsed,
    filesProcessed: result.filesProcessed,
    bucketsWritten: toAppend.length,
    writtenBuckets: toAppend,
  };
}

export async function syncHermes(dataDir: string, config: TudConfig, opts?: SyncSourceOptions): Promise<SyncResult> {
  return syncSourceBuckets(dataDir, config, 'hermes', parseHermesIncremental, { sharedCursors: opts?.sharedCursors });
}

export async function syncZcode(dataDir: string, config: TudConfig, opts?: SyncSourceOptions): Promise<SyncResult> {
  return syncSourceBuckets(dataDir, config, 'zcode', parseZcodeIncremental, { sharedCursors: opts?.sharedCursors });
}

export async function syncDsh(dataDir: string, config: TudConfig, opts?: SyncSourceOptions): Promise<SyncResult> {
  return syncSourceBuckets(dataDir, config, 'dsh', parseDshIncremental, { sharedCursors: opts?.sharedCursors });
}

export async function syncKinetaios(dataDir: string, config: TudConfig, opts?: SyncSourceOptions): Promise<SyncResult> {
  return syncSourceBuckets(dataDir, config, 'kinetaios', parseKinetaiosIncremental, { sharedCursors: opts?.sharedCursors });
}

export async function syncPi(dataDir: string, config: TudConfig, opts?: SyncSourceOptions): Promise<SyncResult> {
  return syncSourceBuckets(dataDir, config, 'pi', parsePiIncremental, { sharedCursors: opts?.sharedCursors });
}

export async function syncPiDesktop(dataDir: string, config: TudConfig, opts?: SyncSourceOptions): Promise<SyncResult> {
  return syncSourceBuckets(dataDir, config, 'pi-desktop', parsePiDesktopIncremental, { sharedCursors: opts?.sharedCursors });
}

export async function syncKimi(dataDir: string, config: TudConfig, opts?: SyncSourceOptions): Promise<SyncResult> {
  return syncSourceBuckets(dataDir, config, 'kimi', parseKimiIncremental, { sharedCursors: opts?.sharedCursors });
}

export async function syncRoocode(dataDir: string, config: TudConfig, opts?: SyncSourceOptions): Promise<SyncResult> {
  return syncSourceBuckets(dataDir, config, 'roocode', parseRoocodeIncremental, { sharedCursors: opts?.sharedCursors });
}

export async function syncDroid(dataDir: string, config: TudConfig, opts?: SyncSourceOptions): Promise<SyncResult> {
  return syncSourceBuckets(dataDir, config, 'droid', parseDroidIncremental, { sharedCursors: opts?.sharedCursors });
}

export async function syncKiro(dataDir: string, config: TudConfig, opts?: SyncSourceOptions): Promise<SyncResult> {
  return syncSourceBuckets(dataDir, config, 'kiro', parseKiroIncremental, { sharedCursors: opts?.sharedCursors });
}

export async function syncCline(dataDir: string, config: TudConfig, opts?: SyncSourceOptions): Promise<SyncResult> {
  return syncSourceBuckets(dataDir, config, 'cline', parseClineIncremental, { sharedCursors: opts?.sharedCursors });
}

export async function syncAmp(dataDir: string, config: TudConfig, opts?: SyncSourceOptions): Promise<SyncResult> {
  return syncSourceBuckets(dataDir, config, 'amp', parseAmpIncremental, { sharedCursors: opts?.sharedCursors });
}

export async function syncQwen(dataDir: string, config: TudConfig, opts?: SyncSourceOptions): Promise<SyncResult> {
  return syncSourceBuckets(dataDir, config, 'qwen', parseQwenIncremental, { sharedCursors: opts?.sharedCursors });
}

function subtractCodebuddyCoverage(
  row: QueueBucket,
  covered: TokenTotals,
): QueueBucket {
  if (covered.total_tokens >= row.total_tokens) return zeroBucket(row);
  const body = {
    input_tokens: Math.max(0, row.input_tokens - covered.input_tokens),
    output_tokens: Math.max(0, row.output_tokens - covered.output_tokens),
    cached_input_tokens: Math.max(
      0,
      row.cached_input_tokens - covered.cached_input_tokens,
    ),
    cache_creation_input_tokens: Math.max(
      0,
      row.cache_creation_input_tokens - covered.cache_creation_input_tokens,
    ),
    reasoning_output_tokens: Math.max(
      0,
      row.reasoning_output_tokens - covered.reasoning_output_tokens,
    ),
  };
  const total_tokens = computeTotalTokens(body);
  if (total_tokens === 0) return zeroBucket(row);
  return {
    ...row,
    ...body,
    total_tokens,
    conversation_count: Math.max(
      0,
      row.conversation_count - covered.conversation_count,
    ),
  };
}

function codebuddyRowsNeedStepMigration(rows: QueueBucket[], collectSince: string): boolean {
  const sinceMs = new Date(collectSince).getTime();
  return rows.some(
    (row) =>
      row.source === 'codebuddy' &&
      // The pre-fix CLI channel hardcoded `unknown`; extension-channel rows
      // already had real project names and do not need a replay.
      row.project === 'unknown' &&
      (row.total_tokens > 0 || row.conversation_count > 0) &&
      new Date(row.hour_start).getTime() >= sinceMs,
  );
}

/**
 * CodeBuddy sync carries a one-shot migration for the per-step usage format.
 *
 * Before the fix the CLI channel only read the final assistant `message`, so
 * every turn recorded a fraction of its steps and already-advanced file
 * offsets would keep the history under-counted forever. On the first round
 * after upgrading, legacy CLI rows (`unknown` project) in the collect window
 * trigger a full rescan: both channels replay from byte 0, the queue is
 * updated for replayed keys, and only covered legacy rows are retracted.
 */
export async function syncCodebuddy(dataDir: string, config: TudConfig, opts?: SyncSourceOptions): Promise<SyncResult> {
  const collectSince = resolveLocalCollectSince(config);
  const shared = opts?.sharedCursors;
  let cursors = shared ?? (await loadCursors(dataDir));
  const statefulBefore = statefulCursorSlots(cursors);
  const cbExt = cursors as CursorsFile & {
    codebuddy?: { stepUsage?: boolean };
  };
  let cursorMarkerJustSet = false;
  let cliStepMigration = false;
  // Caps used to drop CLI ids and extension mtimes/ids. The first sync after
  // upgrade replays both channels and replaces the queue, so a dropped id
  // cannot be counted a second time.
  const needCapHeal = cbExt.codebuddy?.cursorCapHealed !== true;
  if (!needCapHeal && cbExt.codebuddy?.stepUsage !== true) {
    const existingRows = await loadRecentBuckets(dataDir, collectSince);
    cliStepMigration = codebuddyRowsNeedStepMigration(existingRows, collectSince);
    if (!cliStepMigration) {
      if (!cbExt.codebuddy) cbExt.codebuddy = { seenIds: [], fileOffsets: {} };
      cbExt.codebuddy.stepUsage = true;
      cursorMarkerJustSet = true;
    }
  }

  const { result, cursors: nextCursors } = await parseCodebuddyIncremental(cursors, collectSince, {
    fullRescan: needCapHeal,
    cliStepMigration,
  });
  cursors = nextCursors;

  if (result.skipped) {
    if (!shared) await saveCursors(dataDir, cursors);
    return {
      source: 'codebuddy',
      eventsParsed: result.eventsParsed,
      filesProcessed: result.filesProcessed,
      bucketsWritten: 0,
      writtenBuckets: [],
      skipped: true,
      error: result.error,
    };
  }

  const hasLegacyDeductions = Boolean(
    !needCapHeal && result.replayedCliTotals && result.replayedCliTotals.size > 0,
  );
  const stepMigrationSawCli = !cliStepMigration || (result.cliFilesProcessed ?? 0) > 0;

  if (result.buckets.length === 0 && !hasLegacyDeductions) {
    // A cap heal or CLI step migration that saw no source files must stay
    // unmarked and keep its dedup cursors intact; marking it done would
    // double-count when the files reappear.
    const healSawSource = !needCapHeal || result.filesProcessed > 0;
    const markStepDone = (!needCapHeal || healSawSource) && stepMigrationSawCli;
    const toAppend: QueueBucket[] = [];
    if (needCapHeal && healSawSource) {
      const existing = await loadBucketsForRange(
        dataDir,
        collectSince,
        undefined,
        { includePartialCodebuddy: true },
      );
      for (const row of existing) {
        if (row.source !== 'codebuddy') continue;
        const zeroed = zeroBucket(row);
        if (bucketChanged(row, zeroed)) toAppend.push(zeroed);
      }
      if (toAppend.length > 0) await appendBuckets(dataDir, toAppend);
    }
    if (cbExt.codebuddy) {
      if (markStepDone) cbExt.codebuddy.stepUsage = true;
      if (needCapHeal && healSawSource) cbExt.codebuddy.cursorCapHealed = true;
    }
    if (
      toAppend.length > 0 ||
      cursorMarkerJustSet ||
      (needCapHeal && healSawSource) ||
      (cliStepMigration && stepMigrationSawCli) ||
      !shared
    ) {
      await saveCursors(dataDir, cursors);
    }
    await setLastSyncAt(dataDir, config);
    return {
      source: 'codebuddy',
      eventsParsed: result.eventsParsed,
      filesProcessed: result.filesProcessed,
      bucketsWritten: toAppend.length,
      writtenBuckets: toAppend,
    };
  }

  const touchedMonths = Array.from(
    new Set([
      ...result.buckets.map((bucket) => monthFromHourStart(bucket.hour_start)),
      ...(hasLegacyDeductions
        ? Array.from(result.replayedCliTotals!.keys()).map((key) =>
            monthFromHourStart(key.slice(key.lastIndexOf('|') + 1)),
          )
        : []),
    ]),
  );
  // A full rescan is the whole collect window, not only the months this round
  // emitted. A leftover row in another month would otherwise keep counting.
  const existing = await loadBucketsForRange(
    dataDir,
    collectSince,
    result.fullRescan === true ? undefined : touchedMonths,
    { includePartialCodebuddy: true },
  );
  const existingMap = new Map(existing.map((r) => [bucketKey(r), r]));

  const snapshot = result.fullRescan === true || parsedFullRescan(statefulBefore, cursors);

  const toAppend: QueueBucket[] = [];
  const working = new Map(existingMap);
  const deductedKeys = new Set<string>();
  if (hasLegacyDeductions && result.replayedCliTotals) {
    for (const [key, covered] of result.replayedCliTotals) {
      const row = working.get(key);
      if (!row || row.source !== 'codebuddy' || row.project !== 'unknown') continue;
      const next = subtractCodebuddyCoverage(row, covered);
      if (bucketChanged(row, next)) {
        working.set(key, next);
        deductedKeys.add(key);
      }
    }
  }

  const freshKeys = new Set<string>();
  for (const delta of result.buckets) {
    const key = bucketKey(delta);
    freshKeys.add(key);
    const prev = working.get(key);
    working.set(key, snapshot ? delta : prev ? mergeBuckets(prev, delta) : delta);
  }
  const touched = new Set(result.buckets.map((bucket) => unknownAlignGroupKey(bucket)));
  if (snapshot) {
    // A snapshot already includes the full truth for its touched groups; retract
    // any stale `unknown` model row that disappeared so `alignUnknownIntoDominant`
    // does not add its old tokens on top of the replacement bucket.
    for (const [key, row] of working) {
      if (
        row.source === 'codebuddy' &&
        row.model === UNKNOWN_MODEL &&
        !freshKeys.has(key) &&
        touched.has(unknownAlignGroupKey(row)) &&
        (row.total_tokens > 0 || row.conversation_count > 0)
      ) {
        working.set(key, zeroBucket(row));
      }
    }
  }
  const candidates = Array.from(working.values()).filter(
    (row) => row.source === 'codebuddy' && touched.has(unknownAlignGroupKey(row)),
  );
  const aligned = alignUnknownIntoDominant(candidates, {
    retractUnknown: true,
    contextBuckets: Array.from(working.values()),
  });
  for (const bucket of aligned) {
    const key = bucketKey(bucket);
    const prev = existingMap.get(key);
    if (!prev || bucketChanged(prev, bucket)) {
      toAppend.push(bucket);
      existingMap.set(key, bucket);
    }
  }

  for (const key of deductedKeys) {
    const next = working.get(key);
    if (!next) continue;
    const prev = existingMap.get(key);
    if (!prev || bucketChanged(prev, next)) {
      toAppend.push(next);
      existingMap.set(key, next);
    }
  }

  // Cap heal rebuilds the collect window from the files still on disk, so a
  // row the rescan no longer emits must stop counting.
  if (result.fullRescan && needCapHeal) {
    for (const row of existing) {
      if (row.source !== 'codebuddy') continue;
      const key = bucketKey(row);
      if (freshKeys.has(key)) continue;
      const prev = existingMap.get(key);
      const next = zeroBucket(prev ?? row);
      if (!prev || bucketChanged(prev, next)) {
        toAppend.push(next);
        existingMap.set(key, next);
      }
    }
  }

  if (toAppend.length > 0) {
    await appendBuckets(dataDir, toAppend);
  }
  // Mark the one-shot migration complete only after the snapshot is on disk,
  // so the marker and the fresh offsets persist together: a crash before the
  // append retries the rescan instead of freezing the old totals.
  if (cbExt.codebuddy) {
    if (stepMigrationSawCli) cbExt.codebuddy.stepUsage = true;
    if (needCapHeal) cbExt.codebuddy.cursorCapHealed = true;
  }
  if (
    toAppend.length > 0 ||
    cursorMarkerJustSet ||
    needCapHeal ||
    (cliStepMigration && stepMigrationSawCli) ||
    !shared
  ) {
    await saveCursors(dataDir, cursors);
  }
  await setLastSyncAt(dataDir, config);

  return {
    source: 'codebuddy',
    eventsParsed: result.eventsParsed,
    filesProcessed: result.filesProcessed,
    bucketsWritten: toAppend.length,
    writtenBuckets: toAppend,
  };
}

function workbuddyUnknownRowsNeedMigration(
  rows: QueueBucket[],
  collectSince: string,
): boolean {
  const sinceMs = new Date(collectSince).getTime();
  return rows.some(
    (row) =>
      row.source === 'workbuddy' &&
      row.project === 'unknown' &&
      row.total_tokens > 0 &&
      new Date(row.hour_start).getTime() >= sinceMs,
  );
}

/**
 * WorkBuddy sync carries a one-shot migration when the local queue still has
 * legacy `unknown` project rows. Users who already picked up cwd attribution
 * without stale unknown rows skip the rescan; everyone else gets the marker so
 * we do not re-check every round.
 */
export async function syncWorkbuddy(dataDir: string, config: TudConfig, opts?: SyncSourceOptions): Promise<SyncResult> {
  const collectSince = resolveLocalCollectSince(config);
  const shared = opts?.sharedCursors;
  let cursors = shared ?? (await loadCursors(dataDir));
  const statefulBefore = statefulCursorSlots(cursors);
  const wbExt = cursors as CursorsFile & {
    workbuddy?: { cwdProjects?: boolean };
  };
  let cursorMarkerJustSet = false;
  let fullRescan = false;
  if (wbExt.workbuddy?.cwdProjects !== true) {
    const existingRows = await loadRecentBuckets(dataDir, collectSince);
    fullRescan = workbuddyUnknownRowsNeedMigration(existingRows, collectSince);
    if (!fullRescan) {
      if (!wbExt.workbuddy) {
        wbExt.workbuddy = {
          seenIds: [],
          fileOffsets: {},
          sqliteSessions: {},
          detailedSessions: {},
        };
      }
      wbExt.workbuddy.cwdProjects = true;
      cursorMarkerJustSet = true;
    }
  }

  const { result, cursors: nextCursors } = await parseWorkbuddyIncremental(cursors, collectSince, {
    fullRescan,
  });
  cursors = nextCursors;

  if (result.skipped) {
    if (!shared) await saveCursors(dataDir, cursors);
    return {
      source: 'workbuddy',
      eventsParsed: result.eventsParsed,
      filesProcessed: result.filesProcessed,
      bucketsWritten: 0,
      writtenBuckets: [],
      skipped: true,
      error: result.error,
    };
  }

  if (result.buckets.length === 0) {
    if (!shared) await saveCursors(dataDir, cursors);
    await setLastSyncAt(dataDir, config);
    return {
      source: 'workbuddy',
      eventsParsed: result.eventsParsed,
      filesProcessed: result.filesProcessed,
      bucketsWritten: 0,
      writtenBuckets: [],
    };
  }

  const touchedMonths = Array.from(
    new Set(result.buckets.map((bucket) => monthFromHourStart(bucket.hour_start))),
  );
  const existing = await loadBucketsForRange(dataDir, collectSince, touchedMonths);
  const existingMap = new Map(existing.map((r) => [bucketKey(r), r]));

  const snapshot = result.fullRescan === true || parsedFullRescan(statefulBefore, cursors);

  const toAppend: QueueBucket[] = [];
  const working = new Map(existingMap);
  for (const delta of result.buckets) {
    const key = bucketKey(delta);
    const prev = working.get(key);
    working.set(key, snapshot ? delta : prev ? mergeBuckets(prev, delta) : delta);
  }
  const touched = new Set(result.buckets.map((bucket) => unknownAlignGroupKey(bucket)));
  const candidates = Array.from(working.values()).filter(
    (row) => row.source === 'workbuddy' && touched.has(unknownAlignGroupKey(row)),
  );
  const aligned = alignUnknownIntoDominant(candidates, {
    retractUnknown: true,
    contextBuckets: Array.from(working.values()),
  });
  for (const bucket of aligned) {
    const key = bucketKey(bucket);
    const prev = existingMap.get(key);
    if (!prev || bucketChanged(prev, bucket)) {
      toAppend.push(bucket);
      existingMap.set(key, bucket);
    }
  }

  // Retract pre-migration rows: the full rescan re-derives those events with
  // real projects, so the old 'unknown'-project keys must not keep counting.
  if (result.fullRescan === true) {
    const freshKeys = new Set(result.buckets.map((bucket) => bucketKey(bucket)));
    for (const row of existing) {
      if (row.source !== 'workbuddy' || row.project !== 'unknown') continue;
      const key = bucketKey(row);
      if (freshKeys.has(key)) continue;
      const zeroed: QueueBucket = {
        ...row,
        input_tokens: 0,
        output_tokens: 0,
        cached_input_tokens: 0,
        cache_creation_input_tokens: 0,
        reasoning_output_tokens: 0,
        total_tokens: 0,
        conversation_count: 0,
      };
      const prev = existingMap.get(key);
      if (!prev || bucketChanged(prev, zeroed)) {
        toAppend.push(zeroed);
        existingMap.set(key, zeroed);
      }
    }
  }

  if (toAppend.length > 0) {
    await appendBuckets(dataDir, toAppend);
    await saveCursors(dataDir, cursors);
  } else if (!shared || cursorMarkerJustSet) {
    await saveCursors(dataDir, cursors);
  }
  await setLastSyncAt(dataDir, config);

  return {
    source: 'workbuddy',
    eventsParsed: result.eventsParsed,
    filesProcessed: result.filesProcessed,
    bucketsWritten: toAppend.length,
    writtenBuckets: toAppend,
  };
}

export async function syncGrok(dataDir: string, config: TudConfig, opts?: SyncSourceOptions): Promise<SyncResult> {
  return syncSourceBuckets(dataDir, config, 'grok', parseGrokBuildIncremental, { sharedCursors: opts?.sharedCursors });
}

export async function syncMimo(dataDir: string, config: TudConfig, opts?: SyncSourceOptions): Promise<SyncResult> {
  return syncSourceBuckets(dataDir, config, 'mimo', parseMimoIncremental, { sharedCursors: opts?.sharedCursors });
}

export async function syncEveryCode(dataDir: string, config: TudConfig, opts?: SyncSourceOptions): Promise<SyncResult> {
  return syncSourceBuckets(dataDir, config, 'every-code', parseEveryCodeIncremental, { sharedCursors: opts?.sharedCursors });
}

export async function syncOmp(dataDir: string, config: TudConfig, opts?: SyncSourceOptions): Promise<SyncResult> {
  return syncSourceBuckets(dataDir, config, 'omp', parseOmpIncremental, { sharedCursors: opts?.sharedCursors });
}

export async function syncKiloCli(dataDir: string, config: TudConfig, opts?: SyncSourceOptions): Promise<SyncResult> {
  return syncSourceBuckets(dataDir, config, 'kilo-cli', parseKiloCliIncremental, { sharedCursors: opts?.sharedCursors });
}

export async function syncKilocode(dataDir: string, config: TudConfig, opts?: SyncSourceOptions): Promise<SyncResult> {
  return syncSourceBuckets(dataDir, config, 'kilocode', parseKilocodeIncremental, { sharedCursors: opts?.sharedCursors });
}

export async function syncGoose(dataDir: string, config: TudConfig, opts?: SyncSourceOptions): Promise<SyncResult> {
  return syncSourceBuckets(dataDir, config, 'goose', parseGooseIncremental, { sharedCursors: opts?.sharedCursors });
}

export async function syncZed(dataDir: string, config: TudConfig, opts?: SyncSourceOptions): Promise<SyncResult> {
  return syncSourceBuckets(dataDir, config, 'zed', parseZedIncremental, { sharedCursors: opts?.sharedCursors });
}

export async function syncWarp(dataDir: string, config: TudConfig, opts?: SyncSourceOptions): Promise<SyncResult> {
  return syncSourceBuckets(dataDir, config, 'warp', parseWarpIncremental, { sharedCursors: opts?.sharedCursors });
}

export async function syncQwenwork(dataDir: string, config: TudConfig, opts?: SyncSourceOptions): Promise<SyncResult> {
  return syncSourceBuckets(dataDir, config, 'qwenwork', parseQwenworkIncremental, { sharedCursors: opts?.sharedCursors });
}

export async function syncWpsComate(dataDir: string, config: TudConfig, opts?: SyncSourceOptions): Promise<SyncResult> {
  return syncSourceBuckets(dataDir, config, 'wps-comate', parseWpsComateIncremental, { sharedCursors: opts?.sharedCursors });
}
export async function syncTeleagent(dataDir: string, config: TudConfig, opts?: SyncSourceOptions): Promise<SyncResult> {
  return syncSourceBuckets(dataDir, config, 'teleagent', parseTeleagentIncremental, { sharedCursors: opts?.sharedCursors });
}

export async function syncCommandCode(dataDir: string, config: TudConfig, opts?: SyncSourceOptions): Promise<SyncResult> {
  return syncSourceBuckets(dataDir, config, 'command-code', parseCommandCodeIncremental, { sharedCursors: opts?.sharedCursors });
}

export async function syncCursor(
  dataDir: string,
  config: TudConfig,
  opts?: SyncSourceOptions,
): Promise<SyncResult> {
  const collectSince = resolveLocalCollectSince(config);
  const shared = opts?.sharedCursors;
  let cursors = shared ?? (await loadCursors(dataDir));
  const { result, cursors: nextCursors } = await parseCursorIncremental(cursors, collectSince, {
    minFetchIntervalMs: opts?.cursorMinFetchIntervalMs,
  });
  cursors = nextCursors;

  if (result.skipped) {
    if (!shared) await saveCursors(dataDir, cursors);
    return {
      source: 'cursor',
      eventsParsed: result.eventsParsed,
      filesProcessed: result.filesProcessed,
      bucketsWritten: 0,
      writtenBuckets: [],
      skipped: true,
      error: result.error,
    };
  }

  const range = result.billingRange;
  // CSV cannot prove coverage, so an empty CSV round still leaves history alone.
  // A fully paginated Billing window can be empty and still retract stale rows.
  if (result.buckets.length === 0 && !range) {
    if (!shared) await saveCursors(dataDir, cursors);
    await setLastSyncAt(dataDir, config);
    return {
      source: 'cursor',
      eventsParsed: result.eventsParsed,
      filesProcessed: result.filesProcessed,
      bucketsWritten: 0,
      writtenBuckets: [],
    };
  }

  const months = new Set(result.buckets.map(b => monthFromHourStart(b.hour_start)));
  if (range) {
    // A fully fetched month can be empty even if its neighbours have rows.
    const month = new Date(range.sinceMs);
    month.setUTCDate(1);
    month.setUTCHours(0, 0, 0, 0);
    while (month.getTime() < range.untilMs) {
      months.add(monthFromHourStart(month.toISOString()));
      month.setUTCMonth(month.getUTCMonth() + 1);
    }
  }
  const existing = await loadBucketsForRange(dataDir, collectSince, [...months], { includePartialCursor: true });
  const previous = new Map(existing.map(row => [bucketKey(row), row]));
  const replacements = new Map(result.buckets.map(row => [bucketKey(row), row]));

  if (range) {
    // The ledger can rename a model without changing the underlying request.
    // Compare the open half hour as a whole so we never add two snapshots
    // together. Keep the previous view while the ledger is lagging.
    const halfHourMs = 30 * 60_000;
    const openStart = Math.floor(range.untilMs / halfHourMs) * halfHourMs;
    const open = new Date(openStart).toISOString();
    const priorOpen = existing.filter(row => row.source === 'cursor' && row.hour_start === open);
    const nextOpen = result.buckets.filter(row => row.hour_start === open);
    const tokens = (rows: QueueBucket[]) => rows.reduce((sum, row) => sum + row.total_tokens, 0);
    const requests = (rows: QueueBucket[]) => rows.reduce((sum, row) => sum + row.conversation_count, 0);
    const replaceOpen = openStart < range.untilMs && nextOpen.length > 0 &&
      tokens(nextOpen) >= tokens(priorOpen) && requests(nextOpen) >= requests(priorOpen);
    if (!replaceOpen) {
      for (const row of nextOpen) replacements.delete(bucketKey(row));
    }

    // Never infer retractions outside a fully paginated interval or from CSV.
    for (const row of existing) {
      if (row.source !== 'cursor') continue;
      const start = Date.parse(row.hour_start);
      if (!(start >= range.sinceMs && (start < openStart || (replaceOpen && start === openStart)))) continue;
      const key = bucketKey(row);
      if (!replacements.has(key)) replacements.set(key, zeroBucket(row));
    }
  }

  const toAppend: QueueBucket[] = [];
  for (const [key, bucket] of replacements) {
    const prev = previous.get(key);
    if (!prev || bucketChanged(prev, bucket)) toAppend.push(bucket);
  }

  if (toAppend.length > 0) {
    await appendBuckets(dataDir, toAppend);
    await saveCursors(dataDir, cursors);
  } else if (!shared) {
    await saveCursors(dataDir, cursors);
  }
  await setLastSyncAt(dataDir, config);

  return {
    source: 'cursor',
    eventsParsed: result.eventsParsed,
    filesProcessed: result.filesProcessed,
    bucketsWritten: toAppend.length,
    writtenBuckets: toAppend,
  };
}

/** Merge buckets written across sources in one sync pass (last wins per queue key). */
export function collectWrittenBuckets(results: SyncResult[]): QueueBucket[] {
  const map = new Map<string, QueueBucket>();
  for (const r of results) {
    for (const bucket of r.writtenBuckets) {
      map.set(bucketKey(bucket), bucket);
    }
  }
  return Array.from(map.values());
}

/** Canonical channel order for full / staggered sync rounds. */
export const SYNC_SOURCE_IDS = [
  'claude',
  'codex',
  'cursor',
  'qoder',
  'trae',
  'gemini',
  'opencode',
  'deveco',
  'copilot',
  'antigravity',
  'openclaw',
  'autoclaw',
  'hermes',
  'zcode',
  'dsh',
  'kinetaios',
  'pi',
  'pi-desktop',
  'kimi',
  'roocode',
  'droid',
  'kiro',
  'cline',
  'amp',
  'qwen',
  'codebuddy',
  'workbuddy',
  'grok',
  'mimo',
  'every-code',
  'omp',
  'kilo-cli',
  'kilocode',
  'goose',
  'zed',
  'warp',
  'qwenwork',
  'command-code',
  'minimax-code',
  'wps-comate',
  'teleagent',
  'codearts-agent',
  'cindy',
  'devin',
  'capy',
  'atomcode',
] as const;

export type SyncSourceId = (typeof SYNC_SOURCE_IDS)[number];

/** Accepted spellings that map onto a canonical source id (see syncOneSource). */
const SYNC_SOURCE_ALIASES: Record<string, SyncSourceId> = {
  'deveco-code': 'deveco',
  'roo-code': 'roocode',
  'qwen-code': 'qwen',
  'grok-build': 'grok',
  mimocode: 'mimo',
  pidesktop: 'pi-desktop',
  everycode: 'every-code',
  kilo: 'kilo-cli',
  'kilo-code': 'kilocode',
  minimax: 'minimax-code',
  mcode: 'minimax-code',
  'atom-code': 'atomcode',
};

/**
 * Normalize a user-supplied source filter (CLI `--source`, local API body).
 *
 * - missing / empty / `all` → `undefined`（全量同步）
 * - known id or alias（大小写不敏感）→ canonical id
 * - anything else → `null`; the caller must reject it instead of passing it
 *   on, otherwise the sync silently runs zero parsers while reporting success.
 */
export function normalizeSyncSource(
  raw: string | undefined | null,
): SyncSourceId | undefined | null {
  if (raw == null) return undefined;
  const value = raw.trim().toLowerCase();
  if (!value || value === 'all') return undefined;
  if ((SYNC_SOURCE_IDS as readonly string[]).includes(value)) {
    return value as SyncSourceId;
  }
  return SYNC_SOURCE_ALIASES[value] ?? null;
}

async function syncOneSource(
  dataDir: string,
  config: TudConfig,
  source: string,
  opts?: SyncSourceOptions,
): Promise<SyncResult> {
  switch (source) {
    case 'claude':
      return syncClaude(dataDir, config, opts);
    case 'codex':
      return syncCodex(dataDir, config, opts);
    case 'minimax-code':
      return syncSourceBuckets(dataDir, config, 'minimax-code', parseMiniMaxCodeIncremental, { sharedCursors: opts?.sharedCursors });
    case 'cursor':
      return syncCursor(dataDir, config, opts);
    case 'qoder':
      return syncQoder(dataDir, config, opts);
    case 'trae':
      return syncTrae(dataDir, config, opts);
    case 'gemini':
      return syncGemini(dataDir, config, opts);
    case 'deveco':
      return syncDeveco(dataDir, config, opts);
    case 'opencode':
      return syncOpencode(dataDir, config, opts);
    case 'copilot':
      return syncCopilot(dataDir, config, opts);
    case 'antigravity':
      return syncAntigravity(dataDir, config, opts);
    case 'openclaw':
      return syncOpenclaw(dataDir, config, opts);
    case 'autoclaw':
      return syncAutoclaw(dataDir, config, opts);
    case 'hermes':
      return syncHermes(dataDir, config, opts);
    case 'zcode':
      return syncZcode(dataDir, config, opts);
    case 'dsh':
      return syncDsh(dataDir, config, opts);
    case 'kinetaios':
      return syncKinetaios(dataDir, config, opts);
    case 'pi':
      return syncPi(dataDir, config, opts);
    case 'pi-desktop':
    case 'pidesktop':
      return syncPiDesktop(dataDir, config, opts);
    case 'kimi':
      return syncKimi(dataDir, config, opts);
    case 'roocode':
    case 'roo-code':
      return syncRoocode(dataDir, config, opts);
    case 'droid':
      return syncDroid(dataDir, config, opts);
    case 'kiro':
      return syncKiro(dataDir, config, opts);
    case 'cline':
      return syncCline(dataDir, config, opts);
    case 'amp':
      return syncAmp(dataDir, config, opts);
    case 'qwen':
    case 'qwen-code':
      return syncQwen(dataDir, config, opts);
    case 'codebuddy':
      return syncCodebuddy(dataDir, config, opts);
    case 'workbuddy':
      return syncWorkbuddy(dataDir, config, opts);
    case 'grok':
    case 'grok-build':
      return syncGrok(dataDir, config, opts);
    case 'mimo':
    case 'mimocode':
      return syncMimo(dataDir, config, opts);
    case 'every-code':
    case 'everycode':
      return syncEveryCode(dataDir, config, opts);
    case 'omp':
      return syncOmp(dataDir, config, opts);
    case 'kilo-cli':
    case 'kilo':
      return syncKiloCli(dataDir, config, opts);
    case 'kilocode':
    case 'kilo-code':
      return syncKilocode(dataDir, config, opts);
    case 'goose':
      return syncGoose(dataDir, config, opts);
    case 'zed':
      return syncZed(dataDir, config, opts);
    case 'warp':
      return syncWarp(dataDir, config, opts);
    case 'qwenwork':
      return syncQwenwork(dataDir, config, opts);
    case 'command-code':
    case 'commandcode':
      return syncCommandCode(dataDir, config, opts);
    case 'wps-comate':
    case 'wpscomate':
      return syncWpsComate(dataDir, config, opts);
    case 'teleagent':
      return syncTeleagent(dataDir, config, opts);
    case 'codearts-agent':
      return syncCodeartsAgent(dataDir, config, opts);
    case 'cindy':
      return syncCindy(dataDir, config, opts);
    case 'devin':
      return syncDevin(dataDir, config, opts);
    case 'capy':
      return syncCapy(dataDir, config, opts);
    case 'atomcode':
    case 'atom-code':
      return syncAtomcode(dataDir, config, opts);
    default:
      return {
        source,
        eventsParsed: 0,
        filesProcessed: 0,
        bucketsWritten: 0,
        writtenBuckets: [],
        skipped: true,
        error: `unknown source: ${source}`,
      };
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * A full round is the natural place to fold old month files: appends already
 * compact their own month, but months that only carry history never receive
 * one, so bloat left by earlier versions would otherwise stay forever.
 */
async function compactQueueAfterRound(dataDir: string, logPath: string): Promise<void> {
  const compacted = await measureCpuPhase(logPath, 'compact_queue', {}, () =>
    compactQueueMonths(dataDir),
  );
  for (const item of compacted) {
    await appendJsonLog(logPath, {
      event: 'queue_compacted',
      month: item.month,
      pid: process.pid,
      beforeBytes: item.beforeBytes,
      afterBytes: item.afterBytes,
      beforeRows: item.beforeRows,
      afterRows: item.afterRows,
    });
  }
}

/** Optional observers for a sync round's live progress (loading UI). */
export interface SyncProgressCallbacks {
  /** Called right before a present channel begins scanning (index is 0-based). */
  onSourceStart?: (source: string, index: number, total: number) => void;
  /** Called when the round leaves the scan loop to persist local state. */
  onPhase?: (phase: 'saving') => void;
}

export interface SyncAllOptions extends SyncProgressCallbacks {}

/**
 * Fast path: sync one or all sources back-to-back (manual / hook).
 */
export async function syncAll(
  dataDir: string,
  config: TudConfig,
  source?: string,
  options: SyncAllOptions = {},
): Promise<SyncResult[]> {
  // CLI / local API validate and normalize before calling in; treat `all`
  // as a full sweep here too so no direct caller can hit the
  // unknown-source branch with it.
  const filter = source === 'all' ? undefined : source;
  if (filter) {
    if (filter === 'omp' && ompAgentDirCollidesWithPi()) {
      return [];
    }
    options.onSourceStart?.(filter, 0, 1);
    return [await syncOneSource(dataDir, config, filter)];
  }

  // One cursors.json load/save per round instead of per channel.
  const logPath = syncLogPath(dataDir);
  // Only installed channels are worth reporting: absent ones finish instantly
  // and would otherwise flash through the progress indicator.
  const plannedIds = SYNC_SOURCE_IDS.filter(
    (id) => !(id === 'omp' && ompAgentDirCollidesWithPi()) && isSyncSourcePresent(id),
  );
  const planned = new Set<string>(plannedIds);
  let progressIndex = 0;
  const sharedCursors = await measureCpuPhase(logPath, 'load_cursors', {}, () =>
    loadCursors(dataDir),
  );
  const results: SyncResult[] = [];
  try {
    for (const id of SYNC_SOURCE_IDS) {
      if (id === 'omp' && ompAgentDirCollidesWithPi()) continue;
      if (planned.has(id)) {
        options.onSourceStart?.(id, progressIndex++, plannedIds.length);
      }
      results.push(
        await measureCpuPhase(logPath, 'source', { source: id }, () =>
          syncOneSource(dataDir, config, id, { sharedCursors }),
        ),
      );
    }
  } finally {
    options.onPhase?.('saving');
    const prunedFileCount = pruneMissingCursorFiles(sharedCursors);
    if (shouldSaveCursorsAfterSync(results, prunedFileCount)) {
      await measureCpuPhase(logPath, 'save_cursors', {}, () =>
        saveCursors(dataDir, sharedCursors),
      );
    }
    await compactQueueAfterRound(dataDir, logPath);
  }
  return results;
}

export interface SyncStaggeredOptions extends SyncProgressCallbacks {
  /** Delay between channels (default SYNC_SOURCE_GAP_MS). */
  gapMs?: number;
  /** Called after each channel so UI can apply deltas without waiting for the round. */
  onSourceDone?: (result: SyncResult) => void | Promise<void>;
}

/**
 * Background poll path: one channel at a time.
 * Missing installs are skipped without sleeping; pause `gapMs` only after a
 * source that actually ran. Caller schedules the next round after
 * POLL_INTERVAL_MS once this resolves.
 */
export async function syncAllStaggered(
  dataDir: string,
  config: TudConfig,
  options: SyncStaggeredOptions = {},
): Promise<SyncResult[]> {
  const gapMs = options.gapMs ?? SYNC_SOURCE_GAP_MS;
  const results: SyncResult[] = [];
  const logPath = syncLogPath(dataDir);
  // Absent channels are skipped in microseconds; only report installed ones so
  // the loading UI never flashes through channels that have nothing to scan.
  const plannedIds = SYNC_SOURCE_IDS.filter(
    (id) => !(id === 'omp' && ompAgentDirCollidesWithPi()) && isSyncSourcePresent(id),
  );
  const planned = new Set<string>(plannedIds);
  let progressIndex = 0;

  // One cursors.json load/save per round instead of per channel. Background
  // polls also throttle the cursor channel's remote fetch.
  const sharedCursors = await measureCpuPhase(logPath, 'load_cursors', {}, () =>
    loadCursors(dataDir),
  );
  const sourceOpts: SyncSourceOptions = {
    sharedCursors,
    cursorMinFetchIntervalMs: CURSOR_POLL_MIN_FETCH_INTERVAL_MS,
  };

  try {
    for (let i = 0; i < SYNC_SOURCE_IDS.length; i++) {
      const id = SYNC_SOURCE_IDS[i]!;
      let result: SyncResult;

      if (planned.has(id)) {
        options.onSourceStart?.(id, progressIndex++, plannedIds.length);
      }

      if (id === 'omp' && ompAgentDirCollidesWithPi()) {
        result = {
          source: id,
          eventsParsed: 0,
          filesProcessed: 0,
          bucketsWritten: 0,
          writtenBuckets: [],
          skipped: true,
          error: 'omp collides with pi sessions dir',
        };
      } else if (!isSyncSourcePresent(id)) {
        result = {
          source: id,
          eventsParsed: 0,
          filesProcessed: 0,
          bucketsWritten: 0,
          writtenBuckets: [],
          skipped: true,
          error: 'not installed / no local data',
        };
      } else {
        result = await measureCpuPhase(
          logPath,
          'source',
          { source: id },
          () => syncOneSource(dataDir, config, id, sourceOpts),
        );
      }

      results.push(result);
      await options.onSourceDone?.(result);

      // Missing installs are skipped in microseconds; don't burn 1s per
      // absent channel. Only pause after a source that actually ran.
      if (!result.skipped && i < SYNC_SOURCE_IDS.length - 1) {
        await sleep(gapMs);
      }
    }
  } finally {
    options.onPhase?.('saving');
    const prunedFileCount = pruneMissingCursorFiles(sharedCursors);
    if (shouldSaveCursorsAfterSync(results, prunedFileCount)) {
      await measureCpuPhase(logPath, 'save_cursors', {}, () =>
        saveCursors(dataDir, sharedCursors),
      );
    }
    await compactQueueAfterRound(dataDir, logPath);
  }

  return results;
}

export function countClaudeRows(rows: QueueBucket[]): number {
  return rows.filter((r) => r.source === 'claude').length;
}

export function countCodexRows(rows: QueueBucket[]): number {
  return rows.filter((r) => r.source === 'codex').length;
}

export function countCursorRows(rows: QueueBucket[]): number {
  return rows.filter((r) => r.source === 'cursor').length;
}

export function countQoderRows(rows: QueueBucket[]): number {
  return rows.filter((r) => r.source === 'qoder').length;
}

export function countTraeRows(rows: QueueBucket[]): number {
  return rows.filter((r) => r.source === 'trae').length;
}

export function countGeminiRows(rows: QueueBucket[]): number {
  return rows.filter((r) => r.source === 'gemini').length;
}

export function countDevecoRows(rows: QueueBucket[]): number {
  return rows.filter((r) => r.source === 'deveco').length;
}

export function countOpencodeRows(rows: QueueBucket[]): number {
  return rows.filter((r) => r.source === 'opencode').length;
}

export function countCopilotRows(rows: QueueBucket[]): number {
  return rows.filter((r) => r.source === 'copilot').length;
}

export function countAntigravityRows(rows: QueueBucket[]): number {
  return rows.filter((r) => r.source === 'antigravity').length;
}

export function countOpenclawRows(rows: QueueBucket[]): number {
  return rows.filter((r) => r.source === 'openclaw').length;
}

export function countAutoclawRows(rows: QueueBucket[]): number {
  return rows.filter((r) => r.source === 'autoclaw').length;
}

export function countHermesRows(rows: QueueBucket[]): number {
  return rows.filter((r) => r.source === 'hermes').length;
}

export function countZcodeRows(rows: QueueBucket[]): number {
  return rows.filter((r) => r.source === 'zcode').length;
}

export function countDshRows(rows: QueueBucket[]): number {
  return rows.filter((r) => r.source === 'dsh').length;
}

export function countKinetaiosRows(rows: QueueBucket[]): number {
  return rows.filter((r) => r.source === 'kinetaios').length;
}

export function countPiRows(rows: QueueBucket[]): number {
  return rows.filter((r) => r.source === 'pi').length;
}

export function countPiDesktopRows(rows: QueueBucket[]): number {
  return rows.filter((r) => r.source === 'pi-desktop').length;
}

export function countKimiRows(rows: QueueBucket[]): number {
  return rows.filter((r) => r.source === 'kimi').length;
}

export function countRoocodeRows(rows: QueueBucket[]): number {
  return rows.filter((r) => r.source === 'roocode').length;
}

export function countDroidRows(rows: QueueBucket[]): number {
  return rows.filter((r) => r.source === 'droid').length;
}

export function countKiroRows(rows: QueueBucket[]): number {
  return rows.filter((r) => r.source === 'kiro').length;
}

export function countClineRows(rows: QueueBucket[]): number {
  return rows.filter((r) => r.source === 'cline').length;
}

export function countAmpRows(rows: QueueBucket[]): number {
  return rows.filter((r) => r.source === 'amp').length;
}

export function countQwenRows(rows: QueueBucket[]): number {
  return rows.filter((r) => r.source === 'qwen').length;
}

export function countCodebuddyRows(rows: QueueBucket[]): number {
  return rows.filter((r) => r.source === 'codebuddy').length;
}

export function countWorkbuddyRows(rows: QueueBucket[]): number {
  return rows.filter((r) => r.source === 'workbuddy').length;
}

export function countGrokRows(rows: QueueBucket[]): number {
  return rows.filter((r) => r.source === 'grok').length;
}

export function countMimoRows(rows: QueueBucket[]): number {
  return rows.filter((r) => r.source === 'mimo').length;
}

export function countEveryCodeRows(rows: QueueBucket[]): number {
  return rows.filter((r) => r.source === 'every-code').length;
}

export function countOmpRows(rows: QueueBucket[]): number {
  return rows.filter((r) => r.source === 'omp').length;
}

export function countKiloCliRows(rows: QueueBucket[]): number {
  return rows.filter((r) => r.source === 'kilo-cli').length;
}

export function countKilocodeRows(rows: QueueBucket[]): number {
  return rows.filter((r) => r.source === 'kilocode').length;
}

export function countGooseRows(rows: QueueBucket[]): number {
  return rows.filter((r) => r.source === 'goose').length;
}

export function countZedRows(rows: QueueBucket[]): number {
  return rows.filter((r) => r.source === 'zed').length;
}

export function countWarpRows(rows: QueueBucket[]): number {
  return rows.filter((r) => r.source === 'warp').length;
}

export function countWpsComateRows(rows: QueueBucket[]): number {
  return rows.filter((r) => r.source === 'wps-comate').length;
}
export function countTeleagentRows(rows: QueueBucket[]): number {
  return rows.filter((r) => r.source === 'teleagent').length;
}
export function countCodeartsAgentRows(rows: QueueBucket[]): number {
  return rows.filter((r) => r.source === 'codearts-agent').length;
}

export function countCindyRows(rows: QueueBucket[]): number {
  return rows.filter((r) => r.source === 'cindy').length;
}
export function countDevinRows(rows: QueueBucket[]): number {
  return rows.filter((r) => r.source === 'devin').length;
}
export function countCapyRows(rows: QueueBucket[]): number {
  return rows.filter((r) => r.source === 'capy').length;
}
export function countAtomcodeRows(rows: QueueBucket[]): number {
  return rows.filter((r) => r.source === 'atomcode').length;
}
