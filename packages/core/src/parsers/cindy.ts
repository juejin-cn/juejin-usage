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
 * 目录定位（跨平台）：
 *   macOS   ~/Library/Application Support/CindyHost/{cn,global}/cindy-<owner>.db
 *           （旧版 Electron 桌面端 ~/Library/Application Support/Cindy/cindy-<owner>.db）
 *   Windows %APPDATA%/CindyHost/{cn,global}/cindy-<owner>.db 等
 *   Linux   $XDG_CONFIG_HOME/CindyHost/{cn,global}/cindy-<owner>.db 等
 * 覆盖顺序：`AI_USAGE_CINDY_DB` > `CINDY_HOST_DATA_DIR` / `XDT_USER_DATA_DIR` > 上述默认。
 *
 * 增量策略：账本是累计值（INSERT ... ON CONFLICT DO UPDATE SET x = x + excluded.x），
 * 没有逐条事件 id。cursor 按 `db|day|provider|billing|model|harness` 记录上次读到的
 * 累计快照，本轮只看增量（负值按重置处理，记 0 并更新基线）；整表每次全量读（行数
 * 只随天数 × 模型数增长，量级很小），未再出现的 key 从 cursor 里清掉。
 *
 * 防重复：Cindy 的 `claude-code` harness 直接沿用官方 Claude Code SDK 的默认
 * `~/.claude/projects` 写 transcript，上游 `claude` parser 已经会采那一份；账本里
 * `harness='claude-code'` 的行必须跳过，否则同一批请求会被计两次。Cindy 的
 * `codex`（<profile>/codex-home）与 `pi`（<profile>/pi-agent-home）harness 用的是
 * 自己的隔离目录，不会进入 `~/.codex` / `~/.pi`，因此保留由本 parser 计入。
 */
import { existsSync, readdirSync } from 'node:fs';
import { homedir, platform } from 'node:os';
import { join } from 'node:path';

import type { CursorsFile, QueueBucket } from '../types.js';
import { toUtcHalfHourStart } from '../queue/keys.js';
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

/** Harnesses whose native transcripts are already counted by another source. */
const SKIPPED_HARNESSES = new Set(['claude-code']);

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
      // Legacy Electron desktop userData dir (productName: Cindy).
      join(appData, 'Cindy'),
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
    if (/^cindy-.+\.db$/.test(name)) out.add(join(dir, name));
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
    if (!sqliteTableExists(dbPath, LEDGER_TABLE)) continue;

    let columns: Record<string, unknown>[];
    try {
      columns = readSqliteWithSnapshot(dbPath, (snap) =>
        queryDbJson(snap, `PRAGMA table_info(${LEDGER_TABLE})`),
      );
    } catch {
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
        continue;
      }
      throw err;
    }
    filesProcessed += 1;

    for (const row of rows) {
      const day = typeof row.day === 'string' ? row.day.trim() : '';
      if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) continue;
      const hourStart = toUtcHalfHourStart(`${day}T00:00:00.000Z`);
      if (!hourStart) continue;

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
      // day 分桶为 UTC 零点，早于收集窗口的历史行只建基线、不产出 bucket。
      if (new Date(hourStart).getTime() < sinceMs) continue;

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

  pruneUnseenCursorMessages(rowIndex, seenKeys);

  return {
    result: {
      buckets: bucketsFromState(bucketState, 'cindy'),
      eventsParsed,
      filesProcessed,
    },
    cursors,
  };
}
