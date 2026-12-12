import { existsSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import http from 'node:http';
import https from 'node:https';
import { homedir } from 'node:os';
import path from 'node:path';
import { canonicalSubscriptionPlanLabel } from '../shared/subscription-plan.js';
import { execFile as execFileCallback } from 'node:child_process';
import { promisify } from 'node:util';
import {
  mapAntigravityModels,
  type AntigravitySubscriptionSnapshot,
} from '../shared/antigravity-subscription.js';

const REQUEST_TIMEOUT_MS = 10_000;
const LOCAL_RPC_TIMEOUT_MS = 2_500;
const CACHE_TTL_MS = 60_000;
const CLOUD_CODE_URL = 'https://cloudcode-pa.googleapis.com';
const METADATA = { ideType: 'ANTIGRAVITY', platform: 'PLATFORM_UNSPECIFIED', pluginType: 'GEMINI' };

const USER_STATUS_ENDPOINT = '/exa.language_server_pb.LanguageServerService/GetUserStatus';
const QUOTA_SUMMARY_ENDPOINT = '/exa.language_server_pb.LanguageServerService/RetrieveUserQuotaSummary';
const MODEL_CONFIGS_ENDPOINT = '/exa.language_server_pb.LanguageServerService/GetCommandModelConfigs';

interface GoogleCredentials { accessToken: string; expiresAt: number | null; }
interface LocalServerCandidate { pid: number; csrfToken: string; explicitPorts: number[]; }

let lastSuccess: AntigravitySubscriptionSnapshot | null = null;
let requestInFlight: Promise<AntigravitySubscriptionSnapshot> | null = null;
const execFile = promisify(execFileCallback);

function antigravityHome(): string { return path.join(homedir(), '.gemini'); }

function unavailable(status: Exclude<AntigravitySubscriptionSnapshot['status'], 'ready'>, message: string): AntigravitySubscriptionSnapshot {
  return { status, planLabel: null, accountEmail: null, limits: [], fetchedAt: null, stale: false, message };
}

function staleFallback(message: string): AntigravitySubscriptionSnapshot {
  return lastSuccess ? { ...lastSuccess, stale: true, message } : unavailable('temporarily-unavailable', message);
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

export function parseGoogleCredentials(value: unknown): GoogleCredentials | null {
  const root = asRecord(value);
  const accessToken = typeof root?.access_token === 'string' ? root.access_token.trim() : '';
  const rawExpiry = Number(root?.expiry_date ?? root?.expires_at);
  return accessToken ? {
    accessToken,
    expiresAt: Number.isFinite(rawExpiry) && rawExpiry > 0
      ? (rawExpiry < 10_000_000_000 ? rawExpiry * 1_000 : rawExpiry)
      : null,
  } : null;
}

async function readGoogleCredentials(): Promise<GoogleCredentials | null> {
  for (const filename of ['oauth_creds.json', 'google_accounts.json']) {
    try {
      const credentials = parseGoogleCredentials(JSON.parse(await readFile(path.join(antigravityHome(), filename), 'utf8')));
      if (credentials) return credentials;
    } catch { /* try the next official credential file */ }
  }
  return null;
}

function isInstalled(): boolean {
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
  return Boolean(env.GOOGLE_API_KEY?.trim() || env.GEMINI_API_KEY?.trim() || env.GOOGLE_GEMINI_BASE_URL?.trim() || env.ANTIGRAVITY_BASE_URL?.trim());
}

async function requestCloudCode(endpoint: string, token: string, body: unknown): Promise<{ status: number; value: unknown }> {
  const response = await fetch(`${CLOUD_CODE_URL}${endpoint}`, {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, 'User-Agent': 'antigravity' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  return { status: response.status, value: response.ok ? await response.json() : null };
}

function projectId(value: unknown): string | null {
  const root = asRecord(value);
  const project = root?.cloudaicompanionProject ?? root?.project ?? root?.projectId;
  if (typeof project === 'string' && project) return project;
  const nested = asRecord(project);
  return typeof nested?.id === 'string' && nested.id ? nested.id : null;
}

function antigravityPlan(value: unknown): string | null {
  const root = asRecord(value);
  const tier = asRecord(root?.currentTier);
  return canonicalSubscriptionPlanLabel(tier?.name);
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
): Promise<Pick<AntigravitySubscriptionSnapshot, 'planLabel' | 'accountEmail' | 'limits'> | null> {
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

async function readLocalLanguageServerQuota(): Promise<Pick<AntigravitySubscriptionSnapshot, 'planLabel' | 'accountEmail' | 'limits'> | null> {
  const servers = await findLocalLanguageServers();
  for (const server of servers) {
    const result = await probeLocalServer(server);
    if (result) return result;
  }
  return null;
}

async function fetchFreshAntigravitySubscription(): Promise<AntigravitySubscriptionSnapshot> {
  if (hasCustomAntigravityConfiguration(process.env)) return unavailable('custom-provider', '自定义模型无法获取配额');

  try {
    // 1. CodexBar-style primary path: probe the running Antigravity / agy local language server
    // directly (does not depend on Gemini CLI's ~/.gemini/oauth_creds.json).
    const local = await readLocalLanguageServerQuota();
    if (local) {
      const snapshot: AntigravitySubscriptionSnapshot = {
        status: 'ready',
        ...local,
        fetchedAt: Math.floor(Date.now() / 1_000),
        stale: false,
        message: null,
      };
      lastSuccess = snapshot;
      return snapshot;
    }

    // 2. Fallback path: Cloud Code API when OAuth credentials exist in ~/.gemini.
    if (!isInstalled()) return unavailable('not-installed', '未检测到本机 Antigravity');
    const credentials = await readGoogleCredentials();
    if (!credentials) return unavailable('not-signed-in', '请启动 Antigravity 或登录账号');
    if (credentials.expiresAt !== null && credentials.expiresAt <= Date.now()) return unavailable('expired', 'Antigravity 登录已过期，请重新登录');

    const assist = await requestCloudCode('/v1internal:loadCodeAssist', credentials.accessToken, { metadata: METADATA });
    if (assist.status === 401 || assist.status === 403) return unavailable('expired', 'Antigravity 登录已过期，请重新登录');
    if (assist.status === 429) return staleFallback('Antigravity 配额请求过于频繁，请稍后重试');
    if (assist.status < 200 || assist.status >= 300) return staleFallback('暂时无法读取 Antigravity 订阅配额');
    const models = await requestCloudCode('/v1internal:fetchAvailableModels', credentials.accessToken, projectId(assist.value) ? { project: projectId(assist.value) } : {});
    if (models.status === 401 || models.status === 403) return unavailable('expired', 'Antigravity 登录已过期，请重新登录');
    if (models.status === 429) return staleFallback('Antigravity 配额请求过于频繁，请稍后重试');
    const limits = models.status >= 200 && models.status < 300 ? mapAntigravityModels(models.value) : [];
    if (!limits.length) return staleFallback('Antigravity 暂未返回可用的订阅配额');
    const snapshot: AntigravitySubscriptionSnapshot = {
      status: 'ready',
      planLabel: antigravityPlan(assist.value),
      accountEmail: null,
      limits,
      fetchedAt: Math.floor(Date.now() / 1_000),
      stale: false,
      message: null,
    };
    lastSuccess = snapshot;
    return snapshot;
  } catch {
    return staleFallback('网络异常，暂时无法读取 Antigravity 配额');
  }
}

/** Read-only official Antigravity account quota lookup; no tokens are refreshed or persisted. */
export async function readAntigravitySubscription(options: { forceRefresh?: boolean } = {}): Promise<AntigravitySubscriptionSnapshot> {
  if (hasCustomAntigravityConfiguration(process.env)) return unavailable('custom-provider', '自定义模型无法获取配额');
  const cacheAge = lastSuccess?.fetchedAt ? Date.now() - lastSuccess.fetchedAt * 1_000 : Number.POSITIVE_INFINITY;
  if (!options.forceRefresh && lastSuccess && cacheAge <= CACHE_TTL_MS) return lastSuccess;
  if (requestInFlight) return requestInFlight;
  requestInFlight = fetchFreshAntigravitySubscription();
  try { return await requestInFlight; } finally { requestInFlight = null; }
}
