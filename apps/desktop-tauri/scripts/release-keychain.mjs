import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';

function run(cmd, args) {
  return execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

function listUserKeychains() {
  return [...run('security', ['list-keychains', '-d', 'user']).matchAll(/"([^"]+)"/g)].map((match) => match[1]);
}

function certificateFormat(buffer) {
  return buffer.toString('utf8').trimStart().startsWith('-----BEGIN ') ? 'pemseq' : 'pkcs12';
}

/** Import APPLE_CERTIFICATE into a keychain that survives widget signing and Tauri bundling. */
export function prepareMacSigningKeychain(env = process.env, platform = process.platform) {
  if (platform !== 'darwin' || !env.APPLE_CERTIFICATE || env.APPLE_SIGNING_IDENTITY === '-') {
    return { keychainPath: null, cleanup() {} };
  }

  const directory = mkdtempSync(join(tmpdir(), 'jusage-sign-'));
  const keychainPath = join(directory, 'widget-sign.keychain-db');
  const keychainPassword = randomBytes(16).toString('hex');
  const certPath = join(directory, 'certificate.p12');
  const previousKeychains = listUserKeychains();
  const cleanup = () => {
    try {
      run('security', ['list-keychains', '-d', 'user', '-s', ...previousKeychains]);
    } catch {
      // Restore is best-effort; the temporary keychain is still deleted below.
    }
    try {
      run('security', ['delete-keychain', keychainPath]);
    } catch {
      // The keychain may already be gone if setup failed early.
    }
    rmSync(directory, { recursive: true, force: true });
  };

  try {
    const decoded = Buffer.from(String(env.APPLE_CERTIFICATE).replace(/\s+/g, ''), 'base64');
    writeFileSync(certPath, decoded, { mode: 0o600 });
    run('security', ['create-keychain', '-p', keychainPassword, keychainPath]);
    run('security', ['unlock-keychain', '-p', keychainPassword, keychainPath]);
    run('security', ['set-keychain-settings', '-t', '3600', '-u', keychainPath]);
    run('security', [
      'import',
      certPath,
      '-f',
      certificateFormat(decoded),
      '-t',
      'agg',
      '-P',
      env.APPLE_CERTIFICATE_PASSWORD ?? '',
      '-T',
      '/usr/bin/codesign',
      '-k',
      keychainPath,
    ]);
    run('security', [
      'set-key-partition-list',
      '-S',
      'apple-tool:,apple:,codesign:',
      '-s',
      '-k',
      keychainPassword,
      keychainPath,
    ]);
    run('security', ['list-keychains', '-d', 'user', '-s', ...previousKeychains, keychainPath]);
    return { keychainPath, cleanup };
  } catch (error) {
    cleanup();
    throw error;
  }
}
