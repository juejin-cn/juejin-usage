import { DesktopAgentRouter } from './agent-router.js';
// Adapted from you-want/juejin-usage-tauri (MIT), commit 303aaf2127bc.
import {
  buildPetSyncFeedback,
  localDateNow,
  type PetUsageSnapshot,
  claimRuntimeOwner,
  createAggregateCache,
  createApplyAfterSync,
  createHttpServer,
  createLocalApiApp,
  createPollBackoff,
  DEFAULT_PRICING_FIRST_FETCH_TIMEOUT_MS,
  getHookStatus,
  getPricingStatus,
  kickBackfillDrain,
  listenServer,
  loadConfig,
  measureCpuPhase,
  POLL_INTERVAL_MS,
  releaseRuntimeOwner,
  resolveLocalCollectSince,
  resolvePricingRefreshConfig,
  setupClaudeHook,
  setupCodexHook,
  syncLogPath,
  SyncProgressTracker,
  startPricingRefresh,
  stopBackfillDrain,
  touchRuntimeHeartbeat,
  touchStatsSince,
  watchRuntimeSignals,
  writeSyncDone,
  BucketStore,
  HEARTBEAT_INTERVAL_MS,
  getRunningOwner,
  isRuntimeOwner,
  type AggregateCache,
  type SyncResult,
  type TudConfig,
} from '@juejin-opensource/jusage-core';
import { configureCursorKeychainPasswordStore } from '@juejin-opensource/jusage-core/subscription/readers/cursor-safe-storage';
import { installSubscriptionProxyTransport } from '@juejin-opensource/jusage-core/subscription/system-proxy';
import { createSecurityCliCursorKeychainPasswordStore } from '@juejin-opensource/jusage-core/subscription/readers/cursor-keychain-cli-store';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createPetHandler } from './pets.js';
import { createDesktopLoginHandler } from './login.js';
import type { RequestListener } from 'node:http';
import { evictCliAutostart } from './evict-cli-autostart.js';
import { buildReadSnapshot, ReadSnapshotPublisher } from './read-snapshot.js';
import { syncRoundFailureMessage } from './sync-outcome.js';

const __dirname = dirname(fileURLToPath(import.meta.url));

/** Let the OS assign a loopback port; never bind the CLI panel port 8452. */
const DEFAULT_DESKTOP_PORT = 0;
let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
let closing = false;

let server: ReturnType<typeof createHttpServer> | null = null;
let pollTimer: ReturnType<typeof setTimeout> | null = null;
let pricingRefreshStop: (() => void) | null = null;
let syncWatcherStop: (() => void) | null = null;
let runSyncFn: ((reason: string, source?: string) => Promise<SyncResult[]>) | null = null;
const pollBackoff = createPollBackoff();
let reArmPoll: (() => void) | null = null;
let ownedDir: string | null = null;
let readPublisher: ReadSnapshotPublisher | null = null;
let agentRouter: DesktopAgentRouter | null = null;
let readTimer: ReturnType<typeof setInterval> | null = null;

async function updateReadSnapshot<T>(mutate: () => Promise<T>): Promise<T> {
  return readPublisher ? readPublisher.update(mutate) : mutate();
}

let runtime: {
  dir: string;
  config: TudConfig;
  bucketStore: BucketStore;
  aggregateCache: AggregateCache;
} | null = null;

function announcePort(port: number): void {
  process.stdout.write(`PORT=${port}\n`);
}

let petUsageBaseline: PetUsageSnapshot | null = null;
let lastPublishedDay = '';
function readPetUsageSnapshot(): PetUsageSnapshot | null {
  if (!runtime) return null;
  const slim = runtime.aggregateCache.getSlimDayTokens(
    runtime.bucketStore.getRows(), resolveLocalCollectSince(runtime.config),
  );
  return { totalTokens: slim.totalTokens, dailyRows: slim.days };
}
function notifySynced(celebrate = true): void {
  const current = readPetUsageSnapshot(), previous = petUsageBaseline;
  petUsageBaseline = current;
  lastPublishedDay = localDateNow();
  const feedback = celebrate && previous && current
    ? buildPetSyncFeedback(previous, current, lastPublishedDay) : null;
  process.stdout.write(`SYNCED=${JSON.stringify(feedback)}\n`);
}
/**
 * Native widget freshness markers. Every sync round reports its outcome so
 * desktop widgets can badge stale data even when no buckets changed.
 */
function notifySyncOk(): void {
  process.stdout.write('SYNCOK\n');
}
function notifySyncFailed(error: unknown): void {
  const raw = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  const message = raw.trim().slice(0, 200) || null;
  process.stdout.write(`SYNCFAILED=${JSON.stringify(message)}\n`);
}

/**
 * Record config recovery on the host log, including identity salvage status.
 */
function notifyConfigReset(tokenSalvaged: boolean): void {
  process.stdout.write(`RUNTIME_NOTICE=CONFIG_RESET:${tokenSalvaged ? 'true' : 'false'}\n`);
}

function resetPollBackoffToFast(): void {
  const wasSlow = pollBackoff.currentDelayMs() > POLL_INTERVAL_MS;
  pollBackoff.reset();
  if (wasSlow) reArmPoll?.();
}

function startPricingOverlayRefresh(dir: string, config: TudConfig): Promise<void> {
  pricingRefreshStop?.();
  pricingRefreshStop = null;
  const { url } = resolvePricingRefreshConfig({
    url: config.pricing?.url,
    ttlMs: config.pricing?.ttlMs,
  });
  if (!url) return Promise.resolve();
  const startedAt = Date.now();
  console.error(`[pricing][DEBUG] 💰 Pulling remote pricing: ${url}`);
  const handle = startPricingRefresh({
    url,
    dataDir: dir,
    firstFetchTimeoutMs: DEFAULT_PRICING_FIRST_FETCH_TIMEOUT_MS,
    onUpdate: () => {
      const current = runtime;
      if (!current) return;
      void updateReadSnapshot(() => current.aggregateCache
        .rebuildFromRows(current.bucketStore.getRows()))
        .then(() => notifySynced(false))
        .catch((err) => {
          console.warn(
            '定价覆盖层刷新后重建缓存失败:',
            err instanceof Error ? err.message : err,
          );
        });
    },
    onError: (err) => {
      console.error(`[pricing][DEBUG] ⚠️ Pull failed after ${Date.now() - startedAt}ms; using ${getPricingStatus().hasOverlay ? 'cached overlay' : 'bundled pricing'}:`,
        err instanceof Error ? err.message : err);
    },
    onFetched: ({ changed, status }) => {
      console.error(`[pricing][DEBUG] ✅ Pull succeeded in ${Date.now() - startedAt}ms; ${changed ? 'overlay updated' : 'overlay unchanged'}; active=${status.hasOverlay ? 'remote overlay' : 'bundled pricing'}`);
    },
  });
  pricingRefreshStop = handle;
  console.error(`[pricing][DEBUG] ${getPricingStatus().hasOverlay ? '📦 Cached overlay loaded' : '📋 Using bundled pricing while pull runs'}`);
  return handle.ready
    .then(() => {
      /* non-fatal */
    })
    .catch(() => {
      /* non-fatal */
    });
}

function resolveDesktopHostPort(): number {
  const envPort = Number(process.env.TUD_SIDECAR_PORT);
  if (Number.isFinite(envPort) && envPort > 0) return envPort;
  return DEFAULT_DESKTOP_PORT;
}

/** Also serve the dashboard for the existing browser association callback. */
function resolveDashboardDir(): string {
  return join(__dirname, '../ui');
}

export interface BootOptions {
  vaultKey?: Uint8Array;
  hostKey?: string;
  dataDir?: string;
  registerHooks?: boolean;
  sync?: boolean;
  pricing?: boolean;
  evictAutostart?: boolean;
  /** Test seam: exercise the real apply/snapshot lifecycle without parsers. */
  syncAllFn?: (dir: string, config: TudConfig, source?: string) => Promise<SyncResult[]>;
}

export async function boot(options: BootOptions = {}): Promise<void> {
  // Quota requests run in this Node sidecar, not in Chromium: without this the
  // readers would bypass a system proxy enabled in macOS Network settings.
  installSubscriptionProxyTransport();
  const dataDirOverride = options.dataDir ?? (process.env.TUD_DATA_DIR?.trim() || undefined);
  const { dir, config, recoveredFromCorrupt } = await loadConfig(dataDirOverride);
  // Do not kill a healthy Electron/Tauri desktop. The two clients coexist on
  // disk, but only one may own sync/upload at a time.
  const existing = await getRunningOwner(dir);
  if (existing?.kind === 'desktop' && existing.pid !== process.pid) {
    process.stdout.write('RUNTIME_BLOCKED\n');
    throw new Error('已有桌面客户端正在运行，请先退出后再启动 Tauri 客户端');
  }
  if (options.evictAutostart !== false) await evictCliAutostart();

  await touchStatsSince(dir, config);

  // A corrupt-config recovery (identity re-derived / token salvaged) is the
  // one case recorded as a config-reset notice in the host log.
  if (recoveredFromCorrupt) {
    notifyConfigReset(recoveredFromCorrupt.tokenSalvaged);
  }

  const claim = await claimRuntimeOwner(dir, { kind: 'desktop', force: true });
  if (claim.role !== 'owner') {
    throw new Error('无法抢占本地 runtime（desktop owner）');
  }
  ownedDir = dir;
  if (process.platform === 'darwin') configureCursorKeychainPasswordStore(createSecurityCliCursorKeychainPasswordStore());
  // Heartbeats are independent of sync backoff (which can reach 5 minutes).
  await touchRuntimeHeartbeat({ kind: 'desktop', pid: process.pid }, dir);

  heartbeatTimer = setInterval(() => {
    void isRuntimeOwner(dir).then(async (owner) => {
      if (!owner) { process.stdout.write('RUNTIME_BLOCKED\n'); await shutdown(); process.exit(0); }
      await touchRuntimeHeartbeat({ kind: 'desktop', pid: process.pid }, dir);
    }).catch((err) => console.error('[desktop-tauri] heartbeat:', err));
  }, HEARTBEAT_INTERVAL_MS);

  const { hookOk: claudeHookOk } = options.registerHooks === false ? { hookOk: true } : await setupClaudeHook(dir);
  const { hookOk: codexHookOk } = options.registerHooks === false ? { hookOk: true } : await setupCodexHook(dir);
  if (!claudeHookOk) {
    console.warn('[jusage desktop-host] Claude Hook 未注册成功，将依赖轮询同步');
  }
  if (!codexHookOk) {
    console.warn('[jusage desktop-host] Codex Hook 未注册成功，将依赖轮询同步');
  }

  const { config: refreshed } = await loadConfig(dir);
  if (options.pricing !== false) await startPricingOverlayRefresh(dir, refreshed);

  const bucketStore = new BucketStore();
  await bucketStore.reload(dir, resolveLocalCollectSince(refreshed));
  const aggregateCache = await createAggregateCache(dir, bucketStore.getRows());

  runtime = { dir, config: refreshed, bucketStore, aggregateCache };
  petUsageBaseline = readPetUsageSnapshot();
  lastPublishedDay = localDateNow();
  if (process.env.TUD_API_ENGINE === 'rust' && process.env.TUD_READ_SNAPSHOT) {
    const readSession = process.env.TUD_READ_SESSION?.trim();
    if (!readSession) throw new Error('Read snapshot session is missing');
    readPublisher = new ReadSnapshotPublisher(process.env.TUD_READ_SNAPSHOT, () => {
      if (!runtime) throw new Error('Read runtime unavailable');
      return buildReadSnapshot(runtime, readSession);
    });
    readPublisher.publish();
    // Rollover also seals yesterday before making a new-day snapshot visible.
    readTimer = setInterval(() => {
      void updateReadSnapshot(() => aggregateCache.onBucketsChanged(bucketStore.getRows()))
        .catch(error => console.warn('[desktop-tauri] read snapshot:', error));
    }, 30_000);
  }

  const applyAfterSync = createApplyAfterSync({
    getBucketStore: () => runtime!.bucketStore,
    getAggregateCache: () => runtime?.aggregateCache,
    onApplied: () => {
      if (!readPublisher) notifySynced();
    },
  });

  // Live round progress for the loading UI (`tud-sync-progress`).
  const syncProgress = new SyncProgressTracker();
  const { stop, runSync } = watchRuntimeSignals({
    dataDir: dir,
    getConfig: () => runtime!.config,
    setConfig: (next: TudConfig) => {
      if (runtime) runtime.config = next;
      readPublisher?.publish();
    },
    refreshFromDisk: async (results, opts) => {
      if (!runtime) return;
      // Non-quiet result delivery means a hook/manual/foreground sync ran:
      // the user is active, so snap the idle backoff back to the fast round.
      if (results && results.length > 0 && !opts?.quiet) {
        resetPollBackoffToFast();
      }
      if (!results) {
        await refreshFromDisk();
        return;
      }
      await measureCpuPhase(syncLogPath(dir), 'apply_after_sync', {}, () =>
        updateReadSnapshot(() => applyAfterSync(results, opts)));
      // Native readers must see the committed snapshot before UI refresh.
      if (readPublisher && !opts?.quiet && (opts?.forceNotify || results.some(result => result.writtenBuckets.length > 0))) notifySynced();
    },
    isOwner: () => !closing,
    loadConfig,
    syncAllFn: options.syncAllFn,
    progressTracker: syncProgress,
    wrapRunSync: (runSyncRound) => async (reason, source) => {
      try {
        const results = await runSyncRound(reason, source);
        const failure = syncRoundFailureMessage(results);
        if (failure) {
          notifySyncFailed(failure);
          const reported = new Error(failure) as Error & { syncRoundReported?: boolean };
          reported.syncRoundReported = true;
          throw reported;
        }
        notifySyncOk();
        return results;
      } catch (error) {
        if (!(error instanceof Error && (error as Error & { syncRoundReported?: boolean }).syncRoundReported)) {
          notifySyncFailed(error);
        }
        throw error;
      }
    },
  });
  syncWatcherStop = stop;
  runSyncFn = runSync;

  const app = createLocalApiApp({
    dataDir: dir,
    getConfig: () => runtime!.config,
    bucketStore,
    aggregateCache,
    runSyncViaRunner: (reason, source) => runSyncFn!(reason, source),
    getHookStatus: () => getHookStatus(dir),
    getSyncProgress: () => syncProgress.snapshot(),
    onConfigChange: (next) => {
      if (runtime) runtime.config = next;
      readPublisher?.publish();
    },
  });

  const host = '127.0.0.1';
  const port = resolveDesktopHostPort();
  const httpServer = createHttpServer({ honoApp: app, staticDir: resolveDashboardDir(), host, port });

  const login = createDesktopLoginHandler({
    hostKey: options.hostKey ?? process.env.TUD_HOST_KEY ?? '',
    apply: async (payload) => {
      const response = await app.request('/functions/tud-config', {
        method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload),
      });
      const result = await response.json() as { success?: boolean };
      if (!response.ok || result.success !== true) throw new Error('LOGIN_WRITE_FAILED');
    },
    linked: () => { process.stdout.write('JUEJIN_LINKED\n'); },
  });
  const pets = createPetHandler(join(dir, 'pets'), options.hostKey ?? process.env.TUD_HOST_KEY ?? '');
  const router = new DesktopAgentRouter(dir, options.hostKey ?? process.env.TUD_HOST_KEY ?? '', options.vaultKey);
  agentRouter = router;
  await router.init();
  const serve = httpServer.listeners('request')[0] as RequestListener;
  httpServer.removeListener('request', serve);
  httpServer.on('request', (req, res) => {
    void router.handle(req, res).then(handled => handled || pets(req, res)).then(handled => handled || login(req, res)).then(handled => { if (!handled) serve(req, res); }).catch(() => {
      res.statusCode = 500; res.end('Desktop request failed');
    });
  });

  // Bind; if the default port is taken, ask the OS for one.
  let actualPort: number;
  try {
    ({ port: actualPort } = await listenServer(httpServer, host, port));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw err;
    try {
      ({ port: actualPort } = await listenServer(httpServer, host, 0));
    } catch (err) {
      await releaseRuntimeOwner(dir);
      ownedDir = null;
      throw err;
    }
  }
  server = httpServer;
  // Report the bound port FIRST so the host can start health-polling / wiring.
  announcePort(actualPort);

  // Idle rounds back off 1min → 2min → 5min; any activity re-arms at 1min.
  const scheduleNextPoll = (delayMs = pollBackoff.currentDelayMs()) => {
    if (pollTimer) clearTimeout(pollTimer);
    pollTimer = null;
    if (closing || !runtime || !runSyncFn) return;
    pollTimer = setTimeout(() => {
      void runScheduledPoll();
    }, delayMs);
  };
  reArmPoll = scheduleNextPoll;

  const runScheduledPoll = async () => {
    let nextDelayMs = pollBackoff.currentDelayMs();
    try {
      if (closing || !runtime || !runSyncFn) return;
      const results = await runSyncFn('poll');
      if (localDateNow() !== lastPublishedDay) notifySynced(false);
      const wroteAny = results.some((r) => r.writtenBuckets.length > 0);
      nextDelayMs = pollBackoff.noteRound(wroteAny);
    } catch (err) {
      console.error(
        '[jusage desktop-host] poll sync failed:',
        err instanceof Error ? err.message : err,
      );
    } finally {
      scheduleNextPoll(nextDelayMs);
    }
  };

  if (options.sync === false) return;
  kickBackfillDrain(dir, () => runtime!.config);
  void runSync('startup')
    .catch((err) => {
      console.error(
        '[jusage desktop-host] startup sync failed:',
        err instanceof Error ? err.message : err,
      );
    })
    .finally(scheduleNextPoll);
}

/** Reload buckets + cache from disk after a hook/manual signal produced no rows. */
async function refreshFromDisk(): Promise<void> {
  if (!runtime) return;
  await updateReadSnapshot(async () => {
    if (!runtime) return;
    const { config } = await loadConfig(runtime.dir);
    runtime.config = config;
    await runtime.bucketStore.refresh(
      runtime.dir,
      resolveLocalCollectSince(config),
    );
    await runtime.aggregateCache.rebuildFromRows(runtime.bucketStore.getRows());
  });
  notifySynced(true);
  void writeSyncDone(runtime.dir).catch(() => {
    /* best-effort */
  });
}

export async function shutdown(): Promise<void> {
  if (closing) return;
  closing = true;
  await agentRouter?.close();
  agentRouter = null;
  if (readTimer) clearInterval(readTimer);
  readTimer = null;
  readPublisher?.close();
  readPublisher = null;
  if (heartbeatTimer) clearInterval(heartbeatTimer);
  heartbeatTimer = null;
  if (pricingRefreshStop) {
    pricingRefreshStop();
    pricingRefreshStop = null;
  }
  if (syncWatcherStop) {
    syncWatcherStop();
    syncWatcherStop = null;
  }
  runSyncFn = null;
  petUsageBaseline = null;
  stopBackfillDrain();
  if (pollTimer) clearTimeout(pollTimer);
  pollTimer = null;
  if (server) {
    await new Promise<void>((resolve) => server!.close(() => resolve()));
    server = null;
  }
  if (ownedDir) {
    await releaseRuntimeOwner(ownedDir);
    ownedDir = null;
  }
}
