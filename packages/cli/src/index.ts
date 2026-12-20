import { annual, login } from "./annual.js";
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Server } from 'node:http';

import {
  appendJsonLog,
  BucketStore,
  claimRuntimeOwner,
  createAggregateCache,
  createApplyAfterSync,
  createHttpServer,
  createLocalApiApp,
  createPollBackoff,
  DEFAULT_DATA_DIR,
  DEFAULT_PORT,
  getHookStatus,
  getRunningOwner,
  listenServer,
  loadCachedPricingOverlay,
  loadConfig,
  POLL_INTERVAL_MS,
  pollIntervalLabel,
  readObserverConfig,
  releaseRuntimeOwner,
  resolveLocalCollectSince,
  runtimeKindLabel,
  saveConfig,
  setupClaudeHook,
  setupCodexHook,
  syncAll,
  SyncProgressTracker,
  collectWrittenBuckets,
  syncLogPath,
  touchStatsSince,
  watchRuntimeSignals,
  watchSyncSignals,
  writeSyncDone,
  maybeUploadAfterSync,
  uploadToServer,
  kickBackfillDrain,
  stopBackfillDrain,
  drainBackfillUntilIdle,
  resolvePricingRefreshConfig,
  DEFAULT_PRICING_FIRST_FETCH_TIMEOUT_MS,
  startPricingRefresh,
  runDoctorDiagnostics,
  type AggregateCache,
  type SyncResult,
  type TudConfig,
} from '@juejin-opensource/jusage-core';
import { installSubscriptionProxyTransport } from '@juejin-opensource/jusage-core/subscription/system-proxy';

import {
  DEFAULT_HOST,
  formatListenUrl,
  isWildcardListenHost,
  formatUploadTokenStatus,
  parseArgs,
  printHelp,
  resolveDaysAgo,
  resolveSyncSource,
} from './args.js';
import { printDoctorReport } from './doctor.js';
import { cmdServiceStart, cmdServiceStatus, cmdServiceStop } from './service.js';

export { parseArgs } from './args.js';

const __dirname = dirname(fileURLToPath(import.meta.url));

let server: Server | null = null;
let pollTimer: ReturnType<typeof setTimeout> | null = null;
let syncWatcherStop: (() => void) | null = null;
let pricingRefreshStop: (() => void) | null = null;
let runSyncFn: ((reason: string, source?: string) => Promise<SyncResult[]>) | null =
  null;
let runtime: {
  dir: string;
  config: TudConfig;
  bucketStore: BucketStore;
  aggregateCache?: AggregateCache;
} | null = null;
let runtimeDataDir: string | null = null;
/** True only when this process wrote `tud.pid` as sync/upload owner. */
let ownedPid = false;
let runtimeRole: 'owner' | 'observer' = 'owner';

async function startPricingOverlayRefresh(
  dir: string,
  config: TudConfig,
): Promise<void> {
  pricingRefreshStop?.();
  pricingRefreshStop = null;
  const { url } = resolvePricingRefreshConfig({
    url: config.pricing?.url,
    ttlMs: config.pricing?.ttlMs,
  });
  if (!url) return;
  const handle = startPricingRefresh({
    url,
    dataDir: dir,
    firstFetchTimeoutMs: DEFAULT_PRICING_FIRST_FETCH_TIMEOUT_MS,
    onUpdate: () => {
      const current = runtime;
      if (!current) return;
      void current.aggregateCache
        ?.rebuildFromRows(current.bucketStore.getRows())
        .catch((err) => {
          console.warn(
            '定价覆盖层刷新后重建缓存失败:',
            err instanceof Error ? err.message : err,
          );
        });
    },
    onError: (err) => {
      console.warn(
        '定价表远程刷新失败（继续用内置/上次覆盖）:',
        err instanceof Error ? err.message : err,
      );
    },
  });
  pricingRefreshStop = handle;
  console.log(`定价覆盖层: ${url}（启动时拉取一次）`);
  await handle.ready;
}

function resolveDashboardDir(): string {
  return join(__dirname, 'dashboard');
}

function resolveCliBinPath(): string {
  return fileURLToPath(new URL('../bin/jusage.js', import.meta.url));
}

async function refreshRuntimeFromDisk(
  results?: SyncResult[],
): Promise<void> {
  if (!runtime) return;
  try {
    const { config } = await loadConfig(runtime.dir);
    runtime.config = config;
    if (results) {
      const written = collectWrittenBuckets(results);
      if (written.length > 0) {
        runtime.bucketStore.apply(written);
      }
      await runtime.aggregateCache?.onBucketsChanged(
        runtime.bucketStore.getRows(),
        written,
      );
      await appendJsonLog(syncLogPath(runtime.dir), {
        event: 'bucket_apply',
        written: written.length,
        statsSince: config.statsSince,
        localCollectSince: resolveLocalCollectSince(config),
        lastSyncAt: config.lastSyncAt,
      });
      return;
    }
    await runtime.bucketStore.refresh(
      runtime.dir,
      resolveLocalCollectSince(config),
    );
    await runtime.aggregateCache?.rebuildFromRows(runtime.bucketStore.getRows());
    await appendJsonLog(syncLogPath(runtime.dir), {
      event: 'bucket_refresh',
      statsSince: config.statsSince,
      localCollectSince: resolveLocalCollectSince(config),
      lastSyncAt: config.lastSyncAt,
    });
  } catch (err) {
    await appendJsonLog(syncLogPath(runtime.dir), {
      event: 'bucket_refresh_error',
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

async function cmdStart(portArg?: number, hostArg?: string, daysAgo?: number): Promise<void> {
  const dir = DEFAULT_DATA_DIR;
  // Resolve ownership before any config initialization, migrations or hook setup.
  const claim = await claimRuntimeOwner(dir, { kind: 'cli' });
  if (claim.role === 'observer' && claim.ownerKind === 'cli') {
    throw new Error(
      `服务已在运行（CLI pid ${claim.ownerPid}），请先 jusage service stop 或结束该进程`,
    );
  }

  const isObserver = claim.role === 'observer';
  runtimeRole = claim.role;
  ownedPid = !isObserver;
  runtimeDataDir = dir;
  const config = isObserver ? await readObserverConfig(dir) : (await loadConfig(dir)).config;
  const port = portArg ?? config.serverPort ?? DEFAULT_PORT;
  const host = hostArg ?? config.serverHost ?? DEFAULT_HOST;

  if (!isObserver) {
    await touchStatsSince(dir, config, daysAgo != null ? { daysAgo } : undefined);
    config.serverPort = port;
    config.serverHost = host;
    await saveConfig(dir, config);
  }

  console.log(`设备 UUID: ${config.deviceId}`);
  console.log(
    `上报 Token: ${formatUploadTokenStatus(config.deviceId, config.juejin.token)}`,
  );
  console.log(`云端地址: ${config.juejin.apiUrl}`);
  console.log(`云端同步: ${config.juejin.enabled ? '已开启' : '未开启'}`);

  if (isObserver) {
    console.log(
      `\n◎ 观察模式：${runtimeKindLabel(claim.ownerKind)} (pid ${claim.ownerPid}) 负责同步/上报`,
    );
    console.log('  本进程只提供面板读数，不抢占 runtime、不轮询、不上报\n');
  }

  let claudeHookOk = false;
  let codexHookOk = false;
  let refreshed = config;
  if (isObserver) {
    loadCachedPricingOverlay(dir);
  } else {
    ({ hookOk: claudeHookOk } = await setupClaudeHook(dir));
    ({ hookOk: codexHookOk } = await setupCodexHook(dir));
    if (!claudeHookOk) {
      console.warn(`⚠ Claude Hook 未注册成功，将使用定时轮询（${pollIntervalLabel()}）同步`);
    }
    if (!codexHookOk) {
      console.warn(`⚠ Codex Hook 未注册成功，将使用定时轮询（${pollIntervalLabel()}）同步`);
    }
    refreshed = (await loadConfig(dir)).config;
    await startPricingOverlayRefresh(dir, refreshed);
  }

  const bucketStore = new BucketStore();
  await bucketStore.reload(dir, resolveLocalCollectSince(refreshed));
  // The observer reads the desktop queue directly, without persisting sealed days.
  const aggregateCache = isObserver ? undefined : await createAggregateCache(dir, bucketStore.getRows());
  runtime = { dir, config: refreshed, bucketStore, aggregateCache };
  // Live round progress for the loading UI (`tud-sync-progress`).
  const syncProgress = new SyncProgressTracker();

  // Idle rounds back off 1min → 2min → 5min; hook/manual activity re-arms at 1min.
  const pollBackoff = createPollBackoff();
  let reArmPoll: (() => void) | null = null;
  const resetPollBackoffToFast = () => {
    const wasSlow = pollBackoff.currentDelayMs() > POLL_INTERVAL_MS;
    pollBackoff.reset();
    if (wasSlow) reArmPoll?.();
  };

  if (isObserver) {
    // Never run the owner's reload path: it migrates config and persists cache/logs.
    // Serialize desktop notifications so a slow read cannot restore older rows.
    let pending = Promise.resolve();
    syncWatcherStop = watchSyncSignals(dir, () => {
      pending = pending.then(async () => {
        const next = await readObserverConfig(dir);
        await bucketStore.reload(dir, resolveLocalCollectSince(next));
        if (!runtime) return;
        runtime.config = next;
        loadCachedPricingOverlay(dir);
      }).catch(err => console.warn('观察面板读取失败:', err.message));
      return pending;
    }, 400, 'sync.done');
    runSyncFn = null;
  } else {
    const applyAfterSync = createApplyAfterSync({
      getBucketStore: () => runtime!.bucketStore,
      getAggregateCache: () => runtime?.aggregateCache,
    });
    const { stop, runSync } = watchRuntimeSignals({
      dataDir: dir,
      getConfig: () => runtime!.config,
      setConfig: (next: TudConfig) => {
        if (runtime) runtime.config = next;
      },
      refreshFromDisk: async (results, opts) => {
        // Non-quiet result delivery means a hook/manual sync ran: user active.
        if (results && results.length > 0 && !opts?.quiet) {
          resetPollBackoffToFast();
        }
        if (!results) {
          await refreshRuntimeFromDisk();
          return;
        }
        await applyAfterSync(results, opts);
      },
      isOwner: () => runtimeRole === 'owner',
      loadConfig,
      progressTracker: syncProgress,
    });
    syncWatcherStop = stop;
    runSyncFn = runSync;
  }

  const getConfig = () => runtime!.config;

  const app = createLocalApiApp({
    dataDir: dir,
    readOnly: isObserver,
    getConfig,
    bucketStore,
    aggregateCache,
    runSyncViaRunner: runSyncFn
      ? (reason, source) => runSyncFn!(reason, source)
      : undefined,
    getHookStatus: () => getHookStatus(dir),
    getSyncProgress: () => syncProgress.snapshot(),
    onConfigChange: (next) => {
      if (runtime) runtime.config = next;
    },
  });

  const httpServer = createHttpServer({
    honoApp: app,
    staticDir: resolveDashboardDir(),
    host,
    port,
  });

  const { port: actualPort } = await listenServer(httpServer, host, port);
  server = httpServer;

  if (!isObserver) {
    // Schedule next poll only after the previous one settles (avoid overlap).
    const scheduleNextPoll = (delayMs = pollBackoff.currentDelayMs()) => {
      if (pollTimer) clearTimeout(pollTimer);
      pollTimer = null;
      if (!runtime || runtimeRole !== 'owner' || !runSyncFn) return;
      pollTimer = setTimeout(() => {
        void (async () => {
          let nextDelayMs = pollBackoff.currentDelayMs();
          try {
            if (!runtime || runtimeRole !== 'owner' || !runSyncFn) return;
            const results = await runSyncFn('poll');
            const wroteAny = results.some((r) => r.writtenBuckets.length > 0);
            nextDelayMs = pollBackoff.noteRound(wroteAny);
          } catch (err) {
            console.error(
              '轮询同步失败:',
              err instanceof Error ? err.message : err,
            );
          } finally {
            scheduleNextPoll(nextDelayMs);
          }
        })();
      }, delayMs);
    };
    reArmPoll = () => scheduleNextPoll();

    console.log('后台同步 Claude / Codex / Cursor 数据…');
    kickBackfillDrain(dir, () => runtime!.config);
    void runSyncFn?.('startup')
      .catch((err) => {
        console.error('启动同步失败:', err instanceof Error ? err.message : err);
      })
      .finally(scheduleNextPoll);
  }

  const url = formatListenUrl(host, actualPort);
  console.log(`\n✓ Juejin Usage 已启动${isObserver ? '（观察模式）' : ''}`);
  console.log(`  面板: ${url}`);
  if (isWildcardListenHost(host)) {
    console.log(`  监听: ${host}:${actualPort}（局域网可访问）`);
  }
  console.log(`  数据: ${dir}`);
  console.log(`  调试日志: ${join(dir, 'logs')}`);
  if (isObserver) {
    console.log('  同步/上报: 由桌面端负责');
  } else {
    console.log(`  Claude Hook: ${claudeHookOk ? '已注册' : '轮询模式'}`);
    console.log(`  Codex Hook: ${codexHookOk ? '已注册' : '轮询模式'}`);
  }
  console.log(`\n按 Ctrl+C 停止\n`);
}

async function assertDesktopNotRunning(): Promise<void> {
  if ((await getRunningOwner())?.kind === 'desktop') {
    throw new Error('桌面端正在负责同步和上报，请在桌面端操作');
  }
}

async function cmdSync(source?: string): Promise<void> {
  // Reject unknown sources before touching config/log/lastSync state, so a
  // typo exits non-zero instead of refreshing "上次同步" with zero work done.
  const filter = resolveSyncSource(source);
  await assertDesktopNotRunning();
  const { dir, config } = await loadConfig();
  await touchStatsSince(dir, config);
  const scope = filter ?? 'all';
  const started = Date.now();
  const logPath = syncLogPath(dir);

  await appendJsonLog(logPath, { event: 'start', source: scope });

  try {
    const results = await syncAll(dir, config, filter);
    await writeSyncDone(dir);
    await maybeUploadAfterSync(dir, config, collectWrittenBuckets(results));
    await appendJsonLog(logPath, {
      event: 'done',
      source: scope,
      durationMs: Date.now() - started,
      results: results.map((r) => ({
        source: r.source,
        eventsParsed: r.eventsParsed,
        bucketsWritten: r.bucketsWritten,
        filesProcessed: r.filesProcessed,
        ...(r.skipped ? { skipped: true } : {}),
        ...(r.error ? { error: r.error } : {}),
      })),
    });
    for (const r of results) {
      if (r.skipped) {
        console.log(`${r.source}: 跳过（${r.error ?? '无数据'}）`);
        continue;
      }
      console.log(
        `${r.source}: ${r.eventsParsed} 条消息, ${r.bucketsWritten} 个桶写入, ${r.filesProcessed} 个文件`,
      );
    }
  } catch (err) {
    await appendJsonLog(logPath, {
      event: 'error',
      source: scope,
      durationMs: Date.now() - started,
      error: err instanceof Error ? err.message : String(err),
    });
    throw err;
  }
}

async function cmdStatus(): Promise<void> {
  const dir = DEFAULT_DATA_DIR;
  const owner = await getRunningOwner(dir);
  const config = owner?.kind === 'desktop' ? await readObserverConfig(dir) : (await loadConfig(dir)).config;
  const hooks = await getHookStatus(dir);
  const panelUp = server != null;
  const port = config.serverPort || DEFAULT_PORT;
  const host = config.serverHost || DEFAULT_HOST;

  if (owner != null) {
    console.log(
      `Runtime: ${runtimeKindLabel(owner.kind)} pid ${owner.pid}（同步/上报）`,
    );
  } else {
    console.log('Runtime: 未运行');
  }
  if (panelUp) {
    console.log(
      `本进程面板: 运行中${runtimeRole === 'observer' ? '（观察模式，只读）' : ''}`,
    );
  }
  console.log(`面板: ${formatListenUrl(host, port)}`);
  console.log(`数据目录: ${dir}`);
  console.log(`设备 UUID: ${config.deviceId}`);
  console.log(
    `上报 Token: ${formatUploadTokenStatus(config.deviceId, config.juejin.token)}`,
  );
  console.log(`statsSince: ${config.statsSince}`);
  console.log(`上次同步: ${config.lastSyncAt ?? '从未'}`);
  console.log(`Claude Hook: ${hooks.claude ? 'active' : 'poll 模式'}`);
  console.log(`Codex Hook: ${hooks.codex ? 'active' : 'poll 模式'}`);
  console.log(`Cursor: 轮询模式（无 Hook）`);
  console.log(`云端同步: ${config.juejin.enabled ? '已开启' : '未开启'} → ${config.juejin.apiUrl}`);
  console.log(`上次上报: ${config.lastUploadAt ?? '从未'}`);
  console.log(`调试日志: ${join(dir, 'logs')}`);
}

async function cmdDoctor(port?: number): Promise<void> {
  const observer = (await getRunningOwner())?.kind === 'desktop';
  const report = await runDoctorDiagnostics({
    port,
    config: observer ? await readObserverConfig(DEFAULT_DATA_DIR) : undefined,
  });
  printDoctorReport(report);
}

async function cmdUpload(force = false, reconcile = false): Promise<void> {
  await assertDesktopNotRunning();
  const { dir, config } = await loadConfig();
  await touchStatsSince(dir, config);
  const result = await uploadToServer(dir, config, {
    force,
    fullScan: true,
    reconcile,
    skipDrain: true,
  });
  await drainBackfillUntilIdle(dir, config);

  if (result === null && !force && !config.juejin.enabled) {
    console.log('云端同步未开启（config.juejin.enabled = false）');
    console.log('使用 --force 可强制上报');
    return;
  }

  if (!result || (result.uploaded === 0 && !(result.backfillEnqueued))) {
    console.log('无新数据需上报');
    return;
  }

  console.log(
    `上报完成: ${result.uploaded} 条即时事件, ${result.requestCount} 个请求, accepted=${result.accepted}, duplicate=${result.duplicate}` +
      (result.backfillEnqueued
        ? `, 补报入队 ${result.backfillEnqueued} 条`
        : ''),
  );
}

async function cmdStop(): Promise<void> {
  if (pricingRefreshStop) {
    pricingRefreshStop();
    pricingRefreshStop = null;
  }
  if (syncWatcherStop) {
    syncWatcherStop();
    syncWatcherStop = null;
  }
  runSyncFn = null;
  stopBackfillDrain();
  if (pollTimer) clearTimeout(pollTimer);
  pollTimer = null;
  if (server) {
    await new Promise<void>((resolve) => server!.close(() => resolve()));
    server = null;
  }
  const wasObserver = runtimeRole === 'observer';
  if (ownedPid && runtimeDataDir) {
    await releaseRuntimeOwner(runtimeDataDir);
  }
  ownedPid = false;
  runtimeDataDir = null;
  runtime = null;
  runtimeRole = 'owner';
  console.log(wasObserver ? '观察面板已停止' : '服务已停止');
}

async function cmdService(
  action: string | undefined,
  daysAgo?: number,
  listen?: { port?: number; host?: string },
): Promise<void> {
  const cliBinPath = resolveCliBinPath();
  switch (action) {
    case 'start':
      await cmdServiceStart(cliBinPath, daysAgo, listen);
      break;
    case 'stop':
      await cmdServiceStop();
      break;
    case 'status':
      await cmdServiceStatus();
      break;
    default:
      console.error('用法: jusage service <start|stop|status>');
      process.exit(1);
  }
}

async function main(): Promise<void> {
  const { command, serviceAction, port, host, source, force, reconcile, days } = parseArgs(process.argv);
  // Subscription readers run in this process; let them use the system proxy.
  installSubscriptionProxyTransport();

  try {
    const daysAgo = resolveDaysAgo(days);
    switch (command) {
      case "login":
      case "annual":
        await assertDesktopNotRunning();
        if (command === "login") await login();
        else await annual();
        break;
      case 'help':
        printHelp();
        break;
      case 'start':
        await cmdStart(port, host, daysAgo);
        break;
      case 'sync':
        await cmdSync(source);
        break;
      case 'status':
        await cmdStatus();
        break;
      case 'doctor':
        await cmdDoctor(port);
        break;
      case 'upload':
        await cmdUpload(force, reconcile);
        break;
      case 'stop':
        await cmdStop();
        break;
      case 'service':
        await cmdService(serviceAction, daysAgo, { port, host });
        break;
      default:
        console.error(`未知命令: ${command}`);
        console.error('使用 jusage --help 查看可用命令');
        process.exit(1);
    }
  } catch (err) {
    if (ownedPid && runtimeDataDir) await releaseRuntimeOwner(runtimeDataDir);
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  }
}

async function shutdownFromSignal(): Promise<void> {
  await cmdStop();
  process.exit(0);
}

process.on('SIGINT', () => {
  void shutdownFromSignal();
});
process.on('SIGTERM', () => {
  void shutdownFromSignal();
});

main();
