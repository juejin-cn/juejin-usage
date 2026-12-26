import { readFile } from 'node:fs/promises';

import { appendJsonLog, measureCpuPhase } from '../debug-log.js';
import { notifySignalPath, syncLogPath } from '../paths.js';
import { writeSyncDone } from '../signals.js';
import {
  collectWrittenBuckets,
  syncAll,
  syncAllStaggered,
  type SyncAllOptions,
  type SyncResult,
} from '../sync/index.js';
import type { SyncProgressTracker } from '../sync/progress.js';
import type { TudConfig } from '../types.js';
import { maybeUploadAfterSync } from '../upload/client.js';
import { maybeWebDavSyncAfterLocalSync } from '../webdav-sync/sync.js';
import { watchSyncSignals } from './sync-watcher.js';

export type SyncSignalName = 'notify.signal' | 'sync.done';

export type SyncAllFn = (
  dataDir: string,
  config: TudConfig,
  source?: string,
  options?: SyncAllOptions,
) => Promise<SyncResult[]>;

export interface SignalSyncDeps {
  dataDir: string;
  getConfig: () => TudConfig;
  setConfig?: (config: TudConfig) => void;
  /** Apply the completed sync's changes to BucketStore and notify the UI. */
  refreshFromDisk: (
    results?: SyncResult[],
    opts?: { quiet?: boolean; forceNotify?: boolean },
  ) => void | Promise<void>;
  /** When true, notify.signal triggers sync+upload. Observer mode ignores notify. */
  isOwner: () => boolean;
  loadConfig: (dataDir?: string) => Promise<{ dir: string; config: TudConfig }>;
  /** Test seam; defaults to syncAll. */
  syncAllFn?: SyncAllFn;
  /**
   * Desktop: run sync in a utility process. When set, createSyncRunner is
   * not used in this process; the caller is responsible for applying results.
   */
  runSyncOverride?: (reason: string, source?: string) => Promise<SyncResult[]>;
  /** Live round progress read by local-api (`tud-sync-progress`). */
  progressTracker?: SyncProgressTracker;
}

/**
 * Read optional `source` from notify.signal JSON payload.
 * Missing / invalid file → undefined (full sync).
 */
export async function readNotifySignalSource(
  dataDir: string,
): Promise<string | undefined> {
  try {
    const raw = (await readFile(notifySignalPath(dataDir), 'utf8')).trim();
    if (!raw) return undefined;
    const parsed = JSON.parse(raw) as { source?: unknown };
    if (typeof parsed.source !== 'string') return undefined;
    const source = parsed.source.trim();
    return source || undefined;
  } catch {
    return undefined;
  }
}

function shouldStagger(reason: string, source?: string): boolean {
  if (source) return false;
  return reason === 'poll' || reason === 'startup';
}

/**
 * Shared in-flight guard so poll + notify cannot overlap sync/upload.
 * Optional `source` scopes syncAll (e.g. hook notify for one channel).
 *
 * poll / startup (no source): staggered one-channel-at-a-time with 1s gaps.
 * manual / notify / ensure: fast syncAll.
 */
export function createSyncRunner(deps: {
  dataDir: string;
  getConfig: () => TudConfig;
  setConfig?: (config: TudConfig) => void;
  loadConfig: (dataDir?: string) => Promise<{ dir: string; config: TudConfig }>;
  afterSync?: (
    results: SyncResult[],
    opts?: { quiet?: boolean; forceNotify?: boolean },
  ) => void | Promise<void>;
  /** Fired once after a staggered round so UI can refresh without 30 notifies. */
  onRoundComplete?: (wroteAny: boolean) => void | Promise<void>;
  /** Fired when background WebDAV sync pulled updated remote device shards. */
  onRemoteChanged?: () => void | Promise<void>;
  syncAllFn?: SyncAllFn;
  /** Updated for the duration of each round (startup / poll / manual / notify). */
  progressTracker?: SyncProgressTracker;
}): {
  runSync: (reason: string, source?: string) => Promise<SyncResult[]>;
  isBusy: () => boolean;
} {
  const pending = new Map<string | undefined, Promise<SyncResult[]>>();
  let tail: Promise<SyncResult[]> | undefined;
  const runSyncAll = deps.syncAllFn ?? syncAll;

  const runSync = async (
    reason: string,
    source?: string,
  ): Promise<SyncResult[]> => {
    // Share equivalent work, but never return one channel's results for another.
    // A full sweep also covers a background notification for a single channel.
    const shared = pending.get(source) ?? (reason === 'notify.signal' ? pending.get(undefined) : undefined);
    if (shared) return shared;

    const execute = async () => {
      const logPath = syncLogPath(deps.dataDir);
      const started = Date.now();
      const staggered = shouldStagger(reason, source);
      const tracker = deps.progressTracker;
      tracker?.begin(reason);
      const onSourceStart = (id: string, index: number, total: number) =>
        tracker?.sourceStart(id, index, total);
      const onPhase = (phase: 'saving') => tracker?.setPhase(phase);
      await appendJsonLog(logPath, {
        event: 'signal_sync_start',
        reason,
        staggered,
        pid: process.pid,
        role: process.title === 'tud-sync-worker' ? 'sync-worker' : 'main',
        ...(source ? { source } : {}),
      });
      try {
        const { config: cfg } = await measureCpuPhase(
          logPath,
          'load_config',
          {},
          () => deps.loadConfig(deps.dataDir),
        );
        deps.setConfig?.(cfg);

        let results: SyncResult[];
        if (staggered && !deps.syncAllFn) {
          let wroteAny = false;
          results = await syncAllStaggered(deps.dataDir, cfg, {
            onSourceStart,
            onPhase,
            onSourceDone: async (result) => {
              await appendJsonLog(logPath, {
                event: 'signal_sync_source',
                reason,
                source: result.source,
                skipped: Boolean(result.skipped),
                bucketsWritten: result.bucketsWritten,
                ...(result.error ? { error: result.error } : {}),
              });
              if (result.writtenBuckets.length > 0) wroteAny = true;
              // Apply quietly — one UI notify at end of the round if anything changed.
              if (deps.afterSync) {
                await measureCpuPhase(
                  logPath,
                  'after_sync',
                  { source: result.source, quiet: true },
                  () => deps.afterSync?.([result], { quiet: true }),
                );
              }
            },
          });
          await deps.onRoundComplete?.(wroteAny);
        } else {
          results = await runSyncAll(deps.dataDir, cfg, source, {
            onSourceStart,
            onPhase,
          });
          if (deps.afterSync) {
            await measureCpuPhase(logPath, 'after_sync', {}, () =>
              deps.afterSync?.(results),
            );
          }
        }

        tracker?.setPhase('uploading');
        const cloudUpload = await measureCpuPhase(logPath, 'upload', {}, () =>
          maybeUploadAfterSync(
            deps.dataDir,
            cfg,
            collectWrittenBuckets(results),
            deps.getConfig,
          ),
        );
        const webdavSync = await maybeWebDavSyncAfterLocalSync(
          deps.dataDir,
          cfg,
          { onConfigUpdated: deps.setConfig },
        ).catch(() => null);
        if (webdavSync?.remoteChanged && deps.onRemoteChanged) {
          await deps.onRemoteChanged();
        }
        await writeSyncDone(deps.dataDir);
        const { config: nextCfg } = await deps.loadConfig(deps.dataDir);
        deps.setConfig?.(nextCfg);
        await appendJsonLog(logPath, {
          event: 'signal_sync_done',
          reason,
          staggered,
          pid: process.pid,
          role: process.title === 'tud-sync-worker' ? 'sync-worker' : 'main',
          ...(source ? { source } : {}),
          durationMs: Date.now() - started,
          sources: results.length,
          skipped: results.filter((r) => r.skipped).length,
          bucketsWritten: collectWrittenBuckets(results).length,
        });
        // Keep existing array consumers/serialization intact. The local API
        // reads this round's metadata before building its response envelope.
        return Object.defineProperty(results, 'cloudUpload', {
          value: cloudUpload,
          configurable: true,
        });
      } catch (err) {
        await appendJsonLog(logPath, {
          event: 'signal_sync_error',
          reason,
          ...(source ? { source } : {}),
          error: err instanceof Error ? err.message : String(err),
        });
        throw err;
      } finally {
        tracker?.finish();
      }
    };
    // A failed round must not prevent the next queued source from running.
    const round = (tail ? tail.then(execute, execute) : execute()).finally(() => {
      pending.delete(source);
      if (tail === round) tail = undefined;
    });
    pending.set(source, round);
    tail = round;
    return round;
  };

  return {
    runSync,
    isBusy: () => pending.size > 0,
  };
}

/**
 * Route filesystem signals: owner syncs on notify.signal; everyone refreshes on sync.done.
 * When notify.signal JSON includes `source`, only that channel is synced.
 */
export function watchRuntimeSignals(
  deps: SignalSyncDeps,
  debounceMs = 400,
): { stop: () => void; runSync: (reason: string, source?: string) => Promise<SyncResult[]> } {
  const runSync =
    deps.runSyncOverride ??
    createSyncRunner({
      dataDir: deps.dataDir,
      getConfig: deps.getConfig,
      setConfig: deps.setConfig,
      loadConfig: deps.loadConfig,
      afterSync: deps.refreshFromDisk,
      onRoundComplete: async (wroteAny) => {
        // Staggered poll already applied quietly; notify UI only when queue changed.
        if (!wroteAny) return;
        await deps.refreshFromDisk([], { forceNotify: true });
      },
      onRemoteChanged: async () => {
        await deps.refreshFromDisk();
      },
      syncAllFn: deps.syncAllFn,
      progressTracker: deps.progressTracker,
    }).runSync;

  const stop = watchSyncSignals(
    deps.dataDir,
    async (filename) => {
      if (filename === 'notify.signal') {
        if (!deps.isOwner()) return;
        try {
          const source = await readNotifySignalSource(deps.dataDir);
          await runSync('notify.signal', source);
        } catch {
          // logged inside runSync
        }
        return;
      }
      if (filename === 'sync.done') {
        // The owner has already applied this sync's result via `afterSync`.
        // Reacting to its own signal would reload every historical queue file.
        if (deps.isOwner()) return;
        await deps.refreshFromDisk();
      }
    },
    debounceMs,
  );

  return { stop, runSync };
}
