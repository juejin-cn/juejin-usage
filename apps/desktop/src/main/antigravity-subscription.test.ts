import assert from 'node:assert/strict';
import test from 'node:test';
import { hasCustomAntigravityConfiguration, parseAgyUsageOutput } from './antigravity-subscription';

test('parses official agy usage --json output without reading OAuth tokens', () => {
  const result = parseAgyUsageOutput({
    stdout: JSON.stringify({
      status: 'SUCCESS',
      command: {
        name: 'usage',
        data: {
          groups: [
            {
              name: 'Gemini Models',
              buckets: [
                { id: 'gemini-5h', name: 'Five Hour Limit Remaining', window: '5h', remaining_fraction: 0.85, reset_time: '2026-12-07T14:02:00Z' },
              ],
            },
          ],
        },
      },
    }),
    stderr: '',
    code: 0,
  });
  assert.equal(result.kind, 'ready');
  if (result.kind !== 'ready') assert.fail('expected ready result');
  assert.equal(result.payload.limits.length, 1);
  assert.equal(result.payload.limits[0]!.label, '5h · Gemini');
  assert.equal(Math.round(result.payload.limits[0]!.usedPercent), 15);
});

test('marks explicit API-key or endpoint overrides as custom Antigravity configuration', () => {
  assert.equal(hasCustomAntigravityConfiguration({}), false);
  assert.equal(hasCustomAntigravityConfiguration({ GEMINI_API_KEY: 'custom-key' }), true);
  assert.equal(hasCustomAntigravityConfiguration({ ANTIGRAVITY_BASE_URL: 'https://proxy.example.com' }), true);
});
