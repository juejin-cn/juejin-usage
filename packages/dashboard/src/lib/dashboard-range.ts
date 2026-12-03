import { addLocalDays, localDateNow } from './stats-timezone.ts';

/**
 * Keep in sync with `packages/core/src/config.ts` MAX_LOOKBACK_DAYS.
 * The dashboard bundle must not import core `config.ts` (Node-only deps).
 */
export const MAX_LOOKBACK_DAYS = 36_500;

/** Cloud API/ingest window currently tops out at one year. */
export const WEB_MAX_LOOKBACK_DAYS = 365;

export type DashboardRange =
  | 'today'
  | 'last-7-days'
  | 'last-30-days'
  | 'last-90-days'
  | 'all'
  | 'custom';

/** A user-picked inclusive calendar window in the stats timezone. */
export interface DashboardDateRange {
  from: string;
  to: string;
}

export const DASHBOARD_RANGE_DAYS: Record<DashboardRange, number> = {
  today: 1,
  'last-7-days': 7,
  'last-30-days': 30,
  'last-90-days': 90,
  all: MAX_LOOKBACK_DAYS,
  custom: 0,
};

export const DASHBOARD_RANGE_OPTIONS: readonly {
  id: Exclude<DashboardRange, 'custom'>;
  label: string;
}[] = [
  { id: 'today', label: '今天' },
  { id: 'last-7-days', label: '7D' },
  { id: 'last-30-days', label: '30D' },
  { id: 'last-90-days', label: '90D' },
  { id: 'all', label: '总计' },
];

const DAY_MS = 86_400_000;

export function isCalendarDate(value: unknown): value is string {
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

export function isDashboardRange(value: unknown): value is DashboardRange {
  return (
    typeof value === 'string' &&
    Object.hasOwn(DASHBOARD_RANGE_DAYS, value)
  );
}

/** Inclusive day count between two `YYYY-MM-DD` dates (minimum 1). */
export function daysInRange(from: string, to: string): number {
  const start = Date.parse(`${from}T00:00:00.000Z`);
  const end = Date.parse(`${to}T00:00:00.000Z`);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return 1;
  return Math.max(1, Math.round((end - start) / DAY_MS) + 1);
}

export function clampDateRange(
  range: DashboardDateRange,
  opts: { minDate?: string; maxDate?: string } = {},
): DashboardDateRange {
  let { from, to } = range;
  if (opts.maxDate) {
    if (to > opts.maxDate) to = opts.maxDate;
    if (from > opts.maxDate) from = opts.maxDate;
  }
  if (opts.minDate) {
    if (from < opts.minDate) from = opts.minDate;
    if (to < opts.minDate) to = opts.minDate;
  }
  if (from > to) return { from: to, to };
  return { from, to };
}

export interface DashboardQueryWindow {
  range: DashboardRange;
  /** Inclusive selected start date. */
  from: string;
  /** Inclusive selected end date (never after today). */
  to: string;
  /** True for the 总计 preset. */
  all: boolean;
  /** Selected span used for chart labels and comparison windows. */
  days: number;
  /**
   * Calendar lookback from `from` through today. Custom ranges ending in the
   * past still need this larger window to aggregate daily rows and breakdowns.
   */
  lookbackDays: number;
}

/**
 * Resolve the persisted range selection into explicit calendar bounds.
 * Invalid/absent custom ranges fall back to the last 30 days.
 * `maxLookbackDays` caps the window a backend can actually serve (web: 365).
 */
export function resolveDashboardQueryWindow(
  range: DashboardRange,
  customRange?: DashboardDateRange | null,
  now = new Date(),
  options?: { maxLookbackDays?: number },
): DashboardQueryWindow {
  const today = localDateNow(undefined, now);
  const maxLookbackDays = Math.max(
    1,
    Math.min(options?.maxLookbackDays ?? MAX_LOOKBACK_DAYS, MAX_LOOKBACK_DAYS),
  );
  const minDate = addLocalDays(today, -(maxLookbackDays - 1));

  if (range === 'all') {
    return {
      range,
      from: minDate,
      to: today,
      all: true,
      days: maxLookbackDays,
      lookbackDays: maxLookbackDays,
    };
  }

  if (range === 'custom') {
    const picked = isValidDashboardDateRange(customRange)
      ? clampDateRange(customRange, { minDate, maxDate: today })
      : clampDateRange(
          { from: addLocalDays(today, -29), to: today },
          { minDate, maxDate: today },
        );
    return {
      range,
      from: picked.from,
      to: picked.to,
      all: false,
      days: daysInRange(picked.from, picked.to),
      lookbackDays: daysInRange(picked.from, today),
    };
  }

  const days = DASHBOARD_RANGE_DAYS[range];
  const from = addLocalDays(today, -(days - 1));
  return {
    range,
    from,
    to: today,
    all: false,
    days,
    lookbackDays: days,
  };
}

/** `2026-11-01` → `2026年11月1日`; malformed input passes through. */
function formatFullDay(date: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!match) return date;
  return `${match[1]}年${Number(match[2])}月${Number(match[3])}日`;
}

function formatMonthDay(date: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!match) return date;
  return `${Number(match[2])}月${Number(match[3])}日`;
}

/** Short label for custom ranges; max two endpoints. */
export function formatDateRangeLabel(range: DashboardDateRange): string {
  if (range.from === range.to) return formatFullDay(range.from);
  const fromYear = range.from.slice(0, 4);
  const toYear = range.to.slice(0, 4);
  if (fromYear !== toYear) {
    return `${formatFullDay(range.from)} - ${formatFullDay(range.to)}`;
  }
  return `${formatMonthDay(range.from)} - ${formatMonthDay(range.to)}`;
}

/** Human label used in chart descriptions, share snapshots and metric captions. */
export function formatDashboardRangeLabel(
  range: DashboardRange,
  customRange?: DashboardDateRange | null,
): string {
  if (range === 'custom') {
    return isValidDashboardDateRange(customRange)
      ? formatDateRangeLabel(customRange)
      : '自定义';
  }
  if (range === 'all') return '总计';
  if (range === 'today') return '今天';
  return `近 ${DASHBOARD_RANGE_DAYS[range]} 天`;
}

/** First selectable day for the current backend. */
export function minDashboardDate(
  maxLookbackDays: number,
  now = new Date(),
): string {
  return addLocalDays(localDateNow(undefined, now), -(maxLookbackDays - 1));
}
