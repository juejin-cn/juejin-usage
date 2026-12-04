import { defineConfig, loadEnv, type Plugin, type ProxyOptions } from 'vite';
import react from '@vitejs/plugin-react';
import { tanstackRouter } from '@tanstack/router-plugin/vite';
import tailwindcss from '@tailwindcss/vite';
import { createReadStream, existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const pkg = JSON.parse(
  readFileSync(fileURLToPath(new URL('./package.json', import.meta.url)), 'utf8'),
) as { version: string };

const rootDir = path.dirname(fileURLToPath(import.meta.url));

/**
 * Vite `base` — asset URLs in built HTML/JS only.
 * SPA route prefix is `VITE_ROUTER_BASE` (see src/router.tsx).
 *
 * Priority (first non-empty wins):
 *   1. `PUBLIC_PATH` — CDN override (absolute URL); not set by npm scripts
 *   2. `VITE_BASE` — from `build` (CLI `/`)
 *   3. `/`
 */
function resolveAssetBase(raw: string | undefined): string {
  const value = (raw ?? '/').trim() || '/';
  if (value === '/') return '/';
  return value.endsWith('/') ? value : `${value}/`;
}

function pickAssetBase(env: Record<string, string>): string {
  return resolveAssetBase(env.PUBLIC_PATH || env.VITE_BASE);
}

const DEFAULT_DEV_API_PROXY = 'https://api.juejin.cn/aiusage_api';

function resolveDevApiProxy(raw: string | undefined): string | undefined {
  const value = (raw ?? '').trim();
  if (!value) return undefined;
  if (value === '1' || value.toLowerCase() === 'true') return DEFAULT_DEV_API_PROXY;
  return value.replace(/\/$/, '');
}

function buildProxy(
  apiTarget: string,
  devApiProxy: string | undefined,
): Record<string, string | ProxyOptions> | undefined {
  if (apiTarget === 'cli') {
    return {
      '/functions': 'http://127.0.0.1:8452',
      '/health': 'http://127.0.0.1:8452',
    };
  }
  if (devApiProxy) {
    // Browser hits same-origin `/api/functions/tud-*`; Vite forwards to the public API root.
    return {
      '/api': {
        target: devApiProxy,
        changeOrigin: true,
        rewrite: (p: string) => p.replace(/^\/api/, ''),
      },
    };
  }
  // No Vite proxy: use Whistle / Charles to reverse-proxy juejin.cn.
  return undefined;
}

/**
 * Tauri HMR points every window (including pet) at the dashboard Vite server.
 * Pet assets live in `apps/desktop-tauri/dist/ui` after `prepare:app:dev` / `stagePet`,
 * so serve them here instead of falling through to the SPA "Not Found" page.
 */
function tauriPetDevAssets(enabled: boolean): Plugin {
  const uiRoot = path.resolve(rootDir, '../../apps/desktop-tauri/dist/ui');
  const mimeByExt: Record<string, string> = {
    '.css': 'text/css; charset=utf-8',
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.mjs': 'text/javascript; charset=utf-8',
    '.webp': 'image/webp',
    '.woff2': 'font/woff2',
  };
  const petPath =
    /^\/(?:pet(?:\.html|\.js|\.css|-[\w.-]+\.(?:js|mjs|woff2))?|desktop-pet(?:\.css|-[\w.-]+\.js)?|dashboard-range\.js|pets\/[\w.-]+\.webp)$/;

  return {
    name: 'tauri-pet-dev-assets',
    configureServer(server) {
      if (!enabled) return;
      server.middlewares.use((req, res, next) => {
        const urlPath = (req.url ?? '').split('?')[0] ?? '';
        if (!petPath.test(urlPath)) {
          next();
          return;
        }
        const filePath = path.resolve(uiRoot, `.${urlPath}`);
        const relative = path.relative(uiRoot, filePath);
        if (
          relative.startsWith('..') ||
          path.isAbsolute(relative) ||
          !existsSync(filePath) ||
          !statSync(filePath).isFile()
        ) {
          next();
          return;
        }
        res.statusCode = 200;
        res.setHeader('Content-Type', mimeByExt[path.extname(filePath)] ?? 'application/octet-stream');
        createReadStream(filePath).pipe(res);
      });
    },
  };
}

export default defineConfig(({ mode }) => {
  // loadEnv merges `.env*` under process.env (existing keys win).
  const env = loadEnv(mode, rootDir, '');
  const apiTarget = env.VITE_API_TARGET || 'cli';
  const apiBase = env.VITE_API_BASE || '';
  const devApiProxy = resolveDevApiProxy(env.DEV_API_PROXY);
  const tauriVersion = env.VITE_TAURI_VERSION || process.env.VITE_TAURI_VERSION || '';

  return {
    base: pickAssetBase(env),
    define: {
      __APP_VERSION__: JSON.stringify(tauriVersion || pkg.version),
      'import.meta.env.VITE_API_BASE': JSON.stringify(apiBase),
    },
    plugins: [
      tauriPetDevAssets(Boolean(tauriVersion)),
      tanstackRouter({
        target: 'react',
        autoCodeSplitting: true,
      }),
      react(),
      tailwindcss(),
    ],
    resolve: {
      alias: {
        '@': path.resolve(rootDir, './src'),
        // cards:build / cards:watch write src; point dashboard at src so local
        // catalog + preview update without a full jusage-core tsc.
        '@juejin-opensource/jusage-core/usage-cards': path.resolve(
          rootDir,
          '../core/src/usage-cards.ts',
        ),
      },
    },
    server: {
      port: 5194,
      proxy: buildProxy(apiTarget, devApiProxy),
    },
    build: {
      outDir: 'dist',
      // The native shell cannot open the server-only install guide or support
      // overlay. Brand icons are module imports; public contains only web assets.
      copyPublicDir: !tauriVersion,
      emptyOutDir: true,
    },
  };
});
