import assert from 'node:assert/strict';
import test from 'node:test';
import { mapAntigravityModels } from '../src/subscription/shared/antigravity-subscription.js';
import {
  parseAntigravityProcessLine,
  parseLsofListeningPorts,
} from '../src/subscription/readers/antigravity-subscription.js';

test('parseAntigravityProcessLine extracts pid, csrf token, and explicit ports for agy / Antigravity', () => {
  const line =
    ' 4821 /Applications/Antigravity.app/Contents/Resources/language_server_macos_arm --app_data_dir antigravity --csrf_token=tok_abc123 --extension_server_port 51432';
  const parsed = parseAntigravityProcessLine(line);
  assert.deepEqual(parsed, {
    pid: 4821,
    csrfToken: 'tok_abc123',
    explicitPorts: [51432],
  });

  const agyLine =
    '9901 /usr/local/bin/agy language_server --csrf_token tok_xyz --https_server_port 61234';
  assert.deepEqual(parseAntigravityProcessLine(agyLine), {
    pid: 9901,
    csrfToken: 'tok_xyz',
    explicitPorts: [61234],
  });

  assert.equal(parseAntigravityProcessLine('1234 /usr/bin/node server.js'), null);
});

test('parseLsofListeningPorts extracts unique TCP LISTEN ports', () => {
  const sample = [
    'COMMAND   PID USER   FD   TYPE DEVICE SIZE/OFF NODE NAME',
    'language_ 4821 user   12u  IPv4 0x123      0t0  TCP 127.0.0.1:54321 (LISTEN)',
    'language_ 4821 user   13u  IPv6 0x124      0t0  TCP [::1]:54321 (LISTEN)',
    'language_ 4821 user   14u  IPv4 0x125      0t0  TCP 127.0.0.1:51432 (LISTEN)',
  ].join('\n');
  assert.deepEqual(parseLsofListeningPorts(sample), [54321, 51432]);
});

test('mapAntigravityModels parses local GetUserStatus clientModelConfigs and quotaGroups payloads', () => {
  const userStatusPayload = {
    userStatus: {
      cascadeModelConfigData: {
        clientModelConfigs: [
          {
            label: 'Claude Sonnet 4.5',
            modelOrAlias: { model: 'claude-sonnet-4-5' },
            quotaInfo: { remainingFraction: 0.69, resetTime: '2026-12-03T12:00:00Z' },
          },
          {
            label: 'Gemini 3 Pro',
            modelOrAlias: { model: 'gemini-3-pro' },
            quotaInfo: { remainingFraction: 1, resetTime: '2026-12-03T14:00:00Z' },
          },
        ],
      },
    },
  };
  const limits = mapAntigravityModels(userStatusPayload);
  assert.equal(limits.length, 1);
  assert.equal(limits[0]?.id, 'gemini-3-pro');
  assert.equal(limits[0]?.usedPercent, 0);

  const summaryPayload = {
    quotaGroups: [
      { id: 'gemini', displayName: 'Gemini', remainingPercentage: 80, resetTime: '2026-12-03T18:00:00Z' },
    ],
  };
  const summaryLimits = mapAntigravityModels(summaryPayload);
  assert.equal(summaryLimits.length, 1);
  assert.equal(summaryLimits[0]?.usedPercent, 20);
});

test('mapAntigravityModels keeps only Gemini models and deduplicates reasoning effort tiers', () => {
  const payload = {
    userStatus: {
      cascadeModelConfigData: {
        clientModelConfigs: [
          {
            label: 'Claude Opus 5.5 (Low)',
            modelOrAlias: { model: 'M400' },
            quotaInfo: { remainingFraction: 1, resetTime: '2026-12-03T12:00:00Z' },
          },
          {
            label: 'Gemini 4 Neon (XHigh)',
            modelOrAlias: { model: 'M535' },
            quotaInfo: { remainingFraction: 0.53, resetTime: '2026-12-03T14:00:00Z' },
          },
          {
            label: 'Gemini 4 Neon (Low)',
            modelOrAlias: { model: 'M534' },
            quotaInfo: { remainingFraction: 0.45, resetTime: '2026-12-03T13:30:00Z' },
          },
          {
            label: 'Gemini 4 Carbon (High)',
            modelOrAlias: { model: 'M427' },
            quotaInfo: { remainingFraction: 0.8, resetTime: '2026-12-03T14:00:00Z' },
          },
          {
            label: 'Orchestrator (Neon)',
            modelOrAlias: { model: 'M537' },
            quotaInfo: { remainingFraction: 0.53, resetTime: '2026-12-03T14:00:00Z' },
          },
        ],
      },
    },
  };
  const limits = mapAntigravityModels(payload);
  assert.deepEqual(
    limits.map((l) => l.label),
    ['Gemini 4 Carbon', 'Gemini 4 Neon'],
  );
  assert.equal(Math.round(limits[1]!.usedPercent), 55);
});

test('mapAntigravityModels parses RetrieveUserQuotaSummary groups and buckets in order', () => {
  const payload = {
    response: {
      groups: [
        {
          displayName: 'Gemini Models',
          buckets: [
            {
              bucketId: 'gemini-weekly',
              displayName: 'Weekly Limit Remaining',
              window: 'weekly',
              remainingFraction: 0.063796185,
              resetTime: '2026-12-13T02:56:46Z',
            },
            {
              bucketId: 'gemini-5h',
              displayName: 'Five Hour Limit Remaining',
              window: '5h',
              remainingFraction: 1,
              resetTime: '2026-12-10T06:14:33Z',
            },
          ],
        },
        {
          displayName: 'Claude and GPT models',
          buckets: [
            {
              bucketId: '3p-weekly',
              displayName: 'Weekly Limit Remaining',
              window: 'weekly',
              remainingFraction: 1,
            },
            {
              bucketId: '3p-5h',
              displayName: 'Five Hour Limit Remaining',
              window: '5h',
              // Omitted remainingFraction represents 0% left in protobuf3 JSON.
              resetTime: '2026-12-10T07:00:00Z',
            },
          ],
        },
      ],
    },
  };

  const limits = mapAntigravityModels(payload);
  assert.deepEqual(
    limits.map((l) => ({
      id: l.id,
      label: l.label,
      remaining: Math.round(100 - l.usedPercent),
      hasReset: l.resetsAt !== null,
    })),
    [
      { id: 'gemini-weekly', label: 'Gemini · 7d', remaining: 6, hasReset: true },
      { id: 'gemini-5h', label: 'Gemini · 5h', remaining: 100, hasReset: true },
      { id: '3p-weekly', label: 'Claude/GPT · 7d', remaining: 100, hasReset: false },
      { id: '3p-5h', label: 'Claude/GPT · 5h', remaining: 0, hasReset: true },
    ],
  );
});

test('mapAntigravityModels does not scale percentage fields <= 1 as fractions', () => {
  const limits = mapAntigravityModels({
    quotaGroups: [
      { id: 'gemini', displayName: 'Gemini', remainingPercentage: 1, resetTime: '2026-12-13T02:56:46Z' },
    ],
  });
  assert.equal(limits.length, 1);
  assert.equal(limits[0]?.usedPercent, 99);
});
