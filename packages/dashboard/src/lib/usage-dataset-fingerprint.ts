import type { UsageDataset } from './api';
import { localDateAndHour } from './stats-timezone.ts';

/**
 * Compare the chart inputs exactly. Corrections can redistribute the same
 * total across hours, projects and models, or change only cost or metrics.
 * The current local hour also determines the visible trend window.
 */
export function fingerprintUsageDataset(
  dataset: UsageDataset,
  rangeDays: number,
  now = new Date(),
): string {
  return JSON.stringify([
    rangeDays,
    localDateAndHour(now),
    dataset.syncStatus?.statsSince,
    dataset.summary,
    dataset.dailyRows,
    dataset.hourlyRows,
    dataset.modelRows,
    dataset.projectRows,
  ]);
}
