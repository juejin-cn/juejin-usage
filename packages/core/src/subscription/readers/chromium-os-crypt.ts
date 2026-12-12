import { execFile } from 'node:child_process';
import { createDecipheriv } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

/** Windows Chromium OSCrypt prefixes the DPAPI-wrapped key with this marker. */
export const CHROMIUM_OSCRYPT_DPAPI_PREFIX = 'DPAPI';
export const CHROMIUM_OSCRYPT_WIN_KEY_LENGTH = 32;
const V10_PREFIX = 'v10';
const WIN_NONCE_LENGTH = 12;
const WIN_TAG_LENGTH = 16;

export type ChromiumOsCryptErrorKind = 'malformed' | 'decrypt-failed' | 'unsupported-platform';

export class ChromiumOsCryptError extends Error {
  constructor(readonly kind: ChromiumOsCryptErrorKind, message: string) {
    super(message);
    this.name = 'ChromiumOsCryptError';
  }
}

export type ChromiumDpapiUnprotect = (blob: Buffer) => Promise<Buffer>;

/**
 * `CryptUnprotectData` for the current Windows user, via PowerShell.
 * The payload travels as base64 so the script never embeds binary data.
 */
export async function dpapiUnprotectBuffer(blob: Buffer): Promise<Buffer> {
  const b64 = blob.toString('base64');
  const script = [
    "$ErrorActionPreference='Stop'",
    'Add-Type -AssemblyName System.Security',
    `$bytes=[Convert]::FromBase64String('${b64}')`,
    '$dec=[System.Security.Cryptography.ProtectedData]::Unprotect($bytes,$null,[System.Security.Cryptography.DataProtectionScope]::CurrentUser)',
    '[Convert]::ToBase64String($dec)',
  ].join(';');
  const { stdout } = await execFileAsync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-Command', script],
    { encoding: 'utf8', timeout: 30_000, maxBuffer: 64 * 1024, windowsHide: true },
  );
  const out = stdout.replace(/\r?\n/g, '').trim();
  if (!out) throw new Error('DPAPI returned empty key');
  return Buffer.from(out, 'base64');
}

export interface WindowsOsCryptKeyOptions {
  /** Product name used in user-facing error messages (`Cursor`, `Qoder`). */
  appLabel: string;
  /** Test seam; defaults to PowerShell `CryptUnprotectData`. */
  unprotect?: ChromiumDpapiUnprotect;
}

/**
 * Read another Electron app's OSCrypt AES-256 key from its `Local State`.
 * Chromium 127+ stores a random 32-byte key there, DPAPI-wrapped per Windows user,
 * so the app's own `v10` blobs cannot be opened with our process' safeStorage key.
 */
export async function loadWindowsOsCryptKeyFromLocalState(
  localStatePath: string,
  options: WindowsOsCryptKeyOptions,
): Promise<Buffer> {
  const { appLabel } = options;
  let raw: string;
  try {
    raw = await readFile(localStatePath, 'utf8');
  } catch {
    throw new ChromiumOsCryptError(
      'decrypt-failed',
      `找不到 ${appLabel} Local State，请先打开一次 ${appLabel}`,
    );
  }
  let parsed: { os_crypt?: { encrypted_key?: unknown } };
  try {
    parsed = JSON.parse(raw) as { os_crypt?: { encrypted_key?: unknown } };
  } catch {
    throw new ChromiumOsCryptError('malformed', `${appLabel} Local State 不是有效 JSON`);
  }
  const encKeyB64 = parsed.os_crypt?.encrypted_key;
  if (typeof encKeyB64 !== 'string' || !encKeyB64) {
    throw new ChromiumOsCryptError(
      'decrypt-failed',
      `${appLabel} Local State 缺少加密密钥，请打开一次 ${appLabel} 后重试`,
    );
  }
  const encKey = Buffer.from(encKeyB64, 'base64');
  if (encKey.subarray(0, CHROMIUM_OSCRYPT_DPAPI_PREFIX.length).toString('latin1') !== CHROMIUM_OSCRYPT_DPAPI_PREFIX) {
    throw new ChromiumOsCryptError(
      'unsupported-platform',
      `${appLabel} 启用了无法在本机解密的 App-Bound 加密`,
    );
  }
  const unprotect = options.unprotect ?? dpapiUnprotectBuffer;
  const key = await unprotect(encKey.subarray(CHROMIUM_OSCRYPT_DPAPI_PREFIX.length));
  if (key.length !== CHROMIUM_OSCRYPT_WIN_KEY_LENGTH) {
    key.fill(0);
    throw new ChromiumOsCryptError(
      'decrypt-failed',
      `无法解密 ${appLabel} 登录信息，请确认已用同一 Windows 用户打开过 ${appLabel}`,
    );
  }
  return key;
}

/** Chromium Windows OSCrypt `v10` blob: AES-256-GCM with a 12-byte nonce and 16-byte tag. */
export function decryptChromiumWindowsV10Aes256Gcm(
  ciphertext: Buffer,
  key32: Buffer,
  appLabel: string,
): string {
  if (ciphertext.subarray(0, V10_PREFIX.length).toString('utf8') !== V10_PREFIX) {
    throw new ChromiumOsCryptError('malformed', `Unsupported ${appLabel} Windows storage format`);
  }
  if (key32.length !== CHROMIUM_OSCRYPT_WIN_KEY_LENGTH) {
    throw new ChromiumOsCryptError('malformed', 'Windows OSCrypt key must be 32 bytes');
  }
  if (ciphertext.length < V10_PREFIX.length + WIN_NONCE_LENGTH + WIN_TAG_LENGTH) {
    throw new ChromiumOsCryptError('malformed', `${appLabel} Windows ciphertext is truncated`);
  }
  const nonce = ciphertext.subarray(V10_PREFIX.length, V10_PREFIX.length + WIN_NONCE_LENGTH);
  const tag = ciphertext.subarray(ciphertext.length - WIN_TAG_LENGTH);
  const body = ciphertext.subarray(
    V10_PREFIX.length + WIN_NONCE_LENGTH,
    ciphertext.length - WIN_TAG_LENGTH,
  );
  try {
    const decipher = createDecipheriv('aes-256-gcm', key32, nonce);
    decipher.setAuthTag(tag);
    const plain = Buffer.concat([decipher.update(body), decipher.final()]).toString('utf8');
    if (!plain.trim()) throw new Error('empty plaintext');
    return plain;
  } catch (error) {
    throw new ChromiumOsCryptError(
      'decrypt-failed',
      error instanceof Error ? error.message : `Unable to decrypt ${appLabel} Windows access token`,
    );
  }
}
