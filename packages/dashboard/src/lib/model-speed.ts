/** Local measured model speed for the currently selected range. */

export interface ModelSpeedRow {
  /** Stable `${source}\0${model}` key. */
  key: string;
  source: string;
  model: string;
  tokens: number;
  /** Token-weighted output tokens per second across measured requests. */
  outputTokensPerSecond: number;
  measuredRequestCount: number;
  measuredOutputTokens: number;
  measuredDurationMs: number;
}

export interface ModelSpeedSourceRow {
  model: string;
  source: string;
  tokens: number;
  localMetrics?: {
    outputTokensPerSecond?: number | null;
    measuredRequestCount?: number;
    measuredOutputTokens?: number;
    measuredDurationMs?: number;
  };
}

/**
 * Keep only rows with real local speed evidence. Sources without request
 * timing (or server payloads, which never carry local metrics) yield none —
 * never synthesize a value from token totals alone.
 */
export function buildModelSpeedRows(
  rows: readonly ModelSpeedSourceRow[],
): ModelSpeedRow[] {
  const result: ModelSpeedRow[] = [];
  for (const row of rows) {
    const metrics = row.localMetrics;
    const tps = metrics?.outputTokensPerSecond;
    const requests = metrics?.measuredRequestCount ?? 0;
    if (tps == null || !Number.isFinite(tps) || tps <= 0 || requests <= 0) {
      continue;
    }
    result.push({
      key: `${row.source}\0${row.model}`,
      source: row.source,
      model: row.model,
      tokens: row.tokens,
      outputTokensPerSecond: tps,
      measuredRequestCount: requests,
      measuredOutputTokens: metrics?.measuredOutputTokens ?? 0,
      measuredDurationMs: metrics?.measuredDurationMs ?? 0,
    });
  }
  return result.sort(
    (a, b) =>
      b.outputTokensPerSecond - a.outputTokensPerSecond ||
      b.tokens - a.tokens ||
      a.model.localeCompare(b.model),
  );
}

/** `123.4 tok/s` — one decimal below 100, integer above. */
export function formatTokensPerSecond(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return '—';
  const rounded = Math.round(value * 10) / 10;
  return rounded >= 100
    ? `${Math.round(rounded)} tok/s`
    : `${rounded.toFixed(1)} tok/s`;
}
