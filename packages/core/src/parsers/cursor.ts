import { localEvidence, validUsageFields } from '../local-metrics.js';
import { readFile } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';

import type { CursorsFile, QueueBucket, TokenTotals } from '../types.js';
import { cursorCliConfigPath, cursorStateVscdbPath } from '../paths.js';
import { toUtcHalfHourStart } from '../queue/keys.js';
import {
  CursorSafeStorageError,
  unwrapCursorAccessToken,
} from '../subscription/readers/cursor-safe-storage.js';
import {
  accumulateBucket,
  bucketStateKey,
  bucketsFromState,
  computeTotalTokens,
  type BucketAccumulator,
} from './shared.js';
import { isSqliteLockError, queryDbJson, readSqliteWithSnapshot } from './sqlite.js';

const ACCESS_TOKEN_KEY = 'cursorAuth/accessToken';
const SESSION_COOKIE = 'WorkosCursorSessionToken';
const DEFAULT_FETCH_TIMEOUT_MS = 180_000;
/** Cursor rejects billing-item ranges longer than 31 days. */
const BILLING_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;
/** Overlap when resuming the watermark so late ledger rows are not missed. */
const BILLING_RESUME_OVERLAP_MS = 2 * 60 * 60 * 1000;
/** Cap windows per sync so a multi-month backfill does not block the UI for minutes. */
const BILLING_MAX_WINDOWS_PER_SYNC = 2;
/**
 * First Billing V2 sync (no watermark): walk back this far from now.
 * No fixed CSV cutover date — whichever day the old export died for a user,
 * segmented windows cover it as long as it falls in this lookback (and the
 * ledger still has rows). localCollectSince can be years earlier and must not
 * be walked raw.
 */
const BILLING_MAX_LOOKBACK_MS = 365 * 24 * 60 * 60 * 1000;
const HALF_HOUR_MS = 30 * 60 * 1000;
const BILLING_PAGE_SIZE = 500;
const BILLING_MAX_PAGES_PER_WINDOW = 200;
const BILLING_RETRY_DELAYS_MS = [1_000, 3_000, 9_000];
const BILLING_PRODUCTS = new Set(['cursor', 'grok-bot', 'grok-chat']);
type BillingTokenField = 'inputTokens' | 'cacheReadTokens' | 'cacheWriteTokens' | 'outputTokens';
const BILLING_USAGE_FIELDS = new Map<string, BillingTokenField>([
  ['prompt-text-tokens', 'inputTokens'],
  ['cached-prompt-text-tokens', 'cacheReadTokens'],
  ['cache-write-text-tokens', 'cacheWriteTokens'],
  ['completion-text-tokens', 'outputTokens'],
]);

function cursorFetchTimeoutMs(): number {
  const configuredTimeoutMs = Number(process.env.JUSAGE_CURSOR_FETCH_TIMEOUT_MS);
  return Number.isSafeInteger(configuredTimeoutMs) && configuredTimeoutMs > 0
    ? configuredTimeoutMs
    : DEFAULT_FETCH_TIMEOUT_MS;
}

function cursorWebBaseUrl(): string {
  return (process.env.CURSOR_WEB_BASE_URL?.trim() || 'https://cursor.com').replace(/\/+$/, '');
}

function cursorDashboardHeaders(cookie: string, accept: string): HeadersInit {
  const baseUrl = cursorWebBaseUrl();
  return {
    Accept: accept,
    Cookie: cookie,
    Origin: baseUrl,
    Referer: `${baseUrl}/dashboard?tab=usage`,
    'User-Agent':
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Prefer a previously accepted cookie only while it belongs to the current session. */
const COOKIE_CACHE_TTL_MS = 30 * 60_000;

let cookieCache: { cookie: string; cachedAt: number } | null = null;

/** Test seam. */
export function resetCursorCookieCache(): void {
  cookieCache = null;
}

const WORKOS_OAUTH_SUBJECT_RE = /^(google-oauth2|github|oidc|auth0)\|[^|]+$/;

export class CursorNotLoggedInError extends Error {
  skip = true;
  constructor(message = 'Cursor 未登录，请在 Cursor 中重新登录') {
    super(message);
    this.name = 'CursorNotLoggedInError';
  }
}

export class CursorSyncSkippedError extends Error {
  skip = true;
  constructor(message: string) {
    super(message);
    this.name = 'CursorSyncSkippedError';
  }
}

/** Billing V2 is not offered to this account; fall back to the CSV export. */
export class CursorBillingUnavailableError extends Error {
  constructor(message = 'Cursor Billing V2 不可用') {
    super(message);
    this.name = 'CursorBillingUnavailableError';
  }
}

function normalizeCursorSubject(subject: string): string | null {
  if (!subject) return null;
  const native = subject.match(/\|(user_[A-Za-z0-9_]+)$/);
  if (native) return native[1]!;
  if (WORKOS_OAUTH_SUBJECT_RE.test(subject)) return subject;
  return null;
}

function readCliAuthId(configPath: string): string | null {
  try {
    if (!existsSync(configPath)) return null;
    const raw = readFileSync(configPath, 'utf8');
    const config = JSON.parse(raw) as { authInfo?: { authId?: unknown } };
    return typeof config.authInfo?.authId === 'string' && config.authInfo.authId.trim()
      ? config.authInfo.authId.trim()
      : null;
  } catch {
    return null;
  }
}

function decodeJwtSub(jwt: string): string | null {
  try {
    const parts = jwt.split('.');
    if (parts.length !== 3) return null;
    const payload = JSON.parse(Buffer.from(parts[1]!, 'base64url').toString()) as { sub?: unknown };
    return typeof payload.sub === 'string' && payload.sub.trim() ? payload.sub.trim() : null;
  } catch {
    return null;
  }
}

/**
 * Cookie userIds to try. JWT subject first — `cli-config.json` can hold a
 * different/stale account, and pairing that id with the current access token
 * is a persistent 401.
 */
export function collectCursorSessionUserIds(jwt: string, cliAuthId?: string | null): string[] {
  const ids: string[] = [];
  const add = (value: string | null | undefined) => {
    const trimmed = value?.trim();
    if (!trimmed || ids.includes(trimmed)) return;
    if (!normalizeCursorSubject(trimmed) && !/^user_[A-Za-z0-9_]+$/.test(trimmed)) return;
    ids.push(trimmed);
  };
  const jwtSub = decodeJwtSub(jwt);
  add(normalizeCursorSubject(jwtSub ?? ''));
  add(jwtSub);
  add(normalizeCursorSubject(cliAuthId ?? ''));
  add(cliAuthId);
  return ids;
}

function readAccessToken(dbPath: string): string | null {
  const sql = `SELECT value FROM ItemTable WHERE key = '${ACCESS_TOKEN_KEY}' LIMIT 1`;
  const rows = readSqliteWithSnapshot(dbPath, (snapshot) =>
    queryDbJson(snapshot, sql, { maxBuffer: 4 * 1024 * 1024, timeout: 15_000 }),
  );
  const value = rows[0]?.value;
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed || null;
}

function sessionCookiesFromJwt(jwt: string): string[] {
  return collectCursorSessionUserIds(jwt, readCliAuthId(cursorCliConfigPath())).map(
    (userId) => `${SESSION_COOKIE}=${userId}%3A%3A${jwt}`,
  );
}

async function withCookieFallback<T>(
  cookies: string[],
  run: (cookie: string) => Promise<T>,
): Promise<{ value: T; cookie: string }> {
  let lastAuthError: CursorNotLoggedInError | null = null;
  for (const cookie of cookies) {
    try {
      return { value: await run(cookie), cookie };
    } catch (err) {
      if (err instanceof CursorNotLoggedInError) {
        lastAuthError = err;
        continue;
      }
      throw err;
    }
  }
  throw lastAuthError ?? new CursorNotLoggedInError();
}

function isRetryableCursorStatus(status: number): boolean {
  return status === 429 || status >= 500;
}

function remapCursorFetchFailure(err: unknown): never {
  const reason = err instanceof Error && err.name === 'TimeoutError' ? 'timeout' : 'network';
  throw new CursorSyncSkippedError(`Cursor 用量拉取跳过 (${reason})`);
}

async function fetchUsageCsv(cookie: string): Promise<string> {
  const url = `${cursorWebBaseUrl()}/api/dashboard/export-usage-events-csv?strategy=tokens`;

  let resp: Response;
  try {
    resp = await fetch(url, {
      headers: cursorDashboardHeaders(cookie, 'text/csv,*/*;q=0.8'),
      redirect: 'error',
      signal: AbortSignal.timeout(cursorFetchTimeoutMs()),
    });
  } catch (err) {
    remapCursorFetchFailure(err);
  }

  if (resp.status === 401 || resp.status === 403) {
    throw new CursorNotLoggedInError();
  }
  if (!resp.ok) {
    if (isRetryableCursorStatus(resp.status)) {
      throw new CursorSyncSkippedError(`Cursor 用量拉取跳过 (HTTP ${resp.status})`);
    }
    throw new Error(`Cursor API 返回 ${resp.status}`);
  }
  try {
    return await resp.text();
  } catch (err) {
    remapCursorFetchFailure(err);
  }
}

function normalizeCursorBillingMeter(name: string): string {
  return String(name).trim().toLowerCase().replace(/[\s_]+/g, '-');
}

function cursorBillingCount(value: unknown): number | null {
  const n = typeof value === 'number' ? value : typeof value === 'string' && value.trim() ? Number(value) : NaN;
  if (!Number.isSafeInteger(n) || n < 0) return null;
  return n;
}

/**
 * Map one Billing V2 item into the same record shape the CSV path uses.
 * Ignores principal / email / display name. Returns null for non-usage products.
 */
export function normalizeCursorBillingItem(item: unknown): CursorCsvRecord | null {
  if (!item || typeof item !== 'object') return null;
  const row = item as Record<string, unknown>;
  const product = typeof row.product === 'string' ? row.product : '';
  if (!BILLING_PRODUCTS.has(product)) return null;
  if (typeof row.chargeCategory === 'string' && row.chargeCategory !== 'usage') return null;

  const eventTime = typeof row.eventTime === 'string' ? row.eventTime : '';
  const timestamp = Date.parse(eventTime);
  if (!Number.isFinite(timestamp)) return null;

  const extras =
    row.displayExtras && typeof row.displayExtras === 'object'
      ? (row.displayExtras as Record<string, unknown>)
      : null;
  const reportedModel = typeof extras?.model === 'string' ? extras.model.trim() : '';
  const model = reportedModel || product || 'unknown';

  const counts = {
    inputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    outputTokens: 0,
  };
  const usage = row.usage && typeof row.usage === 'object' ? (row.usage as Record<string, unknown>) : {};
  let meters = 0;
  for (const [name, value] of Object.entries(usage)) {
    const field = BILLING_USAGE_FIELDS.get(normalizeCursorBillingMeter(name));
    if (!field) continue;
    const count = cursorBillingCount(value);
    if (count == null) return null;
    counts[field] += count;
    meters += 1;
  }

  const totalCount = cursorBillingCount(row.totalTokens);
  // No meters and no total → not a token row (do not invent a zero-token request).
  if (meters === 0 && totalCount == null) return null;
  if (meters === 0) return null;

  const pricing =
    row.pricing && typeof row.pricing === 'object' ? (row.pricing as Record<string, unknown>) : null;
  const currency = pricing?.currency;
  const contracted = pricing?.contracted;
  const usd =
    (!currency || currency === 'USD') &&
    (typeof contracted === 'number' || (typeof contracted === 'string' && contracted.trim()))
      ? Number(contracted)
      : NaN;

  return {
    cacheComplete: true,
    date: new Date(timestamp).toISOString(),
    model,
    inputTokens: counts.inputTokens,
    cacheWriteTokens: counts.cacheWriteTokens,
    cacheReadTokens: counts.cacheReadTokens,
    outputTokens: counts.outputTokens,
    totalTokens:
      totalCount ??
      counts.inputTokens + counts.cacheWriteTokens + counts.cacheReadTokens + counts.outputTokens,
    costUsd: Number.isFinite(usd) && usd > 0 ? usd : 0,
  };
}

/** A token-bearing row we cannot parse is not evidence that prior usage vanished. */
function validateBillingUsage(item: unknown, record: CursorCsvRecord | null): void {
  if (!item || typeof item !== 'object') return;
  const row = item as Record<string, unknown>;
  if (typeof row.product !== 'string' || !BILLING_PRODUCTS.has(row.product)) return;
  if (typeof row.chargeCategory === 'string' && row.chargeCategory !== 'usage') return;
  const total = cursorBillingCount(row.totalTokens);
  const hasMeters = row.usage && typeof row.usage === 'object' &&
    Object.keys(row.usage).some(name => normalizeCursorBillingMeter(name).includes('token'));
  if (!record && !hasMeters && row.hasTokenMeters !== true && !(total && total > 0)) return;
  if (!record || (total != null && total > 0 &&
    record.inputTokens + record.outputTokens + record.cacheReadTokens + record.cacheWriteTokens < total)) {
    throw new CursorSyncSkippedError('Cursor 账单 Token 字段不完整，已保留上次用量');
  }
}

interface BillingPage {
  data: unknown[];
  pagination: { hasMore: boolean; nextCursor?: string };
}

async function requestBillingPage(
  cookie: string,
  startMs: number,
  endMs: number,
  pageCursor: string | null,
): Promise<BillingPage> {
  const url = new URL(`${cursorWebBaseUrl()}/api/dashboard/v2/query-billing-items`);
  url.searchParams.set('scope', 'user');
  url.searchParams.set('startTime', new Date(startMs).toISOString());
  url.searchParams.set('endTime', new Date(endMs).toISOString());
  url.searchParams.set('pageSize', String(BILLING_PAGE_SIZE));
  if (pageCursor) url.searchParams.set('cursor', pageCursor);

  for (let attempt = 0; ; attempt += 1) {
    let resp: Response;
    try {
      resp = await fetch(url.toString(), {
        method: 'GET',
        headers: {
          ...cursorDashboardHeaders(cookie, 'application/json'),
          'x-cursor-dashboard-surface': 'v2',
        },
        redirect: 'error',
        signal: AbortSignal.timeout(cursorFetchTimeoutMs()),
      });
    } catch (err) {
      // Hard timeouts are not worth retrying under the same AbortSignal budget.
      if (err instanceof Error && err.name === 'TimeoutError') remapCursorFetchFailure(err);
      if (attempt < BILLING_RETRY_DELAYS_MS.length) {
        await sleep(BILLING_RETRY_DELAYS_MS[attempt]!);
        continue;
      }
      remapCursorFetchFailure(err);
    }

    if (resp.status === 401 || resp.status === 403) {
      throw new CursorNotLoggedInError();
    }
    if (isRetryableCursorStatus(resp.status) && attempt < BILLING_RETRY_DELAYS_MS.length) {
      await sleep(BILLING_RETRY_DELAYS_MS[attempt]!);
      continue;
    }
    if (!resp.ok) {
      if (isRetryableCursorStatus(resp.status)) {
        throw new CursorSyncSkippedError(`Cursor 用量拉取跳过 (HTTP ${resp.status})`);
      }
      throw new Error(`Cursor Billing V2 返回 ${resp.status}`);
    }

    let text: string;
    try {
      text = await resp.text();
    } catch (err) {
      if (err instanceof Error && err.name === 'TimeoutError') remapCursorFetchFailure(err);
      if (attempt < BILLING_RETRY_DELAYS_MS.length) {
        await sleep(BILLING_RETRY_DELAYS_MS[attempt]!);
        continue;
      }
      remapCursorFetchFailure(err);
    }

    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      throw new Error('Cursor Billing V2 响应无效');
    }

    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw new Error('Cursor Billing V2 响应无效');
    }
    const page = body as Record<string, unknown>;
    const pagination = page.pagination;

    // Individual accounts without a team may get HTTP 200 + availability only.
    if (
      page.availability === 'missing_team_id' &&
      page.data === undefined &&
      pagination === undefined
    ) {
      throw new CursorBillingUnavailableError(
        `Cursor Billing V2 不可用 (${String(page.availability)})`,
      );
    }

    if (
      !Array.isArray(page.data) ||
      !pagination ||
      typeof pagination !== 'object' ||
      Array.isArray(pagination) ||
      typeof (pagination as { hasMore?: unknown }).hasMore !== 'boolean' ||
      ((pagination as { hasMore: boolean }).hasMore &&
        (typeof (pagination as { nextCursor?: unknown }).nextCursor !== 'string' ||
          !(pagination as { nextCursor: string }).nextCursor))
    ) {
      throw new Error('Cursor Billing V2 响应无效');
    }

    return {
      data: page.data,
      pagination: pagination as BillingPage['pagination'],
    };
  }
}

/**
 * Fetch Billing V2 usage for [sinceMs, untilMs) in ≤30-day windows.
 * Dedupes by billingItemId. Auth / unavailable / skip errors propagate.
 */
export async function fetchCursorBillingItems(
  cookie: string,
  sinceMs: number,
  untilMs: number,
): Promise<CursorCsvRecord[]> {
  if (!Number.isFinite(sinceMs) || !Number.isFinite(untilMs) || sinceMs >= untilMs) return [];

  const records: CursorCsvRecord[] = [];
  const seen = new Set<string>();

  for (let windowStart = sinceMs; windowStart < untilMs; windowStart += BILLING_WINDOW_MS) {
    const windowEnd = Math.min(untilMs, windowStart + BILLING_WINDOW_MS);
    let pageCursor: string | null = null;
    const cursorsSeen = new Set<string>();

    for (let page = 0; ; page += 1) {
      if (page >= BILLING_MAX_PAGES_PER_WINDOW) {
        throw new CursorSyncSkippedError('Cursor 用量拉取跳过 (Billing V2 分页过多)');
      }
      const body = await requestBillingPage(cookie, windowStart, windowEnd, pageCursor);
      for (const item of body.data) {
        const record = normalizeCursorBillingItem(item);
        validateBillingUsage(item, record);
        if (!record) continue;
        const ts = Date.parse(record.date);
        if (!Number.isFinite(ts) || ts < windowStart || ts >= windowEnd) continue;
        const id =
          item && typeof item === 'object' && typeof (item as { billingItemId?: unknown }).billingItemId === 'string'
            ? (item as { billingItemId: string }).billingItemId
            : null;
        if (id) {
          if (seen.has(id)) continue;
          seen.add(id);
        }
        records.push(record);
      }
      if (!body.pagination.hasMore) break;
      pageCursor = body.pagination.nextCursor ?? null;
      if (!pageCursor || cursorsSeen.has(pageCursor)) {
        throw new Error('Cursor Billing V2 分页未前进');
      }
      cursorsSeen.add(pageCursor);
    }
  }

  return records;
}

function parseCsvLine(line: string): string[] {
  const fields: string[] = [];
  let current = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          current += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        current += ch;
      }
      continue;
    }
    if (ch === '"') {
      inQuotes = true;
      continue;
    }
    if (ch === ',') {
      fields.push(current);
      current = '';
      continue;
    }
    current += ch;
  }
  fields.push(current);
  return fields;
}

function stripQuotes(value: string): string {
  const v = value.trim();
  if (v.startsWith('"') && v.endsWith('"')) return v.slice(1, -1);
  return v;
}

function toNum(value: string | undefined): number {
  if (value == null) return 0;
  const n = Number(String(value).replace(/,/g, '').trim());
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

function toFloat(value: string | undefined): number {
  if (value == null) return 0;
  const n = Number(String(value).replace(/,/g, '').trim());
  return Number.isFinite(n) && n > 0 ? n : 0;
}

export interface CursorCsvRecord {
  cacheComplete?: boolean;
  date: string;
  model: string;
  inputTokens: number;
  cacheWriteTokens: number;
  cacheReadTokens: number;
  outputTokens: number;
  totalTokens: number;
  costUsd: number;
}

export function parseCursorCsv(csvText: string): CursorCsvRecord[] {
  const lines = csvText.split('\n').filter((l) => l.trim().length > 0);
  if (lines.length < 2) return [];

  const headerFields = parseCsvLine(lines[0]!).map(stripQuotes);
  const columnIndex = new Map<string, number>();
  for (let i = 0; i < headerFields.length; i++) {
    columnIndex.set(headerFields[i]!, i);
  }

  const dateIdx = columnIndex.get('Date');
  const modelIdx = columnIndex.get('Model');
  const inputWithIdx = columnIndex.get('Input (w/ Cache Write)');
  const inputWithoutIdx = columnIndex.get('Input (w/o Cache Write)');
  const cacheReadIdx = columnIndex.get('Cache Read');
  const outputIdx = columnIndex.get('Output Tokens');
  const totalIdx = columnIndex.get('Total Tokens');
  const costIdx = columnIndex.get('Cost');

  const required = [dateIdx, modelIdx, inputWithIdx, inputWithoutIdx, cacheReadIdx, outputIdx, totalIdx];
  if (required.some((idx) => idx === undefined)) return [];

  const minFields = Math.max(...required.filter((x): x is number => x !== undefined)) + 1;
  const records: CursorCsvRecord[] = [];

  for (let i = 1; i < lines.length; i++) {
    const fields = parseCsvLine(lines[i]!);
    if (fields.length < minFields) continue;

    const inputWithCache = toNum(fields[inputWithIdx!]);
    const inputWithoutCache = toNum(fields[inputWithoutIdx!]);
    const record: CursorCsvRecord = {
      cacheComplete:
        [inputWithIdx!, inputWithoutIdx!, cacheReadIdx!].every((idx) => {
          const value = fields[idx]?.replace(/,/g, '').trim();
          return !!value && validUsageFields([Number(value)]);
        }) && inputWithCache >= inputWithoutCache,
      date: stripQuotes(fields[dateIdx!]!),
      model: stripQuotes(fields[modelIdx!]!),
      inputTokens: inputWithoutCache,
      cacheWriteTokens: Math.max(0, inputWithCache - inputWithoutCache),
      cacheReadTokens: toNum(fields[cacheReadIdx!]),
      outputTokens: toNum(fields[outputIdx!]),
      totalTokens: toNum(fields[totalIdx!]),
      costUsd: costIdx !== undefined ? toFloat(fields[costIdx]) : 0,
    };

    if (record.totalTokens <= 0 && record.inputTokens <= 0 && record.outputTokens <= 0) continue;
    records.push(record);
  }

  return records;
}

function normalizeCursorRecord(record: CursorCsvRecord): TokenTotals | null {
  const input = Math.max(0, record.inputTokens);
  const cacheWrite = Math.max(0, record.cacheWriteTokens);
  const cacheRead = Math.max(0, record.cacheReadTokens);
  const output = Math.max(0, record.outputTokens);
  const totals = {
    input_tokens: input,
    output_tokens: output,
    cached_input_tokens: cacheRead,
    cache_creation_input_tokens: cacheWrite,
    reasoning_output_tokens: 0,
  };
  const total = computeTotalTokens(totals);
  if (total === 0) return null;
  return {
    ...totals,
    total_tokens: total,
    conversation_count: 1,
    local_metrics: localEvidence(
      1,
      true,
      record.cacheComplete !== false,
      record.cacheComplete !== false,
    ),
  };
}

export function recordsToBuckets(
  records: CursorCsvRecord[],
  statsSince: string,
): QueueBucket[] {
  const sinceMs = new Date(statsSince).getTime();
  const bucketState: BucketAccumulator = new Map();
  const costByKey = new Map<string, number>();

  for (const record of records) {
    const delta = normalizeCursorRecord(record);
    if (!delta) continue;
    // Apply the exact collection floor before rounding to a queue key.
    if (Date.parse(record.date) < sinceMs) continue;
    const hourStart = toUtcHalfHourStart(record.date);
    if (!hourStart) continue;

    const model = record.model || 'unknown';
    accumulateBucket(bucketState, 'cursor', model, 'unknown', hourStart, delta);

    if (record.costUsd > 0) {
      const key = bucketStateKey('cursor', model, 'unknown', hourStart);
      costByKey.set(key, (costByKey.get(key) ?? 0) + record.costUsd);
    }
  }

  return bucketsFromState(bucketState, 'cursor').map((bucket) => {
    const key = bucketStateKey(bucket.source, bucket.model, bucket.project, bucket.hour_start);
    const reported = costByKey.get(key);
    if (reported != null && reported > 0) {
      return { ...bucket, reported_cost_usd: reported };
    }
    return bucket;
  });
}

export interface ParseCursorResult {
  /** Fully paginated Billing interval [sinceMs, untilMs). CSV has no guaranteed coverage. */
  billingRange?: { sinceMs: number; untilMs: number };
  buckets: QueueBucket[];
  eventsParsed: number;
  filesProcessed: number;
  skipped?: boolean;
  error?: string;
}

export interface ParseCursorOptions {
  /**
   * Skip the remote usage fetch when the last successful sync is newer than
   * this. Background poll uses it so cursor.com is not hit every minute;
   * manual / hook syncs pass nothing and always fetch.
   */
  minFetchIntervalMs?: number;
}

/**
 * Billing fetch start from the contiguous watermark (not lastRecordTimestamp,
 * and not any hard-coded CSV cutover like "2026-10-20").
 *
 * Missing watermark → migration backfill from max(statsSince, now−365d), then
 * advance in ≤30-day segments via billingSyncedThrough until caught up.
 */
export function resolveCursorBillingSinceMs(
  statsSince: string,
  billingSyncedThrough?: string | null,
  nowMs: number = Date.now(),
): number | null {
  // A 365-day backfill takes several rounds. Keep the same lookback on
  // resume so the second round cannot skip directly to the recent 90 days.
  const configured = Date.parse(statsSince);
  const floor = Math.max(nowMs - BILLING_MAX_LOOKBACK_MS, Number.isFinite(configured) ? configured : 0);
  if (!Number.isFinite(floor) || floor >= nowMs) return null;
  const watermark = Date.parse(billingSyncedThrough ?? '');
  const start = Number.isFinite(watermark) && watermark <= nowMs
    ? Math.max(floor, watermark - BILLING_RESUME_OVERLAP_MS)
    : floor;
  // Snap before querying. Each fetched bucket replaces the whole half hour.
  return Math.floor(start / HALF_HOUR_MS) * HALF_HOUR_MS;
}

/** End of this sync's fetch: catch up toward now, but at most N 30-day windows. */
export function resolveCursorBillingUntilMs(
  sinceMs: number,
  nowMs: number = Date.now(),
  maxWindows: number = BILLING_MAX_WINDOWS_PER_SYNC,
): number {
  if (!Number.isFinite(sinceMs) || sinceMs >= nowMs) return nowMs;
  const windows = Number.isFinite(maxWindows) && maxWindows > 0 ? maxWindows : BILLING_MAX_WINDOWS_PER_SYNC;
  return Math.min(nowMs, sinceMs + windows * BILLING_WINDOW_MS);
}

async function loadCursorUsageRecords(
  cookies: string[],
  statsSince: string,
  billingSyncedThrough?: string | null,
): Promise<{
  records: CursorCsvRecord[];
  cookie: string;
  billingRange?: ParseCursorResult['billingRange'];
}> {
  const nowMs = Date.now();
  const sinceMs = resolveCursorBillingSinceMs(statsSince, billingSyncedThrough, nowMs);
  const untilMs = sinceMs != null ? resolveCursorBillingUntilMs(sinceMs, nowMs) : nowMs;
  const rangeOk = sinceMs != null && sinceMs < untilMs;

  try {
    const billing = await withCookieFallback(cookies, (cookie) =>
      rangeOk ? fetchCursorBillingItems(cookie, sinceMs, untilMs) : Promise.resolve([]),
    );
    return {
      records: billing.value,
      cookie: billing.cookie,
      // Watermark the range end we fully walked, even when a window had zero rows.
      billingRange: rangeOk ? { sinceMs, untilMs } : undefined,
    };
  } catch (err) {
    if (!(err instanceof CursorBillingUnavailableError)) throw err;
  }

  // Older accounts that still only have the CSV export.
  const csv = await withCookieFallback(cookies, fetchUsageCsv);
  return { records: parseCursorCsv(csv.value), cookie: csv.cookie };
}

export async function parseCursorIncremental(
  cursors: CursorsFile,
  statsSince: string,
  options: ParseCursorOptions = {},
): Promise<{ result: ParseCursorResult; cursors: CursorsFile }> {
  if (!cursors.cursor) {
    cursors.cursor = {};
  }

  if (options.minFetchIntervalMs && cursors.cursor.lastSyncAt) {
    const elapsed = Date.now() - Date.parse(cursors.cursor.lastSyncAt);
    if (Number.isFinite(elapsed) && elapsed >= 0 && elapsed < options.minFetchIntervalMs) {
      // Fresh enough; skip without touching state.vscdb or the network.
      // Intentionally leave lastError untouched — this is not a failure.
      return {
        result: {
          buckets: [],
          eventsParsed: 0,
          filesProcessed: 0,
          skipped: true,
          error: 'Cursor 用量拉取节流（距上次同步过近）',
        },
        cursors,
      };
    }
  }

  const dbPath = cursorStateVscdbPath();
  if (!existsSync(dbPath)) {
    cursors.cursor.lastError = 'Cursor 未安装或未登录';
    return {
      result: { buckets: [], eventsParsed: 0, filesProcessed: 0, skipped: true, error: cursors.cursor.lastError },
      cursors,
    };
  }

  const cachedCookie =
    cookieCache && Date.now() - cookieCache.cachedAt < COOKIE_CACHE_TTL_MS ? cookieCache.cookie : null;

  const loadCookies = async (): Promise<{ cookies: string[] } | { skip: string }> => {
    let rawToken: string | null;
    try {
      rawToken = readAccessToken(dbPath);
    } catch (err) {
      if (err instanceof Error && err.message.includes('ENOENT')) {
        return { skip: '需要 sqlite3 CLI 或 Node >= 22.5 以读取 Cursor 数据库' };
      }
      if (isSqliteLockError(err)) {
        return { skip: 'Cursor 数据库被锁定，本轮跳过' };
      }
      throw err;
    }
    if (!rawToken) return { skip: 'Cursor 未登录' };
    let jwt: string;
    try {
      // Never prompt for Keychain during background CSV sync; reuse an in-process
      // cache from a prior manual subscription refresh when available.
      jwt = await unwrapCursorAccessToken(rawToken, { allowKeychainPrompt: false });
    } catch (err) {
      if (err instanceof CursorSafeStorageError) {
        return { skip: err.message };
      }
      return { skip: '暂时无法读取 Cursor 登录信息' };
    }
    const cookies = sessionCookiesFromJwt(jwt);
    if (cookies.length === 0) return { skip: '无法解析 Cursor 会话凭证' };
    return { cookies };
  };

  try {
    const loaded = await loadCookies();
    if ('skip' in loaded) {
      cookieCache = null;
      throw new CursorSyncSkippedError(loaded.skip);
    }
    // A still-valid previous login must not win after a profile or token change.
    const preferred = cachedCookie && loaded.cookies.includes(cachedCookie) ? cachedCookie : null;
    const cookies = preferred
      ? [preferred, ...loaded.cookies.filter(cookie => cookie !== preferred)]
      : loaded.cookies;
    const fetched = await loadCursorUsageRecords(cookies, statsSince, cursors.cursor.billingSyncedThrough);
    if (fetched.cookie !== preferred) {
      cookieCache = { cookie: fetched.cookie, cachedAt: Date.now() };
    }
    const records = fetched.records;
    const buckets = recordsToBuckets(records, statsSince);

    let latestTs = cursors.cursor.lastRecordTimestamp ?? null;
    for (const record of records) {
      if (!latestTs || record.date > latestTs) latestTs = record.date;
    }

    cursors.cursor.lastRecordTimestamp = latestTs;
    if (fetched.billingRange) {
      cursors.cursor.billingSyncedThrough = new Date(fetched.billingRange.untilMs).toISOString();
    }
    cursors.cursor.lastSyncAt = new Date().toISOString();
    cursors.cursor.lastError = null;

    return {
      result: {
        buckets,
        billingRange: fetched.billingRange,
        eventsParsed: records.length,
        filesProcessed: 1,
      },
      cursors,
    };
  } catch (err) {
    if (err instanceof CursorNotLoggedInError) {
      // The cached cookie may be stale; force a fresh read next round.
      cookieCache = null;
    }
    if (err instanceof CursorNotLoggedInError || err instanceof CursorSyncSkippedError) {
      cursors.cursor.lastError = err.message;
      return {
        result: {
          buckets: [],
          eventsParsed: 0,
          filesProcessed: 0,
          skipped: true,
          error: err.message,
        },
        cursors,
      };
    }
    throw err;
  }
}

export async function readCursorCliConfig(): Promise<unknown> {
  const path = cursorCliConfigPath();
  if (!existsSync(path)) return null;
  return JSON.parse(await readFile(path, 'utf8'));
}
