import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { readCcSwitchProviders } from '../src/agent-router/cc-switch.js';

describe('readCcSwitchProviders', () => {
  it('reads Claude, Codex, Gemini, and OpenCode providers from cc-switch.db and skips non-importable rows', () => {
    const home = mkdtempSync(join(tmpdir(), 'cc-switch-test-'));
    try {
      const dir = join(home, '.cc-switch');
      mkdirSync(dir, { recursive: true });
      const dbPath = join(dir, 'cc-switch.db');
      const db = new DatabaseSync(dbPath);
      db.exec(`
        CREATE TABLE providers (
          id TEXT NOT NULL,
          app_type TEXT NOT NULL,
          name TEXT NOT NULL,
          settings_config TEXT NOT NULL,
          is_current BOOLEAN NOT NULL DEFAULT 0,
          sort_index INTEGER,
          meta TEXT,
          PRIMARY KEY (id, app_type)
        );
      `);
      const insert = db.prepare(
        'INSERT INTO providers (id, app_type, name, settings_config, is_current, sort_index) VALUES (?, ?, ?, ?, ?, ?)',
      );
      insert.run(
        'relay-claude',
        'claude',
        'My Claude Relay',
        JSON.stringify({
          env: {
            ANTHROPIC_BASE_URL: 'https://relay.example.com/',
            ANTHROPIC_AUTH_TOKEN: 'sk-ant-1234',
            ANTHROPIC_MODEL: 'claude-sonnet-4-5',
            ANTHROPIC_DEFAULT_HAIKU_MODEL: 'claude-haiku-4-5',
          },
        }),
        1,
        1,
      );
      insert.run(
        'relay-codex',
        'codex',
        'Codex Relay',
        JSON.stringify({
          auth: { OPENAI_API_KEY: 'sk-openai-5678' },
          config: 'model = "gpt-5.4"\n[model_providers.custom]\nbase_url = "https://codex.example.com/v1"\nwire_api = "responses"\n',
        }),
        0,
        2,
      );
      insert.run(
        'relay-gemini',
        'gemini',
        'Gemini Relay',
        JSON.stringify({
          env: {
            GOOGLE_GEMINI_BASE_URL: 'https://gemini.example.com',
            GEMINI_API_KEY: 'AIza-test-key',
            GEMINI_MODEL: 'gemini-2.5-pro',
          },
        }),
        0,
        3,
      );
      // Should be skipped: loopback CC Switch proxy
      insert.run(
        'local-proxy',
        'claude',
        'Local Proxy',
        JSON.stringify({
          env: {
            ANTHROPIC_BASE_URL: 'http://127.0.0.1:15721',
            ANTHROPIC_AUTH_TOKEN: 'sk-local',
          },
        }),
        0,
        4,
      );
      // Should be skipped: official OAuth entry without API key
      insert.run(
        'official-oauth',
        'claude',
        'Official',
        JSON.stringify({ env: {} }),
        0,
        5,
      );
      insert.run(
        'opencode', 'opencode', 'OpenCode Relay',
        JSON.stringify({ npm: '@ai-sdk/openai-compatible', options: { baseURL: 'https://opencode.example.com/v1', apiKey: 'fake-opencode-key' }, models: { 'open-model': {} } }),
        0, 6,
      );
      insert.run(
        'responses-relay', 'claude', 'Responses Relay',
        JSON.stringify({ env: { ANTHROPIC_BASE_URL: 'https://responses.example.com/v1', ANTHROPIC_AUTH_TOKEN: 'fake-responses-key' } }),
        0, 7,
      );
      db.prepare('UPDATE providers SET meta = ? WHERE id = ?').run(JSON.stringify({ apiFormat: 'openai_responses' }), 'responses-relay');
      insert.run(
        'unsupported-url', 'claude', 'Unsupported URL',
        JSON.stringify({ env: { ANTHROPIC_BASE_URL: 'https://example.com/?token=example', ANTHROPIC_API_KEY: 'fake-invalid-key' } }),
        0, 8,
      );
      db.close();

      const result = readCcSwitchProviders(home);
      assert.equal(result.found, true);
      assert.equal(result.sourcePath, dbPath);
      assert.equal(result.skipped, 3);
      assert.equal(result.providers.length, 5);

      assert.deepEqual(result.providers[0], {
        id: 'claude:relay-claude',
        appType: 'claude',
        name: 'My Claude Relay',
        protocol: 'messages',
        baseUrl: 'https://relay.example.com',
        apiKey: 'sk-ant-1234',
        models: ['claude-sonnet-4-5', 'claude-haiku-4-5'],
        isCurrent: true,
      });
      assert.deepEqual(result.providers[1], {
        id: 'codex:relay-codex',
        appType: 'codex',
        name: 'Codex Relay',
        protocol: 'responses',
        baseUrl: 'https://codex.example.com/v1',
        apiKey: 'sk-openai-5678',
        models: ['gpt-5.4'],
        isCurrent: false,
      });
      assert.deepEqual(result.providers[2], {
        id: 'gemini:relay-gemini',
        appType: 'gemini',
        name: 'Gemini Relay',
        protocol: 'gemini',
        baseUrl: 'https://gemini.example.com',
        apiKey: 'AIza-test-key',
        models: ['gemini-2.5-pro'],
        isCurrent: false,
      });
      assert.equal(result.providers[3]?.protocol, 'chat');
      assert.deepEqual(result.providers[3]?.models, ['open-model']);
      assert.equal(result.providers[4]?.protocol, 'responses');
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it('falls back to legacy config.json when cc-switch.db is absent', () => {
    const home = mkdtempSync(join(tmpdir(), 'cc-switch-legacy-'));
    try {
      const dir = join(home, '.cc-switch');
      mkdirSync(dir, { recursive: true });
      const legacyPath = join(dir, 'config.json');
      writeFileSync(
        legacyPath,
        JSON.stringify({
          claude: {
            current: 'p1',
            providers: {
              p1: {
                id: 'p1',
                name: 'Legacy Claude',
                settingsConfig: {
                  env: {
                    ANTHROPIC_BASE_URL: 'https://legacy.example.com',
                    ANTHROPIC_API_KEY: 'sk-legacy',
                  },
                },
              },
            },
          },
        }),
      );

      const result = readCcSwitchProviders(home);
      assert.equal(result.found, true);
      assert.equal(result.sourcePath, legacyPath);
      assert.equal(result.providers.length, 1);
      assert.equal(result.providers[0]?.name, 'Legacy Claude');
      assert.equal(result.providers[0]?.isCurrent, true);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it('returns found=false when ~/.cc-switch does not exist', () => {
    const home = mkdtempSync(join(tmpdir(), 'cc-switch-empty-'));
    try {
      const result = readCcSwitchProviders(home);
      assert.equal(result.found, false);
      assert.equal(result.providers.length, 0);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});
