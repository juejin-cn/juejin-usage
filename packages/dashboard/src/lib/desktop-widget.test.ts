import assert from 'node:assert/strict';
import test from 'node:test';

import {
  collapsedWidgetMetric,
  describeWidgetSyncStatus,
  desktopWidgetRecentDateKeys,
} from './desktop-widget.ts';

const fixedClock = (timestamp: number) => {
  const date = new Date(timestamp);
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
};

test('recent date keys cover the window ending today in UTC-safe order', () => {
  assert.deepEqual(desktopWidgetRecentDateKeys(7, '2026-12-23'), [
    '2026-12-17',
    '2026-12-18',
    '2026-12-19',
    '2026-12-20',
    '2026-12-21',
    '2026-12-22',
    '2026-12-23',
  ]);
  assert.deepEqual(desktopWidgetRecentDateKeys(1, '2026-03-01'), ['2026-03-01']);
});

test('collapsed metric summarizes the same window as each expanded card', () => {
  const days = [
    { date: '2026-12-16', tokens: 999, costUsd: 99 },
    { date: '2026-12-17', tokens: 100, costUsd: 1 },
    { date: '2026-12-20', tokens: 200, costUsd: 2 },
    { date: '2026-12-22', tokens: 300, costUsd: 3 },
    { date: '2026-12-23', tokens: 400, costUsd: 4 },
  ];
  const today = collapsedWidgetMetric('today-pulse', days, '2026-12-23');
  assert.deepEqual(today, { title: '今日脉冲', kind: 'cost', value: 4, tokens: 400 });

  const mix = collapsedWidgetMetric('token-mix', days, '2026-12-23');
  assert.deepEqual(mix, {
    title: '工具与模型分布',
    kind: 'tokens',
    value: 1000,
    tokens: 1000,
  });

  const heatmap = collapsedWidgetMetric('usage-heatmap', days, '2026-12-23');
  assert.equal(heatmap.kind, 'tokens');
  assert.equal(heatmap.value, 1999);

  const ticker = collapsedWidgetMetric('cost-ticker', days, '2026-12-23');
  assert.deepEqual(ticker, { title: '7日消耗趋势', kind: 'cost', value: 10, tokens: 1000 });
});

test('collapsed metric tolerates missing days', () => {
  assert.deepEqual(collapsedWidgetMetric('cost-ticker', [], '2026-12-23'), {
    title: '7日消耗趋势',
    kind: 'cost',
    value: 0,
    tokens: 0,
  });
});

test('sync status stays quiet without a failure', () => {
  assert.deepEqual(describeWidgetSyncStatus(null, null), { failed: false, label: '', detail: '' });
});

test('sync status keeps last data hint and reason while failed', () => {
  const failure = {
    source: 'sync' as const,
    message: '本地服务正在恢复，请稍后重试',
    occurredAt: 0,
  };
  const updatedAt = new Date(2026, 11, 23, 9, 5).getTime();
  const status = describeWidgetSyncStatus(failure, updatedAt, fixedClock);
  assert.equal(status.failed, true);
  assert.equal(status.label, '同步失败');
  assert.match(status.detail, /显示上次数据/);
  assert.match(status.detail, /本地服务正在恢复/);
  assert.match(status.detail, /09:05/);

  const withoutData = describeWidgetSyncStatus(
    { source: 'load', message: null, occurredAt: 0 },
    null,
    fixedClock,
  );
  assert.equal(withoutData.failed, true);
  assert.match(withoutData.detail, /暂无成功同步的数据/);
});
