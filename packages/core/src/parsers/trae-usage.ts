import { setTimeout as delay } from 'node:timers/promises';
import { localEvidence } from '../local-metrics.js';
import type { QueueBucket } from '../types.js';
import { bucketKey, toUtcHalfHourStart } from '../queue/keys.js';
import { record, traeAccountRequest, TRAE_CN_API_ORIGIN, TRAE_CN_USAGE_COLLECTOR, TRAE_USAGE_COLLECTOR, type TraeAccount } from './trae-account.js';

export const TRAE_USAGE_PAGE_SIZE = 20;
export const TRAE_USAGE_MAX_PAGES = 500;
/** Stop bisecting once a window is this short; denser days still fail loudly. */
const TRAE_USAGE_MIN_SLICE_SECONDS = 24 * 60 * 60;

function integer(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) throw new Error('TRAE_USAGE_FORMAT_CHANGED');
  return value;
}

export function traeUsageCollector(account: Pick<TraeAccount, 'origin'>): string {
  return account.origin === TRAE_CN_API_ORIGIN ? TRAE_CN_USAGE_COLLECTOR : TRAE_USAGE_COLLECTOR;
}

/** A session row is a mutable account snapshot, never an incremental event. */
export function traeUsageBuckets(
  rows: unknown[],
  since: number,
  until: number,
  collector: string = TRAE_USAGE_COLLECTOR,
): QueueBucket[] {
  const sessions = new Map<string, Record<string, unknown>>();
  for (const value of rows) {
    const row = record(value);
    const time = integer(row.usage_time);
    if (typeof row.session_id !== 'string' || !row.session_id || row.session_id.length > 512) throw new Error('TRAE_USAGE_FORMAT_CHANGED');
    // A session can have separate model/type rows. Drop only exact duplicates.
    const key = JSON.stringify([row.session_id, time, row.model_name, row.usage_source, row.product_type_list, row.mode]);
    const previous = sessions.get(key);
    if (previous && JSON.stringify(previous) !== JSON.stringify(row)) throw new Error('TRAE_USAGE_CHANGED_DURING_PAGINATION');
    sessions.set(key, row);
  }
  const buckets = new Map<string, QueueBucket>();
  for (const row of sessions.values()) {
    const time = row.usage_time as number;
    if (time < since || time > until) continue;
    const extra = record(row.extra_info);
    const prompt = integer(extra.input_token), output = integer(extra.output_token);
    const read = integer(extra.cache_read_token ?? 0), write = integer(extra.cache_write_token ?? 0);
    // Match the existing Trae prompt convention: cache reads are part of input.
    // Non-zero writes need vendor validation; do not silently inflate totals.
    if (read > prompt || write > 0) throw new Error('TRAE_CACHE_WRITE_UNVERIFIED');
    const hour = toUtcHalfHourStart(new Date(time * 1000).toISOString());
    if (!hour) throw new Error('TRAE_USAGE_FORMAT_CHANGED');
    const model = typeof row.model_name === 'string' && row.model_name.trim() ? row.model_name.trim() : 'trae-auto';
    if (model.length > 200 || /[\x00-\x1f]/.test(model)) throw new Error('TRAE_USAGE_FORMAT_CHANGED');
    const reportedCostValid = typeof row.dollar_float === 'number' && Number.isFinite(row.dollar_float) && row.dollar_float >= 0;
    // International rows must carry the vendor cost; mainland usage may omit it
    // (credit billing), in which case pricing falls back to the model table.
    if (collector === TRAE_USAGE_COLLECTOR ? !reportedCostValid
      : row.dollar_float !== undefined && row.dollar_float !== null && !reportedCostValid) throw new Error('TRAE_USAGE_FORMAT_CHANGED');
    const candidate: QueueBucket = {
      source: 'trae', collector, model, project: 'unknown', hour_start: hour,
      input_tokens: prompt - read, output_tokens: output, cached_input_tokens: read,
      cache_creation_input_tokens: 0, reasoning_output_tokens: 0,
      total_tokens: prompt + output, conversation_count: 0,
      // Session aggregation cannot establish request counts.
      local_metrics: localEvidence(0, false, true, true),
      ...(reportedCostValid ? { reported_cost_usd: row.dollar_float as number } : {}),
    };
    const key = bucketKey(candidate), previous = buckets.get(key);
    if (previous) {
      previous.input_tokens += candidate.input_tokens;
      previous.output_tokens += candidate.output_tokens;
      previous.cached_input_tokens += candidate.cached_input_tokens;
      previous.total_tokens += candidate.total_tokens;
      if (candidate.reported_cost_usd !== undefined) previous.reported_cost_usd = (previous.reported_cost_usd ?? 0) + candidate.reported_cost_usd;
    } else buckets.set(key, candidate);
  }
  return [...buckets.values()];
}

type FetchOptions = {
  fetcher?: typeof fetch;
  now?: number;
  pageDelayMs?: number;
  /** Test-only override so oversized-window coverage does not walk 500 pages. */
  maxPages?: number;
};

/** One inclusive `[since, until]` window. Throws `TRAE_USAGE_TOO_MANY_PAGES` when capped. */
async function fetchTraeUsageRange(
  account: TraeAccount,
  since: number,
  until: number,
  options: FetchOptions,
): Promise<unknown[]> {
  const rows: unknown[] = [];
  const pages = new Set<string>();
  const maxPages = options.maxPages ?? TRAE_USAGE_MAX_PAGES;
  for (let page = 1; page <= maxPages; page++) {
    const data = await traeAccountRequest(account, 'query_user_usage_group_by_session', {
      start_time: since, end_time: until, page_size: TRAE_USAGE_PAGE_SIZE, page_num: page, usage_type: [5, 6],
    }, options.fetcher);
    const batch = data.user_usage_group_by_sessions;
    if (!Array.isArray(batch)) throw new Error('TRAE_USAGE_FORMAT_CHANGED');
    const signature = JSON.stringify(batch);
    if (batch.length && pages.has(signature)) throw new Error('TRAE_USAGE_PAGINATION_STALLED');
    pages.add(signature);
    rows.push(...batch);
    const total = data.total === undefined ? undefined : integer(data.total);
    if (!batch.length) {
      if (total !== undefined && rows.length < total) throw new Error('TRAE_USAGE_INCOMPLETE');
      return rows;
    }
    if (total !== undefined && rows.length >= total) return rows;
    await delay(options.pageDelayMs ?? 300);
  }
  throw new Error('TRAE_USAGE_TOO_MANY_PAGES');
}

/**
 * Prefer one window for light accounts. When Trae returns more sessions than one
 * pagination pass can hold, bisect the time range until each piece fits.
 */
async function fetchTraeUsageAdaptive(
  account: TraeAccount,
  since: number,
  until: number,
  options: FetchOptions,
): Promise<unknown[]> {
  try {
    return await fetchTraeUsageRange(account, since, until, options);
  } catch (error) {
    if (!(error instanceof Error) || error.message !== 'TRAE_USAGE_TOO_MANY_PAGES') throw error;
    if (until - since + 1 <= TRAE_USAGE_MIN_SLICE_SECONDS) throw error;
    const mid = since + Math.floor((until - since) / 2);
    const left = await fetchTraeUsageAdaptive(account, since, mid, options);
    await delay(options.pageDelayMs ?? 300);
    const right = await fetchTraeUsageAdaptive(account, mid + 1, until, options);
    return [...left, ...right];
  }
}

export async function fetchTraeUsage(
  account: TraeAccount,
  statsSince: string,
  options: FetchOptions = {},
): Promise<QueueBucket[]> {
  const since = Math.floor(Date.parse(statsSince) / 1000);
  const until = Math.floor((options.now ?? Date.now()) / 1000);
  if (!Number.isFinite(since) || since > until) throw new Error('TRAE_USAGE_RANGE_INVALID');
  const rows = await fetchTraeUsageAdaptive(account, since, until, options);
  return traeUsageBuckets(rows, since, until, traeUsageCollector(account));
}
