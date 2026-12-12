import assert from 'node:assert/strict';
import { test } from 'node:test';
import { shouldRollMetricDigits } from './metric-digit-motion.ts';

test('Windows desktop keeps metric values static to avoid overlapping digits in WebView2', () => {
  assert.equal(shouldRollMetricDigits('win32'), false);
});

test('macOS and Linux desktops keep the digit roll', () => {
  assert.equal(shouldRollMetricDigits('darwin'), true);
  assert.equal(shouldRollMetricDigits('linux'), true);
});

test('browser panel and CLI (no Tauri bridge) keep the digit roll', () => {
  assert.equal(shouldRollMetricDigits(undefined), true);
  assert.equal(shouldRollMetricDigits(null), true);
});
