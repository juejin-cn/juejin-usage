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
    fractionToPercent(quota.remaining_fraction) ??
    percentValue(quota.remainingPercentage ?? quota.remaining_percentage) ??
    fractionToPercent(quota.remaining);
  if (remaining !== null) return 100 - remaining;
  const used =
    fractionToPercent(quota.usedFraction) ??
    fractionToPercent(quota.used_fraction) ??
    percentValue(quota.usedPercentage ?? quota.used_percentage ?? quota.usedPercent ?? quota.used_percent);
  if (used !== null) return used;
  return defaultExhausted ? 100 : null;
}

function resetAt(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    return value > 10_000_000_000 ? Math.floor(value / 1_000) : Math.floor(value);
  }
  if (typeof value !== 'string' || !value) return null;
  const timestamp = Date.parse(value);
  // Untouched agy buckets report the Unix epoch (1970-01-01T00:00:00Z); treat as unset.
  return Number.isFinite(timestamp) && timestamp > 0 ? Math.floor(timestamp / 1_000) : null;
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
    if (/^5\s*h/i.test(trimmed) || /(?:5|five)[-\s]*hour/i.test(trimmed)) return '5h';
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

function compactGroupLabel(groupLabel: string): string {
  const trimmed = groupLabel.trim();
  if (!trimmed) return '';
  if (/^gemini(?:\s+models?)?$/i.test(trimmed)) return 'Gemini';
  if (/claude\s+and\s+gpt(?:\s+models?)?/i.test(trimmed)) return 'Claude/GPT';
  return trimmed.replace(/\s+models?$/i, '').trim() || trimmed;
}

function isGenericBucketLabel(label: string): boolean {
  return /^(?:primary|secondary|rolling|default|main)$/i.test(label.trim());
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
      if (!bucket || bucket.disabled === true) continue;
      const quota = asRecord(bucket.quotaInfo) ?? asRecord(bucket.quota) ?? bucket;
      const bucketId = String(bucket.bucketId ?? bucket.bucket_id ?? bucket.id ?? '').trim();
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
  options: { requireGemini?: boolean } = {},
): void {
  if (!quota || quota.disabled === true) return;
  const nextReset = resetAt(
    quota.resetTime ?? quota.resetsAt ?? quota.reset_time ?? quota.resets_at,
  );
  const used = extractUsedPercent(quota, nextReset !== null);
  if (used === null) return;
  const cleanLabel = stripAntigravityEffortLabel(label);
  const cleanId = id.trim() || cleanLabel;
  if (!cleanLabel || !cleanId) return;
  if (options.requireGemini !== false && !isOfficialGeminiModel(cleanId, cleanLabel)) return;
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

function usageBucketOrder(window: AntigravityRateLimitWindow): number {
  const isGemini = isOfficialGeminiModel(window.id, window.label) ? 0 : 10;
  const is5h = /(?:^5h\b|[-_]5h$)/i.test(window.label) || /[-_]5h$/i.test(window.id);
  const is7d = /(?:^7d\b|[-_]weekly$)/i.test(window.label) || /[-_]weekly$/i.test(window.id);
  return isGemini + (is5h ? 0 : is7d ? 1 : 2);
}

/**
 * Maps Antigravity's official model quota payloads from:
 * - Local language server `RetrieveUserQuotaSummary` (`{ response: { groups: [{ displayName, buckets }] } }`)
 * - Official `agy usage --json` CLI output (`status` + `command.data.groups[].buckets[]`)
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
  const command = asRecord(root.command);
  const commandData = asRecord(command?.data);
  const data = commandData ?? asRecord(root.data) ?? root;
  const isAgyCliUsage = command?.name === 'usage' || Boolean(commandData?.groups);

  // 2. Map-shaped `{ models: { ... } }` or `{ data: { models: { ... } } }`
  const models = asRecord(root.models) ?? asRecord(data.models);
  if (models) {
    for (const [id, item] of Object.entries(models)) {
      const model = asRecord(item);
      const quota = asRecord(model?.quotaInfo) ?? asRecord(model?.quota_info) ?? asRecord(model?.quota);
      const label = String(model?.displayName ?? model?.display_name ?? model?.label ?? model?.model ?? id);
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
      const quota = asRecord(item?.quotaInfo) ?? asRecord(item?.quota_info) ?? asRecord(item?.quota);
      pushLimit(seen, id, label, quota);
    }
  }

  // 4. CLI / flat summary `quotaGroups` / `groups` (including agy `command.data.groups[]` buckets)
  const dataGroups =
    (Array.isArray(data.quotaGroups) ? data.quotaGroups : null) ??
    (Array.isArray(data.groups) ? data.groups : null) ??
    (Array.isArray(root.quotaGroups) ? root.quotaGroups : null) ??
    (Array.isArray(root.groups) ? root.groups : null) ??
    (Array.isArray(userStatus.quotaGroups) ? userStatus.quotaGroups : null);
  let hasGroupedBuckets = false;
  if (dataGroups) {
    for (const raw of dataGroups) {
      const item = asRecord(raw);
      if (!item) continue;
      const groupId = String(item.id ?? item.groupId ?? item.group_id ?? item.name ?? item.label ?? '');
      const rawGroupLabel = String(item.displayName ?? item.display_name ?? item.label ?? item.name ?? groupId);
      const groupLabel = compactGroupLabel(rawGroupLabel);
      const buckets = Array.isArray(item.buckets) ? item.buckets : null;
      if (buckets && buckets.length > 0) {
        hasGroupedBuckets = true;
        for (const rawBucket of buckets) {
          const bucket = asRecord(rawBucket);
          if (!bucket || bucket.disabled === true) continue;
          const bucketId = String(bucket.bucketId ?? bucket.bucket_id ?? bucket.id ?? '');
          const bucketLabel = String(bucket.displayName ?? bucket.display_name ?? bucket.label ?? bucket.name ?? '');
          const windowTag = formatWindowTag(
            bucket.window ?? bucket.window_seconds ?? bucket.windowSeconds ?? bucketLabel,
          );
          const id = bucketId || [groupId, windowTag].filter(Boolean).join('-') || groupId;
          let label: string;
          if (windowTag && groupLabel) {
            label = `${windowTag} · ${groupLabel}`;
          } else if (bucketLabel && !isGenericBucketLabel(bucketLabel)) {
            label = groupLabel && !bucketLabel.toLowerCase().includes(groupLabel.toLowerCase())
              ? `${groupLabel} · ${bucketLabel}`
              : bucketLabel;
          } else {
            label = groupLabel || bucketLabel || id;
          }
          const quota = asRecord(bucket.quotaInfo) ?? asRecord(bucket.quota_info) ?? asRecord(bucket.quota) ?? bucket;
          // Official `agy usage --json` pre-groups Gemini and Claude/GPT pools cleanly.
          pushLimit(seen, id, label, quota, { requireGemini: !isAgyCliUsage });
        }
        continue;
      }
      const quota = asRecord(item.quotaInfo) ?? asRecord(item.quota_info) ?? asRecord(item.quota) ?? item;
      pushLimit(seen, groupId, rawGroupLabel, quota);
    }
  }

  const limits = [...seen.values()];
  if (isAgyCliUsage || hasGroupedBuckets) {
    return limits.sort((left, right) => usageBucketOrder(left) - usageBucketOrder(right));
  }
  return limits.sort((left, right) => left.usedPercent - right.usedPercent);
}

export function antigravityRemainingPercent(usedPercent: number): number {
  return Number.isFinite(usedPercent) ? Math.min(100, Math.max(0, 100 - usedPercent)) : 0;
}
