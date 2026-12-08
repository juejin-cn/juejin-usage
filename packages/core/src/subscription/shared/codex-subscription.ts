import { canonicalSubscriptionPlanLabel } from './subscription-plan.js';

/** Read-only subset of the local Codex account and rate-limit snapshot. */
export type CodexSubscriptionStatus =
  | 'ready'
  | 'unavailable'
  | 'not-installed'
  | 'not-signed-in'
  | 'unsupported-account'
  | 'expired'
  | 'access-denied';

export interface CodexRateLimitWindow {
  usedPercent: number;
  /** Unix timestamp in seconds. */
  resetsAt: number | null;
}

export interface CodexLabeledWindow extends CodexRateLimitWindow {
  label: string;
}

export interface CodexSubscriptionSnapshot {
  resetCredits?: { availableCount: number };
  credits?: { balance?: number; unlimited?: boolean; hasCredits?: boolean };
  status: CodexSubscriptionStatus;
  hasAccount: boolean;
  fetchedAt: number | null;
  stale: boolean;
  planLabel: string | null;
  fiveHour: CodexRateLimitWindow | null;
  weekly: CodexRateLimitWindow | null;
  monthly?: CodexRateLimitWindow | null;
  extraWindows?: CodexLabeledWindow[];
  message: string | null;
  /**
   * Sanitised failure code (ETIMEDOUT / ENOTFOUND / PROXY_CONNECT_FAILED /
   * INVALID_RESPONSE …). Never carries the request URL or credentials.
   */
  errorCode?: string | null;
}

interface RawRateLimitWindow {
  usedPercent?: unknown;
  resetsAt?: unknown;
  windowDurationMins?: unknown;
}

/** Convert Codex's plan identifiers into compact Chinese tray labels. */
export function codexPlanLabel(planType: unknown): string | null {
  return canonicalSubscriptionPlanLabel(planType);
}

/** Convert provider-reported usage into remaining allowance. */
export function codexRemainingPercent(usedPercent: number): number {
  if (!Number.isFinite(usedPercent)) return 0;
  return Math.min(100, Math.max(0, 100 - usedPercent));
}

function normalizeWindow(raw: RawRateLimitWindow): CodexRateLimitWindow | null {
  if (typeof raw.usedPercent !== 'number') return null;
  const usedPercent = raw.usedPercent;
  if (!Number.isFinite(usedPercent)) return null;
  const resetsAt = Number(raw.resetsAt);
  return {
    usedPercent: Math.min(100, Math.max(0, usedPercent)),
    resetsAt: Number.isFinite(resetsAt) && resetsAt > 0 ? resetsAt : null,
  };
}

function formatWindowDurationLabel(minutes: number): string {
  if (minutes >= 1440) return `${Math.round(minutes / 1440)}d`;
  if (minutes >= 60) return `${Math.round(minutes / 60)}h`;
  return `${Math.max(1, Math.round(minutes))}m`;
}

/** Codex names windows primary/secondary; their duration is the discriminator. */
export function mapCodexRateLimitWindows(input: {
  primary?: RawRateLimitWindow | null;
  secondary?: RawRateLimitWindow | null;
}): Pick<CodexSubscriptionSnapshot, 'fiveHour' | 'weekly' | 'monthly' | 'extraWindows'> {
  let fiveHour: CodexRateLimitWindow | null = null;
  let weekly: CodexRateLimitWindow | null = null;
  let monthly: CodexRateLimitWindow | null = null;
  const extraWindows: CodexLabeledWindow[] = [];
  for (const raw of [input.primary, input.secondary]) {
    if (!raw) continue;
    const minutes = Number(raw.windowDurationMins);
    const window = normalizeWindow(raw);
    if (!window || !Number.isFinite(minutes) || minutes <= 0) continue;
    if (minutes >= 240 && minutes <= 360) fiveHour = window;
    else if (minutes >= 10_000 && minutes <= 10_200) weekly = window;
    else if (minutes >= 40_000 && minutes <= 46_000) monthly = window;
    else extraWindows.push({ ...window, label: formatWindowDurationLabel(minutes) });
  }
  return {
    fiveHour,
    weekly,
    ...(monthly ? { monthly } : {}),
    ...(extraWindows.length ? { extraWindows } : {}),
  };
}
