import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = fileURLToPath(new URL('..', import.meta.url));
const widgetSrcDir = join(rootDir, 'src-tauri/macos-widget');
const swiftFile = join(widgetSrcDir, 'JuejinUsageWidgets.swift');
const infoPlist = join(widgetSrcDir, 'Info.plist');
const widgetEntitlements = join(widgetSrcDir, 'JuejinUsageWidgets.entitlements');
const appEntitlements = join(rootDir, 'src-tauri/entitlements.mac.plist');
const appIcon = join(rootDir, 'src-tauri/icons/icon.icns');
const widgetConfigPath = join(rootDir, 'src-tauri/tauri.widget.generated.json');

function run(cmd, args, opts = {}) {
  return execFileSync(cmd, args, { stdio: 'inherit', ...opts });
}

function runText(cmd, args) {
  return execFileSync(cmd, args, { encoding: 'utf8' }).trim();
}

function appVersion() {
  return JSON.parse(readFileSync(join(rootDir, 'package.json'), 'utf8')).version;
}

export function stampWidgetInfoPlist(source, version) {
  return source
    .replace(/(<key>CFBundleShortVersionString<\/key>\s*<string>)[^<]*(<\/string>)/, `$1${version}$2`)
    .replace(/(<key>CFBundleVersion<\/key>\s*<string>)[^<]*(<\/string>)/, `$1${version}$2`);
}

export function widgetStageAppex(profile = 'release') {
  return join(rootDir, 'src-tauri/target', profile, 'widget-stage/JuejinUsageWidgets.appex');
}

export function widgetBundleConfig(profile = 'release') {
  return {
    bundle: {
      macOS: {
        files: {
          'PlugIns/JuejinUsageWidgets.appex': `target/${profile}/widget-stage/JuejinUsageWidgets.appex`,
        },
      },
    },
  };
}

export function writeWidgetBundleConfig(profile = 'release') {
  writeFileSync(widgetConfigPath, `${JSON.stringify(widgetBundleConfig(profile), null, 2)}\n`);
  return widgetConfigPath;
}

export function resolveSigningIdentity(env = process.env) {
  if (env.APPLE_SIGNING_IDENTITY) {
    return env.APPLE_SIGNING_IDENTITY;
  }
  try {
    const out = runText('security', ['find-identity', '-v', '-p', 'codesigning']);
    const devMatch = out.match(/"(Apple Development:[^"]+)"/);
    if (devMatch) return devMatch[1];
    const idMatch = out.match(/"(Developer ID Application:[^"]+)"/);
    if (idMatch) return idMatch[1];
  } catch {
    // Fall back to ad-hoc signing.
  }
  return '-';
}

function normalizeBuildOptions(signIdentityOrOptions) {
  if (typeof signIdentityOrOptions === 'string' || signIdentityOrOptions == null) {
    return {
      identity: signIdentityOrOptions || resolveSigningIdentity(),
      keychainPath: null,
      timestamp: false,
    };
  }
  return {
    identity: signIdentityOrOptions.identity || resolveSigningIdentity(signIdentityOrOptions.env),
    keychainPath: signIdentityOrOptions.keychainPath || null,
    timestamp: Boolean(signIdentityOrOptions.timestamp),
  };
}

function signBundle(path, { identity, keychainPath, timestamp, entitlements }) {
  const signArgs = ['--force', '--sign', identity];
  if (entitlements) signArgs.push('--entitlements', entitlements);
  if (keychainPath) signArgs.push('--keychain', keychainPath);
  if (identity !== '-') {
    signArgs.push('--options', 'runtime');
    if (!timestamp) signArgs.push('--timestamp=none');
  }
  signArgs.push(path);
  run('codesign', signArgs);
}

export function buildAppex(outputAppexDir, signIdentityOrOptions = resolveSigningIdentity()) {
  if (process.platform !== 'darwin') return null;

  const options = normalizeBuildOptions(signIdentityOrOptions);
  const arch = process.arch === 'x64' ? 'x86_64' : 'arm64';
  const sdkPath = runText('xcrun', ['--sdk', 'macosx', '--show-sdk-path']);
  const contentsDir = join(outputAppexDir, 'Contents');
  const macosDir = join(contentsDir, 'MacOS');
  const resourcesDir = join(contentsDir, 'Resources');

  rmSync(outputAppexDir, { recursive: true, force: true });
  mkdirSync(macosDir, { recursive: true });
  mkdirSync(resourcesDir, { recursive: true });

  const binaryPath = join(macosDir, 'JuejinUsageWidgets');
  run('swiftc', [
    '-O',
    '-parse-as-library',
    '-target',
    `${arch}-apple-macos12.0`,
    '-sdk',
    sdkPath,
    '-framework',
    'WidgetKit',
    '-framework',
    'SwiftUI',
    '-framework',
    'Foundation',
    '-Xlinker',
    '-e',
    '-Xlinker',
    '_NSExtensionMain',
    swiftFile,
    '-o',
    binaryPath,
  ]);

  writeFileSync(join(contentsDir, 'Info.plist'), stampWidgetInfoPlist(readFileSync(infoPlist, 'utf8'), appVersion()));
  if (existsSync(appIcon)) {
    copyFileSync(appIcon, join(resourcesDir, 'AppIcon.icns'));
  }

  signBundle(outputAppexDir, { ...options, entitlements: widgetEntitlements });
  return outputAppexDir;
}

export function stageSignedAppex({ profile = 'release', identity, keychainPath = null, timestamp = false, env = process.env } = {}) {
  const appexPath = widgetStageAppex(profile);
  mkdirSync(dirname(appexPath), { recursive: true });
  buildAppex(appexPath, {
    identity: identity || resolveSigningIdentity(env),
    keychainPath,
    timestamp,
    env,
  });
  console.log(`[macos-widget] Staged signed ${appexPath}`);
  return appexPath;
}

export function verifyEmbeddedWidget(appBundlePath) {
  const appexPath = join(resolve(appBundlePath), 'Contents/PlugIns/JuejinUsageWidgets.appex');
  if (!existsSync(appexPath)) {
    throw new Error(`Packaged app is missing widget extension: ${appexPath}`);
  }
  run('codesign', ['--verify', '--strict', appexPath]);
  const entitlements = spawnSync('codesign', ['-d', '--entitlements', ':-', appexPath], { encoding: 'utf8' });
  const output = `${entitlements.stdout || ''}${entitlements.stderr || ''}`;
  if (entitlements.status !== 0 || !output.includes('com.apple.security.app-sandbox')) {
    throw new Error(`Widget extension is missing its sandbox entitlements:\n${output}`);
  }
  return appexPath;
}

export function embedWidgetIntoApp(appBundlePath, { register = false } = {}) {
  if (process.platform !== 'darwin') return;
  const resolvedApp = resolve(appBundlePath);
  if (!existsSync(resolvedApp)) {
    throw new Error(`App bundle not found: ${resolvedApp}`);
  }
  const signIdentity = resolveSigningIdentity();
  const pluginsDir = join(resolvedApp, 'Contents/PlugIns');
  mkdirSync(pluginsDir, { recursive: true });
  const appexPath = join(pluginsDir, 'JuejinUsageWidgets.appex');

  buildAppex(appexPath, signIdentity);
  signBundle(resolvedApp, {
    identity: signIdentity,
    keychainPath: null,
    timestamp: false,
    entitlements: existsSync(appEntitlements) ? appEntitlements : null,
  });

  if (register) {
    // Register the containing app and extension with LaunchServices / PlugInKit
    // so it appears immediately in macOS "Edit Widgets" gallery.
    const lsregister =
      '/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister';
    if (existsSync(lsregister)) {
      try {
        run(lsregister, ['-f', resolvedApp]);
      } catch {
        // Non-fatal.
      }
    }
    try {
      run('pluginkit', ['-a', appexPath]);
    } catch {
      // Non-fatal.
    }
  }
  console.log(`[macos-widget] Embedded ${appexPath} (identity: ${signIdentity})`);
}

function createDevHostApp(targetAppPath) {
  const debugBin = join(rootDir, 'src-tauri/target/debug/jusage-desktop-tauri');
  const releaseBin = join(rootDir, 'src-tauri/target/release/jusage-desktop-tauri');
  const sourceBin = existsSync(debugBin) ? debugBin : releaseBin;
  if (!existsSync(sourceBin)) {
    throw new Error('请先构建一次 Tauri 二进制（cargo build 或 pnpm dev:desktop）');
  }
  const contentsDir = join(targetAppPath, 'Contents');
  const macosDir = join(contentsDir, 'MacOS');
  const resourcesDir = join(contentsDir, 'Resources');
  const version = appVersion();
  mkdirSync(macosDir, { recursive: true });
  mkdirSync(resourcesDir, { recursive: true });
  copyFileSync(sourceBin, join(macosDir, 'Juejin Usage'));
  if (existsSync(appIcon)) {
    copyFileSync(appIcon, join(resourcesDir, 'icon.icns'));
  }
  writeFileSync(
    join(contentsDir, 'Info.plist'),
    `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDevelopmentRegion</key>
  <string>zh_CN</string>
  <key>CFBundleDisplayName</key>
  <string>Juejin Usage</string>
  <key>CFBundleExecutable</key>
  <string>Juejin Usage</string>
  <key>CFBundleIconFile</key>
  <string>icon.icns</string>
  <key>CFBundleIdentifier</key>
  <string>com.juejin.tud.desktop</string>
  <key>CFBundleInfoDictionaryVersion</key>
  <string>6.0</string>
  <key>CFBundleName</key>
  <string>Juejin Usage</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>CFBundleShortVersionString</key>
  <string>${version}</string>
  <key>CFBundleVersion</key>
  <string>${version}</string>
  <key>LSMinimumSystemVersion</key>
  <string>12.0</string>
  <key>NSHighResolutionCapable</key>
  <true/>
</dict>
</plist>
`,
  );
  return targetAppPath;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const register = args.includes('--register');
  const devHost = args.includes('--dev-host');
  const explicitApp = args.find((a) => !a.startsWith('--'));

  if (devHost) {
    const target = explicitApp
      ? resolve(explicitApp)
      : join(process.env.HOME || '/tmp', 'Applications', 'Juejin Usage.app');
    mkdirSync(dirname(target), { recursive: true });
    createDevHostApp(target);
    embedWidgetIntoApp(target, { register: true });
  } else if (explicitApp) {
    embedWidgetIntoApp(explicitApp, { register });
  } else {
    const candidates = [
      join(rootDir, 'src-tauri/target/release/bundle/macos/Juejin Usage.app'),
      join(rootDir, 'src-tauri/target/debug/bundle/macos/Juejin Usage.app'),
    ];
    const found = candidates.find((p) => existsSync(p));
    if (!found) {
      console.error('未找到 Juejin Usage.app，请传路径或使用 --dev-host');
      process.exit(1);
    }
    embedWidgetIntoApp(found, { register });
  }
}
