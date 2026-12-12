import assert from 'node:assert/strict';
import { createCipheriv, randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { createQoderAppAuthReader, QODER_APP_API_BASES } from '../src/subscription/readers/qoder-app-auth.js';

const account = {
  schemaVersion: 1,
  token: 'qoder-app-access-token-value',
  expiresAt: '2099-01-01T00:00:00.000Z',
  user: { id: 'fixture-user-id' },
};

/** Chromium 127+ Windows OSCrypt: `v10` + nonce(12) + AES-256-GCM body + tag(16). */
function sealWindowsAuth(value: unknown, key: Buffer): Buffer {
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, nonce);
  const body = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]);
  return Buffer.concat([Buffer.from('v10'), nonce, body, cipher.getAuthTag()]);
}

async function fixture(t: TestContext, dirNames: string[]) {
  const root = await mkdtemp(path.join(tmpdir(), 'qoder-app-auth-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dirs: Record<string, { dir: string; authPath: string; localStatePath: string }> = {};
  for (const dirName of dirNames) {
    const dir = path.join(root, dirName);
    await mkdir(dir, { recursive: true });
    dirs[dirName] = { dir, authPath: path.join(dir, 'auth.v1.dat'), localStatePath: path.join(dir, 'Local State') };
  }
  return { root, dirs };
}

async function writeLocalState(localStatePath: string, key: Buffer): Promise<void> {
  const encryptedKey = Buffer.concat([Buffer.from('DPAPI'), key]).toString('base64');
  await writeFile(localStatePath, JSON.stringify({ os_crypt: { encrypted_key: encryptedKey } }));
}

test('Windows decrypts auth with the Qoder App key from its own Local State', async t => {
  const { root, dirs } = await fixture(t, ['com.qoder.app.stable']);
  const key = randomBytes(32);
  const files = dirs['com.qoder.app.stable']!;
  await writeLocalState(files.localStatePath, key);
  await writeFile(files.authPath, sealWindowsAuth(account, key));
  const statusPath = path.join(root, 'status.json');
  await writeFile(statusPath, JSON.stringify({ logged_in: true }));

  let unprotected: Buffer | null = null;
  const read = createQoderAppAuthReader({
    platform: 'win32',
    appRoot: root,
    statusPath,
    unprotectWindowsKey: async (blob) => {
      unprotected = blob;
      return Buffer.from(key);
    },
  });

  const result = await read();
  assert.equal(result?.kind, 'account');
  if (result?.kind !== 'account') return;
  assert.equal(result.token, account.token);
  assert.equal(result.userId, account.user.id);
  assert.equal(result.expiresAt, Date.parse(account.expiresAt));
  assert.equal(result.apiBase, QODER_APP_API_BASES.intl);
  assert.deepEqual(unprotected, key);
  assert.equal(await result.validateIdentity(), true);
});

test('Windows surfaces an unavailable state when the OSCrypt key cannot open the file', async t => {
  const { root, dirs } = await fixture(t, ['com.qoder.app.stable']);
  const files = dirs['com.qoder.app.stable']!;
  await writeFile(files.authPath, sealWindowsAuth(account, randomBytes(32)));
  const statusPath = path.join(root, 'status.json');
  await writeFile(statusPath, JSON.stringify({ logged_in: true }));

  const read = createQoderAppAuthReader({
    platform: 'win32',
    appRoot: root,
    statusPath,
    readWindowsOsCryptKey: async () => randomBytes(32),
  });
  const result = await read();
  assert.equal(result?.kind, 'unavailable');
  if (result?.kind !== 'unavailable') return;
  assert.match(result.message, /无法解密 Qoder 登录信息/);
  // The bearer token never leaks into the failure surface.
  assert.equal(result.message.includes(account.token), false);
});

test('CN App build is detected when only its auth file exists and talks to the CN API', async t => {
  const { root, dirs } = await fixture(t, ['com.qodercn.app.stable']);
  const key = randomBytes(32);
  const files = dirs['com.qodercn.app.stable']!;
  await writeLocalState(files.localStatePath, key);
  await writeFile(files.authPath, sealWindowsAuth(account, key));

  const read = createQoderAppAuthReader({
    platform: 'win32',
    appRoot: root,
    // CN builds may not write the shared login-status file; parsing still validates the account.
    statusPath: path.join(root, 'missing-status.json'),
    unprotectWindowsKey: async () => Buffer.from(key),
  });
  const result = await read();
  assert.equal(result?.kind, 'account');
  if (result?.kind !== 'account') return;
  assert.equal(result.apiBase, QODER_APP_API_BASES.cn);
  assert.equal(await result.validateIdentity(), true);
});

test('auto detection prefers the App build written to most recently', async t => {
  const { root, dirs } = await fixture(t, ['com.qoder.app.stable', 'com.qodercn.app.stable']);
  const intlKey = randomBytes(32);
  const cnKey = randomBytes(32);
  const intl = dirs['com.qoder.app.stable']!;
  const cn = dirs['com.qodercn.app.stable']!;
  await writeLocalState(intl.localStatePath, intlKey);
  await writeLocalState(cn.localStatePath, cnKey);
  await writeFile(intl.authPath, sealWindowsAuth(account, intlKey));
  await writeFile(cn.authPath, sealWindowsAuth({ ...account, user: { id: 'cn-user' } }, cnKey));
  const statusPath = path.join(root, 'status.json');
  await writeFile(statusPath, JSON.stringify({ logged_in: true }));
  await utimes(intl.authPath, new Date(1_000), new Date(1_000));

  const read = createQoderAppAuthReader({
    platform: 'win32',
    appRoot: root,
    statusPath,
    unprotectWindowsKey: async (blob) => (
      blob.equals(intlKey) ? Buffer.from(intlKey) : Buffer.from(cnKey)
    ),
  });
  const result = await read();
  assert.equal(result?.kind, 'account');
  if (result?.kind !== 'account') return;
  assert.equal(result.userId, 'cn-user');
  assert.equal(result.apiBase, QODER_APP_API_BASES.cn);
});

test('macOS CN build falls back to CLI credentials instead of guessing a keychain item', async t => {
  const { root, dirs } = await fixture(t, ['com.qodercn.app.stable']);
  const files = dirs['com.qodercn.app.stable']!;
  await writeFile(files.authPath, Buffer.from('v10encrypted-cn-payload'));
  const read = createQoderAppAuthReader({
    platform: 'darwin',
    appRoot: root,
    statusPath: path.join(root, 'missing-status.json'),
  });
  assert.equal(await read({ allowKeychainPrompt: true }), null);
});

test('host decryptString override still short-circuits Windows decryption', async t => {
  const { root, dirs } = await fixture(t, ['com.qoder.app.stable']);
  const files = dirs['com.qoder.app.stable']!;
  await writeFile(files.authPath, Buffer.from('v10whatever-the-host-can-open'));
  const statusPath = path.join(root, 'status.json');
  await writeFile(statusPath, JSON.stringify({ logged_in: true }));

  const read = createQoderAppAuthReader({
    platform: 'win32',
    appRoot: root,
    statusPath,
    decryptString: () => JSON.stringify(account),
    readWindowsOsCryptKey: async () => {
      throw new Error('Local State must not be read when a host decryptor is supplied');
    },
  });
  const result = await read();
  assert.equal(result?.kind, 'account');
  if (result?.kind !== 'account') return;
  assert.equal(result.token, account.token);
});
