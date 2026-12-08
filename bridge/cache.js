'use strict';

// Prompt-cache maths: what a cache write costs, when a session's cache goes
// cold, and what the next prompt costs once it has.
//
// A session's whole conversation sits in Anthropic's prompt cache. Each request
// reads it back at a tenth of the input rate and renews its lifetime. Leave the
// session idle past that lifetime and the cache is gone: the next prompt writes
// the whole conversation again at the write rate (2x input for a 1-hour cache,
// 1.25x for a 5-minute one), which is 20 times what a warm read costs.
//
// Everything here is pure: no file reads, no clock of its own.

const TTL_MS = { '1h': 3600e3, '5m': 300e3 };

// Split one response's cache write by lifetime. Older transcripts carry only
// the total, so an unsplit write counts as a 5-minute one (the lower price).
function split(usage) {
  const u = usage || {};
  const total = Number(u.cache_creation_input_tokens) || 0;
  const cc = u.cache_creation && typeof u.cache_creation === 'object' ? u.cache_creation : null;
  if (!cc) return { w5: total, w1: 0 };
  const w1 = Number(cc.ephemeral_1h_input_tokens) || 0;
  const w5 = Number(cc.ephemeral_5m_input_tokens) || 0;
  // trust the total: anything the split does not account for is billed at the lower rate
  const rest = Math.max(0, total - w1 - w5);
  return { w5: w5 + rest, w1 };
}

// USD per million tokens for a 1-hour write. A price row may state its own.
function rate1h(rate) {
  if (!rate) return 0;
  return rate.cacheWrite1h != null ? Number(rate.cacheWrite1h) || 0 : (Number(rate.input) || 0) * 2;
}
function rate5m(rate) {
  if (!rate) return 0;
  return rate.cacheWrite != null ? Number(rate.cacheWrite) || 0 : (Number(rate.input) || 0) * 1.25;
}
function writeCost(rate, w5, w1) {
  return ((Number(w5) || 0) * rate5m(rate) + (Number(w1) || 0) * rate1h(rate)) / 1e6;
}
function writeRate(rate, ttl) { return ttl === '1h' ? rate1h(rate) : rate5m(rate); }

// A response that follows an idle gap longer than the cache lifetime, and that
// wrote most of its context instead of reading it, paid for a cold cache.
const COLD_SHARE = 0.5;       // share of the context that was written, not read
const COLD_MIN_TOKENS = 20000; // below this the re-cache is too small to matter

// One tracker per session's main transcript. Feed it each response once, in
// file order; subagent records and placeholder turns must be left out.
function tracker() {
  return {
    ttl: null,        // '1h' | '5m' | null (no cache write seen yet)
    lastTs: 0,        // ms of the last response
    ctxTokens: 0,     // what the last request sent: input + cache write + cache read
    prefixTokens: null, // the part every session shares (system prompt, tools); it stays warm
    model: '',
    wakes: [],        // cold wakes seen: { ts, tokens, costUSD }
  };
}

function feed(t, ts, usage, model, rate) {
  const u = usage || {};
  const input = Number(u.input_tokens) || 0;
  const read = Number(u.cache_read_input_tokens) || 0;
  const { w5, w1 } = split(u);
  const write = w5 + w1;
  const ctx = input + read + write;
  const at = Number(ts) || 0;

  if (t.prefixTokens === null) t.prefixTokens = read;
  if (t.lastTs && at && t.ttl && at - t.lastTs > TTL_MS[t.ttl] && write >= COLD_MIN_TOKENS && write >= ctx * COLD_SHARE) {
    t.wakes.push({ ts: at, tokens: write, costUSD: writeCost(rate, w5, w1) });
    t.prefixTokens = read;   // what was still warm after a real expiry: the best measure there is
  }
  if (w1 > 0) t.ttl = '1h'; else if (w5 > 0) t.ttl = '5m';
  if (at >= t.lastTs) { t.lastTs = at; t.ctxTokens = ctx; t.model = model || t.model; }
  return t;
}

// What the tile needs: when the cache goes cold and what the next prompt then
// costs. `coldAt` is a time, so the page counts down on its own clock.
function stateOf(t, rate) {
  if (!t || !t.ttl || !t.lastTs) return null;
  const wakeTokens = Math.max(0, t.ctxTokens - (t.prefixTokens || 0));
  return {
    ttl: t.ttl,
    lastTs: t.lastTs,
    coldAt: t.lastTs + TTL_MS[t.ttl],
    ctxTokens: t.ctxTokens,
    wakeTokens,
    wakeUSD: (wakeTokens * writeRate(rate, t.ttl)) / 1e6,
  };
}

// ── plan percent ─────────────────────────────────────────────────────────────
// On a plan the bill is a share of the 5-hour window, not dollars. The window's
// percent is known (status line or the terminal mod) and so is what this machine
// spent inside it at API rates, so dollars per percent follows. It is an
// estimate: usage from other devices counts toward the percent and not the spend.

function toMs(v) {
  if (v == null || v === '') return 0;
  if (typeof v === 'number') return v < 1e12 ? v * 1000 : v;
  const n = Number(v);
  if (Number.isFinite(n)) return n < 1e12 ? n * 1000 : n;
  return Date.parse(String(v)) || 0;
}

// spend: [[bucketStartMs, usd], ...] over the last few hours.
// Returns USD per percent of the 5-hour window, or null when it cannot be told.
const MIN_PCT = 5;   // under this the ratio is noise
function usdPerPct({ pct, resetsAt, spend, window5hUSD, now }) {
  const p = Number(pct);
  if (!Number.isFinite(p) || p < MIN_PCT) return null;
  const reset = toMs(resetsAt);
  let usd = 0;
  if (reset && Array.isArray(spend)) {
    const start = reset - 5 * 3600e3;
    if (start > (now || Date.now())) return null;
    for (const [at, v] of spend) if (at >= start - 300e3) usd += Number(v) || 0;
  } else {
    usd = Number(window5hUSD) || 0;
  }
  return usd > 0 ? usd / p : null;
}
function planPct(usd, perPct) {
  if (!perPct || !(usd > 0)) return null;
  return Math.round((usd / perPct) * 10) / 10;
}

// ── compact before cold ──────────────────────────────────────────────────────
// Should Gander type /compact into this session now? Only for a parked session
// (never one waiting on a prompt: the keys would answer it), only on a 1-hour
// cache, only once per idle spell, and only when the window is one Gander
// opened itself, so the keys cannot land anywhere else.
const LEAD_MS = 10 * 60e3;
function shouldCompact({ enabled, minTokens, state, cache, hasWindow, doneFor, now }) {
  if (!enabled || !cache || cache.ttl !== '1h' || !hasWindow) return false;
  if (state !== 'idle' && state !== 'done') return false;
  if (doneFor === cache.lastTs) return false;
  if (cache.ctxTokens < (Number(minTokens) || 0)) return false;
  const left = cache.coldAt - now;
  return left > 60e3 && left <= LEAD_MS;
}

// Should the "going cold" line be posted? Once per idle spell, inside the lead.
function shouldWarn({ minTokens, cache, warnedFor, now }) {
  const floor = Number(minTokens) || 0;
  if (!floor || !cache || cache.ttl !== '1h') return false;
  if (warnedFor === cache.lastTs || cache.wakeTokens < floor) return false;
  const left = cache.coldAt - now;
  return left > 0 && left <= LEAD_MS;
}

// ── cost to wake, across sessions ────────────────────────────────────────────
// bySession: usage.summary().bySession. open: Map sessionId -> { id, name, state }
// for sessions on the dashboard now. Dearest wake first.
function wakeList(bySession, { now, days = 7, perPct = null, open = new Map(), limit = 60 } = {}) {
  const since = now - days * 86400e3;
  const rows = [];
  for (const [sessionId, s] of Object.entries(bySession || {})) {
    const c = s && s.cache;
    if (!c || c.lastTs < since) continue;
    const o = open.get(sessionId) || null;
    rows.push({
      sessionId, project: s.project || '', model: s.model || '',
      lastTs: c.lastTs, ttl: c.ttl, coldAt: c.coldAt, cold: now >= c.coldAt,
      ctxTokens: c.ctxTokens, wakeTokens: c.wakeTokens,
      wakeUSD: Math.round(c.wakeUSD * 100) / 100, wakePct: planPct(c.wakeUSD, perPct),
      open: !!o, agentId: o ? o.id : '', name: o ? o.name || '' : '', state: o ? o.state || '' : '',
    });
  }
  rows.sort((a, b) => b.wakeUSD - a.wakeUSD || b.lastTs - a.lastTs);
  return rows.slice(0, limit);
}

// Cold wakes over the last `days` of usage.summary().byDay.
function wakeTotals(byDay, days = 7, perPct = null) {
  const t = { days, count: 0, tokens: 0, costUSD: 0, pct: null };
  for (const d of (byDay || []).slice(-days)) { t.count += d.coldWakes || 0; t.tokens += d.coldTokens || 0; t.costUSD += d.coldCostUSD || 0; }
  t.pct = planPct(t.costUSD, perPct);
  t.costUSD = Math.round(t.costUSD * 100) / 100;
  return t;
}

module.exports = { wakeList, wakeTotals, TTL_MS, LEAD_MS, split, rate1h, rate5m, writeCost, writeRate, tracker, feed, stateOf, toMs, usdPerPct, planPct, shouldCompact, shouldWarn };
