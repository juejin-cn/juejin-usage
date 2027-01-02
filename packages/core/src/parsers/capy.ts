/**
 * Capy usage reader — source capy, collector capy.
 *
 * Capy keeps no local token ledger; its public API exposes per-model usage
 * through `GET /usage/series`. Hour buckets are limited to 31 days, so older
 * history is read with `granularity=day`. `inputTokens` includes cache reads
 * and writes.
 * Authentication uses an organization-scoped `capy_...` API key from
 * Settings → API, read from `CAPY_API_KEY` or `~/.ai-usage/capy-api-key`.
 */
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

import type { QueueBucket, TokenTotals } from '../types.js';
import { toUtcHalfHourStart } from '../queue/keys.js';
import { accumulateBucket, bucketsFromState, type BucketAccumulator } from './shared.js';

export const CAPY_COLLECTOR = 'capy';
const DEFAULT_CAPY_API_BASE = 'https://api.capy.ai/api/v1';

function expandHome(value: string): string {
  if (value === '~') return homedir();
  if (value.startsWith('~/') || value.startsWith('~\\')) return join(homedir(), value.slice(2));
  return value;
}

/** API key from CAPY_API_KEY, else the local key file; null when not configured. */
export function capyApiKey(): string | null {
  const env = process.env.CAPY_API_KEY?.trim();
  if (env) return env;
  const explicitFile = process.env.CAPY_API_KEY_FILE?.trim();
  const file = explicitFile ? expandHome(explicitFile) : join(homedir(), '.ai-usage', 'capy-api-key');
  try {
    if (!existsSync(file)) return null;
    const value = readFileSync(file, 'utf8').trim();
    return value || null;
  } catch {
    return null;
  }
}

export function hasCapyApiKey(): boolean {
  return capyApiKey() !== null;
}

export function capyApiBase(): string {
  return (process.env.CAPY_API_BASE?.trim() || DEFAULT_CAPY_API_BASE).replace(/\/+$/, '');
}

function nonNegative(value: unknown): number {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? Math.floor(number) : 0;
}

function asObject(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

interface CapySeriesItem {
  start?: unknown;
  end?: unknown;
  dimensions?: unknown;
  llmDollars?: unknown;
  billedDollars?: unknown;
  tokens?: unknown;
}

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
/** tokscale keeps hour buckets inside 30 days; Capy rejects hour windows past 31. */
const HOURLY_WINDOW_DAYS = 30;
/** Capy day windows reach back at most one year. */
const DAILY_WINDOW_DAYS = 364;

function utcMidnightDaysAgo(now: Date, days: number): Date {
  const shifted = new Date(now.getTime() - days * DAY_MS);
  return new Date(Date.UTC(shifted.getUTCFullYear(), shifted.getUTCMonth(), shifted.getUTCDate()));
}

function reportedDollars(item: Record<string, unknown>): number {
  const billed = Number(item.billedDollars);
  if (Number.isFinite(billed) && billed > 0) return billed;
  const llm = Number(item.llmDollars);
  return Number.isFinite(llm) && llm > 0 ? llm : 0;
}

export interface CapyUsageResult {
  buckets: QueueBucket[];
  itemsParsed: number;
}

export async function fetchCapyUsageBuckets(options: {
  apiKey: string;
  sinceIso: string;
  now?: Date;
  baseUrl?: string;
  fetchImpl?: typeof fetch;
}): Promise<CapyUsageResult> {
  const baseUrl = (options.baseUrl ?? capyApiBase()).replace(/\/+$/, '');
  const fetchImpl = options.fetchImpl ?? fetch;
  const now = options.now ?? new Date();
  const toIso = now.toISOString();
  const sinceMs = Date.parse(options.sinceIso);
  const state: BucketAccumulator = new Map();
  const costByModelHour = new Map<string, number>();
  let itemsParsed = 0;

  const hourlyFrom = utcMidnightDaysAgo(now, HOURLY_WINDOW_DAYS);
  const windows: Array<{ granularity: 'hour' | 'day'; from: string; to: string }> = [];
  if (!Number.isFinite(sinceMs) || sinceMs >= hourlyFrom.getTime()) {
    windows.push({ granularity: 'hour', from: options.sinceIso, to: toIso });
  } else {
    let dayTo = hourlyFrom;
    const earliest = utcMidnightDaysAgo(now, DAILY_WINDOW_DAYS);
    let dayFromMs = Math.max(sinceMs, earliest.getTime());
    while (dayFromMs < dayTo.getTime()) {
      const spanStart = Math.max(dayFromMs, dayTo.getTime() - DAILY_WINDOW_DAYS * DAY_MS);
      windows.push({
        granularity: 'day',
        from: new Date(spanStart).toISOString(),
        to: dayTo.toISOString(),
      });
      dayTo = new Date(spanStart);
      if (spanStart <= sinceMs) break;
    }
    windows.push({ granularity: 'hour', from: hourlyFrom.toISOString(), to: toIso });
  }

  for (const window of windows) {
    let cursor: string | null = null;
    let pages = 0;
    for (;;) {
      const params = new URLSearchParams({
        from: window.from,
        to: window.to,
        granularity: window.granularity,
        groupBy: 'item',
        limit: '1000',
      });
      if (cursor) params.set('cursor', cursor);
      const res = await fetchImpl(`${baseUrl}/usage/series?${params.toString()}`, {
        headers: {
          Authorization: `Bearer ${options.apiKey}`,
          Accept: 'application/json',
        },
      });
      if (!res.ok) {
        const text = await res.text().catch(() => '');
        throw new Error(`CAPY_API_${res.status}: ${text.slice(0, 200)}`);
      }
      const body = asObject(await res.json());
      const items = Array.isArray(body?.items) ? (body.items as CapySeriesItem[]) : [];
      for (const rawItem of items) {
        const item = asObject(rawItem);
        if (!item) continue;
        const dimensions = asObject(item.dimensions);
        const itemType = typeof dimensions?.itemType === 'string' ? dimensions.itemType : '';
        if (itemType && itemType !== 'llm') continue;
        const model =
          (typeof dimensions?.model === 'string' && dimensions.model.trim()) ||
          (typeof dimensions?.itemId === 'string' && dimensions.itemId.trim()) ||
          '';
        if (!model) continue;
        const tokens = asObject(item.tokens);
        if (!tokens) continue;
        const rawInput = nonNegative(tokens.inputTokens);
        const output_tokens = nonNegative(tokens.outputTokens);
        const cached_input_tokens = nonNegative(tokens.cacheReadTokens);
        const cache_creation_input_tokens = nonNegative(tokens.cacheWriteTokens);
        // Capy inputTokens already includes cache reads and writes.
        const input_tokens = Math.max(0, rawInput - cached_input_tokens - cache_creation_input_tokens);
        const total_tokens =
          input_tokens + output_tokens + cached_input_tokens + cache_creation_input_tokens;
        if (total_tokens <= 0) continue;
        const startMs = typeof item.start === 'string' ? Date.parse(item.start) : Number.NaN;
        if (!Number.isFinite(startMs)) continue;
        const endMs = typeof item.end === 'string' ? Date.parse(item.end) : Number.NaN;
        if (Number.isFinite(sinceMs) && Number.isFinite(endMs) && endMs <= sinceMs) continue;
        if (Number.isFinite(sinceMs) && !Number.isFinite(endMs) && startMs < sinceMs) continue;
        const stampMs =
          Number.isFinite(endMs) && endMs - startMs > HOUR_MS
            ? startMs + Math.min(12 * HOUR_MS, (endMs - startMs) / 2)
            : startMs;
        const hourStart = toUtcHalfHourStart(new Date(stampMs).toISOString());
        if (!hourStart) continue;
        const totals: TokenTotals = {
          input_tokens,
          output_tokens,
          cached_input_tokens,
          cache_creation_input_tokens,
          reasoning_output_tokens: 0,
          total_tokens,
          conversation_count: 0,
        };
        accumulateBucket(state, 'capy', model, 'unknown', hourStart, totals, CAPY_COLLECTOR);
        const dollars = reportedDollars(item);
        if (dollars > 0) {
          const costKey = `${model}|${hourStart}`;
          costByModelHour.set(costKey, (costByModelHour.get(costKey) ?? 0) + dollars);
        }
        itemsParsed += 1;
      }
      const nextCursor = typeof body?.cursor === 'string' && body.cursor ? body.cursor : null;
      if (!nextCursor) break;
      if (nextCursor === cursor || pages >= 500) throw new Error('CAPY_API_CURSOR_LOOP');
      cursor = nextCursor;
      pages += 1;
    }
  }

  const buckets = bucketsFromState(state, 'capy').map((bucket) => {
    const cost = costByModelHour.get(`${bucket.model}|${bucket.hour_start}`);
    return cost != null && cost > 0 ? { ...bucket, reported_cost_usd: cost } : bucket;
  });
  return { buckets, itemsParsed };
}
