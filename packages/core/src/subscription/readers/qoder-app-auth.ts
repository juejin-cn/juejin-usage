import { execFile } from 'node:child_process';
import { createDecipheriv, createHash, pbkdf2Sync } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import {
  decryptChromiumWindowsV10Aes256Gcm,
  loadWindowsOsCryptKeyFromLocalState,
} from './chromium-os-crypt.js';

const execFileAsync = promisify(execFile);
const KEYCHAIN_PROMPT = '点击刷新读取 Qoder 登录信息；系统弹窗中可选择“始终允许”以避免重复授权';
const KEYCHAIN_UNAVAILABLE = '无法读取 Qoder 登录信息，请在系统钥匙串弹窗中授权后重试；选择“始终允许”可避免重复授权';
const WINDOWS_DECRYPT_UNAVAILABLE = '无法解密 Qoder 登录信息，请确认已用同一 Windows 用户打开过 Qoder 后重试';

export type QoderAppVariant = 'intl' | 'cn';

/** Subscription API root per App build; the account selects the one it signed into. */
export const QODER_APP_API_BASES: Record<QoderAppVariant, string> = {
  intl: 'https://openapi.qoder.sh',
  cn: 'https://openapi.qoder.com.cn',
};

interface AppVariantConfig {
  id: QoderAppVariant;
  /** Electron Application Support / %APPDATA% folder of the App build. */
  dirName: string;
  keychain: { service: string; account: string } | null;
}

const APP_VARIANTS: AppVariantConfig[] = [
  {
    id: 'intl',
    dirName: 'com.qoder.app.stable',
    keychain: { service: 'Qoder App Safe Storage', account: 'Qoder App Key' },
  },
  {
    // macOS keychain item of the CN build has no verified sample; only Windows is wired.
    id: 'cn',
    dirName: 'com.qodercn.app.stable',
    keychain: null,
  },
];

export type QoderAppAuthResult = {
  kind: 'account';
  token: string;
  userId: string;
  expiresAt: number;
  identity: string;
  apiBase: string;
  validateIdentity: () => Promise<boolean>;
} | { kind: 'unavailable'; message: string } | { kind: 'signed-out' } | null;

interface ReadOptions {
  allowKeychainPrompt?: boolean;
  decryptString?: (encrypted: Buffer) => string;
}

interface ReaderOptions {
  platform?: NodeJS.Platform;
  /** Pin the App build instead of detecting the most recently used one. */
  appVariant?: QoderAppVariant | 'auto';
  authPath?: string;
  statusPath?: string;
  localStatePath?: string;
  /** Override the Application Support / %APPDATA% root (tests). */
  appRoot?: string;
  readKeychainPassword?: (keychain: { service: string; account: string }) => Promise<string>;
  /** Injected Windows OSCrypt key (32 bytes); skips Local State + DPAPI. */
  readWindowsOsCryptKey?: () => Promise<Buffer>;
  /** Test seam for DPAPI `CryptUnprotectData` when reading Local State. */
  unprotectWindowsKey?: (blob: Buffer) => Promise<Buffer>;
  decryptString?: ReadOptions['decryptString'];
}

interface ResolvedAuth {
  variant: AppVariantConfig;
  authPath: string;
}

function applicationSupportRoot(platform: NodeJS.Platform): string {
  return platform === 'win32'
    ? process.env.APPDATA || path.join(homedir(), 'AppData', 'Roaming')
    : platform === 'darwin'
      ? path.join(homedir(), 'Library', 'Application Support')
      : process.env.XDG_CONFIG_HOME || path.join(homedir(), '.config');
}

function authPathFor(variant: AppVariantConfig, root: string): string {
  return path.join(root, variant.dirName, 'auth.v1.dat');
}

function localStatePathFor(variant: AppVariantConfig, root: string): string {
  return path.join(root, variant.dirName, 'Local State');
}

/** CN App builds may write their status beside their own config dir or the shared CLI home. */
function statusPathsFor(variant: AppVariantConfig, explicit?: string): string[] {
  if (explicit) return [explicit];
  const shared = path.join(homedir(), '.qoder', '.qoder-app-status.json');
  return variant.id === 'cn'
    ? [path.join(homedir(), '.qoder-cn', '.qoder-app-status.json'), shared]
    : [shared];
}

async function readMacKeychainPassword(keychain: { service: string; account: string }): Promise<string> {
  // The normal keychain access check may ask the user to authorize this process.
  // Qoder App's macOS Electron name differs from the older Qoder IDE's name.
  const { stdout } = await execFileAsync('/usr/bin/security', [
    'find-generic-password', '-s', keychain.service, '-a', keychain.account, '-w',
  ], { encoding: 'utf8', timeout: 60_000, maxBuffer: 4096 });
  const password = stdout.trim();
  if (!password) throw new Error('Qoder keychain item is empty');
  return password;
}

function decryptMacAuth(encrypted: Buffer, password: string): string {
  if (encrypted.subarray(0, 3).toString() !== 'v10') throw new Error('Unsupported Qoder storage format');
  const key = pbkdf2Sync(password, 'saltysalt', 1003, 16, 'sha1');
  try {
    const decipher = createDecipheriv('aes-128-cbc', key, Buffer.alloc(16, ' '));
    return Buffer.concat([decipher.update(encrypted.subarray(3)), decipher.final()]).toString('utf8');
  } finally { key.fill(0); }
}

function parseAccount(value: unknown): { token: string; userId: string; expiresAt: number } | null {
  if (!value || typeof value !== 'object') return null;
  const auth = value as Record<string, unknown>;
  const user = auth.user && typeof auth.user === 'object' ? auth.user as Record<string, unknown> : null;
  if (auth.schemaVersion !== 1 || typeof auth.token !== 'string' || !auth.token.trim() || /[\r\n]/.test(auth.token)
    || typeof user?.id !== 'string' || !user.id.trim()
    || typeof auth.expiresAt !== 'string' || !Number.isFinite(Date.parse(auth.expiresAt))) return null;
  return { token: auth.token, userId: user.id, expiresAt: Date.parse(auth.expiresAt) };
}

/** Reads official App credentials without modifying its session or refreshing its token. */
export function createQoderAppAuthReader(options: ReaderOptions = {}) {
  const platform = options.platform ?? process.platform;
  const appRoot = options.appRoot ?? applicationSupportRoot(platform);
  const pinnedVariant = options.appVariant && options.appVariant !== 'auto'
    ? APP_VARIANTS.find((variant) => variant.id === options.appVariant) ?? null
    : null;
  let cachedPassword: string | null = null;
  let passwordInFlight: Promise<string> | null = null;
  let cachedWindowsKey: { path: string; key: Buffer } | null = null;

  /** Most recently used App build wins when both intl and CN are installed. */
  async function resolveAuth(): Promise<ResolvedAuth | null> {
    if (options.authPath) {
      return { variant: pinnedVariant ?? APP_VARIANTS[0]!, authPath: options.authPath };
    }
    const candidates = (pinnedVariant ? [pinnedVariant] : APP_VARIANTS).map((variant) => ({
      variant,
      authPath: authPathFor(variant, appRoot),
    }));
    const present = (await Promise.all(candidates.map(async (candidate) => ({
      ...candidate,
      stats: await stat(candidate.authPath).catch(() => null),
    })))).filter((candidate) => candidate.stats?.isFile());
    if (present.length === 0) return null;
    if (!pinnedVariant) present.sort((left, right) => right.stats!.mtimeMs - left.stats!.mtimeMs);
    const chosen = present[0]!;
    return { variant: chosen.variant, authPath: chosen.authPath };
  }

  async function loginStatus(variant: AppVariantConfig): Promise<boolean | null> {
    for (const statusPath of statusPathsFor(variant, options.statusPath)) {
      try {
        const value: unknown = JSON.parse(await readFile(statusPath, 'utf8'));
        if (!value || typeof value !== 'object') continue;
        const status = value as Record<string, unknown>;
        const loggedIn = status.logged_in ?? status.loggedIn;
        if (typeof loggedIn === 'boolean') return loggedIn;
      } catch { /* try the next candidate */ }
    }
    return null;
  }

  async function encryptedState(authPath: string): Promise<{ encrypted: Buffer; identity: string } | null> {
    try {
      const before = await stat(authPath);
      if (!before.isFile() || before.size > 1_048_576) throw new Error('Invalid Qoder auth file');
      const encrypted = await readFile(authPath);
      const after = await stat(authPath);
      if (before.ino !== after.ino || before.size !== after.size || before.mtimeMs !== after.mtimeMs) {
        throw new Error('Qoder auth file changed during read');
      }
      const identity = createHash('sha256').update(encrypted)
        .update(`:${after.ino}:${after.mtimeMs}`).digest('hex');
      return { encrypted, identity };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    }
  }

  async function validateIdentity(
    identity: string,
    resolved: ResolvedAuth,
    allowUnknownStatus: boolean,
  ): Promise<boolean> {
    try {
      const status = await loginStatus(resolved.variant);
      if (status === false) {
        cachedPassword = null;
        return false;
      }
      if (status !== true && !allowUnknownStatus) {
        cachedPassword = null;
        return false;
      }
      const current = await encryptedState(resolved.authPath);
      if (await loginStatus(resolved.variant) === false) {
        cachedPassword = null;
        return false;
      }
      return current?.identity === identity;
    } catch { return false; }
  }

  async function windowsOsCryptKey(resolved: ResolvedAuth): Promise<Buffer> {
    const localStatePath = options.localStatePath ?? localStatePathFor(resolved.variant, appRoot);
    if (cachedWindowsKey?.path === localStatePath) return cachedWindowsKey.key;
    if (cachedWindowsKey) {
      cachedWindowsKey.key.fill(0);
      cachedWindowsKey = null;
    }
    const key = options.readWindowsOsCryptKey
      ? await options.readWindowsOsCryptKey()
      : await loadWindowsOsCryptKeyFromLocalState(localStatePath, {
        appLabel: 'Qoder',
        unprotect: options.unprotectWindowsKey,
      });
    cachedWindowsKey = { path: localStatePath, key: Buffer.from(key) };
    return cachedWindowsKey.key;
  }

  return async function read(readOptions: ReadOptions = {}): Promise<QoderAppAuthResult> {
    const resolved = await resolveAuth();
    if (!resolved) return null;
    const status = await loginStatus(resolved.variant);
    if (status === false) {
      cachedPassword = null;
      return { kind: 'signed-out' };
    }

    let state: Awaited<ReturnType<typeof encryptedState>>;
    try { state = await encryptedState(resolved.authPath); }
    catch { return { kind: 'unavailable', message: '无法读取 Qoder 登录文件，请打开 Qoder 后重试' }; }
    if (!state) return status === true
      ? { kind: 'unavailable', message: '已登录 Qoder，但暂时无法读取登录信息' }
      : null;
    if (platform === 'darwin' && !resolved.variant.keychain) return null;
    if (platform !== 'darwin' && platform !== 'win32') {
      return { kind: 'unavailable', message: '当前系统暂不支持读取 Qoder App 的加密登录信息' };
    }
    // Windows CN builds may not publish a login-status file; parseAccount still validates the payload.
    const allowUnknownStatus = platform === 'win32' && resolved.variant.id === 'cn';
    if (status !== true && !allowUnknownStatus) {
      return { kind: 'unavailable', message: '无法确认 Qoder 登录状态，请打开 Qoder 并登录后刷新' };
    }

    let plaintext: string;
    if (platform === 'darwin') {
      if (!cachedPassword) {
        if (!readOptions.allowKeychainPrompt) return { kind: 'unavailable', message: KEYCHAIN_PROMPT };
        try {
          const keychain = resolved.variant.keychain!;
          passwordInFlight ??= (options.readKeychainPassword ?? readMacKeychainPassword)(keychain);
          cachedPassword = await passwordInFlight;
          if (!cachedPassword) throw new Error('Empty Qoder keychain password');
        } catch {
          cachedPassword = null;
          return { kind: 'unavailable', message: KEYCHAIN_UNAVAILABLE };
        } finally { passwordInFlight = null; }
      }
      try { plaintext = decryptMacAuth(state.encrypted, cachedPassword); }
      catch {
        cachedPassword = null;
        return { kind: 'unavailable', message: '无法解密 Qoder 登录信息，请打开 Qoder 并刷新后重试' };
      }
    } else {
      // Electron injects its own safeStorage; Tauri/CLI decrypt with Qoder's own Chromium key.
      const decryptString = readOptions.decryptString ?? options.decryptString;
      try {
        if (decryptString) plaintext = decryptString(state.encrypted);
        else plaintext = decryptChromiumWindowsV10Aes256Gcm(
          state.encrypted,
          await windowsOsCryptKey(resolved),
          'Qoder',
        );
      } catch {
        if (cachedWindowsKey) {
          cachedWindowsKey.key.fill(0);
          cachedWindowsKey = null;
        }
        return { kind: 'unavailable', message: WINDOWS_DECRYPT_UNAVAILABLE };
      }
    }

    let account: ReturnType<typeof parseAccount>;
    try { account = parseAccount(JSON.parse(plaintext)); }
    catch { account = null; }
    if (!account) return { kind: 'unavailable', message: 'Qoder 登录信息格式暂不支持，请更新 Qoder 后重试' };
    if (!await validateIdentity(state.identity, resolved, allowUnknownStatus)) {
      cachedPassword = null;
      return { kind: 'unavailable', message: 'Qoder 登录状态已变化，请刷新重试' };
    }
    return {
      kind: 'account',
      ...account,
      identity: state.identity,
      apiBase: QODER_APP_API_BASES[resolved.variant.id],
      validateIdentity: () => validateIdentity(state.identity, resolved, allowUnknownStatus),
    };
  };
}

export const readQoderAppAuth = createQoderAppAuthReader();
