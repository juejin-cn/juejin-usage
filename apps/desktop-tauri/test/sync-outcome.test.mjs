import assert from 'node:assert/strict';
import test from 'node:test';
import { syncRoundFailureMessage } from '../dist/host/sync-outcome.js';

test('benign skips do not mark a sync round failed', () => {
  assert.equal(syncRoundFailureMessage([
    { source: 'cursor', skipped: true, error: 'Cursor 未安装或未登录' },
    { source: 'cursor', skipped: true, error: 'Cursor 用量拉取节流（距上次同步过近）' },
    { source: 'omp', skipped: true, error: 'omp collides with pi sessions dir' },
    { source: 'zed', skipped: true, error: 'not installed / no local data' },
    { source: 'trae', skipped: true, traeCnIssue: 'missing-key', error: 'trae-cn: place SQLCipher key at /tmp/key (see trae-db-recovery)' },
    { source: 'trae', skipped: true },
  ]), null);
});

test('collector errors and Trae CN read failures mark the round failed', () => {
  assert.equal(
    syncRoundFailureMessage([
      { source: 'claude', skipped: true, error: 'not installed / no local data' },
      { source: 'trae', error: 'Trae 国际版登录已过期，请在 Trae 中重新登录。' },
    ]),
    'trae: Trae 国际版登录已过期，请在 Trae 中重新登录。',
  );
  assert.equal(
    syncRoundFailureMessage([
      { source: 'cursor', skipped: true, error: 'Cursor 未登录' },
    ]),
    'cursor: Cursor 未登录',
  );
  assert.equal(
    syncRoundFailureMessage([
      { source: 'trae', skipped: true, traeCnIssue: 'read-failed', error: 'trae-cn: SQLCipher key failed verification' },
    ]),
    'trae: trae-cn: SQLCipher key failed verification',
  );
});
