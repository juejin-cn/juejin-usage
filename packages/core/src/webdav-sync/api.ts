import type { Hono } from 'hono';

import { resolveLocalCollectSince, saveConfig } from '../config.js';
import type { LocalApiDeps } from '../server/state.js';
import { isValidWebDavUrl, normalizeRemotePath, testWebDavConnection } from './client.js';
import {
  loadWebDavState,
  normalizeWebDavConfig,
  syncWebDav,
  toWebDavConfigView,
} from './sync.js';
import type { WebDavConfigUpdate } from './types.js';

function ok<T>(data: T) {
  return { success: true as const, message: 'ok', data };
}

/**
 * Mount Tally WebDAV configuration, connection test, and manual sync endpoints
 * onto the local Hono app. Kept isolated for minimal merge conflicts with upstream.
 */
export function mountWebDavRoutes(app: Hono, deps: LocalApiDeps): void {
  app.get('/functions/tud-webdav-config', async (c) => {
    const config = deps.getConfig();
    const state = await loadWebDavState(deps.dataDir);
    return c.json(ok(toWebDavConfigView(config, state)));
  });

  app.put('/functions/tud-webdav-config', async (c) => {
    if (deps.readOnly) {
      return c.json({ success: false, message: 'OBSERVER_READ_ONLY', data: null }, 403);
    }

    let body: WebDavConfigUpdate;
    try {
      body = await c.req.json<WebDavConfigUpdate>();
    } catch {
      return c.json({ success: false, message: 'INVALID_JSON', data: null }, 400);
    }

    const activeConfig = deps.getConfig();
    const current = normalizeWebDavConfig(activeConfig.webdav, activeConfig.hostname);
    const next = { ...current };

    if (body.enabled !== undefined) next.enabled = Boolean(body.enabled);
    if (body.url !== undefined) {
      const trimmed = body.url.trim();
      if (trimmed && !isValidWebDavUrl(trimmed)) {
        return c.json(
          { success: false, message: 'INVALID_WEBDAV_URL', data: { detail: 'WebDAV 地址必须以 http:// 或 https:// 开头' } },
          400,
        );
      }
      next.url = trimmed;
    }
    if (body.remotePath !== undefined) {
      next.remotePath = normalizeRemotePath(body.remotePath);
    }
    if (body.username !== undefined) {
      next.username = body.username.trim();
    }
    if (body.clearPassword) {
      next.password = '';
    } else if (typeof body.password === 'string' && body.password.length > 0) {
      next.password = body.password;
    }
    if (body.autoSync !== undefined) {
      next.autoSync = Boolean(body.autoSync);
    }
    if (body.intervalMinutes !== undefined) {
      const parsed = Number(body.intervalMinutes);
      if (!Number.isFinite(parsed) || parsed < 1 || parsed > 1440) {
        return c.json(
          { success: false, message: 'INVALID_INTERVAL', data: { detail: '同步间隔需在 1 到 1440 分钟之间' } },
          400,
        );
      }
      next.intervalMinutes = Math.round(parsed);
    }
    if (body.deviceName !== undefined) {
      next.deviceName = body.deviceName.trim() || activeConfig.hostname;
    }

    if (next.enabled && !next.url) {
      return c.json(
        { success: false, message: 'WEBDAV_URL_REQUIRED', data: { detail: '启用 WebDAV 同步前请填写服务器地址' } },
        400,
      );
    }

    const staged = { ...activeConfig, webdav: next };
    await saveConfig(deps.dataDir, staged);
    activeConfig.webdav = next;
    deps.onConfigChange?.(activeConfig);

    const state = await loadWebDavState(deps.dataDir);
    return c.json(ok(toWebDavConfigView(activeConfig, state)));
  });

  app.post('/functions/tud-webdav-test', async (c) => {
    let body: WebDavConfigUpdate = {};
    try {
      body = await c.req.json<WebDavConfigUpdate>();
    } catch {
      // empty body → test saved config
    }

    const activeConfig = deps.getConfig();
    const saved = normalizeWebDavConfig(activeConfig.webdav, activeConfig.hostname);
    const url = body.url !== undefined ? body.url.trim() : saved.url;
    const username = body.username !== undefined ? body.username.trim() : saved.username;
    const remotePath =
      body.remotePath !== undefined
        ? normalizeRemotePath(body.remotePath)
        : saved.remotePath;

    // Only reuse saved password when user didn't enter a new one AND url/username match saved.
    let password = '';
    if (body.clearPassword) {
      password = '';
    } else if (typeof body.password === 'string' && body.password.length > 0) {
      password = body.password;
    } else if (url === saved.url && username === saved.username) {
      password = saved.password;
    }

    const result = await testWebDavConnection({ url, remotePath, username, password });
    return c.json(ok(result));
  });

  app.post('/functions/tud-webdav-sync', async (c) => {
    if (deps.readOnly) {
      return c.json({ success: false, message: 'OBSERVER_READ_ONLY', data: null }, 403);
    }
    let force = false;
    try {
      const body = await c.req.json<{ force?: boolean }>();
      force = Boolean(body?.force);
    } catch {
      // empty body ok
    }

    const config = deps.getConfig();
    const result = await syncWebDav(deps.dataDir, config, {
      force,
      onConfigUpdated: (updated) => deps.onConfigChange?.(updated),
    });

    if (result.remoteChanged) {
      await deps.bucketStore.reload(
        deps.dataDir,
        resolveLocalCollectSince(config),
        config.deviceId,
      );
      if (deps.aggregateCache) {
        await deps.aggregateCache.rebuildFromRows(deps.bucketStore.getRows());
      }
      await deps.onSync?.();
    }

    return c.json(ok(result));
  });
}
