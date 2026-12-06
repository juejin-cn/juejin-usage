import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { queryDbJson, readSqliteWithSnapshot, sqliteTableExists } from '../parsers/sqlite.js';
import { endpoint, type Protocol } from './config.js';
import { validApiKey } from './credential-store.js';

export interface CcSwitchImportCandidate {
  id: string;
  appType: string;
  name: string;
  protocol: Protocol;
  baseUrl: string;
  apiKey: string;
  models: string[];
  isCurrent: boolean;
}

export interface CcSwitchImportResult {
  found: boolean;
  sourcePath: string | null;
  providers: CcSwitchImportCandidate[];
  skipped: number;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function pickString(...values: unknown[]): string {
  for (const value of values) {
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return '';
}

function isLoopbackUrl(url: string): boolean {
  const hostname = new URL(url).hostname;
  return hostname === 'localhost' || hostname === 'localhost.' || hostname === '[::1]'
    || hostname.startsWith('127.') && /^[\d.]+$/.test(hostname)
    || /^\[::ffff:7f[\da-f]{2}:[\da-f]{1,4}\]$/.test(hostname);
}

function parseTomlString(toml: string, key: string): string {
  const regex = new RegExp(`^\\s*${key}\\s*=\\s*(?:"([^"\\r\\n]+)"|'([^'\\r\\n]+)')`, 'm');
  const match = regex.exec(toml);
  return (match?.[1] ?? match?.[2] ?? '').trim();
}

function collectUniqueModels(candidates: unknown[]): string[] {
  const seen = new Set<string>();
  for (const item of candidates) {
    if (typeof item === 'string') {
      const trimmed = item.trim();
      if (trimmed) seen.add(trimmed);
    } else if (Array.isArray(item)) {
      for (const entry of item) {
        if (typeof entry === 'string' && entry.trim()) seen.add(entry.trim());
      }
    } else if (asRecord(item)) {
      for (const key of Object.keys(item as Record<string, unknown>)) {
        if (key.trim()) seen.add(key.trim());
      }
    }
  }
  return [...seen];
}

function parseSettingsConfig(
  id: string,
  appType: string,
  name: string,
  rawSettings: unknown,
  isCurrent: boolean,
  meta?: Record<string, unknown> | null,
): CcSwitchImportCandidate | null {
  let parsed: unknown = rawSettings;
  if (typeof rawSettings === 'string') {
    try {
      parsed = JSON.parse(rawSettings);
    } catch {
      return null;
    }
  }
  const root = asRecord(parsed);
  if (!root) return null;

  const env = asRecord(root.env) ?? {};
  const auth = asRecord(root.auth) ?? {};
  const options = asRecord(root.options) ?? {};
  const configObj = asRecord(root.config);
  const configToml = typeof root.config === 'string' ? root.config : '';
  const type = appType.trim().toLowerCase();

  let protocol: Protocol = 'chat';
  let baseUrl = '';
  let apiKey = '';
  let models: string[] = [];

  if (type === 'claude' || type === 'claude-desktop' || type === 'claude_code') {
    const format = meta?.apiFormat;
    protocol = format === 'openai_chat' ? 'chat' : format === 'openai_responses' ? 'responses' : 'messages';
    apiKey = pickString(
      env.ANTHROPIC_AUTH_TOKEN,
      env.ANTHROPIC_API_KEY,
      root.apiKey,
      root.api_key,
    );
    baseUrl = pickString(
      env.ANTHROPIC_BASE_URL,
      root.baseUrl,
      root.base_url,
    ) || (apiKey ? 'https://api.anthropic.com' : '');
    models = collectUniqueModels([
      env.ANTHROPIC_MODEL,
      env.ANTHROPIC_DEFAULT_SONNET_MODEL,
      env.ANTHROPIC_DEFAULT_OPUS_MODEL,
      env.ANTHROPIC_DEFAULT_HAIKU_MODEL,
      env.ANTHROPIC_SMALL_FAST_MODEL,
      root.model,
      root.models,
    ]);
  } else if (type === 'codex') {
    const wireApi = parseTomlString(configToml, 'wire_api').toLowerCase();
    protocol = wireApi === 'chat' ? 'chat' : 'responses';
    apiKey = pickString(
      auth.OPENAI_API_KEY,
      env.OPENAI_API_KEY,
      root.apiKey,
      root.api_key,
    );
    baseUrl = pickString(
      parseTomlString(configToml, 'base_url'),
      env.OPENAI_BASE_URL,
      configObj?.base_url,
      root.baseUrl,
      root.base_url,
    ) || (apiKey ? 'https://api.openai.com/v1' : '');
    models = collectUniqueModels([
      parseTomlString(configToml, 'model'),
      env.OPENAI_MODEL,
      configObj?.model,
      root.models,
    ]);
  } else if (type === 'gemini') {
    protocol = 'gemini';
    apiKey = pickString(
      env.GEMINI_API_KEY,
      env.GOOGLE_API_KEY,
      root.apiKey,
      root.api_key,
    );
    baseUrl = pickString(
      env.GOOGLE_GEMINI_BASE_URL,
      env.GEMINI_BASE_URL,
      root.baseUrl,
      root.base_url,
    ) || (apiKey ? 'https://generativelanguage.googleapis.com' : '');
    models = collectUniqueModels([
      env.GEMINI_MODEL,
      configObj?.model,
      root.models,
    ]);
  } else {
    // OpenCode / generic OpenAI-compatible providers
    const npmPkg = pickString(root.npm, options.npm).toLowerCase();
    if (npmPkg.includes('anthropic')) protocol = 'messages';
    else if (npmPkg.includes('google') || npmPkg.includes('gemini')) protocol = 'gemini';
    else protocol = 'chat';

    apiKey = pickString(
      options.apiKey,
      env.OPENAI_API_KEY,
      env.ANTHROPIC_API_KEY,
      env.ANTHROPIC_AUTH_TOKEN,
      env.GEMINI_API_KEY,
      auth.OPENAI_API_KEY,
      root.apiKey,
      root.api_key,
    );
    baseUrl = pickString(
      options.baseURL,
      options.baseUrl,
      env.OPENAI_BASE_URL,
      env.ANTHROPIC_BASE_URL,
      env.GOOGLE_GEMINI_BASE_URL,
      root.baseURL,
      root.baseUrl,
      root.base_url,
    );
    models = collectUniqueModels([root.models, options.models, root.model]);
  }

  if (!validApiKey(apiKey) || apiKey === 'PROXY_MANAGED' || !baseUrl) return null;
  try { baseUrl = endpoint(baseUrl); } catch { return null; }
  if (isLoopbackUrl(baseUrl)) return null;

  return {
    id: `${type || 'provider'}:${id}`,
    appType: type || 'custom',
    name: name.trim() || id,
    protocol,
    baseUrl,
    apiKey,
    models,
    isCurrent,
  };
}

function resolveCcSwitchDir(home: string): string {
  const defaultDir = join(home, '.cc-switch');
  const settingsPath = join(defaultDir, 'settings.json');
  if (existsSync(settingsPath)) {
    try {
      const settings = asRecord(JSON.parse(readFileSync(settingsPath, 'utf8')));
      const customDir = pickString(settings?.dataDir, settings?.storagePath, settings?.dbDir);
      if (customDir && existsSync(customDir)) return customDir;
    } catch {
      // Ignore malformed settings.json and fall back to default ~/.cc-switch
    }
  }
  return defaultDir;
}

function readFromSqlite(dbPath: string): { providers: CcSwitchImportCandidate[]; skipped: number } | null {
  if (!existsSync(dbPath) || !sqliteTableExists(dbPath, 'providers')) return null;
  const rows = readSqliteWithSnapshot(dbPath, snap => {
    const hasMeta = queryDbJson(snap, 'PRAGMA table_info(providers)', { readOnly: true }).some(column => column.name === 'meta');
    return queryDbJson(
      snap,
      `SELECT id, app_type, name, settings_config, is_current${hasMeta ? ', meta' : ''} FROM providers ORDER BY is_current DESC, COALESCE(sort_index, 999999) ASC, name ASC`,
      { readOnly: true },
    );
  });
  const providers: CcSwitchImportCandidate[] = [];
  let skipped = 0;
  for (const row of rows) {
    const id = pickString(row.id);
    const appType = pickString(row.app_type);
    const name = pickString(row.name, id);
    const isCurrent = row.is_current === 1 || row.is_current === true || row.is_current === '1';
    let meta: Record<string, unknown> | null = null;
    if (typeof row.meta === 'string') {
      try { meta = asRecord(JSON.parse(row.meta)); } catch { meta = null; }
    }
    const candidate = parseSettingsConfig(id, appType, name, row.settings_config, isCurrent, meta);
    if (candidate) providers.push(candidate);
    else skipped++;
  }
  return { providers, skipped };
}

function readFromLegacyJson(configPath: string): { providers: CcSwitchImportCandidate[]; skipped: number } | null {
  if (!existsSync(configPath)) return null;
  let root: Record<string, unknown> | null = null;
  try {
    root = asRecord(JSON.parse(readFileSync(configPath, 'utf8')));
  } catch {
    return null;
  }
  if (!root) return null;

  const providers: CcSwitchImportCandidate[] = [];
  let skipped = 0;
  for (const appType of ['claude', 'codex', 'gemini', 'opencode']) {
    const section = asRecord(root[appType]);
    if (!section) continue;
    const currentId = pickString(section.current);
    const map = asRecord(section.providers);
    if (!map) continue;
    for (const [key, rawEntry] of Object.entries(map)) {
      const entry = asRecord(rawEntry);
      if (!entry) continue;
      const id = pickString(entry.id, key);
      const name = pickString(entry.name, id);
      const candidate = parseSettingsConfig(
        id,
        appType,
        name,
        entry.settingsConfig ?? entry.settings_config,
        Boolean(currentId && id === currentId),
        asRecord(entry.meta),
      );
      if (candidate) providers.push(candidate);
      else skipped++;
    }
  }
  return { providers, skipped };
}

/** Discover importable API-key providers from local CC Switch storage (~/.cc-switch). */
export function readCcSwitchProviders(home = homedir()): CcSwitchImportResult {
  const dir = resolveCcSwitchDir(home);
  const dbPath = join(dir, 'cc-switch.db');
  try {
    const sqliteResult = readFromSqlite(dbPath);
    if (sqliteResult) {
      return { found: true, sourcePath: dbPath, ...sqliteResult };
    }
  } catch {
    // Fall through to legacy config.json if SQLite cannot be read.
  }

  const legacyPath = join(dir, 'config.json');
  const legacyResult = readFromLegacyJson(legacyPath);
  if (legacyResult) {
    return { found: true, sourcePath: legacyPath, ...legacyResult };
  }

  return { found: false, sourcePath: null, providers: [], skipped: 0 };
}
