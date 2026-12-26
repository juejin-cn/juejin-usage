import { existsSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';

import { mergeLocalEvidence } from '../local-metrics.js';
import { readJsonlFile } from '../queue/index.js';
import { bucketKey, toUtcHalfHourStart } from '../queue/keys.js';
import type { QueueBucket } from '../types.js';

export const SAFE_DEVICE_ID_RE = /^[a-zA-Z0-9._-]{1,128}$/;
export const MONTH_FILE_RE = /^(\d{4}-\d{2})\.jsonl$/;

export function webDavRootDir(dataDir: string): string {
  return join(dataDir, 'webdav');
}

export function webDavStatePath(dataDir: string): string {
  return join(webDavRootDir(dataDir), 'state.json');
}

export function webDavDevicesDir(dataDir: string): string {
  return join(webDavRootDir(dataDir), 'devices');
}

export function webDavDeviceDir(dataDir: string, deviceId: string): string {
  if (!SAFE_DEVICE_ID_RE.test(deviceId)) {
    throw new Error(`Invalid WebDAV deviceId: ${deviceId}`);
  }
  return join(webDavDevicesDir(dataDir), deviceId);
}

/**
 * Sum two buckets that share the same `bucketKey` across distinct devices.
 * Never mutates either input.
 */
export function sumQueueBuckets(a: QueueBucket, b: QueueBucket): QueueBucket {
  const reportedCost =
    a.reported_cost_usd != null || b.reported_cost_usd != null
      ? (a.reported_cost_usd ?? 0) + (b.reported_cost_usd ?? 0)
      : undefined;

  const localMetrics =
    a.local_metrics || b.local_metrics
      ? mergeLocalEvidence(a.local_metrics, b.local_metrics)
      : undefined;

  return {
    hour_start: a.hour_start,
    source: a.source,
    model: a.model,
    project: a.project,
    ...(a.collector ?? b.collector ? { collector: a.collector ?? b.collector } : {}),
    input_tokens: a.input_tokens + b.input_tokens,
    output_tokens: a.output_tokens + b.output_tokens,
    cached_input_tokens: a.cached_input_tokens + b.cached_input_tokens,
    cache_creation_input_tokens:
      a.cache_creation_input_tokens + b.cache_creation_input_tokens,
    reasoning_output_tokens:
      a.reasoning_output_tokens + b.reasoning_output_tokens,
    total_tokens: a.total_tokens + b.total_tokens,
    conversation_count: a.conversation_count + b.conversation_count,
    ...(reportedCost !== undefined ? { reported_cost_usd: reportedCost } : {}),
    ...(localMetrics ? { local_metrics: localMetrics } : {}),
  };
}

/**
 * Load all cached remote-device buckets under `~/.ai-usage/webdav/devices/`.
 *
 * Within a single remote device, rows with the same `bucketKey` resolve
 * last-wins (matching local append-only semantics). Across distinct devices,
 * identical `bucketKey`s are summed so simultaneous work on two machines never
 * overwrites each other.
 */
export async function loadRemoteDeviceBuckets(
  dataDir: string,
  statsSince: string,
  ownDeviceId?: string | null,
): Promise<Map<string, QueueBucket>> {
  const root = webDavDevicesDir(dataDir);
  const merged = new Map<string, QueueBucket>();
  if (!existsSync(root)) return merged;

  const since = Date.parse(statsSince);
  const cursorSince = Date.parse(toUtcHalfHourStart(statsSince) ?? statsSince);
  const own = ownDeviceId?.trim() || null;

  let deviceEntries;
  try {
    deviceEntries = await readdir(root, { withFileTypes: true });
  } catch {
    return merged;
  }

  for (const entry of deviceEntries) {
    if (!entry.isDirectory()) continue;
    const remoteId = entry.name;
    if (!SAFE_DEVICE_ID_RE.test(remoteId)) continue;
    if (own && remoteId === own) continue;

    const dirPath = join(root, remoteId);
    let files: string[];
    try {
      files = await readdir(dirPath);
    } catch {
      continue;
    }

    const perDevice = new Map<string, QueueBucket>();
    for (const file of files.sort()) {
      if (!MONTH_FILE_RE.test(file)) continue;
      const rows = await readJsonlFile(join(dirPath, file));
      for (const row of rows) {
        const ts = Date.parse(row.hour_start);
        if (!Number.isFinite(ts)) continue;
        const floor = row.source === 'cursor' ? cursorSince : since;
        if (Number.isFinite(floor) && ts < floor) continue;
        perDevice.set(bucketKey(row), row);
      }
    }

    for (const [key, row] of perDevice) {
      const existing = merged.get(key);
      merged.set(key, existing ? sumQueueBuckets(existing, row) : row);
    }
  }

  return merged;
}

/**
 * Combine local device rows with pre-summed remote device rows.
 */
export function mergeLocalAndRemoteBuckets(
  localRows: ReadonlyMap<string, QueueBucket>,
  remoteRows: ReadonlyMap<string, QueueBucket>,
): QueueBucket[] {
  if (remoteRows.size === 0) {
    return Array.from(localRows.values());
  }
  const combined = new Map<string, QueueBucket>(localRows);
  for (const [key, remote] of remoteRows) {
    const local = combined.get(key);
    combined.set(key, local ? sumQueueBuckets(local, remote) : remote);
  }
  return Array.from(combined.values());
}
