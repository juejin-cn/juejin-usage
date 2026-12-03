export type DashboardRange =
  | 'today'
  | 'last-7-days'
  | 'last-30-days'
  | 'last-90-days'
  | 'all'
  | 'custom';

export interface DashboardDateRange {
  from: string;
  to: string;
}

export const DEFAULT_DASHBOARD_RANGE: DashboardRange = 'last-7-days';

/** Keep `all` aligned with packages/core MAX_LOOKBACK_DAYS. */
export const DASHBOARD_RANGE_DAYS: Record<DashboardRange, number> = {
  today: 1,
  'last-7-days': 7,
  'last-30-days': 30,
  'last-90-days': 90,
  all: 36_500,
  // Consumers that cannot resolve the stored custom dates fall back to all history.
  custom: 36_500,
};

/** User-facing window label for the pet bubble and share chrome. */
export const DASHBOARD_RANGE_LABELS: Record<DashboardRange, string> = {
  today: '今天',
  'last-7-days': '近 7 天',
  'last-30-days': '近 30 天',
  'last-90-days': '近 90 天',
  all: '总计',
  custom: '自定义',
};

export const DASHBOARD_RANGE_GET_CHANNEL = 'dashboard-range:get';
export const DASHBOARD_RANGE_SET_CHANNEL = 'dashboard-range:set';
export const DASHBOARD_RANGE_CHANGED_CHANNEL = 'dashboard-range:changed';

export function isDashboardRange(value: unknown): value is DashboardRange {
  return typeof value === 'string' && value in DASHBOARD_RANGE_DAYS;
}

function isCalendarDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return false;
  }
  const ms = Date.parse(`${value}T00:00:00.000Z`);
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === value;
}

export function isValidDashboardDateRange(
  value: unknown,
): value is DashboardDateRange {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }
  const range = value as Partial<DashboardDateRange>;
  return (
    isCalendarDate(range.from) &&
    isCalendarDate(range.to) &&
    range.from <= range.to
  );
}

function shanghaiToday(now = new Date()): string {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Shanghai',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(now);
    const get = (type: Intl.DateTimeFormatPartTypes) =>
      parts.find((part) => part.type === type)?.value ?? '';
    const year = get('year');
    const month = get('month');
    const day = get('day');
    if (year && month && day) return `${year}-${month}-${day}`;
  } catch {
    // fall through
  }
  return now.toISOString().slice(0, 10);
}

function daysInRange(from: string, to: string): number {
  const start = Date.parse(`${from}T00:00:00.000Z`);
  const end = Date.parse(`${to}T00:00:00.000Z`);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return 1;
  return Math.max(1, Math.round((end - start) / 86_400_000) + 1);
}

export interface DashboardPetWindow {
  /** Day-count query anchored at today; custom ranges end in the past are clipped client-side. */
  days: number;
  /** Inclusive filter bounds for custom ranges; null for presets. */
  from: string | null;
  to: string | null;
  label: string;
}

/**
 * Resolve the panel's persisted range into the pet bubble's daily query and
 * optional client-side date filter. Custom windows ending in the past still
 * query from `from` through today, then filter rows back to `to`.
 */
export function resolveDashboardPetWindow(
  range: DashboardRange,
  customRange?: DashboardDateRange | null,
  now = new Date(),
): DashboardPetWindow {
  if (range === 'custom') {
    if (!isValidDashboardDateRange(customRange)) {
      return resolveDashboardPetWindow('last-7-days', null, now);
    }
    const today = shanghaiToday(now);
    const to = customRange.to > today ? today : customRange.to;
    const from = customRange.from > to ? to : customRange.from;
    return {
      days: daysInRange(from, today),
      from,
      to,
      label: DASHBOARD_RANGE_LABELS.custom,
    };
  }

  return {
    days: DASHBOARD_RANGE_DAYS[range],
    from: null,
    to: null,
    label: DASHBOARD_RANGE_LABELS[range],
  };
}
