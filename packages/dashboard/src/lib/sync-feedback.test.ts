import assert from 'node:assert/strict';
import test from 'node:test';
import { syncFeedback } from './sync-feedback.ts';

test('sync feedback distinguishes local success from every cloud outcome', () => {
  const result = { ok: true, results: [], message: '' };
  assert.equal(syncFeedback({ ...result, ok: false }).variant, 'danger');
  assert.match(syncFeedback(result).title, /未确认/);
  assert.equal(syncFeedback({ ...result, cloudUpload: { status: 'uploaded' } }).variant, 'success');
  for (const status of ['failed', 'pending'] as const) {
    assert.equal(syncFeedback({ ...result, cloudUpload: { status } }).variant, 'warning');
  }
  assert.match(syncFeedback({ ...result, cloudUpload: { status: 'skipped' } }).title, /未上报/);
});

test('Trae CN collection problems override a successful upload without leaking diagnostics', () => {
  const result = { ok: true, cloudUpload: { status: 'uploaded' as const }, results: [
    { source: 'trae', traeCnIssue: 'missing-key', error: 'private path /Users/demo/secret' },
  ] };
  const feedback = syncFeedback(result);
  assert.equal(feedback.variant, 'warning');
  assert.match(feedback.title, /Trae CN.*密钥/);
  assert.doesNotMatch(JSON.stringify(feedback), /secret|已完成/);
  const failed = syncFeedback({ ...result, cloudUpload: { status: 'failed' } });
  assert.match(JSON.stringify(failed), /上报失败/);
});

test('Trae CN read failure is visible but unrelated skips do not warn', () => {
  const result = { ok: true, cloudUpload: { status: 'uploaded' as const }, results: [
    { source: 'cursor', skipped: true, error: 'not installed / no local data' },
  ] };
  assert.equal(syncFeedback(result).variant, 'success');
  const error = { ...result, results: [{ source: 'trae', traeCnIssue: 'read-failed' }] };
  assert.equal(syncFeedback(error).variant, 'warning');
  assert.match(syncFeedback(error).title, /Trae CN/);
});
