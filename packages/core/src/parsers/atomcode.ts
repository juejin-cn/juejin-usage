/**
 * AtomCode passive reader (source `atomcode`, collector `atomcode`).
 *
 * AtomCode (https://atomcode.atomgit.com, open-source Rust terminal agent)
 * stores each session as an append-only event log:
 *
 *   ~/.atomcode/sessions/<project-bucket>/<session-id>.events
 *   `ATOMCODE_HOME` relocates the tree.
 *
 * The first line is `{"header": {...}}` with the session's working directory
 * (`cwd`), `created_at` (epoch ms) and `inherited` (leading records copied
 * from a forked parent, which must not be billed twice). Every following line
 * is `{"seq": n, "at": <epoch ms>, "event": {"kind": "...", ...}}`.
 *
 * Token usage is written as one `{"kind":"usage","turn","round","usage":
 * {"prompt","completion","cached"}}` event per model round (also for failed /
 * retried attempts that reported usage). `prompt` is the total input
 * including the cached prefix (`cached` is a subset), matching the upstream
 * accounting, so the non-cached input is `prompt - cached`. The model comes
 * from the `request_header` event that opens the same `turn:round`.
 *
 * Legacy snapshot sessions (`<id>.jsonl` / `.snapshot`) predate the event log
 * and carry no per-round model; upstream's own `sessions usage` only reads
 * event logs, and so does this reader.
 */
import { existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import { stat } from 'node:fs/promises';
import { createJsonlLineReader } from './jsonl-tail.js';

import type { CursorsFile, QueueBucket, TokenTotals } from '../types.js';
import { resolveProjectName } from '../project-name.js';
import { toUtcHalfHourStart } from '../queue/keys.js';
import {
  accumulateBucket,
  bucketsFromState,
  computeTotalTokens,
  type BucketAccumulator,
} from './shared.js';

export const ATOMCODE_SOURCE = 'atomcode';
export const ATOMCODE_COLLECTOR = 'atomcode';

/** Keep the per-file round→model map bounded; old rounds resolve via `lastModel`. */
const MAX_ROUND_MODELS = 256;
/** Cap fallback dedup keys for rare usage lines that omit a numeric `seq`. */
const MAX_SEEN_NO_SEQ = 10_000;

export interface AtomCodeFileCursor {
  inode: number;
  offset: number;
  /** Event records (non-header lines) consumed so far, including inherited ones. */
  eventsSeen: number;
  /** Header `inherited`: leading event records that belong to a parent session. */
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

export interface AtomCodeCursors {
  files: Record<string, AtomCodeFileCursor>;
  /** Highest counted usage event `seq` per session id (retained across truncation / inode replacement). */
  sessionMaxSeq?: Record<string, number>;
  /** Fallback dedup keys (`<sessionId>#<eventIndex>`) for usage lines missing a numeric `seq`. */
  seenNoSeq?: string[];
}

function expandHome(value: string): string {
  if (value === '~') return homedir();
  if (value.startsWith('~/')) return join(homedir(), value.slice(2));
  return value;
}

/** AtomCode user tree (`~/.atomcode`, or `$ATOMCODE_HOME`). */
export function atomCodeHome(env: NodeJS.ProcessEnv = process.env): string {
  const override = env.ATOMCODE_HOME?.trim();
  if (override) return expandHome(override);
  return join(homedir(), '.atomcode');
}

export function atomCodeSessionsDir(env: NodeJS.ProcessEnv = process.env): string {
  return join(atomCodeHome(env), 'sessions');
}

/** Recursively list `*.events` session logs under `~/.atomcode/sessions`. */
export function findAtomCodeSessionFiles(env: NodeJS.ProcessEnv = process.env): string[] {
  const root = atomCodeSessionsDir(env);
  if (!existsSync(root)) return [];
  const files: string[] = [];
  const walk = (dir: string): void => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile() && entry.name.endsWith('.events')) files.push(full);
    }
  };
  walk(root);
  return files.sort((a, b) => a.localeCompare(b));
}

function asObject(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function nonNeg(value: unknown): number {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.floor(n);
}

function toEpochMs(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return null;
  return value < 1e12 ? Math.floor(value * 1000) : Math.floor(value);
}

function modelFromRequestHeader(event: Record<string, unknown>): string | null {
  if (typeof event.model !== 'string') return null;
  const model = event.model.trim();
  return model || null;
}

function roundKey(turn: unknown, round: unknown): string | null {
  if (typeof turn !== 'number' && typeof turn !== 'string') return null;
  if (typeof round !== 'number' && typeof round !== 'string') return null;
  const t = String(turn).trim();
  const r = String(round).trim();
  return t && r ? `${t}:${r}` : null;
}

function sessionIdFromPath(filePath: string): string {
  const name = basename(filePath);
  return name.endsWith('.events') ? name.slice(0, -'.events'.length) : name;
}

function eventSeq(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) return null;
  return value;
}

/**
 * Map AtomCode's `TokenUsage` to the dashboard's token breakdown.
 * `prompt` already includes the cached prefix, so `cached` is carved out.
 */
function normalizeAtomCodeUsage(usage: Record<string, unknown>): Omit<TokenTotals, 'conversation_count'> | null {
  const prompt = nonNeg(usage.prompt);
  const completion = nonNeg(usage.completion);
  const cached = Math.min(nonNeg(usage.cached), prompt);
  const input = prompt - cached;
  const body = {
    input_tokens: input,
    output_tokens: completion,
    cached_input_tokens: cached,
    cache_creation_input_tokens: 0,
    reasoning_output_tokens: 0,
  };
  const total = computeTotalTokens(body);
  if (total === 0) return null;
  return { ...body, total_tokens: total };
}

function rememberRoundModel(cursor: AtomCodeFileCursor, key: string, model: string): void {
  const map = cursor.roundModels ?? (cursor.roundModels = {});
  delete map[key];
  map[key] = model;
  const keys = Object.keys(map);
  for (const stale of keys.slice(0, Math.max(0, keys.length - MAX_ROUND_MODELS))) {
    delete map[stale];
  }
}

export interface ParseAtomCodeResult {
  buckets: QueueBucket[];
  eventsParsed: number;
  filesProcessed: number;
  skipped?: boolean;
  error?: string;
}

export async function parseAtomCodeIncremental(
  cursors: CursorsFile,
  statsSince: string,
  opts?: { env?: NodeJS.ProcessEnv },
): Promise<{ result: ParseAtomCodeResult; cursors: CursorsFile }> {
  const env = opts?.env ?? process.env;
  const sinceMs = new Date(statsSince).getTime();
  const ext = cursors as CursorsFile & { atomcode?: AtomCodeCursors };
  if (!ext.atomcode) ext.atomcode = { files: {} };
  if (!ext.atomcode.files) ext.atomcode.files = {};
  if (!ext.atomcode.sessionMaxSeq) ext.atomcode.sessionMaxSeq = {};
  const fileCursors = ext.atomcode.files;
  const sessionMaxSeq = ext.atomcode.sessionMaxSeq;
  const seenNoSeq = new Set(
    Array.isArray(ext.atomcode.seenNoSeq)
      ? ext.atomcode.seenNoSeq.filter((k): k is string => typeof k === 'string')
      : [],
  );
  const bucketState: BucketAccumulator = new Map();

  let eventsParsed = 0;
  let filesProcessed = 0;

  for (const filePath of findAtomCodeSessionFiles(env)) {
    const st = await stat(filePath).catch(() => null);
    if (!st?.isFile()) continue;

    const prev = fileCursors[filePath];
    const inode = st.ino;
    const sameInode = prev != null && prev.inode === inode;
    const truncated = sameInode && (prev.offset ?? 0) > st.size;
    const startOffset = sameInode && !truncated ? (prev.offset ?? 0) : 0;
    if (sameInode && !truncated && startOffset >= st.size) continue;

    const fallbackSessionId = sessionIdFromPath(filePath);
    const cursor: AtomCodeFileCursor = sameInode && !truncated
      ? {
          inode,
          offset: prev.offset,
          eventsSeen: prev.eventsSeen ?? 0,
          inherited: prev.inherited ?? 0,
          sessionId: prev.sessionId || fallbackSessionId,
          project: prev.project,
          createdAtMs: prev.createdAtMs,
          lastModel: prev.lastModel,
          lastAt: prev.lastAt,
          roundModels: prev.roundModels ? { ...prev.roundModels } : {},
        }
      : {
          inode,
          offset: 0,
          eventsSeen: 0,
          inherited: 0,
          sessionId: fallbackSessionId,
          roundModels: {},
        };

    const reader = createJsonlLineReader(filePath, startOffset);
    let sawHeader = false;

    for await (const line of reader) {
      if (!line.includes('"header"') && !line.includes('"event"')) continue;

      let record: Record<string, unknown>;
      try {
        const parsed = JSON.parse(line) as unknown;
        const obj = asObject(parsed);
        if (!obj) continue;
        record = obj;
      } catch {
        continue;
      }

      if (!sawHeader && cursor.eventsSeen === 0 && record.header != null) {
        const header = asObject(record.header);
        if (header) {
          const headerId = typeof header.id === 'string' ? header.id.trim() : '';
          if (headerId) cursor.sessionId = headerId;
          cursor.inherited = Math.max(0, nonNeg(header.inherited));
          const cwd = typeof header.cwd === 'string' ? header.cwd.trim() : '';
          cursor.project = cwd ? resolveProjectName(cwd) : 'unknown';
          cursor.createdAtMs = toEpochMs(header.created_at) ?? undefined;
        }
        sawHeader = true;
        continue;
      }

      const event = asObject(record.event);
      if (!event) continue;

      const eventIndex = cursor.eventsSeen;
      cursor.eventsSeen += 1;

      const atMs = toEpochMs(record.at);
      if (atMs != null) cursor.lastAt = atMs;

      const kind = typeof event.kind === 'string' ? event.kind : '';
      if (kind === 'request_header') {
        const model = modelFromRequestHeader(event);
        const key = roundKey(event.turn, event.round);
        if (model) {
          cursor.lastModel = model;
          if (key) rememberRoundModel(cursor, key, model);
        }
        continue;
      }

      if (kind !== 'usage') continue;
      // Forked logs replay the parent's leading records; those were already
      // counted when the parent session was scanned.
      if (eventIndex < cursor.inherited) continue;

      const sessionId = cursor.sessionId || fallbackSessionId;
      const seq = eventSeq(record.seq);
      const noSeqKey = seq === null ? `${sessionId}#${eventIndex}` : null;
      if (seq !== null) {
        const prevMax = sessionMaxSeq[sessionId];
        if (typeof prevMax === 'number' && Number.isFinite(prevMax) && seq <= prevMax) {
          continue;
        }
      } else if (noSeqKey && seenNoSeq.has(noSeqKey)) {
        continue;
      }

      const usage = asObject(event.usage);
      if (!usage) continue;
      const delta = normalizeAtomCodeUsage(usage);
      if (!delta) continue;

      const key = roundKey(event.turn, event.round);
      const model = (key ? cursor.roundModels?.[key] : undefined) ?? cursor.lastModel ?? 'unknown';

      const tsMs = atMs ?? cursor.lastAt ?? cursor.createdAtMs ?? Math.floor(st.mtimeMs);
      const hourStart = toUtcHalfHourStart(new Date(tsMs).toISOString());
      if (!hourStart) continue;
      if (new Date(hourStart).getTime() < sinceMs) continue;

      if (seq !== null) {
        sessionMaxSeq[sessionId] = seq;
      } else if (noSeqKey) {
        seenNoSeq.add(noSeqKey);
      }

      accumulateBucket(
        bucketState,
        ATOMCODE_SOURCE,
        model,
        cursor.project ?? 'unknown',
        hourStart,
        { ...delta, conversation_count: 1 },
        ATOMCODE_COLLECTOR,
      );
      eventsParsed += 1;
    }

    cursor.offset = reader.nextOffset;
    fileCursors[filePath] = cursor;
    filesProcessed += 1;
  }

  if (seenNoSeq.size > 0) {
    ext.atomcode.seenNoSeq = Array.from(seenNoSeq).slice(-MAX_SEEN_NO_SEQ);
  } else if (ext.atomcode.seenNoSeq !== undefined) {
    delete ext.atomcode.seenNoSeq;
  }

  return {
    result: {
      buckets: bucketsFromState(bucketState, ATOMCODE_SOURCE),
      eventsParsed,
      filesProcessed,
    },
    cursors,
  };
}
