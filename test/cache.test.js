'use strict';
// test/cache.test.js — prompt-cache maths (bridge/cache.js): write prices by
// lifetime, cold-cache tracking, cost to wake, plan percent, compact-before-cold.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const c = require('../bridge/cache.js');

const FABLE = { input: 10, output: 50, cacheWrite: 12.5, cacheWrite1h: 20, cacheRead: 1 };
const H = 3600e3, M = 60e3;
const T0 = Date.parse('2026-12-07T10:00:00Z');
const use = (input, read, w1, w5 = 0) => ({
  input_tokens: input, cache_read_input_tokens: read, cache_creation_input_tokens: w1 + w5,
  cache_creation: { ephemeral_1h_input_tokens: w1, ephemeral_5m_input_tokens: w5 },
});

test('split reads the write by lifetime and bills an unsplit write as 5-minute', () => {
  assert.deepEqual(c.split(use(1, 2, 300, 40)), { w5: 40, w1: 300 });
  assert.deepEqual(c.split({ cache_creation_input_tokens: 500 }), { w5: 500, w1: 0 });
  // a total larger than the split accounts for: the rest goes at the lower rate
  assert.deepEqual(c.split({ cache_creation_input_tokens: 500, cache_creation: { ephemeral_1h_input_tokens: 400 } }), { w5: 100, w1: 400 });
  assert.deepEqual(c.split(null), { w5: 0, w1: 0 });
});

test('a 1-hour write costs 2x input and a 5-minute write 1.25x', () => {
  assert.equal(c.writeCost(FABLE, 1e6, 0), 12.5);
  assert.equal(c.writeCost(FABLE, 0, 1e6), 20);
  // a price row with no cache rates derives both from input
  assert.equal(c.writeCost({ input: 2 }, 1e6, 1e6), 2.5 + 4);
  assert.equal(c.writeCost(null, 1e6, 1e6), 0);
});

test('the tracker follows the last response and prices the next cold prompt', () => {
  const t = c.tracker();
  c.feed(t, T0, use(10, 28000, 12000), 'claude-fable-5-2', FABLE);
  c.feed(t, T0 + 5 * M, use(10, 40000, 400000), 'claude-fable-5-2', FABLE);
  const s = c.stateOf(t, FABLE);
  assert.equal(s.ttl, '1h');
  assert.equal(s.coldAt, T0 + 5 * M + H);
  assert.equal(s.ctxTokens, 440010);
  assert.equal(s.wakeTokens, 440010 - 28000);          // the shared prefix stays warm
  assert.equal(Math.round(s.wakeUSD * 100) / 100, 8.24);
  assert.equal(t.wakes.length, 0);                      // no idle gap yet
});

test('a prompt after the lifetime that rewrites the context is a cold wake', () => {
  const t = c.tracker();
  c.feed(t, T0, use(10, 30000, 300000), 'm', FABLE);
  c.feed(t, T0 + 30 * M, use(10, 330000, 2000), 'm', FABLE);          // warm: inside the hour
  c.feed(t, T0 + 30 * M + 2 * H, use(10, 28474, 310000), 'm', FABLE); // cold: two hours idle
  c.feed(t, T0 + 30 * M + 5 * H, use(10, 338000, 900), 'm', FABLE);   // long gap but served from cache: not cold
  assert.equal(t.wakes.length, 1);
  assert.equal(t.wakes[0].tokens, 310000);
  assert.equal(t.wakes[0].costUSD, 6.2);
  assert.equal(t.prefixTokens, 28474);                  // measured at the real expiry
});

test('a 5-minute cache goes cold after five minutes; no cache write means no state', () => {
  const t = c.tracker();
  c.feed(t, T0, use(10, 0, 0, 50000), 'm', FABLE);
  assert.equal(c.stateOf(t, FABLE).ttl, '5m');
  assert.equal(c.stateOf(t, FABLE).coldAt, T0 + 5 * M);
  const none = c.tracker();
  c.feed(none, T0, use(100, 0, 0), 'm', FABLE);
  assert.equal(c.stateOf(none, FABLE), null);
});

test('dollars per plan percent come from the window the plan reports', () => {
  const now = T0 + 3 * H;
  const reset = T0 + 5 * H;                              // the window opened at T0
  const spend = [[T0 - H, 50], [T0 + 10 * M, 30], [T0 + 2 * H, 10]];
  assert.equal(c.usdPerPct({ pct: 20, resetsAt: reset / 1000, spend, now }), 2);        // seconds
  assert.equal(c.usdPerPct({ pct: 20, resetsAt: new Date(reset).toISOString(), spend, now }), 2);
  assert.equal(c.usdPerPct({ pct: 2, resetsAt: reset, spend, now }), null);             // too early to tell
  assert.equal(c.usdPerPct({ pct: 20, spend, window5hUSD: 60, now }), 3);               // no reset time: rolling window
  assert.equal(c.usdPerPct({ pct: null, spend, now }), null);
  assert.equal(c.planPct(8.24, 2), 4.1);
  assert.equal(c.planPct(8.24, null), null);
});

test('compact before cold: parked, 1-hour cache, own window, big enough, once', () => {
  const cache = { ttl: '1h', lastTs: T0, coldAt: T0 + H, ctxTokens: 400000, wakeTokens: 370000 };
  const base = { enabled: true, minTokens: 200000, state: 'idle', cache, hasWindow: true, doneFor: 0, now: T0 + 52 * M };
  assert.equal(c.shouldCompact(base), true);
  assert.equal(c.shouldCompact({ ...base, enabled: false }), false);
  assert.equal(c.shouldCompact({ ...base, state: 'awaiting' }), false);   // keys would answer the prompt
  assert.equal(c.shouldCompact({ ...base, state: 'coding' }), false);
  assert.equal(c.shouldCompact({ ...base, hasWindow: false }), false);
  assert.equal(c.shouldCompact({ ...base, minTokens: 500000 }), false);
  assert.equal(c.shouldCompact({ ...base, doneFor: T0 }), false);         // already done this idle spell
  assert.equal(c.shouldCompact({ ...base, now: T0 + 30 * M }), false);    // too early
  assert.equal(c.shouldCompact({ ...base, now: T0 + 59.5 * M }), false);  // too late to finish in time
  assert.equal(c.shouldCompact({ ...base, cache: { ...cache, ttl: '5m' } }), false);
});

test('the going-cold line fires once inside the lead, and never when switched off', () => {
  const cache = { ttl: '1h', lastTs: T0, coldAt: T0 + H, ctxTokens: 400000, wakeTokens: 370000 };
  const base = { minTokens: 100000, cache, warnedFor: 0, now: T0 + 55 * M };
  assert.equal(c.shouldWarn(base), true);
  assert.equal(c.shouldWarn({ ...base, warnedFor: T0 }), false);
  assert.equal(c.shouldWarn({ ...base, minTokens: 0 }), false);
  assert.equal(c.shouldWarn({ ...base, minTokens: 500000 }), false);
  assert.equal(c.shouldWarn({ ...base, now: T0 + 20 * M }), false);
  assert.equal(c.shouldWarn({ ...base, now: T0 + 61 * M }), false);
});

test('cost to wake lists recent sessions, dearest first, and marks the open ones', () => {
  const now = T0 + 2 * H;
  const bySession = {
    a: { project: 'alpha', model: 'm', cache: { ttl: '1h', lastTs: T0, coldAt: T0 + H, ctxTokens: 100000, wakeTokens: 70000, wakeUSD: 1.4 } },
    b: { project: 'beta', model: 'm', cache: { ttl: '1h', lastTs: now - 10 * M, coldAt: now + 50 * M, ctxTokens: 500000, wakeTokens: 470000, wakeUSD: 9.4 } },
    old: { project: 'old', cache: { ttl: '1h', lastTs: now - 30 * 86400e3, coldAt: 0, ctxTokens: 9e5, wakeTokens: 9e5, wakeUSD: 18 } },
    sub: { project: 'alpha', cache: null },
  };
  const rows = c.wakeList(bySession, { now, days: 7, perPct: 2, open: new Map([['b', { id: 'sess:b', name: 'Beta', state: 'idle' }]]) });
  assert.deepEqual(rows.map((r) => r.sessionId), ['b', 'a']);
  assert.equal(rows[0].cold, false); assert.equal(rows[0].open, true); assert.equal(rows[0].wakePct, 4.7);
  assert.equal(rows[1].cold, true); assert.equal(rows[1].open, false);
  const t = c.wakeTotals([{ coldWakes: 9, coldCostUSD: 99 }, { coldWakes: 2, coldTokens: 5e5, coldCostUSD: 10 }, { coldWakes: 1, coldTokens: 1e5, coldCostUSD: 2 }], 2, 4);
  assert.deepEqual(t, { days: 2, count: 3, tokens: 6e5, costUSD: 12, pct: 3 });
});
