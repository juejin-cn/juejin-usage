import type {
  LocalMetricEvidence,
  LocalUsageMetrics,
} from './local-metrics.js';
export type {
  LocalMetricEvidence,
  LocalUsageMetrics,
} from './local-metrics.js';

export interface QueueBucket {
  /** Local-only request/cache evidence. Never uploaded. */
  local_metrics?: LocalMetricEvidence;
  hour_start: string;
  source: string;
  model: string;
  project: string;
  /**
   * Client variant within a product family (e.g. `claude-code-cli` vs
   * `claude-desktop`, `qoder-ide` vs `qoder-cn-ide`). Optional for legacy
   * rows; new parsers should always set it. Upload prefers this over the
   * integration→collector fallback map.
   */
  collector?: string;
  input_tokens: number;
  output_tokens: number;
  cached_input_tokens: number;
  cache_creation_input_tokens: number;
  reasoning_output_tokens: number;
  total_tokens: number;
  conversation_count: number;
  /** Cursor CSV Cost column aggregate (USD); used for billing-accurate cost when present */
  reported_cost_usd?: number;
}

/** Minimal completed native counters retained across Antigravity export rewrites. */
export type AntigravityNativeStep = Pick<QueueBucket,
  | 'model'
  | 'hour_start'
  | 'input_tokens'
  | 'output_tokens'
  | 'cached_input_tokens'
  | 'cache_creation_input_tokens'
>;

export interface TokenTotals {
  local_metrics?: LocalMetricEvidence;
  input_tokens: number;
  output_tokens: number;
  cached_input_tokens: number;
  cache_creation_input_tokens: number;
  reasoning_output_tokens: number;
  total_tokens: number;
  conversation_count: number;
}

/**
 * One assistant turn being aggregated from a QwenWork streamed transcript.
 *
 * A turn reaches disk as 2–3 records sharing one `message.id` (first is always
 * `thinking`, later ones carry `tool_use` / `text`), so the fragments are
 * buffered here until a `user` or compaction record marks the turn complete.
 */
export interface QwenworkPendingTurn {
  /** `chatcmpl-…`, shared by every fragment of the same turn. */
  messageId: string;
  model: string;
  /** Timestamp of the turn's first fragment (ISO 8601). */
  startedAt: string | null;
  /** Pre-computed half-hour bucket key; keeps a turn in a single bucket. */
  hourStart: string | null;
  /**
   * Set once a fragment with a non-null `stop_reason` (`tool_use` / `end_turn`)
   * has been seen — the transcript then guarantees the turn is fully written
   * and safe to bill even at end-of-file.
   */
  complete: boolean;
  /** Concatenated content blocks from all fragments. */
  blocks: Array<{
    type?: string;
    text?: string;
    thinking?: string;
    name?: string;
    input?: unknown;
    tool_use_id?: string;
    content?: unknown;
    is_error?: boolean;
  }>;
}

export interface ClaudeFileCursor {
  inode: number;
  offset: number;
  /** Resolved project name cached so unchanged files skip the cwd peek. */
  project?: string;
  /** Timestamp (ms) of the last `user` record before `offset`; start anchor for speed evidence. */
  lastUserAtMs?: number;
  /** Dedup key of the last assistant message stream seen before `offset`. */
  lastAssistantKey?: string;
  /** Start anchor (ms) captured for `lastAssistantKey` (the user record before its first fragment). */
  lastAssistantStartMs?: number;
}

export interface CodexFileCursor {
  /** Last cumulative snapshot, used to ignore repeated usage notifications. */
  lastUsageSnapshot?: string;
  inode: number;
  offset: number;
  /** File mtimeMs for compressed `.jsonl.zst` rollouts (cannot seek by byte offset). */
  mtimeMs?: number;
  tokenCountSeen?: number;
  /** Timestamp (ms) of the last request boundary (turn start / user message / tool output). */
  lastBoundaryTsMs?: number;
  /** Latest `token_usage_record` (written at response end) awaiting its `token_count` delta. */
  lastTokenUsageRecord?: { tsMs: number; signature: string; startMs?: number };
  prevTotal?: Record<
    string,
    {
      input_tokens?: number;
      output_tokens?: number;
      cached_input_tokens?: number;
      cache_creation_input_tokens?: number;
      reasoning_output_tokens?: number;
      total_tokens?: number;
    }
  >;
  /**
   * Model in effect at `offset`. Later tail scans restore this so
   * `token_count` events that omit `info.model` are not filed as `unknown`.
   */
  lastModel?: string;
  /**
   * Service tier in effect at `offset` (`default` / `priority` / `flex`).
   * Priority (fast) requests bill at their own `-fast` price row. Optional:
   * cursors written before tier tracking have no value.
   */
  lastServiceTier?: string | null;
  /** Session meta cached at index time so unchanged files skip a full re-read. */
  meta?: CodexSessionFileMeta;
}

export interface CodexSessionFileMeta {
  sessionId: string | null;
  forkedFromId: string | null;
  /** True for paginated rollouts and subagent spawns, which do not replay parent token_count records. */
  noReplayHistory?: boolean;
  sessionProject: string;
  tokenCountRecords: number;
  /** File size when this meta was indexed; stale when the file grows. */
  size: number;
}

export interface CodexSessionIndexEntry {
  tokenCount: number;
  forkedFrom?: string | null;
}

/** Raw cumulative usage fields of one model in a Copilot `session.shutdown`. */
export interface CopilotUsageFields {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
}

export interface CopilotFileCursor extends ClaudeFileCursor {
  /**
   * `native` books every `session.usage_record`; `legacy` diffs cumulative
   * `session.shutdown` snapshots. Missing on cursors written before the split.
   */
  mode?: 'legacy' | 'native';
  /** Legacy mode: per-model cumulative watermark of the shutdowns read. */
  baselines?: Record<string, CopilotUsageFields>;
  /**
   * Native mode: up to 32 latest booked requests as `[id, timestampMs]` sorted
   * by time (kept only on the most recently active files to bound cursors.json).
   * A reread from byte 0 skips these ids.
   */
  recentEvents?: Array<[string, number]>;
  /**
   * Native mode: latest timestamp among booked requests not in `recentEvents`
   * (evicted, folded from inactive files, or replayed from a pre-upgrade prefix).
   */
  recentFloorMs?: number;
}

export interface CursorsFile {
  minimaxCode?: {
    databases: Record<string, number>;
    files: Record<string, { offset: number; inode?: number }>;
    seenMessageIds?: string[];
  };
  claude?: {
    files: Record<string, ClaudeFileCursor>;
    /** Legacy first-wins keys; still honored so already-ingested rows are not double-counted. */
    seenHashes?: string[];
    /** Last-seen cumulative usage per message.id[:requestId] for streaming last-wins deltas. */
    seenUsage?: Record<string, TokenTotals>;
  };
  codex?: {
    files: Record<string, CodexFileCursor>;
    sessionIndex?: Record<string, CodexSessionIndexEntry>;
    seenHashes?: string[];
    /**
     * Lifetime upper bound already contributed for each Codex thread
     * (precise JSONL rows plus any ledger gap). Missing on older cursors.
     */
    ledgerTotals?: Record<string, { tokens: number }>;
    /**
     * Last observed `state_*.sqlite` `tokens_used` per thread. Kept separate
     * from `ledgerTotals` so a JSONL lead (watermark > `tokens_used`) does not
     * falsely trigger a shrink/reset on the next DB poll.
     */
    ledgerDbTokens?: Record<string, number>;
    /** mtimeMs of each `state_*.sqlite` last read. */
    dbMtimes?: Record<string, number>;
    /** One-shot migration marker: rescanned after `.jsonl.zst` rollout support landed. */
    zstRollouts?: boolean;
  };
  cursor?: {
    lastRecordTimestamp?: string | null;
    lastSyncAt?: string | null;
    lastError?: string | null;
    /**
     * Contiguous Billing V2 watermark: ISO end of the last range fully fetched.
     * On first switch (watermark missing) backfill walks up to ~365d in ≤30-day
     * segments — no hard-coded CSV cutover date. Do not derive this from
     * lastRecordTimestamp; a newest-event cursor skips historical holes.
     */
    billingSyncedThrough?: string | null;
  };
  qoder?: {
    /** Message / line ids already counted (IDE message id, CLI dedup key). */
    seenHashes?: string[];
    /** Per JSONL file byte cursors for CLI / Work transcripts. */
    files?: Record<string, ClaudeFileCursor>;
    /** Per IDE local.db / Desktop main.sqlite: last created_at / gmt_create ms. */
    ideWatermarks?: Record<string, number>;
    /**
     * Session ids whose JSONL already carries authoritative token fields.
     * Desktop `main.sqlite` rollups skip these to avoid double-counting.
     */
    detailedTokenSessions?: string[];
  };
  trae?: {
    /** Per DB path `sqliteFileFingerprint` (main + WAL) for full-snapshot skips. */
    dbFingerprints?: Record<string, string>;
    /** @deprecated Legacy dedup hashes from pre-snapshot parser; dropped after migration. */
    seenHashes?: string[];
    /** Optional last error from decrypt / key scan. */
    lastError?: string | null;
  };
  gemini?: {
    /** Per session file: inode/size/mtime + cumulative lastIndex/lastTotals. */
    files: Record<
      string,
      {
        inode: number;
        size: number;
        mtimeMs: number;
        lastIndex: number;
        lastTotals: {
          input_tokens: number;
          output_tokens: number;
          cached_input_tokens: number;
          cache_creation_input_tokens: number;
          reasoning_output_tokens: number;
          total_tokens: number;
        } | null;
        lastModel?: string;
      }
    >;
  };
  opencode?: {
    /** Bounded dedup history for messages absent from a complete scan. */
    recentlyMissing?: Array<[string, { lastTotals: Omit<TokenTotals, 'conversation_count'> }]>;
    /** Per message key (`sessionId|msgId`) last token snapshot for rewrite-safe deltas. */
    messages: Record<
      string,
      {
        lastTotals: {
          input_tokens: number;
          output_tokens: number;
          cached_input_tokens: number;
          cache_creation_input_tokens: number;
          reasoning_output_tokens: number;
          total_tokens: number;
        };
        /** True once this message's speed evidence was emitted. */
        speedRecorded?: boolean;
      }
    >;
  };
  /** Independent snapshots for DevEco Code; never shared with OpenCode. */
  deveco?: CursorsFile['opencode'];
  copilot?: {
    /** Per events.jsonl byte cursors. */
    files?: Record<string, CopilotFileCursor>;
    /**
     * @deprecated sessionId|shutdown|stamp|model keys written by the
     * shutdown-sum parser. No longer read or extended.
     */
    seenHashes?: string[];
  };
  qwenwork?: {
    /**
     * Per session JSONL cursor. Uses `lastLine` (not a byte offset): the append
     * frontier may lack a trailing newline, which would leave an offset pointing
     * into the middle of a half-written line and lose that record forever.
     */
    files: Record<
      string,
      {
        inode: number;
        size: number;
        mtimeMs: number;
        /** Absolute 1-based line already consumed; replay resumes here. */
        lastLine: number;
        /**
         * Estimated size of the logical context the model receives on the next
         * call. Seeded from `compactMetadata.postTokens` at a compaction
         * boundary. This is an estimate, not a billed figure.
         */
        contextTokens: number;
        /** Model seen most recently, backing up records that omit `message.model`. */
        lastModel: string | null;
        /** Assistant fragments not yet settled (stream still being written). */
        pendingTurns?: QwenworkPendingTurn[];
      }
    >;
    /**
     * @deprecated Legacy turn-dedup table from the previous implementation.
     * No longer read; kept so an existing `cursors.json` still deserialises.
     */
    seenTurns?: Record<string, TokenTotals>;
  };
  /** KinetAios: seen cost_log.id window + max ts(ms). */
  kinetaios?: {
    seenIds: string[];
    lastTs: number;
  };
  commandCode?: {
    files: Record<string, ClaudeFileCursor>;
    /** Legacy first-wins keys; still honored so already-ingested rows are not double-counted. */
    seenHashes?: string[];
    /** Last-seen cumulative usage per message.id for streaming last-wins deltas. */
    seenUsage?: Record<string, TokenTotals>;
  };
  antigravity?: {
    /** Per transcript export: fingerprint and legacy parser state. */
    files: Record<
      string,
      {
        /** Versioned whole-session replacement; absent on old estimate cursors. */
        snapshotVersion?: 1;
        /** Last completed native usage per step; never contains conversation text. */
        nativeSteps?: Record<string, AntigravityNativeStep>;
        /** Queue months last owned by this session, including model corrections. */
        snapshotMonths?: string[];
        inode: number;
        size: number;
        mtimeMs: number;
        lastLine: number;
        contextTokens: number;
        previousContextTokens: number;
        currentModel: string | null;
      }
    >;
  };
  openclaw?: {
    files?: Record<string, ClaudeFileCursor>;
  };
  autoclaw?: {
    files?: Record<string, ClaudeFileCursor>;
  };
  hermes?: {
    profiles?: Record<
      string,
      {
        snapshots?: Record<string, Record<string, number>>;
        unfinishedIds?: string[];
        lastCompletedStartedAt?: number;
      }
    >;
  };
  zcode?: {
    /** `sqliteFileFingerprint` (main + WAL) of `db.sqlite` for full-snapshot skips. */
    dbFingerprint?: string;
    /** @deprecated Legacy per-message snapshots; dropped after snapshot migration. */
    messages?: Record<
      string,
      {
        lastTotals: {
          input_tokens: number;
          output_tokens: number;
          cached_input_tokens: number;
          cache_creation_input_tokens: number;
          reasoning_output_tokens: number;
          total_tokens: number;
        };
      }
    >;
  };
  dsh?: {
    /** Per session file cursor (inode/size/mtime 短路) + project cache. */
    files?: Record<
      string,
      {
        inode: number;
        size: number;
        mtimeMs: number;
        project: string;
      }
    >;
    /** Per message key (`file|messageId`) last token snapshot for dedup. */
    messages?: Record<
      string,
      {
        lastTotals: {
          input_tokens: number;
          output_tokens: number;
          cached_input_tokens: number;
          cache_creation_input_tokens: number;
          reasoning_output_tokens: number;
          total_tokens: number;
        };
      }
    >;
  };
  pi?: {
    files?: Record<string, ClaudeFileCursor>;
    seenIds?: string[];
  };
  piDesktop?: {
    /** Per `turnId|model` last token snapshot (`at` = turn timestamp). */
    operations?: Record<
      string,
      {
        at: number;
        lastTotals: {
          input_tokens: number;
          output_tokens: number;
          cached_input_tokens: number;
          cache_creation_input_tokens: number;
          reasoning_output_tokens: number;
          total_tokens: number;
        };
      }
    >;
  };
  omp?: {
    files?: Record<string, ClaudeFileCursor>;
    seenIds?: string[];
  };
  kiloCli?: {
    /** Per message key (`sessionId|msgId`) last token snapshot for rewrite-safe deltas. */
    messages?: Record<
      string,
      {
        lastTotals: {
          input_tokens: number;
          output_tokens: number;
          cached_input_tokens: number;
          cache_creation_input_tokens: number;
          reasoning_output_tokens: number;
          total_tokens: number;
        };
      }
    >;
  };
  kilocode?: {
    seenIds?: string[];
    fileOffsets?: Record<string, { size: number; mtimeMs: number; ino: number }>;
  };
  codeartsAgent?: {
    /** Per message key (`sessionId|msgId`) last token snapshot for rewrite-safe deltas. */
    messages?: Record<
      string,
      {
        lastTotals: {
          input_tokens: number;
          output_tokens: number;
          cached_input_tokens: number;
          cache_creation_input_tokens: number;
          reasoning_output_tokens: number;
          total_tokens: number;
        };
      }
    >;
  };
  cindy?: {
    /** Per `db|day|provider|billing|model|harness` last observed cumulative ledger totals. */
    rows: Record<
      string,
      {
        last: {
          input_tokens: number;
          output_tokens: number;
          cached_input_tokens: number;
          cache_creation_input_tokens: number;
        };
      }
    >;
  };
  devin?: {
    /** Highest message_nodes.row_id already scanned. */
    lastRowId?: number;
    /** Request ids already counted, including copies kept after a fork. */
    seenRequests?: string[];
  };
  kimi?: {
    seenIds?: string[];
    fileOffsets?: Record<string, { size: number; inode?: number; ino?: number; mtimeMs?: number; offset?: number; model?: string }>;
  };
  roocode?: {
    seenIds?: string[];
    fileOffsets?: Record<string, { size: number; mtimeMs: number; ino?: number; inode?: number }>;
  };
  cline?: {
    seenIds?: string[];
    fileOffsets?: Record<string, { size: number; mtimeMs: number; ino: number }>;
  };
  amp?: {
    seenIds?: string[];
    fileOffsets?: Record<string, { size: number; mtimeMs: number; ino: number }>;
  };
  qwen?: {
    seenIds?: string[];
    files?: Record<string, { inode: number; size: number; mtimeMs: number }>;
  };
  droid?: {
    sessionTotals?: Record<
      string,
      {
        input: number;
        output: number;
        cacheCreation: number;
        cacheRead: number;
        thinking: number;
        mtimeMs: number;
      }
    >;
  };
  kiro?: {
    files?: Record<string, ClaudeFileCursor>;
    seenHashes?: string[];
    /** Request ids already ingested from Kiro CLI SQLite (`conversations_v2`); pruned against live DB rows. */
    sqliteSeenHashes?: string[];
    /** `sqliteFileFingerprint` (main + WAL) of Kiro CLI SQLite DB. */
    dbFingerprint?: string;
    /** Set after the one-shot snapshot that rebuilds cursors dropped by the old caps. */
    cursorCapHealed?: boolean;
    dbWatermark?: number;
  };
  mimo?: {
    /** Per message key (`sessionId|msgId`) last token snapshot for rewrite-safe deltas. */
    messages?: Record<
      string,
      {
        lastTotals: {
          input_tokens: number;
          output_tokens: number;
          cached_input_tokens: number;
          cache_creation_input_tokens: number;
          reasoning_output_tokens: number;
          total_tokens: number;
        };
      }
    >;
  };
  everyCode?: {
    files: Record<string, CodexFileCursor>;
    sessionIndex?: Record<string, CodexSessionIndexEntry>;
    seenHashes?: string[];
  };
  codebuddy?: {
    /** Recent CLI requests and project labels across incremental file reads. */
    recentTurns?: string[];
    sessionProjects?: Array<[string, string]>;
    seenIds?: string[];
    /**
     * Pre-step-migration CLI message ids whose files were absent during the
     * initial step-usage pass; matched once if those files later reappear so
     * their legacy `unknown` bucket coverage is deducted instead of doubled.
     */
    legacyCliSeenIds?: string[];
    fileOffsets?: Record<string, { size: number; mtimeMs: number; ino: number }>;
    logModelsByAgent?: Record<string, string>;
    updatedAt?: string;
    /** Message ids already ingested from the CodeBuddy App / editor extension history. */
    extSeenIds?: string[];
    /** mtimeMs per extension history message file, so unchanged files are skipped (pruned against live files on full scan). */
    extFileMtimes?: Record<string, number>;
    /** One-shot marker: per-step CLI billing has been applied (and history rescanned). */
    stepUsage?: boolean;
    /** Set after the one-shot snapshot that rebuilds cursors dropped by the old caps. */
    cursorCapHealed?: boolean;
  };
  workbuddy?: {
    seenIds?: string[];
    fileOffsets?: Record<string, { size: number; mtimeMs: number; ino: number }>;
    sqliteSessions?: Record<
      string,
      { used: number; updatedAt?: number; model?: string }
    >;
    detailedSessions?: Record<string, boolean>;
    updatedAt?: string;
  };
  grok?: {
    version?: number;
    sessionSnapshots?: Record<
      string,
      {
        totalTokens: number;
        messageCount: number;
        model?: string | null;
        source?: string | null;
        lastEventId?: string | null;
        lastEventTimestamp?: string | null;
        updatedAt?: string | null;
        legacySeen?: boolean;
      }
    >;
    seenSessions?: string[];
    updateOffsets?: Record<string, { size: number; mtimeMs: number; ino: number }>;
    updatedAt?: string;
  };
  goose?: {
    /** Per session id: last-seen cumulative input/output/total. */
    sessionTotals?: Record<
      string,
      {
        input: number;
        output: number;
        total: number;
      }
    >;
    dbFingerprint?: string;
    /** Set after the snapshot scan that replaces queue rows inflated by the old session cap. */
    cursorCapHealed?: boolean;
    lastDbMtimeMs?: number;
    updatedAt?: string;
  };
  zed?: {
    /** Per thread id: last-seen cumulative token tuple. */
    threadTotals?: Record<
      string,
      {
        input: number;
        output: number;
        cache_read: number;
        cache_write: number;
      }
    >;
    /** ISO updated_at watermark for incremental SQL filter. */
    lastUpdatedAt?: string | null;
    dbFingerprint?: string;
    /** Set after the one-shot snapshot that rebuilds thread totals dropped by the old cap. */
    cursorCapHealed?: boolean;
    lastDbMtimeMs?: number;
    updatedAt?: string;
  };
  warp?: {
    /** Per conversation|model: last-seen cumulative warp+byok tokens. */
    conversationTotals?: Record<string, { tokens: number }>;
    dbFingerprints?: Record<string, string>;
    /** Set after the one-shot snapshot that rebuilds conversation totals dropped by the old cap. */
    cursorCapHealed?: boolean;
    dbMtimes?: Record<string, number>;
    updatedAt?: string;
  };
  wpsComate?: {
    /** Per session file: inode/offset cursor + cached project name. */
    files?: Record<
      string,
      { inode: number; offset: number; project?: string }
    >;
    /** Assistant entry ids already counted (`<fileName>:<entryId>`). */
    seenIds?: string[];
  };
  atomcode?: {
    /** Per `.events` session log: inode/offset cursor + header/model cache. */
    files?: Record<
      string,
      {
        inode: number;
        offset: number;
        /** Event records consumed so far, including inherited ones. */
        eventsSeen: number;
        /** Header `inherited`: leading records copied from a forked parent. */
        inherited: number;
        /** Stable session id from `header.id`, falling back to filename without `.events`. */
        sessionId?: string;
        project?: string;
        createdAtMs?: number;
        lastModel?: string;
        lastAt?: number;
        /** `${turn}:${round}` → model from `request_header`. */
        roundModels?: Record<string, string>;
      }
    >;
    /** Highest counted usage event `seq` per session id (retained across truncation / inode replacement). */
    sessionMaxSeq?: Record<string, number>;
    /** Fallback dedup keys (`<sessionId>#<eventIndex>`) for usage lines missing a numeric `seq`. */
    seenNoSeq?: string[];
  };
  teleagent?: {
    /** Per super-agent-server-*.log byte cursors. */
    files?: Record<
      string,
      { inode: number; size: number; mtimeMs: number; offset: number }
    >;
    /** Dedup keys for already-counted cost lines. */
    seenHashes?: string[];
    /** Recent request_id → model map so incremental reads can resolve models. */
    lastModels?: Record<string, string>;
  };
}

export interface TudConfig {
  deviceId: string;
  /** Upload / reporting floor (ISO8601 UTC). */
  statsSince: string;
  /**
   * Local collect / display floor (ISO8601 UTC). May be earlier than
   * `statsSince` until lookback alignment / 90D ensure moves upload too.
   * Missing on older installs → treat as `statsSince`.
   */
  localCollectSince?: string;
  hostname: string;
  dataDir: string;
  juejin: {
    enabled: boolean;
    apiUrl: string;
    authMode: string;
    /** Opaque `jau.` upload/auth token (or deviceId placeholder when unlinked). */
    token: string | null;
    /** Plain Juejin user id for display only (optional). */
    originUserId?: string | null;
    /** Juejin display name from login association (optional). */
    userName?: string | null;
    /** Juejin avatar URL from login association (optional). */
    avatarLarge?: string | null;
  };
  /**
   * Optional remote pricing overlay. Env `TUD_PRICING_URL` / `TUD_PRICING_TTL_MS`
   * override these when set. Misses fall back to bundled pricing.json.
   */
  pricing?: {
    url?: string | null;
    ttlMs?: number | null;
  };
  serverPort?: number;
  serverHost?: string;
  lastSyncAt?: string | null;
  lastUploadAt?: string | null;
}

export interface ManifestFile {
  activeMonth: string;
  files: Array<{
    month: string;
    path: string;
    firstHour: string | null;
    lastHour: string | null;
  }>;
}

export interface ModelUsageRow {
  localMetrics?: LocalUsageMetrics;
  model: string;
  tokens: number;
  costUsd: number;
  pct: number;
}

export interface SourceUsageRow {
  localMetrics?: LocalUsageMetrics;
  source: string;
  tokens: number;
  costUsd: number;
  pct: number;
  models: ModelUsageRow[];
}

export interface UsageSummary {
  /** Aggregated local request/cache evidence across the summary window. */
  localMetrics?: LocalUsageMetrics;
  /** Same evidence restricted to the local "today" date. */
  todayLocalMetrics?: LocalUsageMetrics;
  totalTokens: number;
  totalCostUsd: number;
  todayTokens: number;
  todayCostUsd: number;
  statsSince: string;
  bySource: SourceUsageRow[];
}

/** Per-day project slice; model keys use `dailyModelKey(source, model)`. */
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
  /** Optional for backward compatibility with older daily payloads. */
  projects?: DailyProjectUsage[];
  /** Present when local/server daily aggregation includes token breakdown. */
  inputTokens?: number;
  outputTokens?: number;
  cachedInputTokens?: number;
  cacheCreationInputTokens?: number;
  /** Per-source local evidence for this day (additive requestCount). */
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

/** One hour bucket in the stats timezone (default Asia/Shanghai). */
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
  localMetrics?: LocalUsageMetrics;
  model: string;
  source: string;
  tokens: number;
  costUsd: number;
  pct: number;
}

export interface ProjectModelBreakdownRow {
  localMetrics?: LocalUsageMetrics;
  model: string;
  source: string;
  tokens: number;
  costUsd: number;
  /** Share of the parent project's Token usage. */
  pct: number;
}

export interface ProjectBreakdownRow {
  localMetrics?: LocalUsageMetrics;
  project: string;
  tokens: number;
  costUsd: number;
  pct: number;
  models: ProjectModelBreakdownRow[];
}

export interface ModelBreakdownResponse {
  models: ModelBreakdownRow[];
  projects: ProjectBreakdownRow[];
}

export type LeaderboardMetric = 'cost' | 'tokens';

export interface LeaderboardRow {
  rank: number;
  displayName: string;
  userHash: string;
  /** Plain user id for profile lookup; legacy clients may omit it. */
  uid?: string;
  tokens: number;
  totalTokens?: number;
  inputTokens?: number;
  outputTokens?: number;
  cachedInputTokens?: number;
  cacheCreationInputTokens?: number;
  reasoningOutputTokens?: number;
  costUsd: number;
  isCurrentUser: boolean;
}

export interface LeaderboardUserProfile {
  uid: string;
  userName: string;
  avatarUrl: string;
  profileUrl: string;
}

export interface LeaderboardResponse {
  configured: boolean;
  metric: LeaderboardMetric;
  days: number;
  limit: number;
  generatedAt: string;
  totalUsers: number;
  rows: LeaderboardRow[];
  currentUser: LeaderboardRow | null;
}

export type LeaderboardRange = 'today' | 'week' | 'month' | 'all';

export interface LeaderboardBoard {
  metric: LeaderboardMetric;
  totalUsers: number;
  rows: LeaderboardRow[];
  currentUser: LeaderboardRow | null;
}

export interface LeaderboardMetricBoards {
  cost: LeaderboardBoard;
  tokens: LeaderboardBoard;
}

export interface ModelLeaderboardTrendPoint {
  bucket: string;
  tokens: number;
  costUsd: number;
}

export interface ModelLeaderboardRow {
  rank: number;
  model: string;
  tools: string[];
  tokens: number;
  costUsd: number;
  share: number;
  previousValue: number | null;
  changePct: number | null;
  trend: ModelLeaderboardTrendPoint[];
  previousTrend: ModelLeaderboardTrendPoint[] | null;
}

export interface ModelLeaderboardBoard {
  metric: LeaderboardMetric;
  totalModels: number;
  totalTokens: number;
  totalCostUsd: number;
  rows: ModelLeaderboardRow[];
}

export interface ModelLeaderboardOverviewResponse {
  range: LeaderboardRange;
  tool: string | null;
  q: string;
  limit: number;
  generatedAt: string;
  boards: { tokens: ModelLeaderboardBoard; cost: ModelLeaderboardBoard };
  filterOptions: { tools: Array<{ key: string; displayName: string }> };
}

export interface ToolLeaderboard {
  tool: string;
  displayName: string;
  sortOrder: number;
  costSupported: boolean;
  boards: LeaderboardMetricBoards;
}

export interface LeaderboardOverviewResponse {
  configured: boolean;
  range: LeaderboardRange;
  days: number | null;
  limit: number;
  generatedAt: string;
  global: LeaderboardMetricBoards;
  tools: ToolLeaderboard[];
  /** Profiles for users visible in the global boards, keyed by plain user id. */
  profiles?: Record<string, LeaderboardUserProfile>;
  filterOptions?: {
    tools: Array<{ key: string; displayName: string }>;
    models: Array<{ tool: string; model: string }>;
  };
}

export interface SyncStatus {
  lastSyncAt: string | null;
  lastUploadAt: string | null;
  /** Server ingest floor (env or rolling 90d); optional on local mock. */
  ingestMinOccurredAt?: string | null;
  statsSince: string;
  pollIntervalSeconds: number;
  sources: Record<
    string,
    {
      status: string;
      rows?: number;
      hook: string;
      syncMode: string;
      message?: string;
      error?: string;
    }
  >;
  juejinEnabled: boolean;
}

export interface IngestBucket {
  hour_start: string;
  source: string;
  model: string;
  collector?: string;
  input_tokens: number;
  output_tokens: number;
  cached_input_tokens: number;
  cache_creation_input_tokens: number;
  reasoning_output_tokens: number;
  total_tokens: number;
  conversation_count: number;
  /** Cursor CSV Cost aggregate (USD); omitted when unknown */
  reported_cost_usd?: number;
}

export interface IngestRequest {
  deviceId: string;
  buckets: IngestBucket[];
  syncedAt: string;
}

export interface TudConfigView {
  readOnly?: boolean;
  deviceId: string;
  statsSince: string;
  localCollectSince: string;
  lastSyncAt: string | null;
  lastUploadAt: string | null;
  juejin: {
    enabled: boolean;
    apiUrl: string;
    authMode: string;
    /** True when any upload token is set (includes deviceId unlinked placeholder). */
    hasToken: boolean;
    /**
     * Linked opaque upload token (`jau.…`). Null when unset or when token is
     * still the deviceId placeholder (not associated via 掘金登录 / scheme).
     */
    userId: string | null;
    /** Plain Juejin user id for Settings display only. */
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
