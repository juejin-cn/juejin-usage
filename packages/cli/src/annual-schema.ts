import { z } from 'zod';

const line = (max: number) => z.string().trim().min(1).max(max);
export const insights = z.strictObject({
  title: line(16),
  keywords: z.array(line(8)).min(3).max(5),
  timeline: line(50),
  agents: line(50),
  heat: line(50),
  auto: line(50),
  night: line(50),
  // Older v1 reports included a closing paragraph and a greeting.
  summary: line(150).optional(),
  message: line(50).optional(),
});
export const submission = z.strictObject({ snapshot: z.string().length(64), insights });
const count = z.int().nonnegative();
const rank = z.strictObject({ name: z.string(), tokens: count });
export function statsSchema(year: number) {
  const date = z.iso.date().refine((value) => value.startsWith(year + '-'));
  return z.strictObject({
    tokens: count,
    sessions: count,
    usd: z.number().nonnegative(),
    streak: count,
    activeDays: count,
    daily: z.record(date, count),
    longestModelDays: count,
    latest: z.strictObject({ day: date, time: z.iso.time({ precision: -1 }) }).nullable(),
    peak: rank.extend({ name: date }).nullable(),
    modelCount: count,
    models: z.array(rank),
    tools: z.array(rank),
    months: z.array(z.strictObject({ tokens: count, model: z.string().nullable() })).length(12),
  });
}
export const reportSchema = (year: number) =>
  z.strictObject({
    year: z.literal(year),
    schemaVersion: z.literal(1),
    stats: statsSchema(year),
    insights,
  });
