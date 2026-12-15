import assert from 'node:assert/strict';
import test from 'node:test';
import { mapAntigravityModels } from '../src/subscription/shared/antigravity-subscription.js';
import {
  agyUsageEnvironment,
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

test('parseAgyUsageOutput parses real agy usage --json envelope with Gemini & Claude/GPT pools, disabled buckets, and epoch resets', () => {
  const envelope = JSON.stringify({
    status: 'SUCCESS',
    command: {
      name: 'usage',
      data: {
        groups: [
          {
            name: 'Gemini Models',
            buckets: [
              {
                id: 'gemini-weekly',
                name: 'Weekly Limit Remaining',
                window: 'weekly',
                remaining_fraction: 0.8819,
                reset_time: '2026-10-21T04:49:07Z',
              },
              {
                id: 'gemini-5h',
                name: 'Five Hour Limit Remaining',
                window: '5h',
                remaining_fraction: 0.8881,
                reset_time: '2026-10-15T14:00:27Z',
              },
              {
                id: 'gemini-disabled',
                name: 'Disabled Pool',
                window: '5h',
                remaining_fraction: 1.0,
                disabled: true,
              },
            ],
          },
          {
            name: 'Claude and GPT models',
            buckets: [
              {
                id: '3p-weekly',
                name: 'Weekly Limit Remaining',
                window: 'weekly',
                remaining_fraction: 1.0,
                reset_time: '1970-01-01T00:00:00Z',
              },
              {
                id: '3p-5h',
                name: 'Five Hour Limit Remaining',
                window: '5h',
                remaining_fraction: 0.72,
                reset_time: '2026-10-15T17:55:46Z',
              },
            ],
          },
        ],
      },
    },
  });
  // Include leading CLI log noise to verify line-scanned envelope parsing.
  const stdout = `Checking quota...\n${envelope}\n`;

  const parsed = parseAgyUsageOutput({ stdout, stderr: '', code: 0 });
  assert.equal(parsed.kind, 'ready');
  if (parsed.kind !== 'ready') assert.fail('expected ready result');
  assert.equal(parsed.payload.planLabel, null);
  assert.equal(parsed.payload.accountEmail, null);
  assert.deepEqual(
    parsed.payload.limits.map((item) => [item.id, item.label, Math.round(item.usedPercent), item.resetsAt !== null]),
    [
      ['gemini-5h', '5h · Gemini', 11, true],
      ['gemini-weekly', '7d · Gemini', 12, true],
      ['3p-5h', '5h · Claude/GPT', 28, true],
      ['3p-weekly', '7d · Claude/GPT', 0, false],
    ],
  );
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

test('parseAgyUsageOutput classifies unsigned, error envelope, and pre-1.5.22 CLI outputs', () => {
  const unsigned = parseAgyUsageOutput({
    stdout: 'Error: Please sign in to view account usage. Launch the CLI without arguments to sign in.',
    stderr: '',
    code: 1,
  });
  assert.deepEqual(unsigned, { kind: 'not-signed-in' });

  const oldCli = parseAgyUsageOutput({
    stdout: '',
    stderr: 'error: unexpected argument "usage" found',
    code: 2,
  });
  assert.deepEqual(oldCli, { kind: 'unsupported-version' });

  const errorEnvelope = parseAgyUsageOutput({
    stdout: JSON.stringify({ status: 'ERROR', error: 'Please sign in first' }),
    stderr: '',
    code: 0,
  });
  assert.deepEqual(errorEnvelope, { kind: 'not-signed-in' });

  const failed = parseAgyUsageOutput({
    stdout: '',
    stderr: 'unexpected internal error',
    code: 1,
  });
  assert.deepEqual(failed, { kind: 'failed' });
});

test('agyUsageEnvironment disables background auto-updates to avoid Windows focus theft', () => {
  assert.equal(agyUsageEnvironment({ PATH: '/usr/bin' }).AGY_CLI_DISABLE_AUTO_UPDATE, 'true');
});

test('createAntigravitySubscriptionReader prefers official agy CLI, caches CLI reads for 5 minutes, falls back to local daemon, and never calls cloud APIs', async () => {
  let cliCalls = 0;
  let localCalled = 0;
  let clock = 1_796_000_000_000;
  const cliReader = createAntigravitySubscriptionReader({
    readCliQuota: async () => {
      cliCalls += 1;
      return {
        kind: 'ready',
        payload: {
          planLabel: null,
          accountEmail: null,
          limits: [{ id: 'gemini-5h', label: '5h · Gemini', usedPercent: 10, resetsAt: 1_800_000_000 }],
        },
      };
    },
    readLocalQuota: async () => {
      localCalled += 1;
      return null;
    },
    isInstalled: () => true,
    env: () => ({}),
    now: () => clock,
  });
  const cliSnap = await cliReader({ forceRefresh: true });
  assert.equal(cliSnap.status, 'ready');
  assert.equal(cliCalls, 1);
  assert.equal(localCalled, 0);

  // Within 5 minutes (e.g. 2 min later on window focus), CLI cache is reused without re-spawning agy.
  clock += 2 * 60_000;
  await cliReader();
  assert.equal(cliCalls, 1);

  // After 5 minutes, cache expires and re-reads.
  clock += 4 * 60_000;
  await cliReader();
  assert.equal(cliCalls, 2);

  const localFallbackReader = createAntigravitySubscriptionReader({
    readCliQuota: async () => ({ kind: 'not-signed-in' }),
    readLocalQuota: async () => ({
      planLabel: 'Pro',
      accountEmail: null,
      limits: [{ id: 'gemini-4-neon', label: 'Gemini 4 Neon', usedPercent: 3, resetsAt: 1_800_000_000 }],
    }),
    isInstalled: () => true,
    env: () => ({}),
    now: () => clock,
  });
  const localSnap = await localFallbackReader({ forceRefresh: true });
  assert.equal(localSnap.status, 'ready');
  assert.equal(localSnap.limits[0]?.label, 'Gemini 4 Neon');

  const oldCliNoDaemonReader = createAntigravitySubscriptionReader({
    readCliQuota: async () => ({ kind: 'unsupported-version' }),
    readLocalQuota: async () => null,
    isInstalled: () => true,
    env: () => ({}),
  });
  const oldSnap = await oldCliNoDaemonReader({ forceRefresh: true });
  assert.equal(oldSnap.status, 'temporarily-unavailable');
  assert.match(oldSnap.message ?? '', /1\.5\.22/);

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

test('mapAntigravityModels does not scale percentage fields <= 1 as fractions', () => {
  const limits = mapAntigravityModels({
    quotaGroups: [
      { id: 'gemini', displayName: 'Gemini', remainingPercentage: 1, resetTime: '2026-12-13T02:56:46Z' },
    ],
  });
  assert.equal(limits.length, 1);
  assert.equal(limits[0]?.usedPercent, 99);
});
