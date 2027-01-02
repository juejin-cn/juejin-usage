import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, test } from 'node:test';

import type { QueueBucket } from '../src/types.js';
import {
  applyRemotePricingOverlay,
  computeRowCost,
  getModelPricing,
  roundCostUsd,
  getPricingStatus,
  isModelPriced,
  loadCachedPricingOverlay,
  resetPricingRuntime,
  startPricingRefresh,
  validatePricingData,
} from '../src/pricing/index.js';
import { lookupPricing, lookupPricingStacked, type PricingData } from '../src/pricing/matcher.js';
import { pricingOverlayPath } from '../src/paths.js';

function makeRow(partial: Partial<QueueBucket> & Pick<QueueBucket, 'source' | 'model'>): QueueBucket {
  return {
    hour_start: '2026-07-09T10:00:00.000Z',
    project: 'unknown',
    input_tokens: 0,
    output_tokens: 0,
    cached_input_tokens: 0,
    cache_creation_input_tokens: 0,
    reasoning_output_tokens: 0,
    total_tokens: 0,
    conversation_count: 1,
    ...partial,
  };
}

describe('pricing runtime', { concurrency: false }, () => {
test.afterEach(() => {
  resetPricingRuntime();
});


test('getModelPricing resolves claude-opus-4-6 from pricing table', () => {
  const p = getModelPricing('claude-opus-4-6');
  assert.ok(p.input > 0);
  assert.ok(p.output > 0);
});

test('claude-fable-5 resolves to its own price, not the fuzzy claude catch-all', () => {
  const p = getModelPricing('claude-fable-5', { source: 'claude' });
  assert.equal(p.input, 10);
  assert.equal(p.output, 50);
  assert.equal(p.cache_read, 1);
  assert.equal(p.cache_write, 12.5);
});

test('claude-fable-5 with spaces normalizes and still avoids the catch-all', () => {
  const p = getModelPricing('Claude Fable 5', { source: 'claude' });
  assert.equal(p.input, 10);
  assert.equal(p.output, 50);
});

test('claude-fable-5-1 resolves its distinct cache-read price', () => {
  const p = getModelPricing('claude-fable-5-1', { source: 'claude' });
  assert.equal(p.input, 10);
  assert.equal(p.output, 50);
  assert.equal(p.cache_read, 0.25);
  assert.equal(p.cache_write, 12.5);
});

test('bare claude still falls through to the fuzzy catch-all', () => {
  const p = getModelPricing('claude', { source: 'claude' });
  assert.equal(p.input, 3);
  assert.equal(p.output, 15);
});

test('gpt-5-mini resolves to its own price, not the gpt-5 catch-all', () => {
  const p = getModelPricing('gpt-5-mini');
  assert.equal(p.input, 0.25);
  assert.equal(p.output, 2);
});

test('claude-sonnet-5 resolves to 2/10, not the sonnet-4-5 catch-all', () => {
  const p = getModelPricing('claude-sonnet-5');
  assert.equal(p.input, 2);
  assert.equal(p.output, 10);
});

test('claude-opus-4 resolves to its own price, not the claude-opus family rule', () => {
  const p = getModelPricing('claude-opus-4');
  assert.equal(p.input, 15);
  assert.equal(p.output, 75);
});

test('gemini-3.1-pro resolves to 2/12, not the gemini catch-all', () => {
  const p = getModelPricing('gemini-3.1-pro');
  assert.equal(p.input, 2);
  assert.equal(p.output, 12);
});

test('deepseek-v3.2 resolves to 0.28/0.42, not the deepseek-v3 rule', () => {
  const p = getModelPricing('deepseek-v3.2');
  assert.equal(p.input, 0.28);
  assert.equal(p.output, 0.42);
});

test('deepseek-flash resolves the current official V4.1 Flash price', () => {
  const p = getModelPricing('deepseek-flash');
  assert.equal(p.input, 0.15);
  assert.equal(p.output, 0.6);
  assert.equal(p.cache_read, 0.003);
});

test('deepseek-v4.1-flash-1017 and 1214 resolve the official Flash price instead of the generic DeepSeek price', () => {
  for (const model of [
    'deepseek-v4.1-flash-1017',
    'deepseek/deepseek-v4.1-flash-1017',
    'deepseek-v4.1-flash-1214',
    'deepseek/deepseek-v4.1-flash-1214',
  ]) {
    const p = getModelPricing(model);
    assert.equal(p.input, 0.15, model);
    assert.equal(p.output, 0.6, model);
    assert.equal(p.cache_read, 0.003, model);
  }
});

test('qwen3.8-flash resolves current global and China-region prices', () => {
  const global = getModelPricing('alibaba/qwen3.8-flash');
  assert.equal(global.input, 0.113);
  assert.equal(global.output, 0.382);
  assert.equal(global.cache_read, 0.014);
  assert.equal(global.cache_write, 0.177);

  const china = getModelPricing('alibaba-cn/qwen3.8-flash');
  assert.equal(china.input, 0.11875);
  assert.equal(china.output, 0.40073);
  assert.equal(china.cache_read, 0.014844);
  assert.equal(china.cache_write, 0.185547);
});

test('grok-4.20 resolves to 1.25/2.5, not the grok-4 rule', () => {
  const p = getModelPricing('grok-4.20');
  assert.equal(p.input, 1.25);
  assert.equal(p.output, 2.5);
});

test('grok-4.7 resolves the current official xAI price', () => {
  const p = getModelPricing('grok-4.7');
  assert.equal(p.input, 2);
  assert.equal(p.output, 6);
  assert.equal(p.cache_read, 0.5);
});

test('Xiaomi/Mimo v2.6 series resolves to current official prices', () => {
  const flash = getModelPricing('mimo-v2.6-flash', { source: 'mimo' });
  assert.equal(flash.input, 0.14);
  assert.equal(flash.output, 0.28);
  assert.equal(flash.cache_read, 0.0028);

  const pro = getModelPricing('mimo-v2.6-pro', { source: 'mimo' });
  assert.equal(pro.input, 0.435);
  assert.equal(pro.output, 0.87);
  assert.equal(pro.cache_read, 0.0036);

  const ultra = getModelPricing('mimo-v2.6-pro-ultraspeed', { source: 'mimo' });
  assert.equal(ultra.input, 4.35);
  assert.equal(ultra.output, 8.7);
  assert.equal(ultra.cache_read, 0.036);
});

test('mimo-v2.6-pro-ultraspeed does not fall through to the v2-pro catch-all', () => {
  const p = getModelPricing('mimo-v2.6-pro-ultraspeed', { source: 'mimo' });
  // v2-pro is 0.435/0.87 — guard against the catch-all shadow regression
  assert.notEqual(p.input, 0.435);
  assert.notEqual(p.output, 0.87);
});

test('GLM 5.3 Flash and FlashX resolve current official-channel prices', () => {
  const flash = getModelPricing('glm-5.3-flash');
  assert.equal(flash.input, 0.15);
  assert.equal(flash.output, 0.5);
  assert.equal(flash.cache_read, 0.03);

  const flashx = getModelPricing('glm-5.3-flashx');
  assert.equal(flashx.input, 0.37);
  assert.equal(flashx.output, 1.25);
  assert.equal(flashx.cache_read, 0.075);
});

test('kimi-k2.7-code resolves updated regional prices without falling through to kimi-k2', () => {
  const global = getModelPricing('moonshotai/kimi-k2.7-code');
  assert.equal(global.input, 0.95);
  assert.equal(global.output, 4);
  const china = getModelPricing('moonshotai-cn/kimi-k2.7-code');
  assert.equal(china.input, 0.9711);
  assert.equal(china.output, 4.0337);
  assert.equal(china.cache_read, 0.1942);
  const short = getModelPricing('kimi-k2.7-code');
  assert.equal(short.input, china.input);
  assert.equal(short.output, china.output);
});

test('exact-derived match beats every fuzzy catch-all: each exact short name resolves to its own price or a same-name regional variant', () => {
  const data = JSON.parse(
    readFileSync(new URL('../src/pricing/pricing.json', import.meta.url), 'utf8'),
  ) as PricingData;
  const exact = data.exact;
  const shortOf = (k: string): string => (k.includes('/') ? k.slice(k.lastIndexOf('/') + 1) : k);
  const sameRates = (a: PricingData['exact'][string] | null, b: PricingData['exact'][string] | null): boolean =>
    !!a &&
    !!b &&
    a.input === b.input &&
    a.output === b.output &&
    (a.cache_read ?? 0) === (b.cache_read ?? 0) &&
    (a.cache_write ?? 0) === (b.cache_write ?? 0);

  const byShort = new Map<string, PricingData['exact'][string][]>();
  for (const k of Object.keys(exact)) {
    const s = shortOf(k).toLowerCase();
    const list = byShort.get(s) ?? [];
    list.push(exact[k]!);
    byShort.set(s, list);
  }

  const mismatches: string[] = [];
  for (const k of Object.keys(exact)) {
    const short = shortOf(k);
    const r = lookupPricing(short, data, null);
    if (!r.value) {
      mismatches.push(`${short}: unresolved`);
      continue;
    }
    const allowed = byShort.get(short.toLowerCase()) ?? [];
    if (!allowed.some((v) => sameRates(v, r.value))) {
      mismatches.push(
        `${short}: got ${JSON.stringify(r.value)} via ${r.source}, expected one of ${allowed
          .map((a) => JSON.stringify(a))
          .join(' | ')}`,
      );
    }
  }
  assert.equal(
    mismatches.length,
    0,
    `shadowed exact short names (${mismatches.length}):\n${mismatches.slice(0, 12).join('\n')}`,
  );
});

test('cursor gpt-5.5 reasoning tiers resolve to gpt-5.5, not the gpt-5 catch-all', () => {
  for (const m of ['gpt-5.5-extra-high', 'gpt-5.5-extra-high-fast', 'gpt-5.5-medium']) {
    const p = getModelPricing(m, { source: 'cursor' });
    assert.equal(p.input, 5, m);
    assert.equal(p.output, 30, m);
  }
});

test('cursor claude-4.6-opus reasoning tiers resolve to opus-4-6, not sonnet', () => {
  for (const m of ['claude-4.6-opus-high-thinking', 'claude-4.6-opus-medium-thinking']) {
    const p = getModelPricing(m, { source: 'cursor' });
    assert.equal(p.input, 5, m);
    assert.equal(p.output, 25, m);
  }
});

test('cursor gpt-5.6 sol/terra tiers resolve to their own model', () => {
  const sol = getModelPricing('gpt-5.6-sol-xhigh-fast', { source: 'cursor' });
  assert.equal(sol.input, 5);
  assert.equal(sol.output, 30);
  const terra = getModelPricing('gpt-5.6-terra-medium', { source: 'cursor' });
  assert.equal(terra.input, 2);
  assert.equal(terra.output, 12);
});

test('gpt-6-astra carries official cache read/write rates for every name variant', () => {
  for (const m of ['gpt-6-astra', 'openai/gpt-6-astra', 'gpt-6-astra-xhigh', 'gpt-6-astra-max']) {
    const p = getModelPricing(m, { source: 'codex' });
    assert.equal(p.input, 10, m);
    assert.equal(p.output, 50, m);
    assert.equal(p.cache_read, 1, m);
    assert.equal(p.cache_write, 12.5, m);
  }
});

test('new Claude and OpenAI models resolve their official bundled prices', () => {
  const opus = getModelPricing('claude-opus-5-5', { source: 'claude' });
  assert.equal(opus.input, 4);
  assert.equal(opus.output, 20);
  assert.equal(opus.cache_read, 0.2);
  assert.equal(opus.cache_write, 5);

  const sol = getModelPricing('gpt-6-sol', { source: 'codex' });
  assert.equal(sol.input, 2);
  assert.equal(sol.output, 10);
  assert.equal(sol.cache_read, 0.2);
  assert.equal(sol.cache_write, 2.5);

  const luna = getModelPricing('gpt-6-luna', { source: 'codex' });
  assert.equal(luna.input, 0.1);
  assert.equal(luna.output, 0.5);
  assert.equal(luna.cache_read, 0.01);
  assert.equal(luna.cache_write, 0.125);
});

test('November models resolve short and provider-prefixed names with their cache rates', () => {
  const cases = [
    { provider: 'anthropic', model: 'claude-fable-5-2', input: 8, output: 40, cache_read: 0.2, cache_write: 10 },
    { provider: 'google', model: 'gemini-4-carbon', input: 4, output: 20, cache_read: 0.2 },
    { provider: 'meta', model: 'muse-ember-1.0', input: 0.1, output: 0.5, cache_read: 0.004 },
    { provider: 'openai', model: 'gpt-6.2-astra', input: 8, output: 40, cache_read: 0.4, cache_write: 10 },
    { provider: 'openai', model: 'gpt-6.2-sol', input: 2, output: 10, cache_read: 0.1, cache_write: 2.5 },
    { provider: 'google', model: 'gemini-4-neon', input: 3, output: 15, cache_read: 0.15 },
    { provider: 'google', model: 'gemini-4-hydrogen', input: 1.5, output: 7.5, cache_read: 0.075 },
    { provider: 'google', model: 'gemma-4-26b-a4b-it', input: 0, output: 0, cache_read: 0 },
    { provider: 'google', model: 'gemma-4-31b-it', input: 0, output: 0, cache_read: 0 },
    { provider: 'mistral', model: 'mistral-large-latest', input: 0.7, output: 2.1, cache_read: 0.07 },
  ];
  for (const entry of cases) {
    for (const name of [entry.model, `${entry.provider}/${entry.model}`]) {
      assert.equal(isModelPriced(name), entry.input > 0 || entry.output > 0, name);
      const rates = getModelPricing(name);
      assert.equal(rates.input, entry.input, name);
      assert.equal(rates.output, entry.output, name);
      assert.equal(rates.cache_read, entry.cache_read, name);
      if ('cache_write' in entry) assert.equal(rates.cache_write, entry.cache_write, name);
    }
  }
});

test('December sync models resolve their official bundled prices', () => {
  const added = [
    { model: 'alibaba/qwen4-max', input: 1.413, output: 4.24, cache_read: 0.071, cache_write: 1.767 },
    { model: 'openai/gpt-6.2-sol-healthcare', input: 2, output: 10, cache_read: 0.1, cache_write: 2.5 },
    { model: 'stepfun/step-5', input: 1.05043, output: 3.00124, cache_read: 0.10504 },
    { model: 'volcengine/doubao-seed-2-1-pro-260915', input: 0.8983, output: 4.49149, cache_read: 0.17966 },
    { model: 'mistral/ministral-14b-latest', input: 0.2, output: 0.2, cache_read: 0.02 },
  ];
  for (const entry of added) {
    const rates = getModelPricing(entry.model);
    assert.equal(rates.input, entry.input, entry.model);
    assert.equal(rates.output, entry.output, entry.model);
    assert.equal(rates.cache_read, entry.cache_read, entry.model);
    if ('cache_write' in entry) assert.equal(rates.cache_write, entry.cache_write, entry.model);
  }

  // models.dev flattened the ended Gemini 4 promo pricing on 2026-12-01.
  const carbon = getModelPricing('google/gemini-4-carbon');
  assert.equal(carbon.input, 4);
  assert.equal(carbon.output, 20);
  assert.equal(carbon.cache_read, 0.2);

  const pro = getModelPricing('google/gemini-2.5-pro');
  assert.equal(pro.input, 1.5);
  assert.equal(pro.output, 7.5);
  assert.equal(pro.cache_read, 0.15);
});

test('December 7 sync adds Qwen4 35B A3B global and China-region prices', () => {
  const added = [
    { model: 'alibaba/qwen4-35b-a3b', input: 0.06, output: 0.36, cache_read: 0.003, cache_write: 0.075 },
    {
      model: 'alibaba-cn/qwen4-35b-a3b',
      input: 0.059939,
      output: 0.359633,
      cache_read: 0.002997,
      cache_write: 0.074923,
    },
  ];
  for (const entry of added) {
    const rates = getModelPricing(entry.model);
    assert.equal(rates.input, entry.input, entry.model);
    assert.equal(rates.output, entry.output, entry.model);
    assert.equal(rates.cache_read, entry.cache_read, entry.model);
    assert.equal(rates.cache_write, entry.cache_write, entry.model);
  }
});

test('December 17 sync adds new official models and follows the Doubao Seed Evolving cut', () => {
  const added = [
    { model: 'minimax/MiniMax-M4-Highspeed', input: 1.6, output: 6.2, cache_read: 0.1 },
    { model: 'minimax-cn/MiniMax-M4-Highspeed', input: 1.4981, output: 5.9925, cache_read: 0.0899 },
    { model: 'openai/gpt-6.1-terra-healthcare', input: 1, output: 5, cache_read: 0.05, cache_write: 1.25 },
    { model: 'openai/gpt-6.3-astra-healthcare', input: 8, output: 40, cache_read: 0.4, cache_write: 10 },
    { model: 'openai/gpt-6-luna-healthcare', input: 0.1, output: 0.5, cache_read: 0.01, cache_write: 0.125 },
    { model: 'volcengine/doubao-seed-2-2-turbo-261215', input: 0.44765, output: 2.23823, cache_read: 0.02238 },
  ];
  for (const entry of added) {
    const rates = getModelPricing(entry.model);
    assert.equal(rates.input, entry.input, entry.model);
    assert.equal(rates.output, entry.output, entry.model);
    assert.equal(rates.cache_read, entry.cache_read, entry.model);
    if ('cache_write' in entry) assert.equal(rates.cache_write, entry.cache_write, entry.model);
  }

  // models.dev halved the Doubao Seed Evolving rates on 2026-12-17.
  const evolving = getModelPricing('volcengine/doubao-seed-evolving');
  assert.equal(evolving.input, 0.44765);
  assert.equal(evolving.output, 2.23823);
  assert.equal(evolving.cache_read, 0.02238);
});

test('December 18 sync adds Mistral 5 and latest model aliases resolve their tiers', () => {
  const nano = getModelPricing('mistral/mistral-5-nano');
  assert.equal(nano.input, 0.105);
  assert.equal(nano.output, 0.3);
  assert.equal(nano.cache_read, 0.0125);

  const flash = getModelPricing('mistral/mistral-5-flash');
  assert.equal(flash.input, 0.21);
  assert.equal(flash.output, 0.6);
  assert.equal(flash.cache_read, 0.025);

  const astra = getModelPricing('gpt-6.3-astra-xhigh-fast', { source: 'codex' });
  assert.equal(astra.input, 8);
  assert.equal(astra.output, 40);
  assert.equal(astra.cache_read, 0.4);
  assert.equal(astra.cache_write, 10);

  const minimax = getModelPricing('minimax-m4-high');
  assert.equal(minimax.input, 0.7491);
  assert.equal(minimax.output, 2.9963);

  const qwen = getModelPricing('qwen4-max-high');
  assert.equal(qwen.input, 1.497163);
  assert.equal(qwen.output, 4.491489);

  const glm = getModelPricing('glm-5.4-high');
  assert.equal(glm.input, 1.4);
  assert.equal(glm.output, 4.4);

  const kimi = getModelPricing('kimi-k3.1-pro-high');
  assert.equal(kimi.input, 1.9437);
  assert.equal(kimi.output, 10.1671);

  const fable = getModelPricing('claude-fable-5-2-thinking', { source: 'cursor' });
  assert.equal(fable.input, 8);
  assert.equal(fable.output, 40);
});

test('December 30 sync adds new official models and follows Gemini Flash repricing', () => {
  const added = [
    { model: 'anthropic/claude-opus-5-6', input: 4, output: 20, cache_read: 0.2, cache_write: 5 },
    { model: 'anthropic/claude-sonnet-5-6', input: 2, output: 10, cache_read: 0.1, cache_write: 2.5 },
    { model: 'moonshotai/kimi-k3.2-flash', input: 0.3, output: 1.2, cache_read: 0.006, cache_write: 0.3 },
    {
      model: 'moonshotai-cn/kimi-k3.2-flash',
      input: 0.2991,
      output: 1.1966,
      cache_read: 0.006,
      cache_write: 0.2991,
    },
    { model: 'alibaba/mindlab/macaron-v1.1-venti-max', input: 4, output: 20, cache_read: 0.2, cache_write: 4 },
    { model: 'alibaba/mindlab/macaron-v1.1-venti-ultra', input: 4, output: 20, cache_read: 0.2, cache_write: 4 },
    {
      model: 'volcengine/doubao-seed-character-251128',
      input: 0.11917,
      output: 0.29793,
      cache_read: 0.02383,
    },
    { model: 'volcengine/coze-2-2-turbo-261215', input: 0.44689, output: 2.23446, cache_read: 0.02234 },
    { model: 'google/gemini-helium', input: 1.5, output: 7.5, cache_read: 0.075 },
  ];
  for (const entry of added) {
    const rates = getModelPricing(entry.model);
    assert.equal(rates.input, entry.input, entry.model);
    assert.equal(rates.output, entry.output, entry.model);
    assert.equal(rates.cache_read, entry.cache_read, entry.model);
    if ('cache_write' in entry) assert.equal(rates.cache_write, entry.cache_write, entry.model);
  }

  // models.dev repriced the Gemini Flash family and Gemini 2.5 Pro on 2026-12-30.
  for (const model of [
    'google/gemini-3.6-flash',
    'google/gemini-3.7-flash',
    'google/gemini-3.8-flash',
    'google/gemini-2.5-pro',
    'google/gemini-flash-latest',
  ]) {
    const rates = getModelPricing(model);
    assert.equal(rates.input, 1.5, model);
    assert.equal(rates.output, 7.5, model);
    assert.equal(rates.cache_read, 0.15, model);
  }

  const flash = getModelPricing('google/gemini-3.5-flash');
  assert.equal(flash.input, 1.5);
  assert.equal(flash.output, 7.5);
  assert.equal(flash.cache_read, 0.15);
});

test('free 0.00 entries are the known-free set, and cost computes as zero', () => {
  const data = JSON.parse(
    readFileSync(new URL('../src/pricing/pricing.json', import.meta.url), 'utf8'),
  ) as PricingData;
  const free = Object.entries(data.exact)
    .filter(([, rates]) => !rates.input && !rates.output && !rates.cache_read && !rates.cache_write)
    .map(([model]) => model)
    .sort();

  assert.deepEqual(free, [
    'google/gemma-4-26b-a4b-it',
    'google/gemma-4-31b-it',
    'mistral/labs-devstral-small-2512',
    'mistral/labs-leanstral-1-5-1',
    'zai/glm-4.5-flash',
    'zai/glm-4.6v-flash',
    'zai/glm-4.7-flash',
    'zhipuai/glm-4.5-flash',
    'zhipuai/glm-4.6v-flash',
    'zhipuai/glm-4.7-flash',
  ]);

  for (const model of free) {
    assert.equal(isModelPriced(model), false, model);
    const row = makeRow({
      source: model.startsWith('google/') ? 'google' : 'mistral',
      model,
      input_tokens: 1_000_000,
      output_tokens: 1_000_000,
    });
    assert.equal(computeRowCost(row), 0, model);
  }
});

test('gpt-6-astra codex row bills cached input at the cache-read rate, not zero', () => {
  const row = makeRow({
    source: 'codex',
    model: 'gpt-6-astra',
    input_tokens: 100_000,
    cached_input_tokens: 1_000_000,
    output_tokens: 10_000,
    total_tokens: 1_110_000,
  });
  // 0.1M × $10 + 1M × $1 + 0.01M × $50
  assert.equal(roundCostUsd(computeRowCost(row)), 2.5);
});

test('cursor gpt-5.4-mini tier resolves to mini, not gpt-5.4', () => {
  const p = getModelPricing('gpt-5.4-mini-medium', { source: 'cursor' });
  assert.equal(p.input, 0.75);
  assert.equal(p.output, 4.5);
});

test('cursor claude-fable-5 reasoning tiers resolve to fable-5, not sonnet', () => {
  for (const m of ['claude-fable-5-thinking-max', 'claude-fable-5-thinking-high']) {
    const p = getModelPricing(m, { source: 'cursor' });
    assert.equal(p.input, 10, m);
    assert.equal(p.output, 50, m);
  }
});

test('cursor claude-fable-5-1 reasoning tiers resolve to fable-5-1', () => {
  for (const m of ['claude-fable-5-1-thinking-max', 'claude-fable-5-1-thinking-high']) {
    const p = getModelPricing(m, { source: 'cursor' });
    assert.equal(p.input, 10, m);
    assert.equal(p.output, 50, m);
    assert.equal(p.cache_read, 0.25, m);
    assert.equal(p.cache_write, 12.5, m);
  }
});

test('cursor composer fast tiers fall back to their base composer price', () => {
  const c2 = getModelPricing('composer-2-fast', { source: 'cursor' });
  assert.equal(c2.input, 0.5);
  assert.equal(c2.output, 2.5);
  const c25 = getModelPricing('composer-2.5-fast', { source: 'cursor' });
  assert.equal(c25.input, 0.5);
  assert.equal(c25.output, 2.5);
});

test('codex fast / flex models resolve their own tier rows', () => {
  const fast = getModelPricing('gpt-5.5-fast', { source: 'codex' });
  assert.equal(fast.input, 12.5);
  assert.equal(fast.output, 75);
  assert.equal(fast.cache_read, 1.25);

  const flex = getModelPricing('gpt-5.5-flex', { source: 'codex' });
  assert.equal(flex.input, 2.5);
  assert.equal(flex.output, 15);

  const solFast = getModelPricing('gpt-5.6-sol-fast', { source: 'codex' });
  assert.equal(solFast.input, 10);
  assert.equal(solFast.output, 60);

  // No tier row for this model: fall back to its base row, not the default.
  const noTier = getModelPricing('gpt-6.2-sol-fast', { source: 'codex' });
  assert.equal(noTier.input, 2);
  assert.equal(noTier.output, 10);
});

test('cursor auto uses the Cursor-specific price instead of a global alias', () => {
  const p = getModelPricing('auto', { source: 'cursor' });
  assert.equal(p.input, 1.25);
  assert.equal(p.output, 6);
  assert.equal(p.cache_read, 0.25);
});

test('cursor composer without a concrete version does not resolve to MiniMax', () => {
  const p = getModelPricing('composer', { source: 'cursor' });
  assert.notEqual(p.input, 0.3);
  assert.notEqual(p.output, 1.2);
});

test('auto does not globally resolve to MiniMax', () => {
  const p = getModelPricing('auto');
  assert.notEqual(p.input, 0.3);
  assert.notEqual(p.output, 1.2);
});

test('codex row bills reasoning at the output rate instead of folding it to zero', () => {
  // Parser shape: output_tokens already excludes reasoning_output_tokens
  // (normalizeCodexUsage does `output = max(0, output - reasoning)`).
  const row = makeRow({
    source: 'codex',
    model: 'gpt-5.4',
    input_tokens: 1_000_000,
    output_tokens: 500_000,
    reasoning_output_tokens: 500_000,
    total_tokens: 2_000_000,
  });
  // gpt-5.4: $2.5 in / $15 out → 2.5 + 7.5 (output) + 7.5 (reasoning) = 17.5
  assert.equal(roundCostUsd(computeRowCost(row)), 17.5);
  // Dropping the reasoning tokens must lower the bill by exactly 0.5M × $15.
  const withoutReasoning = computeRowCost({ ...row, reasoning_output_tokens: 0 });
  assert.equal(roundCostUsd(withoutReasoning), 10);
  assert.equal(roundCostUsd(computeRowCost(row) - withoutReasoning), 7.5);
});

test('every-code row bills reasoning at the output rate', () => {
  const row = makeRow({
    source: 'every-code',
    model: 'gpt-5.4',
    input_tokens: 1_000_000,
    output_tokens: 500_000,
    reasoning_output_tokens: 500_000,
    total_tokens: 2_000_000,
  });
  assert.equal(roundCostUsd(computeRowCost(row)), 17.5);
  const withoutReasoning = computeRowCost({ ...row, reasoning_output_tokens: 0 });
  assert.equal(roundCostUsd(computeRowCost(row) - withoutReasoning), 7.5);
});

test('capy row prefers reported_cost_usd over pricing table', () => {
  const row = makeRow({
    source: 'capy',
    model: 'claude-4-sonnet',
    input_tokens: 1_000_000,
    output_tokens: 1_000_000,
    total_tokens: 2_000_000,
    reported_cost_usd: 1.25,
  });
  assert.equal(computeRowCost(row), 1.25);
});

test('cursor row prefers reported_cost_usd over pricing table', () => {
  const row = makeRow({
    source: 'cursor',
    model: 'claude-4-sonnet',
    input_tokens: 1_000_000,
    output_tokens: 1_000_000,
    total_tokens: 2_000_000,
    reported_cost_usd: 12.34,
  });
  assert.equal(computeRowCost(row), 12.34);
});

test('cursor row without reported_cost falls back to pricing table', () => {
  const row = makeRow({
    source: 'cursor',
    model: 'auto',
    input_tokens: 1_000_000,
    output_tokens: 0,
    total_tokens: 1_000_000,
  });
  const cost = computeRowCost(row);
  assert.ok(Math.abs(cost - 1.25) < 0.001);
});

test('unknown model uses builtin default rates', () => {
  assert.equal(isModelPriced('totally-unknown-model-xyz'), true);
  const p = getModelPricing('totally-unknown-model-xyz');
  assert.equal(p.input, 1);
  assert.equal(p.output, 5);
  const row = makeRow({
    source: 'claude',
    model: 'totally-unknown-model-xyz',
    input_tokens: 1_000_000,
    total_tokens: 1_000_000,
  });
  assert.equal(computeRowCost(row), 1);
});

test('hy4-preview-f and hy4-flash-free resolve through bundled aliases', () => {
  const hy4 = getModelPricing('hy4-preview-f');
  assert.equal(hy4.input, 0.834);
  assert.equal(hy4.output, 2.501);
  const flash = getModelPricing('tencent/hy4-flash-free');
  assert.equal(flash.input, 0.834);
  assert.equal(flash.cache_read, 0.042);
});

test('overlay exact overrides builtin same key', () => {
  applyRemotePricingOverlay({
    exact: {
      'composer-1': { input: 99, output: 100 },
    },
  });
  const p = getModelPricing('composer-1');
  assert.equal(p.input, 99);
  assert.equal(p.output, 100);
});

test('overlay miss falls back to builtin', () => {
  applyRemotePricingOverlay({
    exact: {
      'brand-new-overlay-only': { input: 2, output: 8 },
    },
  });
  const overlayHit = getModelPricing('brand-new-overlay-only');
  assert.equal(overlayHit.input, 2);
  const builtinHit = getModelPricing('anthropic/claude-sonnet-4-5');
  assert.equal(builtinHit.input, 3);
});

test('overlay alias can resolve to builtin exact', () => {
  applyRemotePricingOverlay({
    exact: {},
    alias: {
      'my-auto-alias': 'anthropic/claude-sonnet-4-5',
    },
  });
  const p = getModelPricing('my-auto-alias');
  assert.equal(p.input, 3);
  assert.equal(p.output, 15);
});

test('default applies when both overlay and builtin miss', () => {
  applyRemotePricingOverlay({
    exact: {},
    default: { input: 7, output: 9, cache_read: 0.5 },
  });
  const p = getModelPricing('totally-unknown-model-xyz-default');
  assert.equal(p.input, 7);
  assert.equal(p.output, 9);
  assert.equal(p.cache_read, 0.5);
  assert.equal(isModelPriced('totally-unknown-model-xyz-default'), true);
});

test('remote default preferred over builtin default in stacked lookup', () => {
  const builtin: PricingData = {
    exact: {},
    default: { input: 1, output: 2 },
  };
  const overlay: PricingData = {
    exact: {},
    default: { input: 3, output: 4 },
  };
  const hit = lookupPricingStacked('unknown-x', overlay, builtin);
  assert.equal(hit.source, 'default');
  assert.equal(hit.value?.input, 3);
});

test('validatePricingData accepts empty exact and alias-only overlay', () => {
  const ok = validatePricingData({
    exact: {},
    alias: { foo: 'composer-1' },
  });
  assert.equal(ok.ok, true);
});

test('validatePricingData accepts empty rankExcludedModels and trims names', () => {
  const empty = validatePricingData({ exact: {}, rankExcludedModels: [] });
  assert.equal(empty.ok, true);
  if (empty.ok) assert.deepEqual(empty.data.rankExcludedModels, []);

  const named = validatePricingData({
    exact: {},
    rankExcludedModels: ['  router-bot  ', 'mystery'],
  });
  assert.equal(named.ok, true);
  if (named.ok) {
    assert.deepEqual(named.data.rankExcludedModels, ['router-bot', 'mystery']);
  }
});

test('validatePricingData rejects bad rates', () => {
  const bad = validatePricingData({
    exact: { m: { input: -1, output: 1 } },
  });
  assert.equal(bad.ok, false);
});

test('failed refresh does not clear existing overlay', async () => {
  applyRemotePricingOverlay({
    exact: { 'keep-me': { input: 11, output: 22 } },
  });
  assert.equal(getModelPricing('keep-me').input, 11);

  let calls = 0;
  const stop = startPricingRefresh({
    url: 'https://example.invalid/pricing.json',
    ttlMs: 60_000,
    firstFetchTimeoutMs: 1_000,
    fetchImpl: (async () => {
      calls += 1;
      return new Response('nope', { status: 500 });
    }) as typeof fetch,
  });

  assert.equal(await stop.ready, false);
  assert.ok(calls >= 1);
  assert.equal(getModelPricing('keep-me').input, 11);
  assert.equal(getPricingStatus().hasOverlay, true);
  stop();
});

test('identical overlay fetch does not fire onUpdate', async () => {
  applyRemotePricingOverlay({
    exact: { 'stable-model': { input: 1, output: 2 } },
  });
  let updates = 0;
  const pulls: boolean[] = [];
  const stop = startPricingRefresh({
    url: 'https://cdn.example/pricing.json',
    firstFetchTimeoutMs: 1_000,
    onUpdate: () => {
      updates += 1;
    },
    onFetched: ({ changed }) => pulls.push(changed),
    fetchImpl: (async () =>
      new Response(
        JSON.stringify({
          exact: { 'stable-model': { input: 1, output: 2 } },
        }),
        {
          status: 200,
          headers: { 'content-type': 'application/json' },
        },
      )) as typeof fetch,
  });

  assert.equal(await stop.ready, true);
  assert.equal(updates, 0);
  assert.deepEqual(pulls, [false]);
  stop();
});

test('successful refresh replaces overlay', async () => {
  const body = JSON.stringify({
    exact: { 'from-remote': { input: 5, output: 6 } },
  });
  const stop = startPricingRefresh({
    url: 'https://cdn.example/pricing.json',
    ttlMs: 60_000,
    firstFetchTimeoutMs: 1_000,
    fetchImpl: (async () =>
      new Response(body, {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })) as typeof fetch,
  });

  assert.equal(await stop.ready, true);
  assert.equal(getPricingStatus().hasOverlay, true);
  assert.equal(getModelPricing('from-remote').input, 5);
  assert.equal(getModelPricing('anthropic/claude-sonnet-4-5').input, 3);
  stop();
});

test('successful refresh persists overlay for the next cold start', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'tud-pricing-'));
  try {
    const body = JSON.stringify({
      exact: { 'cached-model': { input: 4, output: 8 } },
    });
    const stop = startPricingRefresh({
      url: 'https://cdn.example/pricing.json',
      ttlMs: 60_000,
      dataDir: dir,
      firstFetchTimeoutMs: 1_000,
      fetchImpl: (async () =>
        new Response(body, {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })) as typeof fetch,
    });
    assert.equal(await stop.ready, true);
    stop();

    const saved = JSON.parse(await readFile(pricingOverlayPath(dir), 'utf8')) as {
      exact: { 'cached-model': { input: number } };
    };
    assert.equal(saved.exact['cached-model']?.input, 4);

    resetPricingRuntime();
    assert.equal(getPricingStatus().hasOverlay, false);
    assert.equal(loadCachedPricingOverlay(dir), true);
    assert.equal(getModelPricing('cached-model').input, 4);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('first fetch timeout does not drop a later overlay', async () => {
  let finish: ((value: Response) => void) | undefined;
  const pending = new Promise<Response>((resolve) => {
    finish = resolve;
  });
  const stop = startPricingRefresh({
    url: 'https://cdn.example/slow.json',
    ttlMs: 60_000,
    firstFetchTimeoutMs: 40,
    fetchImpl: (async () => pending) as typeof fetch,
  });

  assert.equal(await stop.ready, false);
  assert.equal(getPricingStatus().hasOverlay, false);

  finish!(
    new Response(JSON.stringify({ exact: { 'late-model': { input: 3, output: 9 } } }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    }),
  );
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(getModelPricing('late-model').input, 3);
  stop();
});

test('loadCachedPricingOverlay ignores missing or invalid files', () => {
  assert.equal(loadCachedPricingOverlay('/tmp/tud-pricing-does-not-exist'), false);
});

test('roundCostUsd keeps 8 decimals instead of rounding to cents', () => {
  assert.equal(roundCostUsd(4.516), 4.516);
  assert.equal(roundCostUsd(4.516 + 4.516), 9.032);
  assert.equal(Math.round(4.516 * 100) / 100, 4.52);
  assert.notEqual(roundCostUsd(4.516), 4.52);
});
});
