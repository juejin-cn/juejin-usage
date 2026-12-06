/**
 * Dashboard time-range presets shared by the page, tray, notch receipt and the
 * web route. Kept free of JSX so unit tests can import it directly.
 */

export type DashboardRange =
  | 'today'
  | 'last-7-days'
  | 'last-30-days'
  | 'last-90-days'
  | 'all';

/**
 * 「全部」= every locally stored day. Mirrors `ALL_RANGE_DAYS` in
 * `packages/core/src/config.ts`; raising it here only widens the local
 * window, uploads stay on the 90-day floor.
 */
export const ALL_RANGE_DAYS = 3650;

export const DASHBOARD_RANGE_DAYS: Record<DashboardRange, number> = {
  today: 1,
  'last-7-days': 7,
  'last-30-days': 30,
  'last-90-days': 90,
  all: ALL_RANGE_DAYS,
};

export const RANGE_OPTIONS: readonly { id: DashboardRange; label: string }[] = [
  { id: 'today', label: '今天' },
  { id: 'last-7-days', label: '7D' },
  { id: 'last-30-days', label: '30D' },
  { id: 'last-90-days', label: '90D' },
  { id: 'all', label: '全部' },
];

export function isDashboardRange(value: unknown): value is DashboardRange {
  return typeof value === 'string' && Object.hasOwn(DASHBOARD_RANGE_DAYS, value);
}
