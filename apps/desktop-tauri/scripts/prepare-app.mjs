import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { syncVersion } from './sync-version.mjs';
import { stageIcons } from './stage-icons.mjs';
import { stagePet } from './stage-pet.mjs';
import { resolveNodeBinary } from './resolve-node.mjs';
import { desktopNodeVersion } from './stage-node-app.mjs';
import { stageNodeApp } from './stage-node-app.mjs';

const root = fileURLToPath(new URL('../../..', import.meta.url));
const app = fileURLToPath(new URL('..', import.meta.url));
/** HMR (`tauri.dev.conf.json`) skips the dashboard Vite production build. */
const hmrDev = process.argv.includes('--dev');

// Resolve before expensive builds so network/runtime failures surface early.
process.env.TUD_NODE_BIN = resolveNodeBinary(desktopNodeVersion);
const version = syncVersion(app);
stageIcons();
// pnpm may be installed as a JS CLI or a standalone native executable.
const pnpmCli = process.env.npm_execpath;
if (!pnpmCli) throw new Error('Run this script with pnpm prepare:app');

const runPnpm = (filter, script) => {
  execFileSync(
    /\.[cm]?js$/.test(pnpmCli) ? process.execPath : pnpmCli,
    [...(/\.[cm]?js$/.test(pnpmCli) ? [pnpmCli] : []), '--filter', filter, script],
    {
      cwd: root,
      stdio: 'inherit',
      env: {
        ...process.env,
        PUBLIC_PATH: '/',
        VITE_BASE: '/',
        VITE_ROUTER_BASE: '/',
        VITE_API_TARGET: 'cli',
        VITE_TAURI_VERSION: version,
      },
    },
  );
};

// Sidecar always needs Core + host. Dashboard Vite build is only for the
// embedded frontendDist / release path — HMR serves the SPA from Vite instead.
runPnpm('@juejin-opensource/jusage-core', 'build');
runPnpm('@juejin-opensource/jusage-desktop-tauri', 'build');

const ui = join(app, 'dist/ui');
if (hmrDev) {
  mkdirSync(ui, { recursive: true });
  stagePet(ui);
  console.log('[prepare:app] HMR mode: skipped dashboard vite build; staged pet into dist/ui');
} else {
  runPnpm('@juejin-opensource/jusage-dashboard', 'build');
  rmSync(ui, { recursive: true, force: true });
  cpSync(join(root, 'packages/dashboard/dist'), ui, { recursive: true });
  // Root-relative assets resolve against the custom-protocol origin. Router uses
  // /dashboard; the bridge normalizes /index.html before React starts.
  const html = join(ui, 'index.html');
  writeFileSync(
    html,
    readFileSync(html, 'utf8').replace('<title>AI Usage Dashboard</title>', '<title>Juejin Usage</title>'),
  );
  stagePet(ui);
}

stageNodeApp();
