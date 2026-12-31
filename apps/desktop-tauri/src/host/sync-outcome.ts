import type { SyncResult } from '@juejin-opensource/jusage-core';

const BENIGN_ERRORS = new Set([
  'not installed / no local data',
  'omp collides with pi sessions dir',
  'Cursor 未安装或未登录',
  'Cursor 用量拉取节流（距上次同步过近）',
]);

function missingKeyOnly(error: string): boolean {
  const parts = error.split('; ').map((part) => part.trim()).filter(Boolean);
  return parts.length > 0 && parts.every((part) => part.includes('place SQLCipher key at'));
}

/** A collector failure that should mark widgets stale. Benign skips stay quiet. */
export function syncResultFailure(result: Pick<SyncResult, 'source' | 'error' | 'skipped' | 'traeCnIssue'>): string | null {
  if (result.traeCnIssue === 'read-failed') {
    const detail = result.error?.trim();
    return detail || 'Trae CN 读取失败';
  }
  const error = result.error?.trim();
  if (!error) return null;
  if (result.traeCnIssue === 'missing-key' && missingKeyOnly(error)) return null;
  if (BENIGN_ERRORS.has(error)) return null;
  return error;
}

/** First real collector failure in the round, or null when the round is healthy. */
export function syncRoundFailureMessage(
  results: Array<Pick<SyncResult, 'source' | 'error' | 'skipped' | 'traeCnIssue'>>,
): string | null {
  for (const result of results) {
    const failure = syncResultFailure(result);
    if (!failure) continue;
    const message = `${result.source}: ${failure}`.trim();
    return message.slice(0, 200);
  }
  return null;
}
