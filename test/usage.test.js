'use strict';
// test/usage.test.js — tests for bridge/usage.js pure-logic exports.

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');

const usage = require('../bridge/usage.js');

// ---------------------------------------------------------------------------
// Exported surface
// ---------------------------------------------------------------------------
describe('usage exports', () => {
  test('exports PRICING, summary, and summaryAsync', () => {
    assert.ok(usage.PRICING, 'PRICING must be exported');
    assert.equal(typeof usage.summary, 'function', 'summary must be a function');
    assert.equal(typeof usage.summaryAsync, 'function', 'summaryAsync must be a function');
  });
});

// ---------------------------------------------------------------------------
// PRICING table — cost math
// ---------------------------------------------------------------------------
describe('PRICING cost math', () => {
  const P = usage.PRICING;

  test('PRICING has opus, sonnet, haiku tiers', () => {
    assert.ok(P.opus,   'missing opus tier');
    assert.ok(P.sonnet, 'missing sonnet tier');
    assert.ok(P.haiku,  'missing haiku tier');
  });

  test('each tier has input, output, cacheWrite, cacheRead rates', () => {
    for (const tier of ['opus', 'sonnet', 'haiku']) {
      const t = P[tier];
      assert.equal(typeof t.input,      'number', `${tier}.input must be a number`);
      assert.equal(typeof t.output,     'number', `${tier}.output must be a number`);
      assert.equal(typeof t.cacheWrite, 'number', `${tier}.cacheWrite must be a number`);
      assert.equal(typeof t.cacheRead,  'number', `${tier}.cacheRead must be a number`);
    }
  });

  // rates per model version, from the Anthropic pricing page
  const rate = (m) => usage.rateFor(m);
  test('each version gets its own price: Opus 5.5 is $4 / $20, not the old $15 / $75', () => {
    assert.deepEqual(rate('claude-opus-5-5'), { input: 4, output: 20, cacheWrite: 5, cacheWrite1h: 8, cacheRead: 0.2 });
    assert.equal(rate('claude-opus-5-5[1m]').input, 4);
    assert.equal(rate('claude-opus-4-5-20251101').input, 5);
    assert.equal(rate('claude-opus-4-1-20250805').input, 15);
    assert.equal(rate('claude-sonnet-5-5').cacheRead, 0.1);
    assert.equal(rate('claude-sonnet-4-5-20250929').input, 3);
    assert.equal(rate('claude-haiku-4-5-20251001').input, 1);
    assert.equal(rate('claude-haiku-5-5').output, 0.5);
    assert.equal(rate('claude-fable-5-2').input, 8);
    assert.equal(rate('claude-mythos-5').input, 10, 'Mythos is priced as Fable');
  });

  test('a date after the version does not read as a newer version', () => {
    assert.equal(rate('claude-fable-5-20260101').input, 10, 'Fable 5, not Fable 5.2');
    assert.equal(rate('claude-fable-5-1').input, 10);
  });

  test('a version the table does not know yet gets its family price; other models are free', () => {
    assert.equal(rate('claude-sonnet-9').input, 2);
    assert.equal(rate('claude-haiku-9').input, 0.1);
    assert.equal(rate('gpt-4o').input, 0);
  });

  test('Haiku 5.5 charges a request 5x when its prompt passes 100K tokens', () => {
    assert.equal(usage.rateFor('claude-haiku-5-5', null, 100000).input, 0.1);
    assert.equal(usage.rateFor('claude-haiku-5-5', null, 100001).input, 0.5);
    assert.equal(usage.rateFor('claude-haiku-5-5', null, 150000).cacheRead, 0.05);
    assert.equal(usage.rateFor('claude-haiku-4-5', null, 150000).input, 1, 'only Haiku 5.5');
  });

  test('cacheWrite rate is 1.25x input rate for every row (Claude 3 Haiku was 1.2x)', () => {
    for (const tier of Object.keys(P).filter((k) => k !== '3-haiku')) {
      const t = P[tier];
      assert.ok(
        Math.abs(t.cacheWrite / t.input - 1.25) < 1e-9,
        `${tier}: cacheWrite should be 1.25x input`,
      );
    }
  });

  test('a 1-hour cache write is 2x input for every tier, and for a custom price that leaves it out', () => {
    for (const tier of Object.keys(P)) {
      assert.ok(Math.abs(P[tier].cacheWrite1h / P[tier].input - 2) < 1e-9, `${tier}: cacheWrite1h should be 2x input`);
    }
    assert.equal(usage.rateFor('deepseek-chat', { deepseek: { input: 0.5, output: 1 } }).cacheWrite1h, 1);
    assert.equal(usage.rateFor('deepseek-chat', { deepseek: { input: 0.5, output: 1, cacheWrite1h: 0.7 } }).cacheWrite1h, 0.7);
    assert.equal(usage.rateFor('some-local-model').cacheWrite1h, 0);
  });

  test('what-if prices the 1-hour share of the writes at the 1-hour rate', () => {
    const w = usage.whatIf({ ctxModel: 'claude-opus-4-8', input: 0, output: 0, cacheRead: 0, cacheWrite: 1_000_000, cacheWrite1h: 600_000 });
    // at today's Sonnet 5.5 ($2.50 / $4) and Haiku 5.5 ($0.125 / $0.20) write rates
    assert.equal(w.sonnet, Math.round((0.4 * 2.5 + 0.6 * 4) * 100) / 100);
    assert.equal(w.haiku, Math.round((0.4 * 0.125 + 0.6 * 0.2) * 100) / 100);
  });
});

// ---------------------------------------------------------------------------
// summaryAsync — shape contract
// ---------------------------------------------------------------------------
describe('summaryAsync shape', () => {
  test('resolves to an object with all documented keys', async () => {
    const result = await usage.summaryAsync();
    assert.equal(typeof result, 'object', 'summaryAsync must resolve to an object');
    assert.ok(result !== null, 'result must not be null');

    const required = ['totals', 'byProject', 'byModel', 'byDay', 'topSessions'];
    for (const key of required) {
      assert.ok(Object.prototype.hasOwnProperty.call(result, key), `missing key: ${key}`);
    }
  });

  test('totals has numeric cost and token fields', async () => {
    const { totals } = await usage.summaryAsync();
    for (const field of ['inputTokens', 'outputTokens', 'cacheWriteTokens', 'cacheReadTokens', 'totalTokens', 'costUSD']) {
      assert.equal(typeof totals[field], 'number', `totals.${field} must be a number`);
    }
  });

  test('byDay always has exactly 30 entries', async () => {
    const { byDay } = await usage.summaryAsync();
    assert.ok(Array.isArray(byDay), 'byDay must be an array');
    assert.equal(byDay.length, 30, 'byDay must contain exactly 30 entries (last 30 days)');
  });

  test('byDay entries have date, costUSD, tokens fields', async () => {
    const { byDay } = await usage.summaryAsync();
    for (const entry of byDay) {
      assert.equal(typeof entry.date,    'string', 'byDay[].date must be a string');
      assert.equal(typeof entry.costUSD, 'number', 'byDay[].costUSD must be a number');
      assert.equal(typeof entry.tokens,  'number', 'byDay[].tokens must be a number');
    }
  });

  test('byProject, byModel, topSessions are arrays', async () => {
    const result = await usage.summaryAsync();
    assert.ok(Array.isArray(result.byProject),   'byProject must be an array');
    assert.ok(Array.isArray(result.byModel),     'byModel must be an array');
    assert.ok(Array.isArray(result.topSessions), 'topSessions must be an array');
  });
});

// ---------------------------------------------------------------------------
// summary() — synchronous wrapper
// ---------------------------------------------------------------------------
describe('summary() synchronous wrapper', () => {
  test('returns an object immediately (may be empty shell on first call)', () => {
    const result = usage.summary();
    assert.equal(typeof result, 'object');
    assert.ok(result !== null);
    // Must at least have the shape keys
    assert.ok('totals' in result);
    assert.ok('byDay'  in result);
  });
});
