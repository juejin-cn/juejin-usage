export type AntigravitySubscriptionStatus =
  | 'ready'
  | 'custom-provider'
  | 'not-installed'
  | 'not-signed-in'
  | 'expired'
  | 'temporarily-unavailable';

export interface AntigravityRateLimitWindow {
  id: string;
  label: string;
  usedPercent: number;
  resetsAt: number | null;
}

export interface AntigravitySubscriptionSnapshot {
  status: AntigravitySubscriptionStatus;
  planLabel: string | null;
  accountEmail?: string | null;
  limits: AntigravityRateLimitWindow[];
  fetchedAt: number | null;
  stale: boolean;
  message: string | null;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function fractionToPercent(value: unknown): number | null {
  if (typeof value !== 'number' && (typeof value !== 'string' || !value.trim())) return null;
  const number = Number(value);
  if (!Number.isFinite(number)) return null;
  return Math.min(100, Math.max(0, number <= 1 ? number * 100 : number));
}

function percentValue(value: unknown): number | null {
  if (typeof value !== 'number' && (typeof value !== 'string' || !value.trim())) return null;
  const number = Number(value);
  if (!Number.isFinite(number)) return null;
  return Math.min(100, Math.max(0, number));
}

function extractUsedPercent(
  quota: Record<string, unknown> | null,
  defaultExhausted = false,
): number | null {
  if (!quota) return null;
  const remaining =
    fractionToPercent(quota.remainingFraction) ??
    percentValue(quota.remainingPercentage) ??
    fractionToPercent(quota.remaining);
  if (remaining !== null) return 100 - remaining;
  const used =
    fractionToPercent(quota.usedFraction) ??
    percentValue(quota.usedPercentage ?? quota.usedPercent);
  if (used !== null) return used;
  return defaultExhausted ? 100 : null;
}

function resetAt(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    return value > 10_000_000_000 ? Math.floor(value / 1_000) : Math.floor(value);
  }
  if (typeof value !== 'string' || !value) return null;
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? Math.floor(timestamp / 1_000) : null;
}

const EFFORT_SUFFIX_RE =
  /\s*\(\s*(?:x-?high|extra\s*high|very\s*high|high|medium|med|low|minimal|min|max|thinking|fast)\s*\)\s*$/i;

/** Strip reasoning-effort suffixes like `(Low)`, `(Medium)`, `(High)`, `(XHigh)` while keeping variant names like `(Neon)`. */
export function stripAntigravityEffortLabel(label: string): string {
  return label.trim().replace(EFFORT_SUFFIX_RE, '').trim();
}

function isOfficialGeminiModel(id: string, label: string): boolean {
  return /\bgemini\b/i.test(label) || /(?:^|[-_/])gemini(?:[-_/]|$)/i.test(id);
}

function compactQuotaGroupLabel(label: string): string {
  return label
    .trim()
    .replace(/Claude\s+and\s+GPT/gi, 'Claude/GPT')
    .replace(/\s+models?$/i, '')
    .trim();
}

function compactQuotaWindowLabel(bucket: Record<string, unknown>): string {
  const candidates = [bucket.window, bucket.displayName, bucket.label, bucket.bucketId]
    .filter((value): value is string => typeof value === 'string' && Boolean(value.trim()));
  for (const raw of candidates) {
    const text = raw.trim();
    if (/^(?:weekly|7d)$/i.test(text) || /\b(?:weekly|7\s*days?)\b/i.test(text)) return '7d';
    if (/^(?:5h|5hr)$/i.test(text) || /\b(?:5\s*h(?:our)?s?|five\s*hour)\b/i.test(text)) return '5h';
    if (/^(?:daily|1d|24h)$/i.test(text) || /\b(?:daily|24\s*hours?)\b/i.test(text)) return '1d';
    if (/^(?:monthly|30d)$/i.test(text) || /\bmonthly\b/i.test(text)) return '30d';
  }
  return candidates[0]?.trim() ?? '';
}

function mapQuotaSummaryBuckets(groups: unknown[]): AntigravityRateLimitWindow[] {
  const limits: AntigravityRateLimitWindow[] = [];
  const seenIds = new Set<string>();
  for (const rawGroup of groups) {
    const group = asRecord(rawGroup);
    const buckets = Array.isArray(group?.buckets) ? group.buckets : null;
    if (!buckets || buckets.length === 0) continue;
    const rawGroupLabel = String(group?.displayName ?? group?.label ?? group?.name ?? group?.id ?? '').trim();
    const groupLabel = compactQuotaGroupLabel(rawGroupLabel);
    for (const rawBucket of buckets) {
      const bucket = asRecord(rawBucket);
      if (!bucket) continue;
      const quota = asRecord(bucket.quotaInfo) ?? asRecord(bucket.quota) ?? bucket;
      const bucketId = String(bucket.bucketId ?? bucket.id ?? '').trim();
      const windowLabel = compactQuotaWindowLabel(bucket);
      const label = groupLabel && windowLabel
        ? `${groupLabel} · ${windowLabel}`
        : groupLabel || windowLabel || bucketId;
      const id = bucketId || label;
      if (!id || !label || seenIds.has(id)) continue;
      const resetsAt = resetAt(quota.resetTime ?? quota.resetsAt ?? quota.reset_time);
      // Protobuf3 JSON omits `remainingFraction: 0` when a bucket is exhausted.
      const usedPercent = extractUsedPercent(quota, Boolean(bucketId || bucket.window || resetsAt !== null));
      if (usedPercent === null) continue;
      seenIds.add(id);
      limits.push({ id, label, usedPercent, resetsAt });
    }
  }
  return limits;
}

function pushLimit(
  seen: Map<string, AntigravityRateLimitWindow>,
  id: string,
  label: string,
  quota: Record<string, unknown> | null,
): void {
  const nextReset = resetAt(quota?.resetTime ?? quota?.resetsAt ?? quota?.reset_time);
  const used = extractUsedPercent(quota, nextReset !== null);
  if (!quota || used === null) return;
  const cleanLabel = stripAntigravityEffortLabel(label);
  const cleanId = id.trim() || cleanLabel;
  if (!cleanLabel || !cleanId || !isOfficialGeminiModel(cleanId, cleanLabel)) return;
  const key = cleanLabel.toLowerCase();
  const existing = seen.get(key);
  if (existing) {
    // Merge effort tiers of the same model, keeping the higher usage and earliest reset.
    if (used > existing.usedPercent) existing.usedPercent = used;
    if (nextReset !== null && (existing.resetsAt === null || nextReset < existing.resetsAt)) {
      existing.resetsAt = nextReset;
    }
    return;
  }
  seen.set(key, {
    id: cleanId,
    label: cleanLabel,
    usedPercent: used,
    resetsAt: nextReset,
  });
}

/**
 * Maps Antigravity's official model quota payloads from:
 * - Local language server `RetrieveUserQuotaSummary` (`{ response: { groups: [{ displayName, buckets }] } }`)
 * - Cloud Code `fetchAvailableModels` (`{ models: { [id]: { displayName, quotaInfo } } }`)
 * - Local language server `GetUserStatus` / `GetCommandModelConfigs` (`clientModelConfigs`)
 * - Flat quota summary responses (`quotaGroups` / `groups`)
 */
export function mapAntigravityModels(value: unknown): AntigravityRateLimitWindow[] {
  const root = asRecord(value);
  if (!root) return [];

  const userStatus = asRecord(root.userStatus) ?? root;
  const response = asRecord(root.response);

  // 1. Official bucketed `RetrieveUserQuotaSummary` (`response.groups[].buckets[]`)
  const groups =
    (Array.isArray(response?.groups) ? response.groups : null) ??
    (Array.isArray(root.quotaGroups) ? root.quotaGroups : null) ??
    (Array.isArray(root.groups) ? root.groups : null) ??
    (Array.isArray(userStatus.quotaGroups) ? userStatus.quotaGroups : null);
  if (groups) {
    const bucketLimits = mapQuotaSummaryBuckets(groups);
    if (bucketLimits.length > 0) return bucketLimits;
  }

  const seen = new Map<string, AntigravityRateLimitWindow>();

  // 2. Map-shaped `{ models: { ... } }` or `{ data: { models: { ... } } }`
  const models = asRecord(root.models) ?? asRecord(asRecord(root.data)?.models);
  if (models) {
    for (const [id, item] of Object.entries(models)) {
      const model = asRecord(item);
      const quota = asRecord(model?.quotaInfo) ?? asRecord(model?.quota);
      const label = String(model?.displayName ?? model?.label ?? model?.model ?? id);
      pushLimit(seen, id, label, quota);
    }
  }

  // 3. Local RPC `clientModelConfigs` array (GetUserStatus / GetCommandModelConfigs)
  const cascade = asRecord(userStatus.cascadeModelConfigData);
  const clientConfigs =
    (Array.isArray(cascade?.clientModelConfigs) ? cascade.clientModelConfigs : null) ??
    (Array.isArray(userStatus.clientModelConfigs) ? userStatus.clientModelConfigs : null) ??
    (Array.isArray(root.clientModelConfigs) ? root.clientModelConfigs : null);
  if (clientConfigs) {
    for (const raw of clientConfigs) {
      const item = asRecord(raw);
      const alias = asRecord(item?.modelOrAlias);
      const id = String(alias?.model ?? alias?.alias ?? item?.id ?? item?.label ?? '');
      const label = String(item?.label ?? item?.displayName ?? id);
      const quota = asRecord(item?.quotaInfo) ?? asRecord(item?.quota);
      pushLimit(seen, id, label, quota);
    }
  }

  // 4. Flat summary-shaped `quotaGroups` / `groups` array (without nested `buckets`)
  if (groups) {
    for (const raw of groups) {
      const item = asRecord(raw);
      const id = String(item?.id ?? item?.groupId ?? item?.name ?? item?.label ?? '');
      const label = String(item?.displayName ?? item?.label ?? item?.name ?? id);
      const quota = asRecord(item?.quotaInfo) ?? asRecord(item?.quota) ?? item;
      pushLimit(seen, id, label, quota);
    }
  }

  return [...seen.values()].sort((left, right) => left.usedPercent - right.usedPercent);
}

export function antigravityRemainingPercent(usedPercent: number): number {
  return Number.isFinite(usedPercent) ? Math.min(100, Math.max(0, 100 - usedPercent)) : 0;
}
