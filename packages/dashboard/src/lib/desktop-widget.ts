/**
 * Pure helpers for the Tauri desktop widget cards.
 *
 * Kept free of runtime imports so `node --experimental-strip-types --test`
 * can load this module directly without the Vite alias resolver.
 */

export type DesktopWidgetId = 'today-pulse' | 'token-mix' | 'usage-heatmap' | 'cost-ticker';

export const DESKTOP_WIDGET_TITLES: Record<DesktopWidgetId, string> = {
  'today-pulse': '今日脉冲',
  'token-mix': '工具与模型分布',
  'usage-heatmap': '编程热力图',
  'cost-ticker': '7日消耗趋势',
};

export interface DesktopWidgetDay {
  date: string;
  tokens: number;
  costUsd: number;
}

export interface CollapsedWidgetMetric {
  title: string;
  /** Whether `value` is a USD cost or a token count. */
  kind: 'cost' | 'tokens';
  value: number;
  tokens: number;
}

export function desktopWidgetRecentDateKeys(count: number, todayIso: string): string[] {
  const [y = 2026, m = 1, d = 1] = todayIso.split('-').map(Number);
  const base = new Date(Date.UTC(y, m - 1, d));
  return Array.from({ length: count }, (_, idx) => {
    const dt = new Date(base);
    dt.setUTCDate(base.getUTCDate() - (count - 1 - idx));
    return dt.toISOString().slice(0, 10);
  });
}

/**
 * Single-line figure shown while a desktop card is collapsed into its
 * compact strip: the same window the expanded card summarizes.
 */
export function collapsedWidgetMetric(
  widgetId: DesktopWidgetId,
  days: DesktopWidgetDay[],
  todayIso: string,
): CollapsedWidgetMetric {
  const byDate = new Map(days.map((row) => [row.date, row]));
  const sumOver = (windowDays: number) => {
    let tokens = 0;
    let costUsd = 0;
    for (const key of desktopWidgetRecentDateKeys(windowDays, todayIso)) {
      const row = byDate.get(key);
      tokens += row?.tokens ?? 0;
      costUsd += row?.costUsd ?? 0;
    }
    return { tokens, costUsd };
  };
  const title = DESKTOP_WIDGET_TITLES[widgetId];
  if (widgetId === 'today-pulse') {
    const { tokens, costUsd } = sumOver(1);
    return { title, kind: 'cost', value: costUsd, tokens };
  }
  if (widgetId === 'token-mix') {
    const { tokens } = sumOver(7);
    return { title, kind: 'tokens', value: tokens, tokens };
  }
  if (widgetId === 'usage-heatmap') {
    const { tokens } = sumOver(84);
    return { title, kind: 'tokens', value: tokens, tokens };
  }
  const { tokens, costUsd } = sumOver(7);
  return { title, kind: 'cost', value: costUsd, tokens };
}

export interface WidgetSyncFailure {
  /** `load` = the card could not read local data; `sync` = a sync round failed. */
  source: 'load' | 'sync';
  message: string | null;
  occurredAt: number;
}

export interface WidgetSyncStatus {
  failed: boolean;
  /** Short label rendered on the card header chip. */
  label: string;
  /** Hover text with the last successful update time and error detail. */
  detail: string;
}

function defaultClock(timestamp: number): string {
  const date = new Date(timestamp);
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}

/**
 * While sync fails the card keeps rendering the last successful dataset; this
 * describes the failure chip so users know the numbers may be stale.
 */
export function describeWidgetSyncStatus(
  failure: WidgetSyncFailure | null,
  lastUpdatedAt: number | null,
  formatClock: (timestamp: number) => string = defaultClock,
): WidgetSyncStatus {
  if (!failure) return { failed: false, label: '', detail: '' };
  const updated = lastUpdatedAt
    ? `上次数据更新于 ${formatClock(lastUpdatedAt)}`
    : '暂无成功同步的数据';
  const reason = failure.message?.trim();
  return {
    failed: true,
    label: '同步失败',
    detail: reason
      ? `同步失败，显示上次数据：${reason}（${updated}）`
      : `同步失败，显示上次数据（${updated}）`,
  };
}
