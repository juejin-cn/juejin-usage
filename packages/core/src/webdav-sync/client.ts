import type { WebDavConfig, WebDavTestResult } from './types.js';

export interface WebDavEntry {
  name: string;
  isCollection: boolean;
  etag: string | null;
  lastModified: string | null;
}

const REQUEST_TIMEOUT_MS = 20_000;

const PROPFIND_BODY = `<?xml version="1.0" encoding="utf-8"?>
<d:propfind xmlns:d="DAV:">
  <d:prop>
    <d:resourcetype/>
    <d:getetag/>
    <d:getlastmodified/>
  </d:prop>
</d:propfind>`;

export function isValidWebDavUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw.trim());
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export function normalizeRemotePath(raw: string | undefined | null): string {
  const cleaned = (raw ?? 'tally-usage')
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\/+|\/+$/g, '');
  if (!cleaned) return '';
  return cleaned
    .split('/')
    .map((s) => s.trim())
    .filter((s) => s.length > 0 && s !== '.' && s !== '..')
    .join('/');
}

export function buildWebDavUrl(
  baseUrl: string,
  remotePath: string,
  relativeSegments: string[] = [],
  trailingSlash = false,
): string {
  const parsed = new URL(baseUrl.trim());
  const baseSegments = parsed.pathname
    .split('/')
    .filter((s) => s.length > 0);
  const extraSegments = [
    ...normalizeRemotePath(remotePath)
      .split('/')
      .filter((s) => s.length > 0),
    ...relativeSegments.filter((s) => s.length > 0),
  ].map((s) => encodeURIComponent(s));

  const joined = '/' + [...baseSegments, ...extraSegments].join('/');
  parsed.pathname =
    trailingSlash && !joined.endsWith('/') ? `${joined}/` : joined;
  parsed.search = '';
  parsed.hash = '';
  return parsed.toString();
}

function authHeaders(cfg: Pick<WebDavConfig, 'username' | 'password'>): Record<string, string> {
  const headers: Record<string, string> = {};
  if (cfg.username || cfg.password) {
    const token = Buffer.from(`${cfg.username}:${cfg.password}`, 'utf8').toString('base64');
    headers['Authorization'] = `Basic ${token}`;
  }
  return headers;
}

function decodeXmlEntities(value: string): string {
  return value
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");
}

function normalizePathname(href: string): string {
  let pathname = href.trim();
  if (/^https?:\/\//i.test(pathname)) {
    try {
      pathname = new URL(pathname).pathname;
    } catch {
      // keep raw
    }
  }
  const qIndex = pathname.indexOf('?');
  if (qIndex >= 0) pathname = pathname.slice(0, qIndex);
  try {
    pathname = decodeURIComponent(pathname);
  } catch {
    // keep raw if malformed percent-encoding
  }
  return pathname.replace(/\/+$/, '') || '/';
}

/**
 * Parse a WebDAV 207 Multi-Status XML body into direct child entries of `collectionUrl`.
 */
export function parsePropfindXml(xml: string, collectionUrl: string): WebDavEntry[] {
  const targetPath = normalizePathname(collectionUrl);
  const entries: WebDavEntry[] = [];
  const seen = new Set<string>();

  const responseRe = /<(?:[a-zA-Z0-9_-]+:)?response\b[^>]*>([\s\S]*?)<\/(?:[a-zA-Z0-9_-]+:)?response>/gi;
  let match: RegExpExecArray | null;
  while ((match = responseRe.exec(xml)) !== null) {
    const block = match[1] ?? '';
    const hrefMatch = /<(?:[a-zA-Z0-9_-]+:)?href\b[^>]*>([\s\S]*?)<\/(?:[a-zA-Z0-9_-]+:)?href>/i.exec(block);
    if (!hrefMatch) continue;
    const rawHref = decodeXmlEntities(hrefMatch[1] ?? '');
    const entryPath = normalizePathname(rawHref);
    if (entryPath === targetPath) continue;

    // Only accept direct children of targetPath.
    const prefix = targetPath === '/' ? '/' : `${targetPath}/`;
    if (!entryPath.startsWith(prefix)) continue;
    const remainder = entryPath.slice(prefix.length);
    if (!remainder || remainder.includes('/')) continue;
    if (seen.has(remainder)) continue;
    seen.add(remainder);

    const resTypeMatch =
      /<(?:[a-zA-Z0-9_-]+:)?resourcetype\b[^>]*>([\s\S]*?)<\/(?:[a-zA-Z0-9_-]+:)?resourcetype>/i.exec(
        block,
      );
    const isCollection = Boolean(
      (resTypeMatch && /<(?:[a-zA-Z0-9_-]+:)?collection\b/i.test(resTypeMatch[1] ?? '')) ||
        rawHref.trim().endsWith('/'),
    );
    const etagMatch = /<(?:[a-zA-Z0-9_-]+:)?getetag\b[^>]*>([\s\S]*?)<\/(?:[a-zA-Z0-9_-]+:)?getetag>/i.exec(block);
    const lastModMatch =
      /<(?:[a-zA-Z0-9_-]+:)?getlastmodified\b[^>]*>([\s\S]*?)<\/(?:[a-zA-Z0-9_-]+:)?getlastmodified>/i.exec(
        block,
      );

    entries.push({
      name: remainder,
      isCollection,
      etag: etagMatch ? decodeXmlEntities((etagMatch[1] ?? '').trim()) || null : null,
      lastModified: lastModMatch ? decodeXmlEntities((lastModMatch[1] ?? '').trim()) || null : null,
    });
  }

  return entries;
}

export async function testWebDavConnection(
  cfg: Pick<WebDavConfig, 'url' | 'remotePath' | 'username' | 'password'>,
  fetchFn: typeof fetch = fetch,
): Promise<WebDavTestResult> {
  if (!cfg.url.trim() || !isValidWebDavUrl(cfg.url)) {
    return { ok: false, message: '请输入有效的 http:// 或 https:// WebDAV 地址' };
  }

  const rootUrl = buildWebDavUrl(cfg.url, '', [], true);
  const targetUrl = buildWebDavUrl(cfg.url, cfg.remotePath, [], true);

  try {
    const res = await fetchFn(targetUrl, {
      method: 'PROPFIND',
      headers: {
        ...authHeaders(cfg),
        Depth: '0',
        'Content-Type': 'application/xml; charset=utf-8',
      },
      body: PROPFIND_BODY,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });

    if (res.status === 207 || res.status === 200) {
      return {
        ok: true,
        status: res.status,
        directoryExists: true,
        message: '连接成功，目标目录可正常访问',
      };
    }

    if (res.status === 401 || res.status === 403) {
      return {
        ok: false,
        status: res.status,
        message: `认证失败（HTTP ${res.status}），请检查用户名与密码（坚果云需使用应用专用密码）`,
      };
    }

    if (res.status === 404 && targetUrl !== rootUrl) {
      // Check whether the endpoint root itself is reachable and authenticated.
      const rootRes = await fetchFn(rootUrl, {
        method: 'PROPFIND',
        headers: {
          ...authHeaders(cfg),
          Depth: '0',
          'Content-Type': 'application/xml; charset=utf-8',
        },
        body: PROPFIND_BODY,
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      if (rootRes.status === 207 || rootRes.status === 200) {
        return {
          ok: true,
          status: rootRes.status,
          directoryExists: false,
          message: '连接成功，同步目录尚不存在，首次同步时将自动创建',
        };
      }
      if (rootRes.status === 401 || rootRes.status === 403) {
        return {
          ok: false,
          status: rootRes.status,
          message: `认证失败（HTTP ${rootRes.status}），请检查用户名与密码`,
        };
      }
      return {
        ok: false,
        status: rootRes.status,
        message: `WebDAV 根目录访问失败（HTTP ${rootRes.status}）`,
      };
    }

    return {
      ok: false,
      status: res.status,
      message: `WebDAV 服务返回异常状态（HTTP ${res.status}）`,
    };
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      message: `无法连接 WebDAV 服务器：${detail}`,
    };
  }
}

export async function ensureWebDavDirectory(
  cfg: Pick<WebDavConfig, 'url' | 'remotePath' | 'username' | 'password'>,
  relativeSegments: string[] = [],
  fetchFn: typeof fetch = fetch,
): Promise<void> {
  const allSegments = [
    ...normalizeRemotePath(cfg.remotePath)
      .split('/')
      .filter((s) => s.length > 0),
    ...relativeSegments.filter((s) => s.length > 0),
  ];

  const built: string[] = [];
  for (const seg of allSegments) {
    built.push(seg);
    const url = buildWebDavUrl(cfg.url, '', built, true);
    const res = await fetchFn(url, {
      method: 'MKCOL',
      headers: authHeaders(cfg),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    // 201 Created, 405 Method Not Allowed (already exists), 301/302/409 (exists on some servers)
    if (res.status === 201 || res.status === 200 || res.status === 204 || res.status === 405 || res.status === 301) {
      continue;
    }
    if (res.status === 401 || res.status === 403) {
      throw new Error(`WebDAV 认证失败（HTTP ${res.status}）`);
    }
    if (res.status === 409) {
      // Verify if directory already exists via PROPFIND Depth: 0
      const check = await fetchFn(url, {
        method: 'PROPFIND',
        headers: {
          ...authHeaders(cfg),
          Depth: '0',
          'Content-Type': 'application/xml; charset=utf-8',
        },
        body: PROPFIND_BODY,
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      if (check.status === 207 || check.status === 200) continue;
    }
    throw new Error(`创建 WebDAV 目录 ${built.join('/')} 失败（HTTP ${res.status}）`);
  }
}

export async function listWebDavDirectory(
  cfg: Pick<WebDavConfig, 'url' | 'remotePath' | 'username' | 'password'>,
  relativeSegments: string[] = [],
  fetchFn: typeof fetch = fetch,
): Promise<WebDavEntry[]> {
  const url = buildWebDavUrl(cfg.url, cfg.remotePath, relativeSegments, true);
  const res = await fetchFn(url, {
    method: 'PROPFIND',
    headers: {
      ...authHeaders(cfg),
      Depth: '1',
      'Content-Type': 'application/xml; charset=utf-8',
    },
    body: PROPFIND_BODY,
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (res.status === 404) return [];
  if (res.status === 401 || res.status === 403) {
    throw new Error(`WebDAV 认证失败（HTTP ${res.status}）`);
  }
  if (res.status !== 207 && res.status !== 200) {
    throw new Error(`列举 WebDAV 目录失败（HTTP ${res.status}）`);
  }
  const xml = await res.text();
  return parsePropfindXml(xml, url);
}

export async function getWebDavText(
  cfg: Pick<WebDavConfig, 'url' | 'remotePath' | 'username' | 'password'>,
  relativeSegments: string[],
  fetchFn: typeof fetch = fetch,
): Promise<{ status: number; text: string | null; etag: string | null }> {
  const url = buildWebDavUrl(cfg.url, cfg.remotePath, relativeSegments, false);
  const res = await fetchFn(url, {
    method: 'GET',
    headers: authHeaders(cfg),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (res.status === 404) {
    return { status: 404, text: null, etag: null };
  }
  if (res.status === 401 || res.status === 403) {
    throw new Error(`WebDAV 认证失败（HTTP ${res.status}）`);
  }
  if (!res.ok) {
    throw new Error(`下载 WebDAV 文件 ${relativeSegments.join('/')} 失败（HTTP ${res.status}）`);
  }
  return {
    status: res.status,
    text: await res.text(),
    etag: res.headers.get('etag'),
  };
}

export async function putWebDavText(
  cfg: Pick<WebDavConfig, 'url' | 'remotePath' | 'username' | 'password'>,
  relativeSegments: string[],
  content: string,
  contentType = 'application/json; charset=utf-8',
  fetchFn: typeof fetch = fetch,
): Promise<void> {
  const url = buildWebDavUrl(cfg.url, cfg.remotePath, relativeSegments, false);
  const res = await fetchFn(url, {
    method: 'PUT',
    headers: {
      ...authHeaders(cfg),
      'Content-Type': contentType,
    },
    body: content,
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (res.status === 401 || res.status === 403) {
    throw new Error(`WebDAV 认证失败（HTTP ${res.status}）`);
  }
  if (!res.ok) {
    throw new Error(`上传 WebDAV 文件 ${relativeSegments.join('/')} 失败（HTTP ${res.status}）`);
  }
}
