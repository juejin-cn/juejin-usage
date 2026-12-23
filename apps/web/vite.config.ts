import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, loadEnv, type Connect, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { tanstackRouter } from '@tanstack/router-plugin/vite';
import pkg from './package.json';

const dashboard = fileURLToPath(new URL('../../packages/dashboard/', import.meta.url));
const webPublic = fileURLToPath(new URL('./public', import.meta.url));
const publicApi = 'https://api.juejin.cn/aiusage_api';

function collectFiles(rootDir: string, dir = rootDir): string[] {
  if (!fs.existsSync(dir)) return [];
  const results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectFiles(rootDir, fullPath));
    } else if (entry.isFile()) {
      results.push(fullPath);
    }
  }
  return results;
}

function normalizeMountPrefix(raw: string): string {
  try {
    const pathname = /^https?:\/\//i.test(raw) ? new URL(raw).pathname : raw;
    const trimmed = pathname.replace(/\/+$/, '');
    return trimmed === '/' ? '' : trimmed;
  } catch {
    return '/aiusage';
  }
}

function resolveWebStaticHtml(urlPath: string, mountPrefix: string): string | null {
  let pathname: string;
  try {
    pathname = decodeURIComponent(urlPath.split(/[?#]/)[0] || '/');
  } catch {
    return null;
  }
  if (mountPrefix) {
    if (pathname === mountPrefix) {
      pathname = '/';
    } else if (pathname.startsWith(`${mountPrefix}/`)) {
      pathname = pathname.slice(mountPrefix.length);
    } else {
      return null;
    }
  }
  const rel = pathname.replace(/^\/+|\/+$/g, '');
  if (!rel) return null;

  const candidates = rel.endsWith('.html')
    ? [path.resolve(webPublic, rel)]
    : [path.resolve(webPublic, rel, 'index.html')];

  for (const candidate of candidates) {
    const relative = path.relative(webPublic, candidate);
    if (relative.startsWith('..') || path.isAbsolute(relative)) continue;
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      return candidate;
    }
  }
  return null;
}

function createStaticHtmlMiddleware(mountPrefix: string): Connect.NextHandleFunction {
  return (req, res, next) => {
    if ((req.method !== 'GET' && req.method !== 'HEAD') || !req.url) {
      next();
      return;
    }
    const htmlFile = resolveWebStaticHtml(req.url, mountPrefix);
    if (!htmlFile) {
      next();
      return;
    }
    const html = fs.readFileSync(htmlFile);
    res.statusCode = 200;
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.end(req.method === 'HEAD' ? undefined : html);
  };
}

function webStaticPagesPlugin(mountPrefix: string): Plugin {
  return {
    name: 'web-static-pages',
    configureServer(server) {
      server.middlewares.use(createStaticHtmlMiddleware(mountPrefix));
    },
    configurePreviewServer(server) {
      server.middlewares.use(createStaticHtmlMiddleware(mountPrefix));
    },
    generateBundle() {
      for (const fullPath of collectFiles(webPublic)) {
        const fileName = path.relative(webPublic, fullPath).split(path.sep).join('/');
        this.emitFile({
          type: 'asset',
          fileName,
          source: fs.readFileSync(fullPath),
        });
      }
    },
  };
}

export default defineConfig(({ mode, command }) => {
  const env = loadEnv(mode, process.cwd(), '');
  const base = env.PUBLIC_PATH || env.VITE_BASE || '/aiusage/';
  const routerBase = env.VITE_ROUTER_BASE || '/aiusage/';
  const mountPrefix = normalizeMountPrefix(routerBase || base);
  const proxy = command === 'serve' && env.DEV_API_PROXY;
  const proxyPath = base.replace(/\/$/, '') + '/api';
  return {
    base,
    publicDir: dashboard + 'public',
    plugins: [
      webStaticPagesPlugin(mountPrefix),
      tanstackRouter({ target: 'react', autoCodeSplitting: true }),
      react(),
      tailwindcss(),
    ],
    define: {
      __APP_VERSION__: JSON.stringify(pkg.version),
      'import.meta.env.VITE_API_TARGET': JSON.stringify('server'),
      'import.meta.env.VITE_ROUTER_BASE': JSON.stringify(routerBase),
      'import.meta.env.VITE_API_BASE': JSON.stringify(proxy ? proxyPath : env.VITE_API_BASE ?? publicApi),
    },
    resolve: {
      alias: {
        '@gravity-ui/icons': fileURLToPath(new URL('./src/components/ui/shared-icons.ts', import.meta.url)),
        'lucide-react': fileURLToPath(new URL('./src/components/ui/shared-icons.ts', import.meta.url)),
        '@/components/DeviceFilterChromeAction': fileURLToPath(new URL('./src/components/DeviceFilterChromeAction.tsx', import.meta.url)),
        '@/components/UsageCard': fileURLToPath(new URL('./src/components/UsageCard.tsx', import.meta.url)),
        '@web': fileURLToPath(new URL('./src', import.meta.url)),
        '@': dashboard + 'src',
      },
    },
    server: {
      port: 5194,
      proxy: proxy ? { [proxyPath + '/']: {
        target: ['1', 'true'].includes(proxy) ? publicApi : proxy,
        changeOrigin: true,
        rewrite: path => path.slice(proxyPath.length),
      } } : undefined,
    },
  };
});
