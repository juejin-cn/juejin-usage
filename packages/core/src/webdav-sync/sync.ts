import { createHash, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, rename, rm, unlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { saveConfig } from '../config.js';
import { dedupeBuckets, listQueueMonths, readJsonlFile } from '../queue/index.js';
import { queueDir } from '../paths.js';
import type { QueueBucket, TudConfig } from '../types.js';
import {
  ensureWebDavDirectory,
  getWebDavText,
  isValidWebDavUrl,
  listWebDavDirectory,
  normalizeRemotePath,
  putWebDavText,
} from './client.js';
import {
  MONTH_FILE_RE,
  SAFE_DEVICE_ID_RE,
  webDavDeviceDir,
  webDavDevicesDir,
  webDavRootDir,
  webDavStatePath,
} from './merge.js';
import type {
  WebDavConfig,
  WebDavConfigView,
  WebDavRemoteDeviceMeta,
  WebDavRemoteDeviceSummary,
  WebDavSyncResult,
  WebDavSyncState,
} from './types.js';

export const DEFAULT_WEBDAV_REMOTE_PATH = 'tally-usage';
export const DEFAULT_WEBDAV_INTERVAL_MINUTES = 10;

function sha256Hex(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

async function writeFileAtomic(filePath: string, content: string): Promise<void> {
  await mkdir(dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${randomUUID()}.tmp`;
  try {
    await writeFile(tmp, content, 'utf8');
    await rename(tmp, filePath);
  } finally {
    await unlink(tmp).catch(() => undefined);
  }
}

export function normalizeWebDavConfig(
  raw: Partial<WebDavConfig> | undefined,
  fallbackHostname: string,
): WebDavConfig {
  const intervalRaw = Number(raw?.intervalMinutes);
  const intervalMinutes =
    Number.isFinite(intervalRaw) && intervalRaw >= 1
      ? Math.min(1440, Math.round(intervalRaw))
      : DEFAULT_WEBDAV_INTERVAL_MINUTES;

  return {
    enabled: Boolean(raw?.enabled),
    url: (raw?.url ?? '').trim(),
    remotePath: normalizeRemotePath(raw?.remotePath ?? DEFAULT_WEBDAV_REMOTE_PATH),
    username: (raw?.username ?? '').trim(),
    password: raw?.password ?? '',
    autoSync: raw?.autoSync !== false,
    intervalMinutes,
    deviceName: raw?.deviceName?.trim() || fallbackHostname,
    lastSyncAt: raw?.lastSyncAt ?? null,
    lastSyncError: raw?.lastSyncError ?? null,
    lastSyncedDevices: raw?.lastSyncedDevices ?? 0,
  };
}

export function emptyWebDavState(): WebDavSyncState {
  return {
    schemaVersion: 1,
    lastSyncAt: null,
    lastError: null,
    pushedHashes: {},
    metaPushedHash: null,
    pulledHashes: {},
    remoteDevices: {},
  };
}

export async function loadWebDavState(dataDir: string): Promise<WebDavSyncState> {
  const path = webDavStatePath(dataDir);
  if (!existsSync(path)) return emptyWebDavState();
  try {
    const parsed = JSON.parse(await readFile(path, 'utf8')) as Partial<WebDavSyncState>;
    return {
      schemaVersion: 1,
      lastSyncAt: typeof parsed.lastSyncAt === 'string' ? parsed.lastSyncAt : null,
      lastError: typeof parsed.lastError === 'string' ? parsed.lastError : null,
      pushedHashes:
        parsed.pushedHashes && typeof parsed.pushedHashes === 'object'
          ? parsed.pushedHashes
          : {},
      metaPushedHash:
        typeof parsed.metaPushedHash === 'string' ? parsed.metaPushedHash : null,
      pulledHashes:
        parsed.pulledHashes && typeof parsed.pulledHashes === 'object'
          ? parsed.pulledHashes
          : {},
      remoteDevices:
        parsed.remoteDevices && typeof parsed.remoteDevices === 'object'
          ? parsed.remoteDevices
          : {},
    };
  } catch {
    return emptyWebDavState();
  }
}

export async function saveWebDavState(
  dataDir: string,
  state: WebDavSyncState,
): Promise<void> {
  await mkdir(webDavRootDir(dataDir), { recursive: true });
  await writeFileAtomic(webDavStatePath(dataDir), `${JSON.stringify(state, null, 2)}\n`);
}

export function toWebDavConfigView(
  config: TudConfig,
  state: WebDavSyncState,
): WebDavConfigView {
  const cfg = normalizeWebDavConfig(config.webdav, config.hostname);
  const remoteDevices = Object.values(state.remoteDevices).sort((a, b) =>
    (b.updatedAt ?? '').localeCompare(a.updatedAt ?? ''),
  );
  return {
    enabled: cfg.enabled,
    url: cfg.url,
    remotePath: cfg.remotePath,
    username: cfg.username,
    hasPassword: Boolean(cfg.password),
    autoSync: cfg.autoSync,
    intervalMinutes: cfg.intervalMinutes,
    deviceId: config.deviceId,
    deviceName: cfg.deviceName || config.hostname,
    lastSyncAt: cfg.lastSyncAt ?? state.lastSyncAt,
    lastSyncError: cfg.lastSyncError ?? state.lastError,
    remoteDevices,
  };
}

function serializeMonthBuckets(rows: QueueBucket[]): string {
  const compact = dedupeBuckets(rows).sort((a, b) => {
    if (a.hour_start !== b.hour_start) return a.hour_start.localeCompare(b.hour_start);
    if (a.source !== b.source) return a.source.localeCompare(b.source);
    if (a.model !== b.model) return a.model.localeCompare(b.model);
    return a.project.localeCompare(b.project);
  });
  if (compact.length === 0) return '';
  return compact.map((row) => JSON.stringify(row)).join('\n') + '\n';
}

const syncLocks = new Map<string, Promise<unknown>>();

async function withSyncLock<T>(dataDir: string, fn: () => Promise<T>): Promise<T> {
  const prev = syncLocks.get(dataDir) ?? Promise.resolve();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  syncLocks.set(
    dataDir,
    prev.then(
      () => gate,
      () => gate,
    ),
  );
  await prev.catch(() => undefined);
  try {
    return await fn();
  } finally {
    release();
  }
}

export interface SyncWebDavOptions {
  /** Force upload/check even if hashes appear unchanged or autoSync is off. */
  force?: boolean;
  /** Injectable fetch for unit tests. */
  fetchFn?: typeof fetch;
  /** Persist updated lastSyncAt / lastSyncError back into config.json. */
  persistConfig?: boolean;
  onConfigUpdated?: (config: TudConfig) => void;
}

export async function syncWebDav(
  dataDir: string,
  config: TudConfig,
  options: SyncWebDavOptions = {},
): Promise<WebDavSyncResult> {
  return withSyncLock(dataDir, async () => {
    const fetchFn = options.fetchFn ?? fetch;
    const cfg = normalizeWebDavConfig(config.webdav, config.hostname);
    const nowIso = new Date().toISOString();

    if (!cfg.enabled && !options.force) {
      return {
        ok: true,
        skipped: true,
        reason: 'WebDAV 同步未启用',
        pushedMonths: [],
        pulledMonths: [],
        remoteDevices: [],
        remoteChanged: false,
        syncedAt: nowIso,
      };
    }

    if (!cfg.url || !isValidWebDavUrl(cfg.url)) {
      return {
        ok: false,
        skipped: true,
        reason: '未配置有效的 WebDAV 地址',
        pushedMonths: [],
        pulledMonths: [],
        remoteDevices: [],
        remoteChanged: false,
        syncedAt: nowIso,
        error: '未配置有效的 WebDAV 地址',
      };
    }

    const ownDeviceId = config.deviceId.trim();
    if (!SAFE_DEVICE_ID_RE.test(ownDeviceId)) {
      throw new Error(`Invalid local deviceId: ${ownDeviceId}`);
    }

    const state = await loadWebDavState(dataDir);
    const pushedMonths: string[] = [];
    const pulledMonths: Array<{ deviceId: string; month: string }> = [];
    let remoteChanged = false;

    try {
      // 1. Ensure remote directories exist: <remotePath>/devices/<ownDeviceId>/
      await ensureWebDavDirectory(cfg, ['devices', ownDeviceId], fetchFn);

      // 2. PUSH own device's compacted monthly JSONL files
      const localMonths = await listQueueMonths(dataDir);
      const monthMeta: WebDavRemoteDeviceMeta['months'] = {};

      for (const month of localMonths) {
        if (!/^\d{4}-\d{2}$/.test(month)) continue;
        const rows = await readJsonlFile(join(queueDir(dataDir), `${month}.jsonl`));
        const compact = dedupeBuckets(rows);
        const content = serializeMonthBuckets(compact);
        if (!content) continue;

        const hash = sha256Hex(content);
        monthMeta[month] = {
          sha256: hash,
          rows: compact.length,
          bytes: Buffer.byteLength(content, 'utf8'),
          updatedAt: nowIso,
        };

        if (options.force || state.pushedHashes[month] !== hash) {
          await putWebDavText(
            cfg,
            ['devices', ownDeviceId, `${month}.jsonl`],
            content,
            'application/x-ndjson; charset=utf-8',
            fetchFn,
          );
          state.pushedHashes[month] = hash;
          pushedMonths.push(month);
        }
      }

      const ownMeta: WebDavRemoteDeviceMeta = {
        schemaVersion: 1,
        deviceId: ownDeviceId,
        deviceName: cfg.deviceName || config.hostname,
        hostname: config.hostname,
        updatedAt: nowIso,
        months: monthMeta,
      };
      const metaSignature = sha256Hex(
        JSON.stringify({
          deviceName: ownMeta.deviceName,
          hostname: ownMeta.hostname,
          months: Object.fromEntries(
            Object.entries(monthMeta).map(([m, v]) => [m, v.sha256]),
          ),
        }),
      );
      if (options.force || pushedMonths.length > 0 || state.metaPushedHash !== metaSignature) {
        await putWebDavText(
          cfg,
          ['devices', ownDeviceId, 'meta.json'],
          `${JSON.stringify(ownMeta, null, 2)}\n`,
          'application/json; charset=utf-8',
          fetchFn,
        );
        state.metaPushedHash = metaSignature;
      }

      // 3. PULL other devices' monthly shards
      const deviceEntries = await listWebDavDirectory(cfg, ['devices'], fetchFn);
      const activeRemoteIds = new Set<string>();
      const nextRemoteDevices: Record<string, WebDavRemoteDeviceSummary> = {};

      for (const entry of deviceEntries) {
        if (!entry.isCollection) continue;
        const remoteId = entry.name;
        if (!SAFE_DEVICE_ID_RE.test(remoteId) || remoteId === ownDeviceId) continue;
        activeRemoteIds.add(remoteId);

        const prevPulled = state.pulledHashes[remoteId] ?? {};
        const nextPulled: Record<string, string> = {};
        const localRemoteDir = webDavDeviceDir(dataDir, remoteId);
        await mkdir(localRemoteDir, { recursive: true });

        // Try reading meta.json first for fast hash-based incremental diff
        let remoteMeta: WebDavRemoteDeviceMeta | null = null;
        const metaRes = await getWebDavText(
          cfg,
          ['devices', remoteId, 'meta.json'],
          fetchFn,
        );
        if (metaRes.text) {
          try {
            const parsed = JSON.parse(metaRes.text) as Partial<WebDavRemoteDeviceMeta>;
            if (parsed && parsed.months && typeof parsed.months === 'object') {
              remoteMeta = {
                schemaVersion: 1,
                deviceId: remoteId,
                deviceName:
                  typeof parsed.deviceName === 'string' && parsed.deviceName.trim()
                    ? parsed.deviceName.trim()
                    : remoteId.slice(0, 8),
                hostname: typeof parsed.hostname === 'string' ? parsed.hostname : '',
                updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : nowIso,
                months: parsed.months,
              };
            }
          } catch {
            remoteMeta = null;
          }
        }

        const expectedFiles = new Set<string>();
        let totalRows = 0;

        if (remoteMeta) {
          for (const [month, info] of Object.entries(remoteMeta.months)) {
            if (!/^\d{4}-\d{2}$/.test(month) || !info?.sha256) continue;
            const fileName = `${month}.jsonl`;
            expectedFiles.add(fileName);
            totalRows += Number.isFinite(info.rows) ? info.rows : 0;
            const localFile = join(localRemoteDir, fileName);

            if (!options.force && prevPulled[month] === info.sha256 && existsSync(localFile)) {
              nextPulled[month] = info.sha256;
              continue;
            }

            const fileRes = await getWebDavText(
              cfg,
              ['devices', remoteId, fileName],
              fetchFn,
            );
            if (fileRes.text !== null) {
              await writeFileAtomic(localFile, fileRes.text);
              nextPulled[month] = info.sha256;
              pulledMonths.push({ deviceId: remoteId, month });
              remoteChanged = true;
            }
          }

          nextRemoteDevices[remoteId] = {
            deviceId: remoteId,
            deviceName: remoteMeta.deviceName,
            hostname: remoteMeta.hostname,
            updatedAt: remoteMeta.updatedAt,
            monthCount: expectedFiles.size,
            totalRows,
          };
        } else {
          // Fallback: enumerate *.jsonl directly if meta.json is absent
          const files = await listWebDavDirectory(cfg, ['devices', remoteId], fetchFn);
          for (const file of files) {
            if (file.isCollection) continue;
            const m = MONTH_FILE_RE.exec(file.name);
            if (!m) continue;
            const month = m[1]!;
            expectedFiles.add(file.name);
            const marker = file.etag || file.lastModified || '';
            const localFile = join(localRemoteDir, file.name);
            if (!options.force && marker && prevPulled[month] === marker && existsSync(localFile)) {
              nextPulled[month] = marker;
              continue;
            }
            const fileRes = await getWebDavText(
              cfg,
              ['devices', remoteId, file.name],
              fetchFn,
            );
            if (fileRes.text !== null) {
              await writeFileAtomic(localFile, fileRes.text);
              nextPulled[month] = marker || sha256Hex(fileRes.text);
              pulledMonths.push({ deviceId: remoteId, month });
              remoteChanged = true;
            }
          }

          nextRemoteDevices[remoteId] = {
            deviceId: remoteId,
            deviceName: remoteId.slice(0, 8),
            hostname: '',
            updatedAt: null,
            monthCount: expectedFiles.size,
            totalRows: 0,
          };
        }

        // Remove stale local month files for this remote device
        const existingLocalFiles = await readdir(localRemoteDir).catch(() => [] as string[]);
        for (const existing of existingLocalFiles) {
          if (MONTH_FILE_RE.test(existing) && !expectedFiles.has(existing)) {
            await unlink(join(localRemoteDir, existing)).catch(() => undefined);
            remoteChanged = true;
          }
        }

        state.pulledHashes[remoteId] = nextPulled;
      }

      // Clean up local cached folders for devices removed from WebDAV
      const localDevicesRoot = webDavDevicesDir(dataDir);
      if (existsSync(localDevicesRoot)) {
        const cachedDirs = await readdir(localDevicesRoot, { withFileTypes: true }).catch(() => []);
        for (const dir of cachedDirs) {
          if (!dir.isDirectory()) continue;
          if (!activeRemoteIds.has(dir.name)) {
            await rm(join(localDevicesRoot, dir.name), { recursive: true, force: true }).catch(
              () => undefined,
            );
            delete state.pulledHashes[dir.name];
            remoteChanged = true;
          }
        }
      }

      state.remoteDevices = nextRemoteDevices;
      state.lastSyncAt = nowIso;
      state.lastError = null;
      await saveWebDavState(dataDir, state);

      const nextWebDavConfig: WebDavConfig = {
        ...cfg,
        lastSyncAt: nowIso,
        lastSyncError: null,
        lastSyncedDevices: Object.keys(nextRemoteDevices).length,
      };
      config.webdav = nextWebDavConfig;
      if (options.persistConfig !== false) {
        await saveConfig(dataDir, config);
        options.onConfigUpdated?.(config);
      }

      return {
        ok: true,
        pushedMonths,
        pulledMonths,
        remoteDevices: Object.values(nextRemoteDevices),
        remoteChanged,
        syncedAt: nowIso,
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      state.lastError = message;
      await saveWebDavState(dataDir, state).catch(() => undefined);
      config.webdav = {
        ...cfg,
        lastSyncError: message,
      };
      if (options.persistConfig !== false) {
        await saveConfig(dataDir, config).catch(() => undefined);
        options.onConfigUpdated?.(config);
      }
      return {
        ok: false,
        pushedMonths,
        pulledMonths,
        remoteDevices: Object.values(state.remoteDevices),
        remoteChanged,
        syncedAt: nowIso,
        error: message,
      };
    }
  });
}

/**
 * Throttled background WebDAV sync invoked after local usage collection.
 */
export async function maybeWebDavSyncAfterLocalSync(
  dataDir: string,
  config: TudConfig,
  options?: { force?: boolean; fetchFn?: typeof fetch; onConfigUpdated?: (cfg: TudConfig) => void },
): Promise<WebDavSyncResult> {
  const cfg = normalizeWebDavConfig(config.webdav, config.hostname);
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();

  if (!cfg.enabled || !cfg.autoSync || !cfg.url) {
    return {
      ok: true,
      skipped: true,
      reason: 'autoSync disabled',
      pushedMonths: [],
      pulledMonths: [],
      remoteDevices: [],
      remoteChanged: false,
      syncedAt: nowIso,
    };
  }

  if (!options?.force && cfg.lastSyncAt) {
    const lastMs = Date.parse(cfg.lastSyncAt);
    const minIntervalMs = cfg.intervalMinutes * 60_000;
    if (Number.isFinite(lastMs) && nowMs - lastMs < minIntervalMs) {
      return {
        ok: true,
        skipped: true,
        reason: 'throttled',
        pushedMonths: [],
        pulledMonths: [],
        remoteDevices: [],
        remoteChanged: false,
        syncedAt: nowIso,
      };
    }
  }

  return syncWebDav(dataDir, config, {
    force: options?.force,
    fetchFn: options?.fetchFn,
    onConfigUpdated: options?.onConfigUpdated,
  });
}
