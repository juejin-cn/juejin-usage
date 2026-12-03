import { HEATMAP_LOOKBACK_DAYS } from './dashboard-mock-data.ts';
import { localDateNow } from './stats-timezone.ts';

function calendarDate(value: string): string {
  const match = /^(\d{4}-\d{2}-\d{2})/.exec(String(value).trim());
  return match?.[1] ?? '';
}

/** Shanghai-calendar span from the day before `date` through today. */
export function hourlyDaysForSelectedDate(
  selectedDate: string | null | undefined,
  now = new Date(),
): number {
  const date = calendarDate(selectedDate ?? '');
  if (!date) return 1;
  const today = localDateNow(undefined, now);
  const start = Date.parse(`${date}T00:00:00.000Z`);
  const end = Date.parse(`${today}T00:00:00.000Z`);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return 1;
  return Math.max(2, Math.round((end - start) / 86_400_000) + 2);
}

export interface DashboardFetchRange {
  /** Calendar lookback from the selected start through today. */
  lookbackDays: number;
  /** Selected inclusive span (start → end). */
  days: number;
  /** Selected inclusive end date. */
  to?: string;
  all?: boolean;
}

/**
 * Daily lookback for heatmap vs model/tool breakdown / hourly for the selected range.
 * Preset numbers keep the historical behavior (hourly follows the range).
 * Custom / 总计 windows only need hourly for today or a single selected day.
 */
export function resolveDashboardFetchDays(
  range: number | DashboardFetchRange,
  selectedDate?: string | null,
  now = new Date(),
): {
  dailyDays: number;
  breakdownDays: number;
  /**
   * Hourly follows the selected range. Heatmap drill-down expands just enough
   * to include that calendar day and its comparison day.
   */
  hourlyDays: number;
} {
  if (typeof range === 'number') {
    return {
      dailyDays: Math.max(range, HEATMAP_LOOKBACK_DAYS),
      breakdownDays: range,
      hourlyDays: Math.max(
        range === 1 ? 2 : range,
        hourlyDaysForSelectedDate(selectedDate, now),
      ),
    };
  }

  const lookbackDays = Math.max(1, range.lookbackDays);
  const hourlyAnchor = selectedDate ?? (range.days === 1 ? range.to : undefined);
  return {
    dailyDays: Math.max(lookbackDays, HEATMAP_LOOKBACK_DAYS),
    breakdownDays: lookbackDays,
    hourlyDays: Math.max(2, hourlyDaysForSelectedDate(hourlyAnchor, now)),
  };
}
