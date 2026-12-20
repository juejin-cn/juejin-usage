import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = fileURLToPath(new URL('..', import.meta.url));
const widgetSrcDir = join(rootDir, 'src-tauri/macos-widget');
const swiftFile = join(widgetSrcDir, 'JuejinUsageWidgets.swift');
const infoPlist = join(widgetSrcDir, 'Info.plist');
const widgetEntitlements = join(widgetSrcDir, 'JuejinUsageWidgets.entitlements');
const appEntitlements = join(rootDir, 'src-tauri/entitlements.mac.plist');
const appIcon = join(rootDir, 'src-tauri/icons/icon.icns');

function run(cmd, args, opts = {}) {
  return execFileSync(cmd, args, { stdio: 'inherit', ...opts });
}

function runText(cmd, args) {
  return execFileSync(cmd, args, { encoding: 'utf8' }).trim();
}

function resolveSigningIdentity() {
  if (process.env.APPLE_SIGNING_IDENTITY) {
    return process.env.APPLE_SIGNING_IDENTITY;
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

export function buildAppex(outputAppexDir, signIdentity = resolveSigningIdentity()) {
  if (process.platform !== 'darwin') return null;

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

  copyFileSync(infoPlist, join(contentsDir, 'Info.plist'));
  if (existsSync(appIcon)) {
    copyFileSync(appIcon, join(resourcesDir, 'AppIcon.icns'));
  }

  const signArgs = [
    '--force',
    '--entitlements',
    widgetEntitlements,
    '--sign',
    signIdentity,
  ];
  if (signIdentity !== '-') {
    signArgs.push('--options', 'runtime', '--timestamp=none');
  }
  signArgs.push(outputAppexDir);
  run('codesign', signArgs);
  return outputAppexDir;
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

  const appSignArgs = ['--force', '--sign', signIdentity];
  if (existsSync(appEntitlements)) {
    appSignArgs.push('--entitlements', appEntitlements);
  }
  if (signIdentity !== '-') {
    appSignArgs.push('--options', 'runtime', '--timestamp=none');
  }
  appSignArgs.push(resolvedApp);
  run('codesign', appSignArgs);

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
  <string>1.3.0</string>
  <key>CFBundleVersion</key>
  <string>1</string>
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
