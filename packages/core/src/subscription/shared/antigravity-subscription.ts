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

function percent(value: unknown): number | null {
  if (typeof value !== 'number' && (typeof value !== 'string' || !value.trim())) return null;
  const number = Number(value);
  if (!Number.isFinite(number)) return null;
  return Math.min(100, Math.max(0, number <= 1 ? number * 100 : number));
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

function formatWindowTag(value: unknown): string | null {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return null;
    if (/^5\s*h/i.test(trimmed) || /5[-\s]*hour/i.test(trimmed)) return '5h';
    if (/^7\s*d/i.test(trimmed) || /week/i.test(trimmed)) return '7d';
    return trimmed;
  }
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    const hours = Math.round(value / 3_600);
    if (hours === 5) return '5h';
    if (hours === 168) return '7d';
    if (hours >= 24 && hours % 24 === 0) return `${hours / 24}d`;
    if (hours >= 1) return `${hours}h`;
  }
  return null;
}

function isGenericBucketLabel(label: string): boolean {
  return /^(?:primary|secondary|rolling|default|main)$/i.test(label.trim());
}

function pushLimit(
  seen: Map<string, AntigravityRateLimitWindow>,
  id: string,
  label: string,
  quota: Record<string, unknown> | null,
): void {
  const remaining = percent(
    quota?.remainingFraction
    ?? quota?.remaining_fraction
    ?? quota?.remainingPercentage
    ?? quota?.remaining_percentage
    ?? quota?.remaining,
  );
  const used = remaining !== null
    ? 100 - remaining
    : percent(
      quota?.usedFraction
      ?? quota?.used_fraction
      ?? quota?.usedPercentage
      ?? quota?.used_percentage
      ?? quota?.usedPercent
      ?? quota?.used_percent,
    );
  if (!quota || used === null) return;
  const cleanLabel = stripAntigravityEffortLabel(label);
  const cleanId = id.trim() || cleanLabel;
  if (!cleanLabel || !cleanId || !isOfficialGeminiModel(cleanId, cleanLabel)) return;
  const key = cleanLabel.toLowerCase();
  const nextReset = resetAt(
    quota.resetTime ?? quota.resetsAt ?? quota.reset_time ?? quota.resets_at,
  );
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
 * - Official `agy usage --json` CLI output (`command.data.groups[].buckets[]`, `groups`, `models`)
 * - Local language server `GetUserStatus` / `GetCommandModelConfigs` (`clientModelConfigs`)
 * - Quota summary responses (`quotaGroups` / `groups`)
 */
export function mapAntigravityModels(value: unknown): AntigravityRateLimitWindow[] {
  const root = asRecord(value);
  if (!root) return [];

  const seen = new Map<string, AntigravityRateLimitWindow>();
  const commandData = asRecord(asRecord(root.command)?.data);
  const data = commandData ?? asRecord(root.data) ?? root;

  // 1. Map-shaped `{ models: { ... } }` or `{ data: { models: { ... } } }`
  const models = asRecord(root.models) ?? asRecord(data.models);
  if (models) {
    for (const [id, item] of Object.entries(models)) {
      const model = asRecord(item);
      const quota = asRecord(model?.quotaInfo) ?? asRecord(model?.quota_info) ?? asRecord(model?.quota);
      const label = String(model?.displayName ?? model?.display_name ?? model?.label ?? model?.model ?? id);
      pushLimit(seen, id, label, quota);
    }
  }

  // 2. Local RPC `clientModelConfigs` array (GetUserStatus / GetCommandModelConfigs)
  const userStatus = asRecord(root.userStatus) ?? asRecord(data.userStatus) ?? data;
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
      const quota = asRecord(item?.quotaInfo) ?? asRecord(item?.quota_info) ?? asRecord(item?.quota);
      pushLimit(seen, id, label, quota);
    }
  }

  // 3. Summary / CLI `quotaGroups` / `groups` array (including nested `buckets[]`)
  const groups =
    (Array.isArray(data.quotaGroups) ? data.quotaGroups : null) ??
    (Array.isArray(data.groups) ? data.groups : null) ??
    (Array.isArray(root.quotaGroups) ? root.quotaGroups : null) ??
    (Array.isArray(root.groups) ? root.groups : null) ??
    (Array.isArray(userStatus.quotaGroups) ? userStatus.quotaGroups : null);
  if (groups) {
    for (const raw of groups) {
      const item = asRecord(raw);
      if (!item) continue;
      const groupId = String(item.id ?? item.groupId ?? item.group_id ?? item.name ?? item.label ?? '');
      const groupLabel = String(item.displayName ?? item.display_name ?? item.label ?? item.name ?? groupId);
      const buckets = Array.isArray(item.buckets) ? item.buckets : null;
      if (buckets && buckets.length > 0) {
        for (const rawBucket of buckets) {
          const bucket = asRecord(rawBucket);
          if (!bucket) continue;
          const bucketId = String(bucket.bucketId ?? bucket.bucket_id ?? bucket.id ?? '');
          const bucketLabel = String(bucket.displayName ?? bucket.display_name ?? bucket.label ?? '');
          const windowTag = formatWindowTag(bucket.window ?? bucket.window_seconds ?? bucket.windowSeconds);
          const id = bucketId && isOfficialGeminiModel(bucketId, '')
            ? bucketId
            : [groupId, bucketId].filter(Boolean).join(':') || groupId || bucketId;
          let label: string;
          if (bucketLabel && isOfficialGeminiModel('', bucketLabel)) {
            label = bucketLabel;
          } else if (bucketLabel && !isGenericBucketLabel(bucketLabel)) {
            label = groupLabel ? `${groupLabel} · ${bucketLabel}` : bucketLabel;
          } else if (windowTag && groupLabel && !/\b(?:5h|5[-\s]*hour|7d|weekly)\b/i.test(groupLabel)) {
            label = `${groupLabel} · ${windowTag}`;
          } else {
            label = groupLabel || bucketLabel || id;
          }
          const quota = asRecord(bucket.quotaInfo) ?? asRecord(bucket.quota_info) ?? asRecord(bucket.quota) ?? bucket;
          pushLimit(seen, id, label, quota);
        }
        continue;
      }
      const quota = asRecord(item.quotaInfo) ?? asRecord(item.quota_info) ?? asRecord(item.quota) ?? item;
      pushLimit(seen, groupId, groupLabel, quota);
    }
  }

  return [...seen.values()].sort((left, right) => left.usedPercent - right.usedPercent);
}

export function antigravityRemainingPercent(usedPercent: number): number {
  return Number.isFinite(usedPercent) ? Math.min(100, Math.max(0, 100 - usedPercent)) : 0;
}
