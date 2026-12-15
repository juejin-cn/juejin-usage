/**
 * Proxy-aware transport for subscription readers.
 *
 * The CLI and the Tauri Node sidecar both run outside Chromium, so plain
 * `globalThis.fetch` ignores the system proxy configuration: on macOS a proxy
 * enabled in System Settings (or launched from Finder without shell env vars)
 * never reaches `fetch`, and Codex/Claude quota cards report a network error.
 *
 * This module resolves an outbound proxy from `HTTPS_PROXY` / `HTTP_PROXY` /
 * `ALL_PROXY` (honouring `NO_PROXY`), falling back to `scutil --proxy` on
 * macOS, and performs the request through that proxy with Node's http/https
 * clients (CONNECT tunnel for https, absolute-form for http). No extra
 * dependency and TLS verification stays on.
 *
 * Limits: Windows/macOS PAC (auto-config) only proxies are not evaluated, and
 * SOCKS proxies are not supported — those keep the direct connection.
 */
import { execFile } from 'node:child_process';
import { request as httpRequest, type ClientRequestArgs, type IncomingMessage } from 'node:http';
import { Agent as HttpsAgent, request as httpsRequest } from 'node:https';
import { connect as netConnect, type Socket } from 'node:net';
import { Readable, type Duplex } from 'node:stream';
import { connect as tlsConnect, type ConnectionOptions } from 'node:tls';
import { setSubscriptionFetch } from './transport.js';

export interface ResolvedProxy {
  url: URL;
  source: 'env' | 'macos-system';
}

const PROXY_CACHE_TTL_MS = 60_000;

/**
 * Accept `host:port`, `http://host:port` and `http://user:pass@host:port`.
 * SOCKS proxies are rejected: they need a dedicated client, and silently
 * falling back would hide a misconfiguration.
 */
export function parseProxyValue(raw: string | null | undefined): URL | null {
  const value = raw?.trim();
  if (!value) return null;
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(value) ? value : `http://${value}`;
  let url: URL;
  try {
    url = new URL(withScheme);
  } catch {
    return null;
  }
  if (!url.hostname) return null;
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  return url;
}

function envValue(env: NodeJS.ProcessEnv, keys: readonly string[]): string | undefined {
  for (const key of keys) {
    const value = env[key];
    if (value && value.trim()) return value;
  }
  return undefined;
}

export function parseNoProxy(raw: string | null | undefined): string[] {
  if (!raw) return [];
  return raw
    .split(/[,\s]+/)
    .map((entry) => entry.trim().toLowerCase())
    .filter(Boolean);
}

/** `NO_PROXY` matching for the cases a quota request can hit. */
export function shouldBypassProxy(host: string, port: string | number | undefined, noProxy: readonly string[]): boolean {
  if (noProxy.length === 0) return false;
  const target = host.toLowerCase();
  for (const raw of noProxy) {
    if (raw === '*') return true;
    const entry = raw.replace(/^\./, '');
    const [entryHost, entryPort] = entry.split(':');
    if (entryPort && String(port ?? '') !== entryPort) continue;
    if (!entryHost) continue;
    if (target === entryHost || target.endsWith(`.${entryHost}`)) return true;
  }
  return false;
}

/** Environment proxy for one target scheme, if any. */
export function proxyFromEnv(env: NodeJS.ProcessEnv, scheme: 'http:' | 'https:', host: string, port?: string | number): URL | null {
  const noProxy = parseNoProxy(envValue(env, ['NO_PROXY', 'no_proxy']));
  if (shouldBypassProxy(host, port, noProxy)) return null;
  const keys = scheme === 'https:'
    ? ['HTTPS_PROXY', 'https_proxy', 'ALL_PROXY', 'all_proxy']
    : ['HTTP_PROXY', 'http_proxy', 'ALL_PROXY', 'all_proxy'];
  return parseProxyValue(envValue(env, keys));
}

interface ScutilProxyFields {
  [key: string]: string;
}

/** Parse `scutil --proxy` output (macOS System Settings → Network → Proxies). */
export function parseScutilProxy(output: string): URL | null {
  const fields: ScutilProxyFields = {};
  for (const line of output.split(/\r?\n/)) {
    const match = /^\s*([A-Za-z0-9]+)\s*:\s*(.+?)\s*$/.exec(line);
    if (!match) continue;
    fields[match[1]] = match[2].replace(/^"(.*)"$/, '$1');
  }
  const enabled = (key: string) => fields[key] === '1';
  const host = (key: string) => {
    const value = fields[key]?.trim();
    return value && value !== '0' ? value : null;
  };
  const port = (key: string) => {
    const value = fields[key]?.trim();
    return value && /^\d+$/.test(value) ? value : '80';
  };
  if (enabled('HTTPSEnable') && host('HTTPSProxy')) {
    return parseProxyValue(`http://${host('HTTPSProxy')}:${port('HTTPSPort')}`);
  }
  if (enabled('HTTPEnable') && host('HTTPProxy')) {
    return parseProxyValue(`http://${host('HTTPProxy')}:${port('HTTPPort')}`);
  }
  return null;
}

function readScutilProxy(): Promise<string | null> {
  if (process.platform !== 'darwin') return Promise.resolve(null);
  return new Promise((resolve) => {
    execFile('scutil', ['--proxy'], { timeout: 2_000 }, (error, stdout) => {
      resolve(error ? null : stdout);
    });
  });
}

let cachedSystem: { at: number; value: URL | null } | null = null;

/** Test seam: forget cached proxy lookups. */
export function resetProxyCache(): void {
  cachedSystem = null;
}

async function resolveSystemProxy(ttlMs: number): Promise<URL | null> {
  const now = Date.now();
  if (cachedSystem && now - cachedSystem.at < ttlMs) return cachedSystem.value;
  const output = await readScutilProxy();
  const value = output ? parseScutilProxy(output) : null;
  cachedSystem = { at: now, value };
  return value;
}

export interface ResolveProxyOptions {
  env?: NodeJS.ProcessEnv;
  host: string;
  port?: string | number;
  scheme: 'http:' | 'https:';
  ttlMs?: number;
}

/** Env first (CI / developer shells), then the macOS system proxy. */
export async function resolveProxy(options: ResolveProxyOptions): Promise<ResolvedProxy | null> {
  const env = options.env ?? process.env;
  const fromEnv = proxyFromEnv(env, options.scheme, options.host, options.port);
  if (fromEnv) return { url: fromEnv, source: 'env' };
  const system = await resolveSystemProxy(options.ttlMs ?? PROXY_CACHE_TTL_MS);
  return system ? { url: system, source: 'macos-system' } : null;
}

export interface ProxyFetchOptions {
  /** Override proxy resolution (tests, or a host that already resolved one). */
  resolve?: (url: URL) => Promise<URL | null>;
  /** Used when no proxy applies (defaults to `globalThis.fetch`). */
  direct?: typeof fetch;
  timeoutMs?: number;
  env?: NodeJS.ProcessEnv;
}

class ProxyTunnelError extends Error {
  constructor(message: string, readonly code: string) {
    super(message);
    this.name = 'ProxyTunnelError';
  }
}

function proxyPort(proxy: URL): number {
  if (proxy.port) return Number(proxy.port);
  return proxy.protocol === 'https:' ? 443 : 80;
}

function proxyAuthorization(proxy: URL): string | null {
  if (!proxy.username) return null;
  const credentials = `${decodeURIComponent(proxy.username)}:${decodeURIComponent(proxy.password)}`;
  return `Basic ${Buffer.from(credentials).toString('base64')}`;
}

/** Open a CONNECT tunnel through the proxy and return a TLS socket to `host`. */
function openTunnel(proxy: URL, host: string, port: number, timeoutMs: number, servername = host): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const settle = (error: Error) => {
      socket.destroy();
      reject(error);
    };
    const socket: Socket = proxy.protocol === 'https:'
      ? tlsConnect({ host: proxy.hostname, port: proxyPort(proxy), servername: proxy.hostname })
      : netConnect({ host: proxy.hostname, port: proxyPort(proxy) });
    socket.setTimeout(timeoutMs, () => settle(new ProxyTunnelError('proxy connect timed out', 'ETIMEDOUT')));

    const onConnect = () => {
      const auth = proxyAuthorization(proxy);
      const lines = [
        `CONNECT ${host}:${port} HTTP/1.1`,
        `Host: ${host}:${port}`,
        ...(auth ? [`Proxy-Authorization: ${auth}`] : []),
        '',
        '',
      ];
      socket.write(lines.join('\r\n'));
      socket.on('data', onData);
    };

    let buffer = '';
    const onData = (chunk: Buffer) => {
      buffer += chunk.toString('latin1');
      const headerEnd = buffer.indexOf('\r\n\r\n');
      if (headerEnd === -1) {
        if (buffer.length > 16_384) settle(new ProxyTunnelError('proxy response too large', 'EPROTO'));
        return;
      }
      socket.off('data', onData);
      const statusLine = buffer.slice(0, buffer.indexOf('\r\n'));
      const match = /^HTTP\/1\.[01]\s+(\d{3})/.exec(statusLine);
      const status = match ? Number(match[1]) : 0;
      if (status !== 200) {
        settle(new ProxyTunnelError(`proxy CONNECT rejected with ${status || 'no status'}`, 'PROXY_CONNECT_FAILED'));
        return;
      }
      socket.setTimeout(0);
      const secure = tlsConnect({ socket, servername } as ConnectionOptions);
      secure.once('secureConnect', () => resolve(secure));
      secure.once('error', (error) => reject(error));
    };

    socket.once(proxy.protocol === 'https:' ? 'secureConnect' : 'connect', onConnect);
    socket.once('error', reject);
  });
}

function toHeaders(init: RequestInit): Headers {
  return new Headers(init.headers);
}

function requestBody(init: RequestInit): Buffer | null {
  const body = init.body;
  if (body === undefined || body === null) return null;
  if (typeof body === 'string') return Buffer.from(body);
  if (body instanceof URLSearchParams) return Buffer.from(body.toString());
  if (body instanceof ArrayBuffer) return Buffer.from(body);
  if (ArrayBuffer.isView(body)) return Buffer.from(body.buffer, body.byteOffset, body.byteLength);
  throw new TypeError('proxy transport only supports string, URLSearchParams and Buffer bodies');
}

function fromIncoming(response: IncomingMessage): Response {
  const headers = new Headers();
  for (let i = 0; i < response.rawHeaders.length; i += 2) {
    const name = response.rawHeaders[i];
    // `fetch` never exposes these to script; keep the response shape honest.
    // Content-Encoding stays: this transport does not advertise gzip, so a
    // body is passed through exactly as the origin sent it.
    if (/^(connection|transfer-encoding|keep-alive|proxy-connection|upgrade)$/i.test(name)) continue;
    headers.append(name, response.rawHeaders[i + 1]);
  }
  const body = Readable.toWeb(response) as unknown as ReadableStream<Uint8Array>;
  return new Response(body, {
    status: response.statusCode ?? 502,
    statusText: response.statusMessage ?? '',
    headers,
  });
}

/**
 * Subscription readers all pass `redirect: 'error'`; other redirect modes are
 * returned as-is rather than followed, so a 3xx can never be mistaken for a
 * fresh quota payload.
 */
function assertNotRedirect(response: Response, init: RequestInit): void {
  if (init.redirect !== 'error') return;
  if (![301, 302, 303, 307, 308].includes(response.status)) return;
  throw new TypeError('fetch failed: unexpected redirect');
}

/**
 * Hands `https.request` a socket that was already tunnelled through the proxy.
 * `http.Agent` ignores `options.createConnection`, so the tunnel lives in an
 * agent instead of a request option.
 */
class TunnelAgent extends HttpsAgent {
  constructor(private readonly openTunnelSocket: () => Promise<Socket>) {
    super({ keepAlive: false, maxSockets: 1 });
  }

  override createConnection(
    _options: ClientRequestArgs,
    callback?: (error: Error | null, socket: Duplex) => void,
  ): Duplex | null | undefined {
    this.openTunnelSocket().then(
      (socket) => callback?.(null, socket),
      (error: Error) => callback?.(error, undefined as unknown as Duplex),
    );
    // The agent treats a returned socket synchronously; the callback delivers it instead.
    return undefined;
  }
}

function sendThroughTunnel(url: URL, init: RequestInit, headers: Headers, body: Buffer | null, proxy: URL, timeoutMs: number): Promise<Response> {
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const port = Number(url.port || 443);
  const agent = new TunnelAgent(() => openTunnel(proxy, host, port, timeoutMs));
  return new Promise<Response>((resolve, reject) => {
    const request = httpsRequest({
      method: (init.method ?? 'GET').toUpperCase(),
      path: `${url.pathname}${url.search}`,
      headers: Object.fromEntries(headers.entries()),
      agent,
      host,
      port,
      servername: host,
    }, (response) => {
      const result = fromIncoming(response);
      try {
        assertNotRedirect(result, init);
      } catch (error) {
        response.destroy();
        reject(error);
        return;
      }
      resolve(result);
    });
    request.setTimeout(timeoutMs, () => request.destroy(new ProxyTunnelError('request timed out', 'ETIMEDOUT')));
    request.on('error', reject);
    request.on('close', () => agent.destroy());
    wireAbort(request, init.signal, reject);
    if (body) request.write(body);
    request.end();
  });
}

function sendThroughHttpProxy(url: URL, init: RequestInit, headers: Headers, body: Buffer | null, proxy: URL, timeoutMs: number): Promise<Response> {
  return new Promise<Response>((resolve, reject) => {
    headers.set('host', url.host);
    const auth = proxyAuthorization(proxy);
    if (auth) headers.set('proxy-authorization', auth);
    const request = httpRequest({
      host: proxy.hostname,
      port: proxyPort(proxy),
      method: (init.method ?? 'GET').toUpperCase(),
      path: url.href,
      headers: Object.fromEntries(headers.entries()),
    }, (response) => {
      const result = fromIncoming(response);
      try {
        assertNotRedirect(result, init);
      } catch (error) {
        response.destroy();
        reject(error);
        return;
      }
      resolve(result);
    });
    request.setTimeout(timeoutMs, () => request.destroy(new ProxyTunnelError('request timed out', 'ETIMEDOUT')));
    request.on('error', reject);
    wireAbort(request, init.signal, reject);
    if (body) request.write(body);
    request.end();
  });
}

function wireAbort(request: { destroy: (error?: Error) => void }, signal: AbortSignal | null | undefined, reject: (error: unknown) => void): void {
  if (!signal) return;
  const abort = () => {
    const error = signal.reason instanceof Error ? signal.reason : new DOMException('The operation was aborted', 'AbortError');
    request.destroy(error);
    reject(error);
  };
  if (signal.aborted) abort();
  else signal.addEventListener('abort', abort, { once: true });
}

/**
 * `fetch` that honours the system proxy. Requests that no proxy applies to are
 * delegated to `direct` (Node's `globalThis.fetch`), so direct behaviour stays
 * byte-for-byte identical.
 */
export function createProxySubscriptionFetch(options: ProxyFetchOptions = {}): typeof fetch {
  const direct = options.direct ?? ((...args: Parameters<typeof fetch>) => globalThis.fetch(...args));
  const timeoutMs = options.timeoutMs ?? 20_000;
  const resolve = options.resolve ?? (async (url: URL) => {
    const resolved = await resolveProxy({
      env: options.env,
      host: url.hostname,
      port: url.port || (url.protocol === 'https:' ? 443 : 80),
      scheme: url.protocol === 'https:' ? 'https:' : 'http:',
    });
    return resolved?.url ?? null;
  });

  return (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = input instanceof URL ? input : new URL(typeof input === 'string' ? input : input.url);
    const proxy = await resolve(url);
    if (!proxy) return direct(input as RequestInfo | URL, init);
    const headers = toHeaders(init);
    const body = requestBody(init);
    if (url.protocol === 'https:') return sendThroughTunnel(url, init, headers, body, proxy, timeoutMs);
    if (url.protocol === 'http:') return sendThroughHttpProxy(url, init, headers, body, proxy, timeoutMs);
    throw new TypeError(`unsupported protocol for proxied request: ${url.protocol}`);
  }) as typeof fetch;
}

/**
 * Install the proxy-aware transport for subscription readers.
 * Hosts call this once during startup: the CLI entry and the Tauri Node sidecar.
 */
export function installSubscriptionProxyTransport(options: ProxyFetchOptions = {}): void {
  setSubscriptionFetch(createProxySubscriptionFetch(options));
}
