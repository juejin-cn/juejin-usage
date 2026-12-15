import { execFile as execFileCallback, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import http from 'node:http';
import https from 'node:https';
import { homedir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { guiCliEnvironment } from './cli-runtime.js';
import { canonicalSubscriptionPlanLabel } from '../shared/subscription-plan.js';
import {
  mapAntigravityModels,
  type AntigravitySubscriptionSnapshot,
} from '../shared/antigravity-subscription.js';

// Warm `agy usage` reads take ~2-3s and cold starts unpack/self-check the CLI binary.
const CLI_TIMEOUT_MS = 30_000;
const CLI_MAX_OUTPUT_BYTES = 256 * 1_024;
const LOCAL_RPC_TIMEOUT_MS = 2_500;
const LOCAL_CACHE_TTL_MS = 60_000;
// Match T3 Code's 5-minute cadence so window focus does not repeatedly spawn the large `agy` binary.
const CLI_CACHE_TTL_MS = 5 * 60_000;

export const AGY_USAGE_ARGS = ['usage', '--json'] as const;

const USER_STATUS_ENDPOINT = '/exa.language_server_pb.LanguageServerService/GetUserStatus';
const QUOTA_SUMMARY_ENDPOINT = '/exa.language_server_pb.LanguageServerService/RetrieveUserQuotaSummary';
const MODEL_CONFIGS_ENDPOINT = '/exa.language_server_pb.LanguageServerService/GetCommandModelConfigs';

const NOT_SIGNED_IN_RE =
  /sign\s*in|not\s+logged\s+in|not\s+authenticated|unauthenticated|please\s+login|log\s+in\s+first/i;
const UNSUPPORTED_USAGE_CMD_RE =
  /unexpected\s+argument\s+["']?usage["']?|unknown\s+(?:sub)?command\s+["']?usage["']?/i;

interface LocalServerCandidate { pid: number; csrfToken: string; explicitPorts: number[]; }

export type AntigravityQuotaPayload = Pick<
  AntigravitySubscriptionSnapshot,
  'planLabel' | 'accountEmail' | 'limits'
>;

export type AgyCliUsageResult =
  | { kind: 'ready'; payload: AntigravityQuotaPayload }
  | { kind: 'not-installed' }
  | { kind: 'not-signed-in' }
  | { kind: 'unsupported-version' }
  | { kind: 'failed' };

export interface AgyCommandResult {
  stdout: string;
  stderr: string;
  code: number | null;
}

const execFile = promisify(execFileCallback);

function antigravityHome(): string { return path.join(homedir(), '.gemini'); }

function unavailable(
  status: Exclude<AntigravitySubscriptionSnapshot['status'], 'ready'>,
  message: string,
): AntigravitySubscriptionSnapshot {
  return { status, planLabel: null, accountEmail: null, limits: [], fetchedAt: null, stale: false, message };
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function isAntigravityDirPresent(): boolean {
  const home = antigravityHome();
  if (['antigravity', 'antigravity-cli', 'antigravity-ide'].some((name) => existsSync(path.join(home, name)))) {
    return true;
  }
  if (process.platform === 'darwin' && existsSync('/Applications/Antigravity.app')) {
    return true;
  }
  return false;
}

export function hasCustomAntigravityConfiguration(env: NodeJS.ProcessEnv): boolean {
  return Boolean(
    env.GOOGLE_API_KEY?.trim()
    || env.GEMINI_API_KEY?.trim()
    || env.GOOGLE_GEMINI_BASE_URL?.trim()
    || env.ANTIGRAVITY_BASE_URL?.trim(),
  );
}

function resolveExecutableOnPath(
  command: string,
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform = process.platform,
): string | null {
  const extensions = platform === 'win32'
    ? (env.PATHEXT ?? '.EXE;.CMD;.BAT').split(';')
    : [''];
  for (const directory of (env.PATH ?? '').split(path.delimiter)) {
    if (!directory) continue;
    for (const extension of extensions) {
      const candidate = path.join(directory, `${command}${extension.toLowerCase()}`);
      if (existsSync(candidate)) return candidate;
      const originalCase = path.join(directory, `${command}${extension}`);
      if (existsSync(originalCase)) return originalCase;
    }
  }
  return null;
}

/** Locate the official `agy` CLI binary without invoking any shell. */
export function resolveAgyCommand(
  home = homedir(),
  env: NodeJS.ProcessEnv = guiCliEnvironment(),
  platform: NodeJS.Platform = process.platform,
): string | null {
  const override = env.AGY_CLI_PATH?.trim();
  if (override && existsSync(override)) return override;
  const candidates = platform === 'win32'
    ? [
        path.join(env.LOCALAPPDATA ?? '', 'agy', 'bin', 'agy.exe'),
        path.join(env.LOCALAPPDATA ?? '', 'Programs', 'agy', 'agy.exe'),
        path.join(home, '.local', 'bin', 'agy.exe'),
        path.join(env.APPDATA ?? '', 'npm', 'agy.cmd'),
      ]
    : [
        path.join(home, '.local', 'bin', 'agy'),
        path.join(home, '.agy', 'bin', 'agy'),
        path.join(home, '.bun', 'bin', 'agy'),
        ...(env.PNPM_HOME ? [path.join(env.PNPM_HOME, 'agy')] : []),
        path.join(home, 'Library', 'pnpm', 'bin', 'agy'),
        path.join(home, 'Library', 'pnpm', 'agy'),
        '/opt/homebrew/bin/agy',
        '/usr/local/bin/agy',
      ];
  return candidates.find((candidate) => candidate && existsSync(candidate))
    ?? resolveExecutableOnPath('agy', env, platform);
}

function runAgyCommand(
  command: string,
  args: readonly string[],
  env: NodeJS.ProcessEnv,
  timeoutMs = CLI_TIMEOUT_MS,
): Promise<AgyCommandResult> {
  return new Promise((resolve, reject) => {
    const shim = process.platform === 'win32' && /\.(cmd|bat)$/i.test(command);
    const launchArgs = shim
      ? ['/d', '/s', '/c', `"${[command, ...args].map((value) => `"${value}"`).join(' ')}"`]
      : [...args];
    const child = spawn(shim ? env.ComSpec ?? 'cmd.exe' : command, launchArgs, {
      cwd: homedir(),
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      windowsVerbatimArguments: shim,
    });
    let settled = false;
    let stdout = '';
    let stderr = '';
    let bytes = 0;
    const finish = (error?: Error, code: number | null = null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      if (error) {
        child.kill();
        reject(error);
      } else {
        resolve({ stdout, stderr, code });
      }
    };
    const timeout = setTimeout(() => finish(new Error('timeout')), timeoutMs);
    child.once('error', (error) => finish(error));
    child.once('close', (code) => finish(undefined, code));
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    const append = (chunk: string, target: 'stdout' | 'stderr') => {
      bytes += Buffer.byteLength(chunk);
      if (bytes > CLI_MAX_OUTPUT_BYTES) {
        finish(new Error('output-limit'));
        return;
      }
      if (target === 'stdout') stdout += chunk;
      else stderr += chunk;
    };
    child.stdout.on('data', (chunk: string) => append(chunk, 'stdout'));
    child.stderr.on('data', (chunk: string) => append(chunk, 'stderr'));
  });
}

function extractPlanLabel(value: unknown): string | null {
  const root = asRecord(value);
  if (!root) return null;
  const commandData = asRecord(asRecord(root.command)?.data);
  const data = commandData ?? asRecord(root.data) ?? root;
  const userStatus = asRecord(root.userStatus) ?? asRecord(data.userStatus) ?? data;
  const planInfo = asRecord(asRecord(userStatus.planStatus)?.planInfo);
  const tier = asRecord(data.currentTier ?? data.tier ?? root.currentTier);
  return canonicalSubscriptionPlanLabel(
    planInfo?.planName
    ?? planInfo?.displayName
    ?? planInfo?.tierName
    ?? tier?.name
    ?? tier?.displayName
    ?? data.planName
    ?? data.plan_name
    ?? data.plan
    ?? root.planName
    ?? root.plan,
  );
}

function extractAccountEmail(value: unknown): string | null {
  const root = asRecord(value);
  if (!root) return null;
  const commandData = asRecord(asRecord(root.command)?.data);
  const data = commandData ?? asRecord(root.data) ?? root;
  const userStatus = asRecord(root.userStatus) ?? asRecord(data.userStatus) ?? data;
  const account = asRecord(data.account ?? root.account);
  for (const candidate of [userStatus.email, data.email, account?.email, root.email]) {
    if (typeof candidate === 'string' && candidate.trim()) return candidate.trim();
  }
  return null;
}

function parseJsonEnvelopes(stdout: string): unknown[] {
  const trimmed = stdout.trim();
  if (!trimmed) return [];
  try {
    return [JSON.parse(trimmed)];
  } catch {
    // Allow CLI log noise around the JSON line (same defensive handling as Orca).
    const found: unknown[] = [];
    for (const line of trimmed.split(/\r?\n/)) {
      const candidate = line.trim();
      if (!candidate.startsWith('{')) continue;
      try {
        found.push(JSON.parse(candidate));
      } catch {
        // Ignore non-JSON log lines.
      }
    }
    return found;
  }
}

/** Parse stdout/stderr from `agy usage --json`. */
export function parseAgyUsageOutput(result: AgyCommandResult): Exclude<AgyCliUsageResult, { kind: 'not-installed' }> {
  const combined = `${result.stdout}\n${result.stderr}`.trim();
  if (result.code !== 0) {
    if (UNSUPPORTED_USAGE_CMD_RE.test(combined)) return { kind: 'unsupported-version' };
    return NOT_SIGNED_IN_RE.test(combined) ? { kind: 'not-signed-in' } : { kind: 'failed' };
  }

  const envelopes = parseJsonEnvelopes(result.stdout);
  if (envelopes.length === 0) {
    return NOT_SIGNED_IN_RE.test(combined) ? { kind: 'not-signed-in' } : { kind: 'failed' };
  }

  let sawNotSignedIn = false;
  for (const parsed of envelopes) {
    const root = asRecord(parsed);
    if (!root) continue;
    const command = asRecord(root.command);
    const status = typeof root.status === 'string'
      ? root.status.toUpperCase()
      : typeof command?.status === 'string'
        ? command.status.toUpperCase()
        : null;
    const errorText = [
      root.error,
      root.message,
      command?.error,
      command?.message,
    ].filter((value): value is string => typeof value === 'string').join(' ');

    if (status && status !== 'SUCCESS') {
      if (NOT_SIGNED_IN_RE.test(errorText)) sawNotSignedIn = true;
      continue;
    }
    if (typeof command?.name === 'string' && command.name !== 'usage') {
      continue;
    }
    if (errorText && NOT_SIGNED_IN_RE.test(errorText)) {
      sawNotSignedIn = true;
      continue;
    }

    const limits = mapAntigravityModels(parsed);
    if (limits.length > 0) {
      return {
        kind: 'ready',
        payload: {
          planLabel: extractPlanLabel(parsed),
          accountEmail: extractAccountEmail(parsed),
          limits,
        },
      };
    }
  }

  return sawNotSignedIn ? { kind: 'not-signed-in' } : { kind: 'failed' };
}

/** Disable background auto-updates to avoid Windows console/focus theft during probes. */
export function agyUsageEnvironment(baseEnv: NodeJS.ProcessEnv = guiCliEnvironment()): NodeJS.ProcessEnv {
  return { ...baseEnv, AGY_CLI_DISABLE_AUTO_UPDATE: 'true' };
}

async function readOfficialCliQuota(): Promise<AgyCliUsageResult> {
  const env = agyUsageEnvironment();
  const command = resolveAgyCommand(homedir(), env);
  if (!command) return { kind: 'not-installed' };
  try {
    const result = await runAgyCommand(command, AGY_USAGE_ARGS, env);
    return parseAgyUsageOutput(result);
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') {
      return { kind: 'not-installed' };
    }
    return { kind: 'failed' };
  }
}

/** Parse a `ps -ax -o pid=,command=` line for a running Antigravity / agy language server. */
export function parseAntigravityProcessLine(line: string): LocalServerCandidate | null {
  const match = /^\s*(\d+)\s+(.+)$/.exec(line);
  if (!match) return null;
  const pid = Number(match[1]);
  const command = match[2] ?? '';
  if (!Number.isInteger(pid) || pid <= 0) return null;
  if (!/language_server/i.test(command)) return null;
  if (!/(?:antigravity|\bagy\b)/i.test(command)) return null;

  const csrfToken =
    /(?:--csrf_token|--csrf-token|-csrf_token)(?:=|\s+)([^\s]+)/.exec(command)?.[1] ?? '';
  if (!csrfToken) return null;

  const explicitPorts: number[] = [];
  for (const regex of [
    /(?:--https_server_port|-https_server_port)(?:=|\s+)(\d+)/g,
    /(?:--extension_server_port|--port)(?:=|\s+)(\d+)/g,
  ]) {
    let found: RegExpExecArray | null;
    while ((found = regex.exec(command)) !== null) {
      const port = Number(found[1]);
      if (Number.isInteger(port) && port > 0 && port < 65536 && !explicitPorts.includes(port)) {
        explicitPorts.push(port);
      }
    }
  }
  return { pid, csrfToken, explicitPorts };
}

/** Parse listening TCP ports from `lsof -nP -iTCP -sTCP:LISTEN -a -p <pid>`. */
export function parseLsofListeningPorts(stdout: string): number[] {
  const ports: number[] = [];
  for (const line of stdout.split('\n')) {
    const match = /:(\d+)\s+\(LISTEN\)/.exec(line);
    if (!match) continue;
    const port = Number(match[1]);
    if (Number.isInteger(port) && port > 0 && port < 65536 && !ports.includes(port)) {
      ports.push(port);
    }
  }
  return ports;
}

async function discoverListeningPorts(pid: number): Promise<number[]> {
  if (process.platform === 'win32') return [];
  try {
    const { stdout } = await execFile(
      'lsof',
      ['-nP', '-iTCP', '-sTCP:LISTEN', '-a', '-p', String(pid)],
      { timeout: 2_000, maxBuffer: 512_000 },
    );
    return parseLsofListeningPorts(stdout);
  } catch {
    return [];
  }
}

/** Parse an Antigravity 2.x daemon descriptor (`~/.gemini/antigravity/daemon/*.json`). */
export function parseAntigravityDaemonFile(value: unknown): LocalServerCandidate | null {
  const root = asRecord(value);
  const pid = Number(root?.pid);
  const csrfToken = typeof root?.csrfToken === 'string' ? root.csrfToken.trim() : '';
  if (!Number.isInteger(pid) || pid <= 0 || !csrfToken) return null;
  const explicitPorts: number[] = [];
  for (const raw of [root?.httpsPort, root?.httpPort, root?.port]) {
    const port = Number(raw);
    if (Number.isInteger(port) && port > 0 && port < 65536 && !explicitPorts.includes(port)) {
      explicitPorts.push(port);
    }
  }
  return explicitPorts.length > 0 ? { pid, csrfToken, explicitPorts } : null;
}

async function findDaemonFileCandidates(): Promise<LocalServerCandidate[]> {
  const candidates: LocalServerCandidate[] = [];
  const home = antigravityHome();
  for (const dirName of ['antigravity', 'antigravity-cli', 'antigravity-ide']) {
    const daemonDir = path.join(home, dirName, 'daemon');
    let entries: string[];
    try {
      entries = await readdir(daemonDir);
    } catch {
      continue;
    }
    for (const file of entries) {
      if (!file.endsWith('.json')) continue;
      try {
        const parsed = parseAntigravityDaemonFile(
          JSON.parse(await readFile(path.join(daemonDir, file), 'utf8')),
        );
        if (parsed) candidates.push(parsed);
      } catch {
        // Ignore malformed or transient daemon files.
      }
    }
  }
  return candidates;
}

/** Discover running official Antigravity / agy language servers without logging ephemeral CSRF tokens. */
async function findLocalLanguageServers(): Promise<LocalServerCandidate[]> {
  const daemonCandidates = await findDaemonFileCandidates();
  const seenPids = new Set(daemonCandidates.map((c) => c.pid));
  const candidates = [...daemonCandidates];
  if (process.platform === 'win32') return candidates;
  try {
    const { stdout } = await execFile('ps', ['-ax', '-o', 'pid=,command='], { timeout: 2_000, maxBuffer: 1_000_000 });
    for (const line of stdout.split('\n')) {
      const candidate = parseAntigravityProcessLine(line);
      if (candidate && !seenPids.has(candidate.pid)) {
        seenPids.add(candidate.pid);
        candidates.push(candidate);
      }
    }
  } catch {
    // Keep any daemon-file candidates discovered above.
  }
  return candidates;
}

function postLocalConnectRpc(
  protocol: 'https' | 'http',
  port: number,
  endpoint: string,
  csrfToken: string,
  body: string,
): Promise<unknown | null> {
  return new Promise((resolve) => {
    const transport = protocol === 'https' ? https : http;
    const req = transport.request(
      {
        hostname: '127.0.0.1',
        port,
        path: endpoint,
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(body),
          'Connect-Protocol-Version': '1',
          'X-Codeium-Csrf-Token': csrfToken,
        },
        ...(protocol === 'https' ? { rejectUnauthorized: false } : {}),
        timeout: LOCAL_RPC_TIMEOUT_MS,
      },
      (res) => {
        if (!res.statusCode || res.statusCode < 200 || res.statusCode >= 300) {
          res.resume();
          resolve(null);
          return;
        }
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => {
          try {
            resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
          } catch {
            resolve(null);
          }
        });
        res.on('error', () => resolve(null));
      },
    );
    req.on('timeout', () => {
      req.destroy();
      resolve(null);
    });
    req.on('error', () => resolve(null));
    req.write(body);
    req.end();
  });
}

function localStatusPlan(value: unknown): string | null {
  const root = asRecord(value);
  const status = asRecord(root?.userStatus) ?? root;
  const planInfo = asRecord(asRecord(status?.planStatus)?.planInfo);
  const userTier = asRecord(status?.userTier);
  return canonicalSubscriptionPlanLabel(
    planInfo?.planName ?? planInfo?.displayName ?? planInfo?.tierName ?? userTier?.name,
  );
}

function localStatusEmail(value: unknown): string | null {
  const root = asRecord(value);
  const status = asRecord(root?.userStatus) ?? root;
  const email = typeof status?.email === 'string' ? status.email.trim() : '';
  return email || null;
}

async function probeLocalServer(
  candidate: LocalServerCandidate,
): Promise<AntigravityQuotaPayload | null> {
  const ports =
    candidate.explicitPorts.length > 0
      ? [...candidate.explicitPorts]
      : await discoverListeningPorts(candidate.pid);
  if (ports.length === 0) return null;

  const payload = JSON.stringify({
    metadata: { ideName: 'antigravity', extensionName: 'antigravity', locale: 'en' },
  });

  for (const port of ports) {
    for (const protocol of ['https', 'http'] as const) {
      let planLabel: string | null = null;
      let accountEmail: string | null = null;
      let fallbackLimits: AntigravitySubscriptionSnapshot['limits'] = [];

      const userStatus = await postLocalConnectRpc(
        protocol,
        port,
        USER_STATUS_ENDPOINT,
        candidate.csrfToken,
        payload,
      );
      if (userStatus) {
        planLabel = localStatusPlan(userStatus);
        accountEmail = localStatusEmail(userStatus);
        fallbackLimits = mapAntigravityModels(userStatus);
      }

      // Prefer RetrieveUserQuotaSummary: it matches Antigravity's official Usage UI
      // (model-group weekly + 5h buckets) rather than per-model clientModelConfigs.
      const summary = await postLocalConnectRpc(
        protocol,
        port,
        QUOTA_SUMMARY_ENDPOINT,
        candidate.csrfToken,
        payload,
      );
      if (summary) {
        planLabel = planLabel ?? localStatusPlan(summary);
        accountEmail = accountEmail ?? localStatusEmail(summary);
        const summaryLimits = mapAntigravityModels(summary);
        if (summaryLimits.length > 0) {
          return { planLabel, accountEmail, limits: summaryLimits };
        }
      }

      if (fallbackLimits.length > 0) {
        return { planLabel, accountEmail, limits: fallbackLimits };
      }

      const modelConfigs = await postLocalConnectRpc(
        protocol,
        port,
        MODEL_CONFIGS_ENDPOINT,
        candidate.csrfToken,
        payload,
      );
      if (modelConfigs) {
        planLabel = planLabel ?? localStatusPlan(modelConfigs);
        accountEmail = accountEmail ?? localStatusEmail(modelConfigs);
        const limits = mapAntigravityModels(modelConfigs);
        if (limits.length > 0) {
          return { planLabel, accountEmail, limits };
        }
      }
    }
  }
  return null;
}

async function readLocalLanguageServerQuota(): Promise<AntigravityQuotaPayload | null> {
  const servers = await findLocalLanguageServers();
  for (const server of servers) {
    const result = await probeLocalServer(server);
    if (result) return result;
  }
  return null;
}

export interface AntigravitySubscriptionReaderDeps {
  readCliQuota?: () => Promise<AgyCliUsageResult>;
  readLocalQuota?: () => Promise<AntigravityQuotaPayload | null>;
  isInstalled?: () => boolean;
  env?: () => NodeJS.ProcessEnv;
  now?: () => number;
}

/**
 * Read-only Antigravity quota reader.
 *
 * Uses only official local entry points to avoid Google Cloud Code ToS enforcement:
 * 1. Official `agy usage --json` CLI subcommand
 * 2. Running local Antigravity language server RPC over 127.0.0.1
 *
 * Never reads stored Google OAuth credentials or calls Google Cloud Code HTTP APIs directly.
 */
export function createAntigravitySubscriptionReader(
  deps: AntigravitySubscriptionReaderDeps = {},
) {
  const readCli = deps.readCliQuota ?? readOfficialCliQuota;
  const readLocal = deps.readLocalQuota ?? readLocalLanguageServerQuota;
  const hasInstall = deps.isInstalled ?? isAntigravityDirPresent;
  const getEnv = deps.env ?? (() => process.env);
  const now = deps.now ?? Date.now;

  let lastSuccess: AntigravitySubscriptionSnapshot | null = null;
  let lastSource: 'cli' | 'local' | null = null;
  let requestInFlight: Promise<AntigravitySubscriptionSnapshot> | null = null;

  function staleFallback(message: string): AntigravitySubscriptionSnapshot {
    return lastSuccess ? { ...lastSuccess, stale: true, message } : unavailable('temporarily-unavailable', message);
  }

  async function fetchFresh(): Promise<AntigravitySubscriptionSnapshot> {
    if (hasCustomAntigravityConfiguration(getEnv())) {
      return unavailable('custom-provider', '自定义模型无法获取配额');
    }

    try {
      // 1. Official documented CLI command (`agy usage --json`, agy >= 1.5.22).
      const cli = await readCli();
      if (cli.kind === 'ready') {
        const snapshot: AntigravitySubscriptionSnapshot = {
          status: 'ready',
          ...cli.payload,
          fetchedAt: Math.floor(now() / 1_000),
          stale: false,
          message: null,
        };
        lastSuccess = snapshot;
        lastSource = 'cli';
        return snapshot;
      }

      // 2. Local loopback RPC against an already-running official Antigravity IDE/App daemon.
      const local = await readLocal();
      if (local) {
        const snapshot: AntigravitySubscriptionSnapshot = {
          status: 'ready',
          ...local,
          fetchedAt: Math.floor(now() / 1_000),
          stale: false,
          message: null,
        };
        lastSuccess = snapshot;
        lastSource = 'local';
        return snapshot;
      }

      // 3. Never fall back to reading OAuth tokens or calling Cloud Code internal APIs directly.
      if (cli.kind === 'not-installed' && !hasInstall()) {
        return unavailable('not-installed', '未检测到本机 Antigravity');
      }
      if (cli.kind === 'unsupported-version') {
        return unavailable('temporarily-unavailable', '请升级 agy CLI 至 1.5.22+ 或启动 Antigravity');
      }
      if (cli.kind === 'failed' && lastSuccess) {
        return staleFallback('暂时无法读取 Antigravity 订阅配额');
      }
      return unavailable('not-signed-in', '请启动 Antigravity 或登录 agy CLI');
    } catch {
      return staleFallback('暂时无法读取 Antigravity 配额');
    }
  }

  return async function read(
    options: { forceRefresh?: boolean } = {},
  ): Promise<AntigravitySubscriptionSnapshot> {
    if (hasCustomAntigravityConfiguration(getEnv())) {
      return unavailable('custom-provider', '自定义模型无法获取配额');
    }
    const ttlMs = lastSource === 'cli' ? CLI_CACHE_TTL_MS : LOCAL_CACHE_TTL_MS;
    const cacheAge = lastSuccess?.fetchedAt
      ? now() - lastSuccess.fetchedAt * 1_000
      : Number.POSITIVE_INFINITY;
    if (!options.forceRefresh && lastSuccess && cacheAge <= ttlMs) return lastSuccess;
    if (requestInFlight) return requestInFlight;
    requestInFlight = fetchFresh();
    try { return await requestInFlight; } finally { requestInFlight = null; }
  };
}

/** Read-only Antigravity quota lookup via official `agy usage --json` or local daemon RPC. */
export const readAntigravitySubscription = createAntigravitySubscriptionReader();
