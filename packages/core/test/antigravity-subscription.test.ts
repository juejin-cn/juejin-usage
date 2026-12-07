import assert from 'node:assert/strict';
import test from 'node:test';
import { mapAntigravityModels } from '../src/subscription/shared/antigravity-subscription.js';
import {
  createAntigravitySubscriptionReader,
  parseAgyUsageOutput,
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

test('parseAgyUsageOutput parses official agy usage --json grouped bucket payloads', () => {
  const stdout = JSON.stringify({
    command: {
      status: 'SUCCESS',
      data: {
        planName: 'Google AI Pro',
        email: 'dev@example.com',
        groups: [
          {
            id: 'gemini-models',
            displayName: 'Gemini Models',
            buckets: [
              {
                bucketId: 'gemini-5h',
                displayName: 'Gemini 5-hour',
                remaining_fraction: 0.92,
                reset_time: '2026-12-07T14:02:00Z',
              },
              {
                bucketId: 'gemini-weekly',
                displayName: 'Gemini Weekly',
                remaining_fraction: 0.75,
                reset_time: '2026-12-14T00:00:00Z',
              },
            ],
          },
          {
            id: '3p-models',
            displayName: 'Claude and GPT models',
            buckets: [
              {
                bucketId: '3p-5h',
                displayName: '3p 5-hour',
                remaining_fraction: 0.5,
                reset_time: '2026-12-07T14:02:00Z',
              },
            ],
          },
        ],
      },
    },
  });

  const parsed = parseAgyUsageOutput({ stdout, stderr: '', code: 0 });
  assert.equal(parsed.kind, 'ready');
  if (parsed.kind !== 'ready') assert.fail('expected ready result');
  assert.equal(parsed.payload.planLabel, 'Pro');
  assert.equal(parsed.payload.accountEmail, 'dev@example.com');
  assert.deepEqual(
    parsed.payload.limits.map((item) => [item.id, item.label, Math.round(item.usedPercent)]),
    [
      ['gemini-5h', 'Gemini 5-hour', 8],
      ['gemini-weekly', 'Gemini Weekly', 25],
    ],
  );
});

test('parseAgyUsageOutput classifies unsigned CLI errors as not-signed-in', () => {
  const unsigned = parseAgyUsageOutput({
    stdout: 'Error: Please sign in to view account usage. Launch the CLI without arguments to sign in.',
    stderr: '',
    code: 1,
  });
  assert.deepEqual(unsigned, { kind: 'not-signed-in' });

  const failed = parseAgyUsageOutput({
    stdout: '',
    stderr: 'unexpected internal error',
    code: 1,
  });
  assert.deepEqual(failed, { kind: 'failed' });
});

test('createAntigravitySubscriptionReader prefers official agy CLI, falls back to local daemon, and never calls cloud APIs', async () => {
  let localCalled = 0;
  const cliReader = createAntigravitySubscriptionReader({
    readCliQuota: async () => ({
      kind: 'ready',
      payload: {
        planLabel: 'Pro',
        accountEmail: 'user@example.com',
        limits: [{ id: 'gemini-5h', label: 'Gemini 5-hour', usedPercent: 10, resetsAt: 1_800_000_000 }],
      },
    }),
    readLocalQuota: async () => {
      localCalled += 1;
      return null;
    },
    isInstalled: () => true,
    env: () => ({}),
    now: () => 1_796_000_000_000,
  });
  const cliSnap = await cliReader({ forceRefresh: true });
  assert.equal(cliSnap.status, 'ready');
  assert.equal(cliSnap.planLabel, 'Pro');
  assert.equal(localCalled, 0);

  const localFallbackReader = createAntigravitySubscriptionReader({
    readCliQuota: async () => ({ kind: 'not-signed-in' }),
    readLocalQuota: async () => ({
      planLabel: 'Pro',
      accountEmail: null,
      limits: [{ id: 'gemini-4-neon', label: 'Gemini 4 Neon', usedPercent: 3, resetsAt: 1_800_000_000 }],
    }),
    isInstalled: () => true,
    env: () => ({}),
    now: () => 1_796_000_000_000,
  });
  const localSnap = await localFallbackReader({ forceRefresh: true });
  assert.equal(localSnap.status, 'ready');
  assert.equal(localSnap.limits[0]?.label, 'Gemini 4 Neon');

  const noCloudFallbackReader = createAntigravitySubscriptionReader({
    readCliQuota: async () => ({ kind: 'not-signed-in' }),
    readLocalQuota: async () => null,
    isInstalled: () => true,
    env: () => ({}),
  });
  const unsignedSnap = await noCloudFallbackReader({ forceRefresh: true });
  assert.equal(unsignedSnap.status, 'not-signed-in');

  const notInstalledReader = createAntigravitySubscriptionReader({
    readCliQuota: async () => ({ kind: 'not-installed' }),
    readLocalQuota: async () => null,
    isInstalled: () => false,
    env: () => ({}),
  });
  const missingSnap = await notInstalledReader({ forceRefresh: true });
  assert.equal(missingSnap.status, 'not-installed');
});
