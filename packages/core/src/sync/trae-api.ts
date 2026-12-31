import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { localEvidence } from '../local-metrics.js';
import {
  hasTraeStorage,
  readTraeAccount,
  TRAE_CN_USAGE_COLLECTOR,
  TRAE_USAGE_COLLECTOR,
  type TraeAccountRegion,
} from '../parsers/trae-account.js';
import { fetchTraeUsage } from '../parsers/trae-usage.js';
import { appendBuckets, loadBucketsForRange } from '../queue/index.js';
import { bucketKey } from '../queue/keys.js';
import type { QueueBucket } from '../types.js';
import type { SyncResult } from './index.js';

type TraeRegionConfig = {
  /** Sync state file relative to the data dir (kept outside parser cursors). */
  stateFile: string;
  /** Collectors superseded by the official snapshot for this edition. */
  replacedCollectors: readonly string[];
  notSignedIn: string;
  expired: string;
  cacheWriteUnverified: string;
  unavailable: string;
};

const TRAE_REGIONS: Record<TraeAccountRegion, TraeRegionConfig> = {
  global: {
    stateFile: 'trae-usage-state.json',
    replacedCollectors: [TRAE_USAGE_COLLECTOR, 'trae-ide', ''],
    notSignedIn: 'Trae 国际版未登录，请打开 Trae 后登录；官网用量与数据库密钥无关。',
    expired: 'Trae 国际版登录已过期，请在 Trae 中重新登录。',
    cacheWriteUnverified: 'Trae 返回了尚未验证的缓存 Token 口径，已保留上次用量。',
    unavailable: '暂时无法读取 Trae 国际版官网用量，已保留上次数据。请检查网络及 Trae 登录状态。',
  },
  mainland: {
    stateFile: 'trae-cn-usage-state.json',
    replacedCollectors: [TRAE_CN_USAGE_COLLECTOR, 'trae-cn-ide'],
    notSignedIn: 'Trae 国内版未登录，请打开 Trae CN 后登录；官网用量与数据库密钥无关。',
    expired: 'Trae 国内版登录已过期，请在 Trae CN 中重新登录。',
    cacheWriteUnverified: 'Trae 国内版返回了尚未验证的缓存 Token 口径，已保留上次用量。',
    unavailable: '暂时无法读取 Trae 国内版官网用量，已保留上次数据。请检查网络及 Trae CN 登录状态。',
  },
};

/** Absolute replacement (including retractions); queue append wins on replay. */
export function replaceTraeSnapshot(
  existing: QueueBucket[],
  fresh: QueueBucket[],
  since: string,
  region: TraeAccountRegion = 'global',
): QueueBucket[] {
  const replaced = TRAE_REGIONS[region].replacedCollectors;
  const replacement = new Map(fresh.map(row => [bucketKey(row), row]));
  const changed: QueueBucket[] = [];
  for (const previous of existing) {
    if (previous.source !== 'trae' || !replaced.includes(previous.collector ?? '') || previous.hour_start < since) continue;
    const next = replacement.get(bucketKey(previous)) ?? {
      ...previous, input_tokens: 0, output_tokens: 0, cached_input_tokens: 0, cache_creation_input_tokens: 0,
      reasoning_output_tokens: 0, total_tokens: 0, conversation_count: 0, reported_cost_usd: 0, local_metrics: localEvidence(0),
    };
    replacement.delete(bucketKey(previous));
    if (JSON.stringify(next) !== JSON.stringify(previous)) changed.push(next);
  }
  return [...changed, ...replacement.values()];
}

type TraeSyncState = { identity?: string; attemptIdentity: string; since: string; attemptedAt: number };

async function syncTraeRegionApi(
  region: TraeAccountRegion,
  dataDir: string,
  statsSince: string,
  minIntervalMs: number,
): Promise<{ owns: boolean; result: SyncResult }> {
  const config = TRAE_REGIONS[region];
  const result: SyncResult = { source: 'trae', eventsParsed: 0, filesProcessed: 0, bucketsWritten: 0, writtenBuckets: [] };
  // Kept outside parser cursors: range backfills clear cursors.json.
  const statePath = join(dataDir, config.stateFile);
  let previous: TraeSyncState | undefined;
  try { previous = JSON.parse(await readFile(statePath, 'utf8')) as TraeSyncState; } catch { /* first sync */ }
  const saveState = async (state: TraeSyncState) => {
    await mkdir(dataDir, { recursive: true });
    const temporary = `${statePath}.${process.pid}.tmp`;
    await writeFile(temporary, JSON.stringify(state), { mode: 0o600 });
    await rename(temporary, statePath);
  };
  const installed = hasTraeStorage(region);
  if (!installed && !previous) return { owns: false, result };
  let owns = Boolean(previous?.identity);
  try {
    const account = await readTraeAccount(region);
    if (!account) {
      result.error = config.notSignedIn;
      return { owns, result };
    }
    // Mainland official usage takes over the local database only after a snapshot succeeds.
    // A first failure must keep reading trae-cn-ide; a later failure keeps the last official snapshot.
    if (region !== 'mainland') owns = true;
    if (previous?.attemptIdentity === account.identity && previous.since === statsSince && Date.now() - previous.attemptedAt < minIntervalMs) return { owns, result: { ...result, skipped: true } };
    // Persist backoff on failures too. Do not persist credentials or raw sessions.
    const state: TraeSyncState = { identity: previous?.identity, attemptIdentity: account.identity, since: statsSince, attemptedAt: Date.now() };
    await saveState(state);
    const fresh = await fetchTraeUsage(account, statsSince);
    if ((await readTraeAccount(region))?.identity !== account.identity) throw new Error('TRAE_ACCOUNT_CHANGED');
    const existing = await loadBucketsForRange(dataDir, new Date(0).toISOString());
    const changedAccount = previous?.identity !== undefined && previous.identity !== account.identity;
    const changes = replaceTraeSnapshot(existing, fresh, changedAccount ? new Date(0).toISOString() : statsSince, region);
    await appendBuckets(dataDir, changes);
    await saveState({ ...state, identity: account.identity });
    owns = true;
    result.writtenBuckets = changes; result.bucketsWritten = changes.length; result.eventsParsed = fresh.length; result.filesProcessed = 1;
  } catch (error) {
    const code = error instanceof Error ? error.message : '';
    result.error = code === 'TRAE_AUTH_EXPIRED' ? config.expired
      : code === 'TRAE_CACHE_WRITE_UNVERIFIED' ? config.cacheWriteUnverified
      : config.unavailable;
  }
  return { owns, result };
}

export async function syncTraeApi(dataDir: string, statsSince: string, minIntervalMs = 0): Promise<{ ownsGlobal: boolean; result: SyncResult }> {
  const { owns, result } = await syncTraeRegionApi('global', dataDir, statsSince, minIntervalMs);
  return { ownsGlobal: owns, result };
}

export async function syncTraeCnApi(dataDir: string, statsSince: string, minIntervalMs = 0): Promise<{ ownsMainland: boolean; result: SyncResult }> {
  const { owns, result } = await syncTraeRegionApi('mainland', dataDir, statsSince, minIntervalMs);
  return { ownsMainland: owns, result };
}
