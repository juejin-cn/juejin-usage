import { LEADERBOARD_DEFAULT_LIMIT } from '@juejin-opensource/jusage-core/leaderboard';
import type { PricingData } from '@juejin-opensource/jusage-core';
import type {
  LeaderboardMetric,
  LeaderboardOverviewResponse,
  LeaderboardRange,
  LeaderboardResponse,
  ModelLeaderboardOverviewResponse,
} from '@juejin-opensource/jusage-core';
import type { LocalUsageMetrics } from '@juejin-opensource/jusage-core/local-metrics';
import { daysInRange } from './dashboard-range.ts';
import { localDateNow } from './stats-timezone.ts';
import { appendDeviceIdsQuery } from './device-filter.ts';

export type {
  LeaderboardBoard,
  LeaderboardMetric,
  LeaderboardOverviewResponse,
  LeaderboardRange,
  LeaderboardResponse,
  LeaderboardRow,
  LeaderboardUserProfile,
  ModelLeaderboardBoard,
  ModelLeaderboardOverviewResponse,
  ModelLeaderboardRow,
  ModelLeaderboardTrendPoint,
  ToolLeaderboard,
} from '@juejin-opensource/jusage-core';

export interface LeaderboardFilterOptions {
  tools: Array<{ key: string; displayName: string }>;
  models: Array<{ tool: string; model: string }>;
}

export interface LeaderboardFilters {
  tool?: string;
  model?: string;
}

export interface ModelUsageRow {
  model: string;
  tokens: number;
  costUsd: number;
  pct: number;
}

/**
 * Unified response envelope used by both the cloud API and the
 * CLI local-api (8452):
 *
 *   { success: true,  message: 'ok',        data: T }
 *   { success: false, message: 'CODE_NAME', data: null }
 *   // AppError (cloud): data may be `{ detail: string }` with the human reason
 *
 * `request<T>` enforces this contract at the fetch boundary:
 *   - non-2xx / non-JSON → throw with HTTP status fallback
 *   - `success=false`    → throw `Error(detail)` when `data.detail` is a string,
 *                          otherwise `Error(message)` (server-side code)
 *   - `success=true`     → return `data` (the inner payload, not the envelope)
 *
 * Callers always work with the unwrapped `data` shape (e.g. `UsageSummary`
 * directly), so they never have to walk `.data.xxx` and never see `null`
 * where an object was expected.
 */
interface Envelope<T> {
  success: boolean;
  message: string;
  data: T | null;
}

function envelopeDetail(data: unknown): string | null {
  if (data === null || typeof data !== 'object' || Array.isArray(data)) return null;
  const detail = (data as { detail?: unknown }).detail;
  return typeof detail === 'string' && detail.trim() ? detail.trim() : null;
}

async function request<T>(input: string, init?: RequestInit): Promise<T> {
  const res = await fetch(input, init);
  let body: Envelope<T> | null = null;
  try {
    body = (await res.json()) as Envelope<T>;
  } catch {
    // Non-JSON body (e.g. plain "404 Not Found" from a missed proxy).
    throw new Error(`${init?.method ?? 'GET'} ${input} → ${res.status}`);
  }
  if (!res.ok || !body || body.success !== true || body.data === null) {
    const code = body?.message ?? `HTTP ${res.status}`;
    const detail = envelopeDetail(body?.data);
    // Prefer server detail (e.g. unknown template reason) over bare CODE_NAME.
    throw new Error(detail ?? code);
  }
  return body.data;
}

export interface SourceUsageRow {
  source: string;
  tokens: number;
  costUsd: number;
  pct: number;
  models: ModelUsageRow[];
}

export interface UsageSummary {
  localMetrics?: LocalUsageMetrics;
  todayLocalMetrics?: LocalUsageMetrics;
  totalTokens: number;
  totalCostUsd: number;
  todayTokens: number;
  todayCostUsd: number;
  statsSince: string;
  bySource: SourceUsageRow[];
}

export interface DailyProjectUsage {
  project: string;
  tokens: number;
  models: Record<string, number>;
}

export interface DailyUsageRow {
  date: string;
  tokens: number;
  costUsd: number;
  models: Record<string, number>;
  projects?: DailyProjectUsage[];
  inputTokens?: number;
  outputTokens?: number;
  cachedInputTokens?: number;
  cacheCreationInputTokens?: number;
  sources?: Array<{
    source: string;
    tokens: number;
    costUsd: number;
    localMetrics: LocalUsageMetrics;
  }>;
  localMetrics?: LocalUsageMetrics;
}

export interface DailyUsageResponse {
  days: DailyUsageRow[];
}

export interface HourlyUsageRow {
  date: string;
  hour: number;
  /** Tool / integration channel (e.g. `claude`, `cursor`). */
  source: string;
  tokens: number;
  costUsd: number;
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens: number;
  localMetrics?: LocalUsageMetrics;
}

export interface HourlyUsageResponse {
  hours: HourlyUsageRow[];
  timeZone: string;
}

export interface ModelBreakdownRow {
  model: string;
  source: string;
  tokens: number;
  costUsd: number;
  pct: number;
}

export interface ProjectModelBreakdownRow {
  model: string;
  source: string;
  tokens: number;
  costUsd: number;
  pct: number;
}

export interface ProjectBreakdownRow {
  project: string;
  tokens: number;
  costUsd: number;
  pct: number;
  models?: ProjectModelBreakdownRow[];
}

export interface ModelBreakdownResponse {
  models: ModelBreakdownRow[];
  projects: ProjectBreakdownRow[];
}

export interface PricingCatalogRow {
  model: string;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

export interface PricingCatalogResponse {
  units: string;
  generatedAt: string | null;
  updatedAt: string | null;
  models: PricingCatalogRow[];
}

export interface UsageDataset {
  summary: UsageSummary;
  dailyRows: DailyUsageRow[];
  hourlyRows: HourlyUsageRow[];
  modelRows: ModelBreakdownRow[];
  projectRows: ProjectBreakdownRow[];
  syncStatus: SyncStatus | null;
}

export interface SyncStatus {
  lastSyncAt: string | null;
  lastUploadAt?: string | null;
  /** Server ingest floor; present on cloud sync-status. */
  ingestMinOccurredAt?: string | null;
  statsSince: string;
  juejinEnabled?: boolean;
  sources: Record<
    string,
    {
      status: string;
      hook: string;
      syncMode: string;
      message?: string;
    }
  >;
}

export interface TudConfigView {
  deviceId: string;
  statsSince: string;
  localCollectSince?: string;
  lastSyncAt: string | null;
  lastUploadAt: string | null;
  juejin: {
    enabled: boolean;
    apiUrl: string;
    authMode: string;
    /** True when any upload token is set (includes deviceId unlinked placeholder). */
    hasToken: boolean;
    /** Linked opaque `jau.` token; null when unset or still deviceId placeholder. */
    userId: string | null;
    /** Plain Juejin id for Settings display only. */
    originUserId: string | null;
    userName: string | null;
    avatarLarge: string | null;
  };
}

export interface TudConfigUpdate {
  juejin?: {
    enabled?: boolean;
    apiUrl?: string;
    token?: string | null;
    originUserId?: string | null;
    userName?: string | null;
    avatarLarge?: string | null;
  };
}

const API_BEARER_STORAGE_KEY = 'tud.apiBearer';

/**
 * CLI local-api (embedded or `VITE_API_TARGET=cli`) vs 掘金 Server
 * (`VITE_API_TARGET=server`). Built CLI bundles omit the env var → CLI.
 */
export function isCliBackend(): boolean {
  return import.meta.env.VITE_API_TARGET !== 'server';
}

/**
 * Public API root for server mode.
 * Empty → same-origin `/api` (gateway / 同域反代).
 *
 * Production builds set this to `https://api.juejin.cn/aiusage_api` so the
 * gateway forwards it without a path rewrite.
 */
function apiBase(): string {
  return (import.meta.env.VITE_API_BASE ?? '').trim().replace(/\/$/, '');
}

/**
 * Path prefix for function endpoints.
 * - CLI local-api hosts routes at `/functions/tud-*` (no `/api` mount).
 * - Server mode uses `${apiBase()}/functions/tud-*` (default `/api/functions/tud-`).
 */
function functionsPrefix(): string {
  if (isCliBackend()) return '/functions/tud-';
  const base = apiBase();
  return base ? `${base}/functions/tud-` : '/api/functions/tud-';
}

/**
 * CLI local-api and the cloud server share the same endpoint names.
 * `VITE_API_TARGET=server` flips the path prefix to the public API root.
 */
function apiPrefixes(): { summary: string; others: string } {
  const prefix = functionsPrefix();
  return {
    summary: `${prefix}account-usage-summary`,
    others: prefix,
  };
}

/** Bearer for Server API: localStorage override, then dev env fallback. */
export function getApiBearer(): string | null {
  try {
    const stored = localStorage.getItem(API_BEARER_STORAGE_KEY)?.trim();
    if (stored) return stored;
  } catch {
    // SSR / private mode
  }
  const fromEnv = import.meta.env.VITE_API_BEARER?.trim();
  return fromEnv || null;
}

export function setApiBearer(token: string | null): void {
  try {
    if (token?.trim()) {
      localStorage.setItem(API_BEARER_STORAGE_KEY, token.trim());
    } else {
      localStorage.removeItem(API_BEARER_STORAGE_KEY);
    }
  } catch {
    // ignore
  }
  if (typeof window !== 'undefined') window.dispatchEvent(new Event('tud:api-identity-changed'));
}

export function hasConfiguredApiBearer(): boolean {
  return Boolean(getApiBearer());
}

/**
 * Build headers for a Server-bound fetch.
 * Server mode sends `x-user-id` (from Settings / user/get / `VITE_API_BEARER`).
 * Does not send `Authorization: Bearer` (Web uses x-user-id only).
 * CLI mock mode keeps empty headers.
 */
function authHeaders(): Record<string, string> {
  if (isCliBackend()) return {};
  const userId = getApiBearer();
  if (!userId) return {};
  return { 'x-user-id': userId };
}

export async function fetchSummary(): Promise<UsageSummary> {
  const { summary } = apiPrefixes();
  return request<UsageSummary>(appendDeviceIdsQuery(summary), {
    headers: authHeaders(),
  });
}

export async function fetchDaily(days = 90): Promise<DailyUsageResponse> {
  const { others } = apiPrefixes();
  return request<DailyUsageResponse>(
    appendDeviceIdsQuery(`${others}usage-daily?days=${days}`),
    {
      headers: authHeaders(),
    },
  );
}

export async function fetchHourly(days = 1): Promise<HourlyUsageResponse> {
  const { others } = apiPrefixes();
  return request<HourlyUsageResponse>(
    appendDeviceIdsQuery(`${others}usage-hourly?days=${days}`),
    {
      headers: authHeaders(),
    },
  );
}

export async function fetchModelBreakdown(days = 30): Promise<ModelBreakdownResponse> {
  const { others } = apiPrefixes();
  return request<ModelBreakdownResponse>(
    appendDeviceIdsQuery(`${others}usage-model-breakdown?days=${days}`),
    { headers: authHeaders() },
  );
}

const PRICING_CATALOG_URL =
  'https://api.juejin.cn/aiusage_api/functions/tud-pricing';

/**
 * Load the pricing data directly from the existing public pricing function.
 * The endpoint returns the raw PricingData object rather than the dashboard's
 * usual success/data envelope, so normalize it at this boundary.
 */
export async function fetchPricingCatalog(): Promise<PricingCatalogResponse> {
  const res = await fetch(PRICING_CATALOG_URL, {
    headers: authHeaders(),
  });

  let body: unknown = null;
  try {
    body = await res.json();
  } catch {
    throw new Error(`GET ${PRICING_CATALOG_URL} → ${res.status}`);
  }

  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`);
  }

  const pricingData = parsePricingData(body);
  return pricingDataToCatalog(pricingData, res.headers.get('last-modified'));
}

function parsePricingData(raw: unknown): PricingData {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('模型价格数据格式错误：响应必须是对象');
  }

  const exact = (raw as { exact?: unknown }).exact;
  if (exact === null || typeof exact !== 'object' || Array.isArray(exact)) {
    throw new Error('模型价格数据格式错误：exact 必须是对象');
  }

  for (const [model, value] of Object.entries(exact)) {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
      throw new Error(`模型价格数据格式错误：exact.${model} 必须是对象`);
    }
    for (const key of ['input', 'output', 'cache_read', 'cache_write'] as const) {
      const rate = (value as Record<string, unknown>)[key];
      if (rate !== undefined && (typeof rate !== 'number' || !Number.isFinite(rate) || rate < 0)) {
        throw new Error(`模型价格数据格式错误：exact.${model}.${key} 必须是非负数字`);
      }
    }
  }

  return raw as PricingData;
}

function pricingDataToCatalog(
  data: PricingData,
  updatedAt: string | null,
): PricingCatalogResponse {
  return {
    units: 'usd_per_million_tokens',
    generatedAt: null,
    updatedAt,
    models: Object.entries(data.exact)
      .map(([model, rates]) => ({
        model,
        input: rates.input ?? 0,
        output: rates.output ?? 0,
        cacheRead: rates.cache_read ?? 0,
        cacheWrite: rates.cache_write ?? 0,
      }))
      .sort((a, b) => a.model.localeCompare(b.model)),
  };
}

export async function fetchLeaderboard(
  days: number,
  metric: LeaderboardMetric,
  limit = LEADERBOARD_DEFAULT_LIMIT,
): Promise<LeaderboardResponse> {
  const { others } = apiPrefixes();
  const query = new URLSearchParams({
    days: String(days),
    limit: String(limit),
    metric,
  });
  return request<LeaderboardResponse>(
    `${others}leaderboard?${query.toString()}`,
    { headers: authHeaders() },
  );
}

export async function fetchLeaderboardOverview(
  range: LeaderboardRange,
  limit = LEADERBOARD_DEFAULT_LIMIT,
  filters: LeaderboardFilters = {},
): Promise<LeaderboardOverviewResponse> {
  const { others } = apiPrefixes();
  const query = new URLSearchParams({
    range,
    limit: String(limit),
  });
  if (filters.tool) query.set('tool', filters.tool);
  if (filters.model) query.set('model', filters.model);
  return request<LeaderboardOverviewResponse>(
    `${others}leaderboard-overview?${query.toString()}`,
    { headers: authHeaders() },
  );
}

export async function fetchModelLeaderboardOverview(
  range: LeaderboardRange,
  filters: { tool?: string; q?: string } = {},
): Promise<ModelLeaderboardOverviewResponse> {
  const { others } = apiPrefixes();
  const query = new URLSearchParams({ range });
  if (filters.tool) query.set('tool', filters.tool);
  if (filters.q) query.set('q', filters.q);
  return request<ModelLeaderboardOverviewResponse>(
    `${others}model-leaderboard-overview?${query.toString()}`,
    { headers: authHeaders() },
  );
}

export interface LeaderboardPreference {
  hideFromLeaderboard: boolean;
}

export async function fetchLeaderboardPreference(): Promise<LeaderboardPreference> {
  const { others } = apiPrefixes();
  return request<LeaderboardPreference>(`${others}leaderboard-preference`, {
    headers: authHeaders(),
  });
}

export async function updateLeaderboardPreference(
  hideFromLeaderboard: boolean,
): Promise<LeaderboardPreference> {
  const { others } = apiPrefixes();
  return request<LeaderboardPreference>(`${others}leaderboard-preference`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', ...authHeaders() },
    body: JSON.stringify({ hideFromLeaderboard }),
  });
}

export async function fetchSyncStatus(): Promise<SyncStatus> {
  const { others } = apiPrefixes();
  return request<SyncStatus>(`${others}sync-status`, { headers: authHeaders() });
}

export interface UsageDeviceInfo {
  device_id: string;
  event_count: number;
  first_occurred_at: string | null;
  last_occurred_at: string | null;
  last_upload_at: string | null;
}

export async function fetchUsageDevices(): Promise<UsageDeviceInfo[]> {
  const { others } = apiPrefixes();
  const data = await request<{ devices: UsageDeviceInfo[] }>(
    `${others}usage-devices`,
    { headers: authHeaders() },
  );
  return data.devices ?? [];
}

export interface CalibrateDaySummary {
  date: string;
  kinds: Array<'online_missing' | 'online_only' | 'mismatch'>;
  localOnlyRows: number;
  onlineOnlyRows: number;
  mismatchRows: number;
  tokenDelta: number;
  reportedCostDeltaUsd: number | null;
  outOfIngestWindow: boolean;
}

export interface CalibratePreviewSummary {
  diffDayCount: number;
  onlineMissingDays: number;
  onlineMissingRows: number;
  onlineMissingTokens: number;
  onlineOnlyDays: number;
  onlineOnlyRows: number;
  onlineOnlyTokens: number;
  mismatchDays: number;
  mismatchRows: number;
  mismatchTokenDelta: number;
  mismatchReportedCostDeltaUsd: number | null;
}

export interface CalibratePreviewResponse {
  deviceId: string;
  ingestMinOccurredAt: string | null;
  from: string;
  to: string;
  days: CalibrateDaySummary[];
  summary: CalibratePreviewSummary;
  otherOnlineDevices: UsageDeviceInfo[];
}

export async function fetchCalibratePreview(): Promise<CalibratePreviewResponse> {
  const { others } = apiPrefixes();
  return request<CalibratePreviewResponse>(`${others}calibrate-preview`, {
    headers: authHeaders(),
  });
}

export async function applyCalibrate(
  selectedDates: string[],
): Promise<{
  batches: number;
  deleted: number;
  upserted: number;
  floored: number;
  skipped: number;
  skippedEvents?: Array<{
    event_id: string;
    reason: string;
    existing_device_id?: string | null;
    existing_occurred_at?: string;
  }>;
  preview: CalibratePreviewResponse;
}> {
  const { others } = apiPrefixes();
  return request(`${others}calibrate-apply`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...authHeaders() },
    body: JSON.stringify({ selectedDates }),
  });
}

/** Hook / upload watermark for CLI and desktop. Cloud Web does not use it. */
function fetchSyncStatusIfCli(): Promise<SyncStatus | null> {
  if (!isCliBackend()) return Promise.resolve(null);
  return fetchSyncStatus().catch(() => null);
}

/** Split windows so heatmap can keep long daily history while tool/model
 *  breakdown follows the selected dashboard range. */
export type UsageDatasetFetchDays =
  | number
  | {
      dailyDays: number;
      breakdownDays: number;
      hourlyDays?: number;
      /**
       * Inclusive local end date for a custom range. When it is before today,
       * model/project totals are clipped by subtracting the trailing window.
       */
      toDate?: string;
    };

function normalizeUsageDatasetDays(days: UsageDatasetFetchDays): {
  dailyDays: number;
  breakdownDays: number;
  hourlyDays: number;
  toDate?: string;
} {
  if (typeof days === 'number') {
    return { dailyDays: days, breakdownDays: days, hourlyDays: days };
  }
  return {
    dailyDays: days.dailyDays,
    breakdownDays: days.breakdownDays,
    hourlyDays: days.hourlyDays ?? days.breakdownDays,
    ...(days.toDate ? { toDate: days.toDate } : {}),
  };
}

function roundUsd(value: number): number {
  return Math.round(value * 1e8) / 1e8;
}

function pct(part: number, total: number): number {
  if (total <= 0) return 0;
  return Math.round((part / total) * 1000) / 10;
}

function modelKey(row: { source: string; model: string }): string {
  return `${row.source}\u0000${row.model}`;
}

export function subtractModelRows(
  rows: ModelBreakdownRow[],
  after: ModelBreakdownRow[],
): ModelBreakdownRow[] {
  const byKey = new Map<string, { model: string; source: string; tokens: number; costUsd: number }>();
  for (const row of rows) {
    const key = modelKey(row);
    const entry = byKey.get(key) ?? {
      model: row.model,
      source: row.source,
      tokens: 0,
      costUsd: 0,
    };
    entry.tokens += row.tokens;
    entry.costUsd += row.costUsd;
    byKey.set(key, entry);
  }
  for (const row of after) {
    const entry = byKey.get(modelKey(row));
    if (!entry) continue;
    entry.tokens -= row.tokens;
    entry.costUsd -= row.costUsd;
  }
  const kept = Array.from(byKey.values()).filter(
    (row) => row.tokens > 0 || row.costUsd > 0,
  );
  const total = kept.reduce((sum, row) => sum + Math.max(0, row.tokens), 0);
  return kept
    .map((row) => ({
      model: row.model,
      source: row.source,
      tokens: Math.max(0, row.tokens),
      costUsd: roundUsd(Math.max(0, row.costUsd)),
      pct: pct(Math.max(0, row.tokens), total),
    }))
    .sort((a, b) => b.tokens - a.tokens);
}

export function subtractProjectRows(
  rows: ProjectBreakdownRow[],
  after: ProjectBreakdownRow[],
): ProjectBreakdownRow[] {
  const byProject = new Map<
    string,
    {
      project: string;
      tokens: number;
      costUsd: number;
      models: Map<string, { model: string; source: string; tokens: number; costUsd: number }>;
    }
  >();
  for (const row of rows) {
    const entry = byProject.get(row.project) ?? {
      project: row.project,
      tokens: 0,
      costUsd: 0,
      models: new Map(),
    };
    entry.tokens += row.tokens;
    entry.costUsd += row.costUsd;
    for (const model of row.models ?? []) {
      const key = modelKey(model);
      const current = entry.models.get(key) ?? {
        model: model.model,
        source: model.source,
        tokens: 0,
        costUsd: 0,
      };
      current.tokens += model.tokens;
      current.costUsd += model.costUsd;
      entry.models.set(key, current);
    }
    byProject.set(row.project, entry);
  }
  for (const row of after) {
    const entry = byProject.get(row.project);
    if (!entry) continue;
    entry.tokens -= row.tokens;
    entry.costUsd -= row.costUsd;
    for (const model of row.models ?? []) {
      const current = entry.models.get(modelKey(model));
      if (!current) continue;
      current.tokens -= model.tokens;
      current.costUsd -= model.costUsd;
    }
  }

  const kept = Array.from(byProject.values()).filter(
    (row) => row.tokens > 0 || row.costUsd > 0,
  );
  const total = kept.reduce((sum, row) => sum + Math.max(0, row.tokens), 0);
  return kept
    .map((row) => {
      const tokens = Math.max(0, row.tokens);
      const models = Array.from(row.models.values())
        .filter((model) => model.tokens > 0 || model.costUsd > 0)
        .map((model) => ({
          model: model.model,
          source: model.source,
          tokens: Math.max(0, model.tokens),
          costUsd: roundUsd(Math.max(0, model.costUsd)),
          pct: pct(Math.max(0, model.tokens), tokens),
        }))
        .sort((a, b) => b.tokens - a.tokens);
      return {
        project: row.project,
        tokens,
        costUsd: roundUsd(Math.max(0, row.costUsd)),
        pct: pct(tokens, total),
        models,
      };
    })
    .sort((a, b) => b.tokens - a.tokens);
}

/**
 * The cloud/local endpoints only accept a day count anchored at today.
 * For a custom range ending in the past, fetch the trailing window as well
 * and subtract it from the full lookback so tool/model totals stay exact.
 */
async function clipBreakdownToEndDate(
  breakdown: ModelBreakdownResponse,
  breakdownDays: number,
  toDate?: string,
): Promise<ModelBreakdownResponse> {
  const rangeModels = breakdown.models ?? [];
  const rangeProjects = breakdown.projects ?? [];
  if (!toDate) return { models: rangeModels, projects: rangeProjects };

  const today = localDateNow();
  if (toDate >= today) return { models: rangeModels, projects: rangeProjects };

  const afterDays = daysInRange(toDate, today) - 1;
  if (afterDays <= 0) return { models: rangeModels, projects: rangeProjects };
  if (afterDays >= breakdownDays) return { models: [], projects: [] };

  const trailing = await fetchModelBreakdown(afterDays);
  return {
    models: subtractModelRows(rangeModels, trailing.models ?? []),
    projects: subtractProjectRows(rangeProjects, trailing.projects ?? []),
  };
}

/**
 * Shared read model for both the root usage page and the visual Dashboard.
 * Keeping the parallel request and envelope normalization here prevents the
 * two routes from drifting into subtly different loading behavior.
 *
 * Pass a number to use the same window for daily + breakdown (legacy usage
 * page). Pass `{ dailyDays, breakdownDays, hourlyDays }` when the activity
 * heatmap needs a longer daily lookback than the selected tool/model range.
 */
export async function fetchUsageDataset(
  days: UsageDatasetFetchDays,
): Promise<UsageDataset> {
  if (!isCliBackend()) {
    const { hydrateActiveDeviceIds, resolveDeviceFilterUserKey } = await import(
      './device-filter.ts'
    );
    hydrateActiveDeviceIds(resolveDeviceFilterUserKey());
  }
  const { dailyDays, breakdownDays, hourlyDays, toDate } =
    normalizeUsageDatasetDays(days);
  const [summary, syncStatus, daily, hourly, models] = await Promise.all([
    fetchSummary(),
    fetchSyncStatusIfCli(),
    fetchDaily(dailyDays),
    fetchHourly(hourlyDays).catch(() => ({
      hours: [],
      timeZone: 'Asia/Shanghai',
    })),
    fetchModelBreakdown(breakdownDays),
  ]);
  const breakdown = await clipBreakdownToEndDate(models, breakdownDays, toDate);

  return {
    summary,
    syncStatus,
    dailyRows: daily.days ?? [],
    hourlyRows: hourly.hours ?? [],
    modelRows: (breakdown.models ?? []).filter((row) => row.tokens > 0),
    projectRows: (breakdown.projects ?? []).filter((row) => row.tokens > 0),
  };
}

/** Thin refetch when daily/hourly cache already covers the heatmap window. */
export async function fetchUsageDatasetThin(
  previous: UsageDataset,
  breakdownDays: number,
  hourlyDays: number,
  toDate?: string,
): Promise<UsageDataset> {
  if (!isCliBackend()) {
    const { hydrateActiveDeviceIds, resolveDeviceFilterUserKey } = await import(
      './device-filter.ts'
    );
    hydrateActiveDeviceIds(resolveDeviceFilterUserKey());
  }
  const [summary, syncStatus, hourly, models] = await Promise.all([
    fetchSummary(),
    fetchSyncStatusIfCli(),
    fetchHourly(hourlyDays).catch(() => ({
      hours: [],
      timeZone: 'Asia/Shanghai',
    })),
    fetchModelBreakdown(breakdownDays),
  ]);
  const breakdown = await clipBreakdownToEndDate(models, breakdownDays, toDate);

  return {
    summary,
    syncStatus: syncStatus ?? previous.syncStatus,
    dailyRows: previous.dailyRows,
    hourlyRows: hourly.hours ?? [],
    modelRows: (breakdown.models ?? []).filter((row) => row.tokens > 0),
    projectRows: (breakdown.projects ?? []).filter((row) => row.tokens > 0),
  };
}

export interface TriggerSyncResult {
  cloudUpload?: { status: 'uploaded' | 'pending' | 'skipped' | 'failed' | 'unknown' };
  ok: boolean;
  results: unknown[];
  message: string;
}

export async function triggerSync(): Promise<TriggerSyncResult> {
  const { others } = apiPrefixes();
  return request<TriggerSyncResult>(`${others}trigger-sync`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...authHeaders() },
    body: '{}',
  });
}

export interface EnsureLocalRangeResult {
  expanded: boolean;
  localCollectSince: string;
  statsSince: string;
  sync: { ok: boolean; results: unknown[] } | null;
  message: string;
}

/** Expand local collect floor for 今天/7D/30D/90D/总计/自定义 and re-sync when needed. */
export async function ensureLocalRange(
  days: number,
  options: { expandStatsSince?: boolean } = {},
): Promise<EnsureLocalRangeResult> {
  const { others } = apiPrefixes();
  return request<EnsureLocalRangeResult>(`${others}ensure-local-range`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...authHeaders() },
    body: JSON.stringify({
      days,
      expandStatsSince: options.expandStatsSince !== false,
    }),
  });
}

export async function fetchConfig(): Promise<TudConfigView> {
  const { others } = apiPrefixes();
  return request<TudConfigView>(`${others}config`, { headers: authHeaders() });
}

export type InstallGuideReason = 'new_user' | 'uninstalled' | 'active';

export interface InstallGuideResponse {
  shouldShowGuide: boolean;
  reason: InstallGuideReason;
  firstEventAt: string | null;
  lastEventAt: string | null;
  eventCount: number;
  daysSinceLastEvent: number | null;
}

/**
 * Server-only: ask the cloud whether the current user should see the
 * installation guide page. Only callable in Server mode (`!isCliBackend()`).
 * The CLI / desktop runs do not have this endpoint.
 */
export async function fetchInstallGuide(): Promise<InstallGuideResponse> {
  if (isCliBackend()) {
    throw new Error('INSTALL_GUIDE_SERVER_ONLY');
  }
  const { others } = apiPrefixes();
  return request<InstallGuideResponse>(`${others}install-guide`, {
    headers: authHeaders(),
  });
}

export async function saveConfig(update: TudConfigUpdate): Promise<TudConfigView> {
  const { others } = apiPrefixes();
  return request<TudConfigView>(`${others}config`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', ...authHeaders() },
    body: JSON.stringify(update),
  });
}

/** User-facing hint for load/sync failures (CLI vs server dev). */
export function apiErrorHint(message: string): string | null {
  const lower = message.toLowerCase();
  if (
    lower.includes('failed to fetch') ||
    lower.includes('networkerror') ||
    message.includes('→ 404') ||
    message.includes('→ 503')
  ) {
    return '请先运行 pnpm start，或确认 API 服务已启动。';
  }
  if (lower.includes('unauthorized') || message.includes('401')) {
    return isCliBackend()
      ? null
      : '请在「设置」中配置鉴权 Token，或检查 Token 是否有效。';
  }
  return null;
}

export interface EmbedCardView {
  shareId: string;
  enabled: boolean;
  label: string | null;
  templateId: string;
  showFields: string[];
  createdAt?: string;
  updatedAt?: string;
}

export interface EmbedCatalogCard {
  id: string;
  label: string;
  description: string;
  order: number;
  width: number;
  height: number;
  avatar: { x: number; y: number; size: number };
  fields: Array<{ key: string; required: boolean; defaultOn?: boolean }>;
}

/** Absolute public image root; never an IPC or local collector address. */
export function getEmbedApiBase(): string {
  return new URL(apiBase() || '/api', window.location.origin).toString().replace(/\/$/, '');
}

function embedCardsUrl(suffix = ''): string {
  return `${functionsPrefix()}embed-cards${suffix}`;
}

async function embedCardsRequest<T>(method: string, suffix = '', body?: unknown): Promise<T> {
  if (isCliBackend()) throw new Error('EMBED_SERVER_ONLY');
  return request<T>(embedCardsUrl(suffix), {
    method,
    headers: {
      ...authHeaders(),
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
}

export const fetchEmbedCards = () => embedCardsRequest<EmbedCardView[]>('GET');
export const fetchEmbedCatalog = () => embedCardsRequest<EmbedCatalogCard[]>('GET', '/catalog');
export const createEmbedCard = (body: {
  templateId: string;
  label?: string | null;
  showFields?: string[];
}) => embedCardsRequest<EmbedCardView>('POST', '', body);
export const fetchEmbedCard = (shareId: string) =>
  embedCardsRequest<EmbedCardView>('GET', `/${encodeURIComponent(shareId)}`);
export const updateEmbedCard = (
  shareId: string,
  body: {
    enabled?: boolean;
    label?: string | null;
    templateId?: string;
    showFields?: string[];
    regenerate?: boolean;
  },
) => embedCardsRequest<EmbedCardView>('PATCH', `/${encodeURIComponent(shareId)}`, body);
export const deleteEmbedCard = (shareId: string) =>
  embedCardsRequest<{ ok: boolean }>('DELETE', `/${encodeURIComponent(shareId)}`);
