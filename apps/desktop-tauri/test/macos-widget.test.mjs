import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { stampWidgetInfoPlist, widgetBundleConfig } from '../scripts/embed-macos-widget.mjs';
import { prepareMacSigningKeychain } from '../scripts/release-keychain.mjs';
import { syncVersion } from '../scripts/sync-version.mjs';

test('widget bundle config copies the signed appex into Contents/PlugIns', () => {
  assert.deepEqual(widgetBundleConfig('release'), {
    bundle: {
      macOS: {
        files: {
          'PlugIns/JuejinUsageWidgets.appex': 'target/release/widget-stage/JuejinUsageWidgets.appex',
        },
      },
    },
  });
  assert.equal(
    widgetBundleConfig('debug').bundle.macOS.files['PlugIns/JuejinUsageWidgets.appex'],
    'target/debug/widget-stage/JuejinUsageWidgets.appex',
  );
});

test('widget Info.plist versions follow the desktop package version', () => {
  const source = `<?xml version="1.0"?>
<plist version="1.0"><dict>
  <key>CFBundleShortVersionString</key>
  <string>1.3.0</string>
  <key>CFBundleVersion</key>
  <string>1</string>
</dict></plist>
`;
  const stamped = stampWidgetInfoPlist(source, '1.4.0');
  assert.match(stamped, /<key>CFBundleShortVersionString<\/key>\s*<string>1\.4\.0<\/string>/);
  assert.match(stamped, /<key>CFBundleVersion<\/key>\s*<string>1\.4\.0<\/string>/);
});

test('signing keychain import is skipped without a release certificate', () => {
  assert.equal(prepareMacSigningKeychain({ APPLE_SIGNING_IDENTITY: '-' }, 'darwin').keychainPath, null);
  assert.equal(prepareMacSigningKeychain({ APPLE_CERTIFICATE: 'fixture' }, 'win32').keychainPath, null);
  assert.equal(prepareMacSigningKeychain({}, 'darwin').keychainPath, null);
});

test('version sync keeps the widget extension plist aligned', (t) => {
  const app = mkdtempSync(join(tmpdir(), 'jusage-widget-version-'));
  t.after(() => rmSync(app, { recursive: true, force: true }));
  mkdirSync(join(app, 'src-tauri/macos-widget'), { recursive: true });
  writeFileSync(join(app, 'package.json'), JSON.stringify({ version: '1.4.0' }));
  writeFileSync(join(app, 'src-tauri/tauri.conf.json'), JSON.stringify({ version: '1.4.0' }));
  writeFileSync(join(app, 'src-tauri/Cargo.toml'), '[package]\nname = "jusage-desktop-tauri"\nversion = "1.4.0"\n');
  writeFileSync(join(app, 'src-tauri/Cargo.lock'), '[[package]]\nname = "jusage-desktop-tauri"\nversion = "1.4.0"\n');
  writeFileSync(
    join(app, 'src-tauri/macos-widget/Info.plist'),
    '<key>CFBundleShortVersionString</key>\n<string>1.3.0</string>\n<key>CFBundleVersion</key>\n<string>1</string>\n',
  );
  assert.throws(() => syncVersion(app, true), /out of sync/);
  assert.equal(syncVersion(app), '1.4.0');
  const plist = readFileSync(join(app, 'src-tauri/macos-widget/Info.plist'), 'utf8');
  assert.match(plist, /<string>1\.4\.0<\/string>/);
  assert.equal(syncVersion(app, true), '1.4.0');
});
