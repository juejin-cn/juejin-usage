import { setTimeout as delay } from 'node:timers/promises';
import { localEvidence } from '../local-metrics.js';
import type { QueueBucket } from '../types.js';
import { bucketKey, toUtcHalfHourStart } from '../queue/keys.js';
import { record, traeAccountRequest, traeCnSessionUsage, TRAE_CN_API_ORIGIN, TRAE_CN_USAGE_COLLECTOR, TRAE_USAGE_COLLECTOR, type TraeAccount } from './trae-account.js';

export const TRAE_USAGE_PAGE_SIZE = 20;
export const TRAE_USAGE_MAX_PAGES = 500;
/** Stop bisecting once a window is this short; denser days still fail loudly. */
const TRAE_USAGE_MIN_SLICE_SECONDS = 24 * 60 * 60;
/** Mainland pay history rejects ranges longer than the console's 30-day window. */
const TRAE_CN_LEGACY_CHUNK_SECONDS = 30 * 24 * 60 * 60;
/** Newer CN usage APIs only retain history from this Shanghai calendar day. */
const TRAE_CN_V2_FLOOR = '2026-12-11';
/** Newer CN usage APIs reject windows longer than 31 days. */
const TRAE_CN_V2_MAX_DAYS = 31;
const TRAE_CN_DAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' });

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
    // International writes stay unverified. Mainland rows expose cache writes as a
    // separate counter, so they are kept instead of failing the whole snapshot.
    if (read > prompt || (write > 0 && collector !== TRAE_CN_USAGE_COLLECTOR)) throw new Error('TRAE_CACHE_WRITE_UNVERIFIED');
    const created = collector === TRAE_CN_USAGE_COLLECTOR ? write : 0;
    const hour = toUtcHalfHourStart(new Date(time * 1000).toISOString());
    if (!hour) throw new Error('TRAE_USAGE_FORMAT_CHANGED');
    const model = typeof row.model_name === 'string' && row.model_name.trim() ? row.model_name.trim() : 'trae-auto';
    if (model.length > 200 || /[\x00-\x1f]/.test(model)) throw new Error('TRAE_USAGE_FORMAT_CHANGED');
    const reportedCostValid = typeof row.dollar_float === 'number' && Number.isFinite(row.dollar_float) && row.dollar_float >= 0;
    // International rows must carry the vendor cost. Mainland credit billing often
    // returns dollar_float 0 beside a CNY amount, so only a positive USD value is kept.
    if (collector === TRAE_USAGE_COLLECTOR ? !reportedCostValid
      : row.dollar_float !== undefined && row.dollar_float !== null && !reportedCostValid) throw new Error('TRAE_USAGE_FORMAT_CHANGED');
    const useReportedCost = reportedCostValid && (collector !== TRAE_CN_USAGE_COLLECTOR || (row.dollar_float as number) > 0);
    const candidate: QueueBucket = {
      source: 'trae', collector, model, project: 'unknown', hour_start: hour,
      input_tokens: prompt - read, output_tokens: output, cached_input_tokens: read,
      cache_creation_input_tokens: created, reasoning_output_tokens: 0,
      total_tokens: prompt + output + created, conversation_count: 0,
      // Session aggregation cannot establish request counts.
      local_metrics: localEvidence(0, false, true, true),
      ...(useReportedCost ? { reported_cost_usd: row.dollar_float as number } : {}),
    };
    const key = bucketKey(candidate), previous = buckets.get(key);
    if (previous) {
      previous.input_tokens += candidate.input_tokens;
      previous.output_tokens += candidate.output_tokens;
      previous.cached_input_tokens += candidate.cached_input_tokens;
      previous.cache_creation_input_tokens += candidate.cache_creation_input_tokens;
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
      start_time: since, end_time: until, page_size: TRAE_USAGE_PAGE_SIZE, page_num: page,
      usage_type: account.origin === TRAE_CN_API_ORIGIN ? [7] : [5, 6],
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

function cnCalendarDate(seconds: number): string {
  return TRAE_CN_DAY.format(new Date(seconds * 1000));
}

function addCnDays(date: string, days: number): string {
  return cnCalendarDate(Math.floor(Date.parse(`${date}T00:00:00+08:00`) / 1000) + days * 86_400);
}

function hasCnTokenExtra(row: Record<string, unknown>): boolean {
  const extra = record(row.extra_info);
  return typeof extra.input_token === 'number' && typeof extra.output_token === 'number';
}

function cnSessionId(value: unknown): string {
  if (typeof value !== 'string' || !value || value.length > 512) throw new Error('TRAE_USAGE_FORMAT_CHANGED');
  return value;
}

function cnModelName(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function cnOccurredSeconds(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) throw new Error('TRAE_USAGE_FORMAT_CHANGED');
  return Math.floor(value > 1e12 ? value / 1000 : value);
}

function cnDetailRow(item: Record<string, unknown>, fallbackModel: string): Record<string, unknown> {
  const pricing = Array.isArray(item.pricing_details) ? item.pricing_details : [];
  let model = '';
  for (const entry of pricing) {
    model = cnModelName(record(entry).user_selected_model_display_name);
    if (model) break;
  }
  return {
    session_id: cnSessionId(item.secondary_aggregation_id),
    usage_time: cnOccurredSeconds(item.last_occurred_at ?? item.first_occurred_at),
    model_name: model || fallbackModel || 'trae-auto',
  };
}

function cnProjectModel(project: Record<string, unknown>): string {
  const models = Array.isArray(project.models) ? project.models : [];
  for (const entry of models) {
    const model = record(entry);
    const name = cnModelName(model.model_display_name) || cnModelName(model.model);
    if (name) return name;
  }
  return '';
}

async function fetchCnLegacyRows(account: TraeAccount, since: number, until: number, options: FetchOptions): Promise<unknown[]> {
  const rows: unknown[] = [];
  let chunkEnd = until;
  while (chunkEnd >= since) {
    const chunkStart = Math.max(since, chunkEnd - TRAE_CN_LEGACY_CHUNK_SECONDS + 1);
    rows.push(...await fetchTraeUsageAdaptive(account, chunkStart, chunkEnd, options));
    if (chunkStart <= since) break;
    chunkEnd = chunkStart - 1;
    await delay(options.pageDelayMs ?? 300);
  }
  return rows;
}

async function fetchCnCursorItems(
  account: TraeAccount,
  endpoint: 'query_user_usage_primary' | 'query_user_usage_detail',
  body: Record<string, unknown>,
  options: FetchOptions,
): Promise<Record<string, unknown>[]> {
  const items: Record<string, unknown>[] = [];
  const seen = new Set<string>();
  const maxPages = options.maxPages ?? TRAE_USAGE_MAX_PAGES;
  let cursor: string | undefined;
  for (let page = 1; page <= maxPages; page++) {
    const data = await traeAccountRequest(account, endpoint, cursor ? { ...body, cursor } : body, options.fetcher);
    if (!Array.isArray(data.items)) throw new Error('TRAE_USAGE_FORMAT_CHANGED');
    for (const item of data.items) items.push(record(item));
    const next = typeof data.next_cursor === 'string' && data.next_cursor ? data.next_cursor : undefined;
    const fullPage = data.items.length >= TRAE_USAGE_PAGE_SIZE;
    const hasMore = data.has_more === true || (data.has_more !== false && fullPage && Boolean(next));
    if (!hasMore) return items;
    if (!next || seen.has(next)) throw new Error('TRAE_USAGE_PAGINATION_STALLED');
    seen.add(next);
    cursor = next;
    await delay(options.pageDelayMs ?? 300);
  }
  throw new Error('TRAE_USAGE_TOO_MANY_PAGES');
}

function cnV2Windows(since: number, until: number): Array<{ start: string; end: string }> {
  const end = cnCalendarDate(until);
  if (end < TRAE_CN_V2_FLOOR) return [];
  const windows: Array<{ start: string; end: string }> = [];
  let start = cnCalendarDate(since);
  if (start < TRAE_CN_V2_FLOOR) start = TRAE_CN_V2_FLOOR;
  while (start <= end) {
    const limit = addCnDays(start, TRAE_CN_V2_MAX_DAYS - 1);
    const windowEnd = limit < end ? limit : end;
    windows.push({ start, end: windowEnd });
    start = addCnDays(windowEnd, 1);
  }
  return windows;
}

async function fetchCnV2Rows(account: TraeAccount, since: number, until: number, options: FetchOptions): Promise<Record<string, unknown>[]> {
  const rows = new Map<string, Record<string, unknown>>();
  for (const window of cnV2Windows(since, until)) {
    const projects = await fetchCnCursorItems(account, 'query_user_usage_primary', {
      start_date: window.start, end_date: window.end, sort_order: 'desc', page_size: TRAE_USAGE_PAGE_SIZE, page_num: 1,
    }, options);
    for (const project of projects) {
      const projectId = cnSessionId(project.primary_aggregation_id);
      const details = await fetchCnCursorItems(account, 'query_user_usage_detail', {
        start_date: window.start, end_date: window.end, page_size: TRAE_USAGE_PAGE_SIZE, page_num: 1,
        primary_aggregation_id: projectId,
        primary_aggregation_type: typeof project.primary_aggregation_type === 'number' ? project.primary_aggregation_type : 3,
        source_product: typeof project.source_product === 'number' ? project.source_product : 1,
        ...(typeof project.primary_row_key === 'string' && project.primary_row_key ? { primary_row_key: project.primary_row_key } : {}),
      }, options);
      if (!details.length && typeof project.usage_amount === 'number' && project.usage_amount > 0) throw new Error('TRAE_USAGE_INCOMPLETE');
      const fallback = cnProjectModel(project);
      for (const detail of details) {
        const row = cnDetailRow(detail, fallback);
        const previous = rows.get(row.session_id as string);
        if (!previous || (row.usage_time as number) >= (previous.usage_time as number)) rows.set(row.session_id as string, row);
      }
    }
  }
  return [...rows.values()];
}

async function fillCnSessionTokens(account: TraeAccount, rows: Record<string, unknown>[], options: FetchOptions): Promise<void> {
  const cache = new Map<string, Record<string, unknown>>();
  for (const row of rows) {
    if (hasCnTokenExtra(row)) continue;
    const sessionId = cnSessionId(row.session_id);
    let session = cache.get(sessionId);
    if (!session) {
      session = await traeCnSessionUsage(account, sessionId, options.fetcher);
      cache.set(sessionId, session);
      await delay(options.pageDelayMs ?? 300);
    }
    const extra = record(session.extra_info);
    if (typeof extra.input_token !== 'number' || typeof extra.output_token !== 'number') throw new Error('TRAE_USAGE_INCOMPLETE');
    row.extra_info = extra;
    if (!cnModelName(row.model_name)) row.model_name = cnModelName(session.model_name) || 'trae-auto';
    if (row.usage_time === undefined && session.usage_time !== undefined) row.usage_time = session.usage_time;
  }
}

async function fetchCnUsageRows(account: TraeAccount, since: number, until: number, options: FetchOptions): Promise<unknown[]> {
  const legacy = (await fetchCnLegacyRows(account, since, until, options)).map(value => record(value));
  const covered = new Set(legacy.map(row => cnSessionId(row.session_id)));
  const rows = [...legacy];
  for (const row of await fetchCnV2Rows(account, since, until, options)) {
    if (!covered.has(row.session_id as string)) rows.push(row);
  }
  await fillCnSessionTokens(account, rows, options);
  return rows;
}

export async function fetchTraeUsage(
  account: TraeAccount,
  statsSince: string,
  options: FetchOptions = {},
): Promise<QueueBucket[]> {
  const since = Math.floor(Date.parse(statsSince) / 1000);
  const until = Math.floor((options.now ?? Date.now()) / 1000);
  if (!Number.isFinite(since) || since > until) throw new Error('TRAE_USAGE_RANGE_INVALID');
  const rows = account.origin === TRAE_CN_API_ORIGIN
    ? await fetchCnUsageRows(account, since, until, options)
    : await fetchTraeUsageAdaptive(account, since, until, options);
  return traeUsageBuckets(rows, since, until, traeUsageCollector(account));
}
