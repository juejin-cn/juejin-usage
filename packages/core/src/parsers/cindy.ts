/**
 * Cindy passive reader — source `cindy`, collector `cindy`.
 *
 * 数据源：Cindy（开源 AI Agent 桌面端，github.com/makecindy/cindy）的本地
 * SQLite 账户库（WAL 模式）。Cindy 在每次模型调用完成时把用量写入
 * `daily_token_attribution` 聚合账本（按 UTC 日期 + provider + 计费来源 +
 * 模型 + harness 累计签发数）：
 *
 *   daily_token_attribution(
 *     day, provider, billing_source, model, harness,
 *     input_tokens, output_tokens, cache_read_tokens, cache_create_tokens
 *   )
 *
 * 目录定位（跨平台，对应 Cindy `brandIdentity.ts` 的 userDataDirNameByRegion）：
 *   macOS   ~/Library/Application Support/{Cindy,CindyGlobal,CindyDev,CindyHost/{cn,global}}/cindy-<owner>.db
 *           （旧版 ~/Library/Application Support/xdt-maker/xdt-maker-<owner>.db）
 *   Windows %APPDATA%/... 同上
 *   Linux   $XDG_CONFIG_HOME/... 同上
 * 覆盖顺序：`AI_USAGE_CINDY_DB` > `CINDY_HOST_DATA_DIR` / `XDT_USER_DATA_DIR` > 上述默认。
 *
 * 增量策略：账本是累计值（INSERT ... ON CONFLICT DO UPDATE SET x = x + excluded.x），
 * 没有逐条事件 id。cursor 按 `db|day|provider|billing|model|harness` 记录上次读到的
 * 累计快照，本轮只看增量（负值按重置处理，记 0 并更新基线）；整表每次全量读（行数
 * 只随天数 × 模型数增长，量级很小），未再出现的 key 从 cursor 里清掉——但本轮暂时
 * 读不了的库（损坏 / 被锁 / sqlite3 不可用）保留其已有 cursor，下次读成功时再算增量，
 * 避免重复计数。
 *
 * 防重复：Cindy 的 `claude-code` harness 直接沿用官方 Claude Code SDK 的默认
 * `~/.claude/projects` 写 transcript，上游 `claude` parser 已经会采那一份；账本里
 * `harness='claude-code'` 的行必须跳过，否则同一批请求会被计两次。Cindy 的
 * `codex`（<profile>/codex-home）与 `pi`（<profile>/pi-agent-home）harness 用的是
 * 自己的隔离目录，不会进入 `~/.codex` / `~/.pi`，因此保留由本 parser 计入。
 * 0167 迁移把升级前的历史行全部标成 `harness='unknown'`（无 harness 列的旧库也按
 * `unknown` 读），这些行里混有 Claude Code 用量、无法区分来源，同样跳过，只统计
 * 迁移后的具名 harness。
 */
import { existsSync, readdirSync } from 'node:fs';
import { homedir, platform } from 'node:os';
import { join } from 'node:path';

import type { CursorsFile, QueueBucket } from '../types.js';
import {
  accumulateBucket,
  bucketsFromState,
  pruneUnseenCursorMessages,
  splitRootsEnv,
  type BucketAccumulator,
} from './shared.js';
import { queryDbJson, readSqliteWithSnapshot, sqliteTableExists } from './sqlite.js';

export const CINDY_COLLECTOR = 'cindy';

const LEDGER_TABLE = 'daily_token_attribution';

/**
 * Harnesses that must not be counted from the ledger:
 * - `claude-code`: transcripts live in `~/.claude/projects` and are counted by the native claude parser.
 * - `unknown`: pre-0167 migrated rows (and legacy DBs without a `harness` column) mix Claude Code
 *   usage with other harnesses and cannot be attributed safely, so only named harnesses count.
 */
const SKIPPED_HARNESSES = new Set(['claude-code', 'unknown']);

/** Legacy Electron DB file prefix (`xdt-maker-<owner>.db`). */
const DB_FILE_PATTERN = /^(?:cindy|xdt-maker)-.+\.db$/;

interface CindyTotals {
  input_tokens: number;
  output_tokens: number;
  cached_input_tokens: number;
  cache_creation_input_tokens: number;
}

interface CindyCursorRow {
  last: CindyTotals;
}

function toCount(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

function diffTotals(current: CindyTotals, previous: CindyTotals | undefined): CindyTotals {
  if (!previous) return { ...current };
  return {
    input_tokens: Math.max(0, current.input_tokens - previous.input_tokens),
    output_tokens: Math.max(0, current.output_tokens - previous.output_tokens),
    cached_input_tokens: Math.max(0, current.cached_input_tokens - previous.cached_input_tokens),
    cache_creation_input_tokens: Math.max(
      0,
      current.cache_creation_input_tokens - previous.cache_creation_input_tokens,
    ),
  };
}

function hasTokens(totals: CindyTotals): boolean {
  return (
    totals.input_tokens > 0 ||
    totals.output_tokens > 0 ||
    totals.cached_input_tokens > 0 ||
    totals.cache_creation_input_tokens > 0
  );
}

/** Cindy ACP 插件的账本模型名是 `acp-model:["<model>",<family>]`，取回原始模型名。 */
function decodeLedgerModel(model: string, harness: string): string {
  if (harness.startsWith('plugin:') && model.startsWith('acp-model:')) {
    try {
      const value: unknown = JSON.parse(model.slice('acp-model:'.length));
      if (Array.isArray(value) && typeof value[0] === 'string' && value[0].trim()) {
        return value[0];
      }
    } catch {
      // keep the raw model string
    }
  }
  return model;
}

function expandPath(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return '';
  return trimmed === '~' ? homedir() : trimmed.startsWith('~/') || trimmed.startsWith('~\\')
    ? join(homedir(), trimmed.slice(2))
    : trimmed;
}

/** Candidate Cindy profile roots (may not exist). */
export function cindyProfileDirs(env: NodeJS.ProcessEnv = process.env): string[] {
  const explicitDb = env.AI_USAGE_CINDY_DB?.trim();
  if (explicitDb) return [];
  const explicitData = env.AI_USAGE_CINDY_DATA_DIR?.trim();
  if (explicitData) {
    return Array.from(new Set(splitRootsEnv(explicitData)));
  }
  const explicitHost = env.CINDY_HOST_DATA_DIR?.trim() || env.XDT_USER_DATA_DIR?.trim();
  if (explicitHost) {
    return [expandPath(explicitHost)];
  }

  const home = env.HOME?.trim() || homedir();
  const plat = platform();
  const appData =
    plat === 'win32'
      ? env.APPDATA?.trim() || join(home, 'AppData', 'Roaming')
      : plat === 'darwin'
        ? join(home, 'Library', 'Application Support')
        : env.XDG_CONFIG_HOME?.trim() || join(home, '.config');

  return Array.from(
    new Set([
      join(appData, 'CindyHost', 'cn'),
      join(appData, 'CindyHost', 'global'),
      // Desktop userData dirs: cn = Cindy, global = CindyGlobal, dev = CindyDev.
      join(appData, 'Cindy'),
      join(appData, 'CindyGlobal'),
      join(appData, 'CindyDev'),
      // Legacy userData dir (brandIdentity.legacyUserDataDirNames).
      join(appData, 'xdt-maker'),
    ]),
  );
}

function collectDbFiles(dir: string, out: Set<string>): void {
  if (!existsSync(dir)) return;
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return;
  }
  for (const name of names) {
    if (!DB_FILE_PATTERN.test(name)) continue;
    // Skip lock/auxiliary files such as `cindy-<owner>.lock.db`.
    if (name.slice(0, -'.db'.length).includes('.lock')) continue;
    out.add(join(dir, name));
  }
}

/** Discover Cindy owner DB files (may be empty when Cindy is absent). */
export function cindyDbPaths(env: NodeJS.ProcessEnv = process.env): string[] {
  const explicit = env.AI_USAGE_CINDY_DB?.trim();
  if (explicit) {
    const out = new Set<string>();
    for (const entry of splitRootsEnv(explicit)) {
      if (existsSync(entry) && entry.endsWith('.db')) {
        out.add(entry);
      } else {
        collectDbFiles(entry, out);
      }
    }
    return Array.from(out);
  }

  const out = new Set<string>();
  for (const dir of cindyProfileDirs(env)) {
    if (dir.endsWith('.db') && existsSync(dir)) {
      out.add(dir);
    } else {
      collectDbFiles(dir, out);
    }
  }
  return Array.from(out);
}

export interface ParseCindyResult {
  buckets: QueueBucket[];
  eventsParsed: number;
  filesProcessed: number;
  skipped?: boolean;
  error?: string;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Bucket timestamp for a UTC-day ledger row. The ledger only has day granularity,
 * so a row always lands at its UTC midnight: the bucket key stays stable when
 * `statsSince` moves earlier (range expansion re-scans with cleared cursors and
 * replaces the same key instead of adding a second bucket for the same day).
 * A day that overlaps the collect window (day end after `statsSince`) is kept;
 * days entirely before the window only build the baseline (returns null).
 * The queue loader floors `statsSince` to the UTC day for `cindy` rows so the
 * boundary day, whose midnight precedes `statsSince`, is still loaded.
 */
function ledgerBucketHour(dayStartMs: number, sinceMs: number): string | null {
  if (Number.isNaN(sinceMs)) return new Date(dayStartMs).toISOString();
  if (dayStartMs + DAY_MS <= sinceMs) return null;
  return new Date(dayStartMs).toISOString();
}

function pruneCindyCursorRows(
  rowIndex: Record<string, CindyCursorRow>,
  seenKeys: ReadonlySet<string>,
  failedDbPaths: ReadonlySet<string>,
): void {
  if (failedDbPaths.size === 0) {
    pruneUnseenCursorMessages(rowIndex, seenKeys);
    return;
  }
  // Keep the same empty-live-set guard as pruneUnseenCursorMessages: a DB that
  // currently returns zero rows is not proof its snapshots should be wiped.
  if (seenKeys.size === 0 && Object.keys(rowIndex).length > 0) return;
  const failedPrefixes = Array.from(failedDbPaths, (dbPath) => `${dbPath}|`);
  for (const key of Object.keys(rowIndex)) {
    if (seenKeys.has(key)) continue;
    if (failedPrefixes.some((prefix) => key.startsWith(prefix))) continue;
    delete rowIndex[key];
  }
}

export async function parseCindyIncremental(
  cursors: CursorsFile,
  statsSince: string,
): Promise<{ result: ParseCindyResult; cursors: CursorsFile }> {
  const sinceMs = new Date(statsSince).getTime();
  if (!cursors.cindy || typeof cursors.cindy !== 'object') {
    cursors.cindy = { rows: {} };
  }
  if (!cursors.cindy.rows || typeof cursors.cindy.rows !== 'object') {
    cursors.cindy.rows = {};
  }
  const rowIndex: Record<string, CindyCursorRow> = cursors.cindy.rows;
  const seenKeys = new Set<string>();
  const failedDbPaths = new Set<string>();
  const bucketState: BucketAccumulator = new Map();
  let eventsParsed = 0;
  let filesProcessed = 0;

  const dbPaths = cindyDbPaths();
  if (dbPaths.length === 0) {
    return {
      result: { buckets: [], eventsParsed: 0, filesProcessed: 0 },
      cursors,
    };
  }

  for (const dbPath of dbPaths) {
    // A DB that cannot be read this round must keep its existing cursor snapshots;
    // otherwise the next successful read would re-emit its whole cumulative ledger.
    if (!sqliteTableExists(dbPath, LEDGER_TABLE)) {
      failedDbPaths.add(dbPath);
      continue;
    }

    let columns: Record<string, unknown>[];
    try {
      columns = readSqliteWithSnapshot(dbPath, (snap) =>
        queryDbJson(snap, `PRAGMA table_info(${LEDGER_TABLE})`),
      );
    } catch {
      failedDbPaths.add(dbPath);
      continue;
    }
    const hasHarness = columns.some((column) => column.name === 'harness');

    const query = hasHarness
      ? `SELECT day, provider, billing_source, model, harness,
          input_tokens, output_tokens, cache_read_tokens, cache_create_tokens
        FROM ${LEDGER_TABLE}`
      : `SELECT day, provider, billing_source, model, 'unknown' AS harness,
          input_tokens, output_tokens, cache_read_tokens, cache_create_tokens
        FROM ${LEDGER_TABLE}`;

    let rows: Record<string, unknown>[];
    try {
      rows = readSqliteWithSnapshot(dbPath, (snap) => queryDbJson(snap, query));
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (/sqlite3 CLI not found|no such table|no such column|ENOENT/i.test(msg)) {
        failedDbPaths.add(dbPath);
        continue;
      }
      throw err;
    }
    filesProcessed += 1;

    for (const row of rows) {
      const day = typeof row.day === 'string' ? row.day.trim() : '';
      if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) continue;
      const dayStartMs = Date.parse(`${day}T00:00:00.000Z`);
      if (Number.isNaN(dayStartMs)) continue;

      const provider = typeof row.provider === 'string' ? row.provider : '';
      const billing = typeof row.billing_source === 'string' ? row.billing_source : '';
      const harness = typeof row.harness === 'string' ? row.harness : 'unknown';
      const rawModel = typeof row.model === 'string' ? row.model : '';

      const key = `${dbPath}|${day}|${provider}|${billing}|${rawModel}|${harness}`;
      seenKeys.add(key);

      if (SKIPPED_HARNESSES.has(harness.toLowerCase())) continue;

      const current: CindyTotals = {
        input_tokens: toCount(row.input_tokens),
        output_tokens: toCount(row.output_tokens),
        cached_input_tokens: toCount(row.cache_read_tokens),
        cache_creation_input_tokens: toCount(row.cache_create_tokens),
      };

      const previous = rowIndex[key]?.last;
      const delta = diffTotals(current, previous);
      rowIndex[key] = { last: current };

      if (!hasTokens(delta)) continue;
      const hourStart = ledgerBucketHour(dayStartMs, sinceMs);
      // day 分桶早于收集窗口的历史行只建基线、不产出 bucket。
      if (!hourStart) continue;

      const model = decodeLedgerModel(rawModel, harness) || 'unknown';
      const total = delta.input_tokens + delta.output_tokens +
        delta.cached_input_tokens + delta.cache_creation_input_tokens;

      accumulateBucket(
        bucketState,
        'cindy',
        model,
        'unknown',
        hourStart,
        {
          ...delta,
          reasoning_output_tokens: 0,
          total_tokens: total,
          conversation_count: 0,
        },
        CINDY_COLLECTOR,
      );
      eventsParsed += 1;
    }
  }

  pruneCindyCursorRows(rowIndex, seenKeys, failedDbPaths);

  return {
    result: {
      buckets: bucketsFromState(bucketState, 'cindy'),
      eventsParsed,
      filesProcessed,
    },
    cursors,
  };
}
