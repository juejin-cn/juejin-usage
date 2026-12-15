import assert from 'node:assert/strict';
import { createServer as createHttpServer, request as httpRequest, type Server } from 'node:http';
import test from 'node:test';
import {
  createProxySubscriptionFetch,
  installSubscriptionProxyTransport,
  parseNoProxy,
  parseProxyValue,
  parseScutilProxy,
  proxyFromEnv,
  shouldBypassProxy,
} from '../src/subscription/system-proxy.js';
import { createCodexSubscriptionReader } from '../src/subscription/readers/codex-subscription.js';
import { fetchSubscription, setSubscriptionFetch } from '../src/subscription/transport.js';

function listen(server: Server): Promise<number> {
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => {
    const address = server.address();
    resolve(typeof address === 'object' && address ? address.port : 0);
  }));
}

test('parseProxyValue accepts host:port, http and authenticated URLs but rejects SOCKS', () => {
  assert.equal(parseProxyValue('127.0.0.1:7897')?.href, 'http://127.0.0.1:7897/');
  assert.equal(parseProxyValue('http://user:pass@proxy.example:3128')?.href, 'http://user:pass@proxy.example:3128/');
  assert.equal(parseProxyValue('https://proxy.example')?.protocol, 'https:');
  assert.equal(parseProxyValue('socks5://127.0.0.1:7897'), null);
  assert.equal(parseProxyValue('   '), null);
  assert.equal(parseProxyValue(undefined), null);
});

test('NO_PROXY matching covers exact hosts, suffixes and wildcard', () => {
  assert.deepEqual(parseNoProxy('localhost, .internal ,*.corp.example'), ['localhost', '.internal', '*.corp.example']);
  assert.equal(shouldBypassProxy('localhost', 8452, ['localhost']), true);
  assert.equal(shouldBypassProxy('api.internal', 443, ['internal']), true);
  assert.equal(shouldBypassProxy('api.internal', 443, ['.internal']), true);
  assert.equal(shouldBypassProxy('notinternal', 443, ['internal']), false);
  assert.equal(shouldBypassProxy('any.host', 443, ['*']), true);
  assert.equal(shouldBypassProxy('chatgpt.com', 443, ['chatgpt.com:8080']), false);
});

test('proxyFromEnv prefers HTTPS_PROXY then ALL_PROXY and honours NO_PROXY', () => {
  const env = { HTTPS_PROXY: 'http://127.0.0.1:7897', ALL_PROXY: 'http://127.0.0.1:1087' };
  assert.equal(proxyFromEnv(env, 'https:', 'chatgpt.com', 443)?.href, 'http://127.0.0.1:7897/');
  assert.equal(proxyFromEnv({ ALL_PROXY: 'http://127.0.0.1:1087' }, 'https:', 'chatgpt.com', 443)?.href, 'http://127.0.0.1:1087/');
  assert.equal(proxyFromEnv({ https_proxy: '127.0.0.1:7897' }, 'https:', 'chatgpt.com', 443)?.href, 'http://127.0.0.1:7897/');
  assert.equal(proxyFromEnv({ ...env, NO_PROXY: 'chatgpt.com' }, 'https:', 'chatgpt.com', 443), null);
  assert.equal(proxyFromEnv({}, 'https:', 'chatgpt.com', 443), null);
});

test('parseScutilProxy reads macOS system proxy settings', () => {
  const enabled = `<dictionary> {
  ExceptionsList : <array> {
    0 : *.local
  }
  HTTPEnable : 1
  HTTPPort : 7897
  HTTPProxy : 127.0.0.1
  HTTPSEnable : 1
  HTTPSPort : 7897
  HTTPSProxy : 127.0.0.1
  SOCKSEnable : 0
}`;
  assert.equal(parseScutilProxy(enabled)?.href, 'http://127.0.0.1:7897/');

  const httpOnly = `<dictionary> {
  HTTPEnable : 1
  HTTPPort : 8080
  HTTPProxy : "proxy.corp.example"
  HTTPSEnable : 0
}`;
  assert.equal(parseScutilProxy(httpOnly)?.href, 'http://proxy.corp.example:8080/');

  const disabled = `<dictionary> {
  HTTPEnable : 0
  HTTPSEnable : 0
  SOCKSEnable : 0
}`;
  assert.equal(parseScutilProxy(disabled), null);
});

test('proxied http requests reach the origin through an absolute-form proxy', async (t) => {
  const origin = createHttpServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ path: req.url, host: req.headers.host }));
  });
  const originPort = await listen(origin);
  const seen: string[] = [];
  const proxy = createHttpServer((req, res) => {
    seen.push(`${req.method} ${req.url}`);
    const target = new URL(req.url ?? '/');
    const upstream = httpRequest({
      host: target.hostname,
      port: target.port,
      path: `${target.pathname}${target.search}`,
      method: req.method,
      headers: { ...req.headers, host: target.host },
    }, (response) => {
      res.writeHead(response.statusCode ?? 502, response.headers);
      response.pipe(res);
    });
    upstream.on('error', () => { res.statusCode = 502; res.end(); });
    req.pipe(upstream);
  });
  const proxyPort = await listen(proxy);
  t.after(() => { proxy.close(); origin.close(); });

  const fetchImpl = createProxySubscriptionFetch({
    resolve: async () => new URL(`http://127.0.0.1:${proxyPort}`),
  });
  const response = await fetchImpl(`http://127.0.0.1:${originPort}/usage?day=today`);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { path: '/usage?day=today', host: `127.0.0.1:${originPort}` });
  assert.deepEqual(seen, [`GET http://127.0.0.1:${originPort}/usage?day=today`]);
});

test('https requests tunnel through CONNECT and never fall back to direct', async (t) => {
  const seen: string[] = [];
  const proxy = createHttpServer(() => {});
  proxy.on('connect', (req, socket) => {
    seen.push(req.url ?? '');
    // Rejecting the tunnel keeps the assertion focused: the CONNECT must happen.
    socket.end('HTTP/1.1 403 Forbidden\r\n\r\n');
  });
  const proxyPort = await listen(proxy);
  t.after(() => proxy.close());

  const direct = async () => Response.json({ direct: true });
  const fetchImpl = createProxySubscriptionFetch({
    resolve: async () => new URL(`http://127.0.0.1:${proxyPort}`),
    direct,
    timeoutMs: 5_000,
  });
  await assert.rejects(fetchImpl('https://chatgpt.com/backend-api/wham/usage'));
  assert.deepEqual(seen, ['chatgpt.com:443']);
});

test('proxy transport keeps redirect:error and delegates to direct fetch when unused', async (t) => {
  const redirector = createHttpServer((_req, res) => {
    res.writeHead(302, { location: 'http://127.0.0.1:1/elsewhere' });
    res.end();
  });
  const originPort = await listen(redirector);
  const proxy = createHttpServer((req, res) => {
    const upstream = httpRequest({ host: '127.0.0.1', port: originPort, path: req.url ?? '/', method: req.method }, (response) => {
      res.writeHead(response.statusCode ?? 502, response.headers);
      response.pipe(res);
    });
    upstream.on('error', () => { res.statusCode = 502; res.end(); });
    upstream.end();
  });
  const proxyPort = await listen(proxy);
  t.after(() => { redirector.close(); proxy.close(); });

  const fetchImpl = createProxySubscriptionFetch({
    resolve: async () => new URL(`http://127.0.0.1:${proxyPort}`),
  });
  await assert.rejects(fetchImpl(`http://127.0.0.1:${originPort}/usage`, { redirect: 'error' }), /unexpected redirect/);

  const noProxy = createProxySubscriptionFetch({
    resolve: async () => null,
    direct: async () => Response.json({ direct: true }),
  });
  assert.deepEqual(await (await noProxy('https://chatgpt.com/usage')).json(), { direct: true });
});

test('installSubscriptionProxyTransport feeds the reader transport', async () => {
  try {
    installSubscriptionProxyTransport({
      resolve: async () => null,
      direct: async () => Response.json({ via: 'direct' }),
    });
    assert.deepEqual(await (await fetchSubscription('https://chatgpt.com/usage')).json(), { via: 'direct' });
  } finally {
    setSubscriptionFetch(globalThis.fetch);
  }
});

test('Codex reader keeps a sanitised error code for network and decode failures', async () => {
  const auth = JSON.stringify({ tokens: { access_token: 'header.payload.signature', account_id: 'acct_fixture' } });
  const timeoutReader = createCodexSubscriptionReader({
    readAuth: async () => auth,
    fetch: async () => {
      const error = new Error('fetch failed');
      (error as { cause?: unknown }).cause = { code: 'ETIMEDOUT' };
      throw error;
    },
  });
  const timeout = await timeoutReader({ forceRefresh: true });
  assert.equal(timeout.status, 'unavailable');
  assert.equal(timeout.errorCode, 'ETIMEDOUT');
  assert.match(timeout.message ?? '', /ETIMEDOUT/);
  assert.equal(JSON.stringify(timeout).includes('header.payload.signature'), false);

  const proxyReader = createCodexSubscriptionReader({
    readAuth: async () => auth,
    fetch: async () => {
      const error = new Error('proxy CONNECT rejected with 403');
      Object.assign(error, { code: 'PROXY_CONNECT_FAILED' });
      throw error;
    },
  });
  const proxy = await proxyReader({ forceRefresh: true });
  assert.equal(proxy.errorCode, 'PROXY_CONNECT_FAILED');
  assert.match(proxy.message ?? '', /代理/);

  const decodeReader = createCodexSubscriptionReader({
    readAuth: async () => auth,
    fetch: async () => new Response('not json', { status: 200 }),
  });
  const decode = await decodeReader({ forceRefresh: true });
  assert.equal(decode.errorCode, 'INVALID_RESPONSE');
});
