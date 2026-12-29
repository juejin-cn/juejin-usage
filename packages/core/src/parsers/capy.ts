/**
 * Capy usage reader — source capy, collector capy.
 *
 * Capy keeps no local token ledger; its public API exposes hourly per-model
 * usage through `GET /usage/series?granularity=hour&groupBy=item`.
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
  dimensions?: unknown;
  llmDollars?: unknown;
  tokens?: unknown;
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
  const toIso = (options.now ?? new Date()).toISOString();
  const sinceMs = Date.parse(options.sinceIso);
  const state: BucketAccumulator = new Map();
  const costByModelHour = new Map<string, number>();
  let itemsParsed = 0;
  let cursor: string | null = null;
  let pages = 0;

  for (;;) {
    const params = new URLSearchParams({
      from: options.sinceIso,
      to: toIso,
      granularity: 'hour',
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
      const input_tokens = nonNegative(tokens.inputTokens);
      const output_tokens = nonNegative(tokens.outputTokens);
      const cached_input_tokens = nonNegative(tokens.cacheReadTokens);
      const cache_creation_input_tokens = nonNegative(tokens.cacheWriteTokens);
      const total_tokens =
        input_tokens + output_tokens + cached_input_tokens + cache_creation_input_tokens;
      if (total_tokens <= 0) continue;
      const startMs = typeof item.start === 'string' ? Date.parse(item.start) : Number.NaN;
      if (!Number.isFinite(startMs)) continue;
      if (Number.isFinite(sinceMs) && startMs < sinceMs) continue;
      const hourStart = toUtcHalfHourStart(new Date(startMs).toISOString());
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
      const dollars = Number(item.llmDollars);
      if (Number.isFinite(dollars) && dollars > 0) {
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

  const buckets = bucketsFromState(state, 'capy').map((bucket) => {
    const cost = costByModelHour.get(`${bucket.model}|${bucket.hour_start}`);
    return cost != null && cost > 0 ? { ...bucket, reported_cost_usd: cost } : bucket;
  });
  return { buckets, itemsParsed };
}
