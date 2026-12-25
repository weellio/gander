'use strict';

// Token-usage & cost analytics over Claude Code session transcripts.
// Streams ~/.claude/projects/<encoded-cwd>/<session>.jsonl line-by-line (readline),
// aggregates token usage from assistant-message lines, and prices it.
//
// Public API:  module.exports = { summary }
// summary() is cached in-module with a 60s TTL.

const fs = require('fs');
const path = require('path');
const os = require('os');
const readline = require('readline');
const cache = require('./cache');   // cache-write prices by lifetime + cold-cache tracking

// ---------------------------------------------------------------------------
// PRICING — USD per 1,000,000 tokens, from platform.claude.com/docs/en/about-claude/pricing
// (read 2026-12-24). One row per model version; the LONGEST key found in the
// model id wins ("opus-5-5" beats "opus-5" beats "opus"). The bare family keys
// price a version this table does not know yet at the newest known rate.
// cacheWrite is a 5-minute write, cacheWrite1h a 1-hour one. Unknown -> $0.
// ---------------------------------------------------------------------------
const row = (input, output, cacheWrite, cacheWrite1h, cacheRead) => ({ input, output, cacheWrite, cacheWrite1h, cacheRead });
const PRICING = {
  'fable-5-2':  row(8, 40, 10, 16, 0.20),
  'fable-5-1':  row(10, 50, 12.5, 20, 0.25),
  'fable-5':    row(10, 50, 12.5, 20, 1.00),
  'opus-5-6':   row(4, 20, 5, 8, 0.20),
  'opus-5-5':   row(4, 20, 5, 8, 0.20),
  'opus-5':     row(5, 25, 6.25, 10, 0.50),
  'opus-4-8':   row(5, 25, 6.25, 10, 0.50),
  'opus-4-7':   row(5, 25, 6.25, 10, 0.50),
  'opus-4-6':   row(5, 25, 6.25, 10, 0.50),
  'opus-4-5':   row(5, 25, 6.25, 10, 0.50),
  'opus-4':     row(15, 75, 18.75, 30, 1.50),   // Opus 4 and 4.1
  '3-opus':     row(15, 75, 18.75, 30, 1.50),
  'sonnet-5-6': row(2, 10, 2.5, 4, 0.10),
  'sonnet-5-5': row(2, 10, 2.5, 4, 0.10),
  'sonnet-5':   row(2, 10, 2.5, 4, 0.20),
  'sonnet-4':   row(3, 15, 3.75, 6, 0.30),      // Sonnet 4, 4.5, 4.6
  '3-5-sonnet': row(3, 15, 3.75, 6, 0.30),
  '3-7-sonnet': row(3, 15, 3.75, 6, 0.30),
  'haiku-5-5':  row(0.10, 0.50, 0.125, 0.20, 0.01),  // prompts over 100K tokens: 5x (see rateFor)
  'haiku-4-5':  row(1, 5, 1.25, 2, 0.10),
  '3-5-haiku':  row(0.80, 4, 1, 1.6, 0.08),
  '3-haiku':    row(0.25, 1.25, 0.30, 0.50, 0.03),
  // a newer version than the rows above: the newest known rate of its family
  fable:  row(8, 40, 10, 16, 0.20),
  opus:   row(4, 20, 5, 8, 0.20),
  sonnet: row(2, 10, 2.5, 4, 0.10),
  haiku:  row(0.10, 0.50, 0.125, 0.20, 0.01),
};
// a key must not run on into more digits: "fable-5-20260101" is Fable 5, not Fable 5.2
const KEYS = Object.keys(PRICING).sort((a, b) => b.length - a.length).map((k) => [k, new RegExp(k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?!\\d)')]);
// Haiku 5.5 charges a whole request 5x when its prompt (input + cache read + cache write) passes 100K tokens.
const HAIKU55_BIG = 100000;
const times = (r, k) => ({ input: r.input * k, output: r.output * k, cacheWrite: r.cacheWrite * k, cacheWrite1h: r.cacheWrite1h * k, cacheRead: r.cacheRead * k });
const ZERO = { input: 0, output: 0, cacheWrite: 0, cacheWrite1h: 0, cacheRead: 0 };

// Optional per-model price overrides from bridge/aoc-config.json, so non-Anthropic
// or local backends (e.g. routed through claude-code-router) get priced correctly:
//   { "pricing": { "deepseek": { "input": 0.27, "output": 1.10 },
//                  "gemini-2.5-flash": { "input": 0.30, "output": 2.50 } } }
// Keys match as case-insensitive substrings of the model id (first hit wins);
// cacheWrite/cacheRead default to 1.25x / 0.1x input if you omit them, and
// cacheWrite1h (a 1-hour cache write) to 2x input.
const CONFIG_PATH = path.join(__dirname, 'aoc-config.json');
function pricingOverrides() {
  try { const c = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8')); return c && c.pricing && typeof c.pricing === 'object' ? c.pricing : {}; }
  catch (_) { return {}; }
}
function normRate(r) {
  r = r || {};
  const inp = Number(r.input) || 0;
  return {
    input: inp,
    output: Number(r.output) || 0,
    cacheWrite: r.cacheWrite != null ? Number(r.cacheWrite) || 0 : inp * 1.25,
    cacheWrite1h: r.cacheWrite1h != null ? Number(r.cacheWrite1h) || 0 : inp * 2,
    cacheRead: r.cacheRead != null ? Number(r.cacheRead) || 0 : inp * 0.1,
  };
}

// promptTokens (optional): the request's input + cache read + cache write, for
// Haiku 5.5's large-prompt rate. Callers that only know a session total leave it out.
function rateFor(model, overrides, promptTokens) {
  const m = String(model || '').toLowerCase().replace(/mythos/g, 'fable');   // Mythos is priced as Fable
  if (overrides) {
    for (const key of Object.keys(overrides)) {
      if (key && m.includes(String(key).toLowerCase())) return normRate(overrides[key]);
    }
  }
  const hit = KEYS.find(([, re]) => re.test(m));
  if (!hit) return ZERO;
  const key = hit[0];   // non-Claude / local / unknown → unpriced unless set in config.pricing
  const r = PRICING[key];
  return key === 'haiku-5-5' && promptTokens > HAIKU55_BIG ? times(r, 5) : r;
}

// Context window (tokens) per model — for the "how full / near auto-compact" gauge.
// Claude Code auto-compacts as the context approaches the model limit, so fill %
// (latest turn's context size ÷ this) is a usable "compact soon" signal.
function contextMaxFor(model, observed) {
  // Current Claude models are 200k context; some offer a 1M beta window. We can't
  // always tell the window from the id, so if a turn's observed context already
  // exceeds 200k the session must be on the larger window — step up so the fill %
  // stays meaningful instead of pinning at 100%.
  if (observed && observed > 200000) return 1000000;
  return 200000;
}

// "What would this have cost on a cheaper model?" — the same tokens at Sonnet and
// Haiku list prices. Only for sessions on a pricier model (Opus / Fable), and
// only the PRICE: it makes no claim that the cheaper model would have done the
// job as well. (Token counts differ a little between models; this ignores that.)
function whatIf(s) {
  const m = String((s && s.ctxModel) || '').toLowerCase();
  if (!/opus|fable|mythos/.test(m)) return null;
  const at = (k) => {
    const r = PRICING[k];
    const w1 = s.cacheWrite1h || 0, w5 = Math.max(0, (s.cacheWrite || 0) - w1);
    return Math.round((((s.input || 0) * r.input + (s.output || 0) * r.output + (s.cacheRead || 0) * r.cacheRead) / 1e6 + cache.writeCost(r, w5, w1)) * 100) / 100;
  };
  return { sonnet: at('sonnet'), haiku: at('haiku') };
}

// w5 / w1: cache-write tokens by lifetime (5-minute / 1-hour). They are priced
// apart because a 1-hour write costs 2x input against 1.25x.
function costOf(model, input, output, w5, w1, cacheRead, overrides) {
  const r = rateFor(model, overrides, input + w5 + w1 + cacheRead);
  return (
    (input / 1e6) * r.input +
    (output / 1e6) * r.output +
    cache.writeCost(r, w5, w1) +
    (cacheRead / 1e6) * r.cacheRead
  );
}

// ---------------------------------------------------------------------------
// Cache
// ---------------------------------------------------------------------------
const TTL_MS = 60 * 1000;
let _cache = null;
let _cacheAt = 0;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
function projectsRoot() {
  return path.join(os.homedir(), '.claude', 'projects');
}

// Decode an encoded dir name back into something path-like, used only as a
// fallback when a line has no cwd. e.g. "d--Files-sourcecode-Claude-Dashboard".
function decodeDirName(name) {
  if (!name) return '';
  // Leading "<drive>--" -> "<drive>:\", remaining "-" -> "\"
  const m = name.match(/^([a-zA-Z])--(.*)$/);
  if (m) return m[1] + ':\\' + m[2].replace(/-/g, '\\');
  return name.replace(/-/g, path.sep);
}

function basenameOf(p) {
  if (!p) return '(unknown)';
  const parts = String(p).split(/[\\/]+/).filter(Boolean);
  return parts.length ? parts[parts.length - 1] : String(p);
}

function dayKey(ts) {
  // 'YYYY-MM-DD' in local time
  const d = new Date(ts);
  if (isNaN(d.getTime())) return null;
  const y = d.getFullYear();
  const mo = String(d.getMonth() + 1).padStart(2, '0');
  const da = String(d.getDate()).padStart(2, '0');
  return `${y}-${mo}-${da}`;
}

function listJsonlFiles(root) {
  // Recursive: transcripts live at <encoded-cwd>/<session>.jsonl AND nested
  // sub-agent transcripts at <encoded-cwd>/<session>/subagents/agent-*.jsonl.
  // `dir` is kept as the top-level encoded-cwd dir name for the decode fallback.
  const out = [];
  const walk = (dir, topDir) => {
    let ents;
    try {
      ents = fs.readdirSync(dir, { withFileTypes: true });
    } catch (_) {
      return;
    }
    for (const e of ents) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) walk(full, topDir);
      else if (e.isFile() && e.name.endsWith('.jsonl')) out.push({ file: full, dir: topDir });
    }
  };
  let top;
  try {
    top = fs.readdirSync(root, { withFileTypes: true });
  } catch (_) {
    return out;
  }
  for (const d of top) if (d.isDirectory()) walk(path.join(root, d.name), d.name);
  return out;
}

function streamLines(file, onObj) {
  return new Promise((resolve) => {
    let stream;
    try {
      stream = fs.createReadStream(file, { encoding: 'utf8' });
    } catch (_) {
      return resolve();
    }
    stream.on('error', () => resolve());
    const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });
    rl.on('line', (line) => {
      if (!line) return;
      let obj;
      try {
        obj = JSON.parse(line);
      } catch (_) {
        return; // skip bad lines
      }
      try {
        onObj(obj);
      } catch (_) {
        /* never let one record break the stream */
      }
    });
    rl.on('close', resolve);
    rl.on('error', () => resolve());
  });
}

// Canonicalise a path for display (uppercase Windows drive letter).
function canonPath(p) {
  if (!p || typeof p !== 'string') return p;
  return /^[a-z]:/.test(p) ? p[0].toUpperCase() + p.slice(1) : p;
}
// Case-insensitive grouping key (Windows paths differ only by drive-letter case).
function projKey(p) { return process.platform === 'win32' ? String(p).toLowerCase() : p; }

// ---------------------------------------------------------------------------
// Core aggregation
// ---------------------------------------------------------------------------
async function build() {
  const root = projectsRoot();
  const entries = listJsonlFiles(root);
  const overrides = pricingOverrides();   // per-model price overrides (config) — for non-Claude backends

  const totals = {
    inputTokens: 0,
    outputTokens: 0,
    cacheWriteTokens: 0,
    cacheReadTokens: 0,
    totalTokens: 0,
    costUSD: 0,
  };

  const projects = new Map(); // cwd -> acc
  const models = new Map();   // model -> acc
  const days = new Map();     // 'YYYY-MM-DD' -> { costUSD, tokens }
  const sessions = new Map(); // sessionId -> acc

  // Rolling 5-hour window — the granularity subscription plans meter on. Pure
  // "recent burn" telemetry: how much landed in the last 5h across all sessions.
  // (The window's actual reset time comes live from dispatch rate_limit_events.)
  const windowStartMs = Date.now() - 5 * 3600 * 1000;
  const window5h = { costUSD: 0, tokens: 0, outputTokens: 0, messages: 0 };
  // Spend in 5-minute buckets over the last 6 hours, so the bridge can price a
  // percent of the plan's own 5-hour window (which starts when it starts, not now).
  const BUCKET_MS = 300e3;
  const spendFromMs = Date.now() - 6 * 3600 * 1000;
  const spend = new Map();     // bucketStartMs -> usd
  const trackers = new Map();  // sessionId -> cache tracker (main transcripts only)
  const subDir = path.sep + 'subagents' + path.sep;

  for (const entry of entries) {
    const sessionId = path.basename(entry.file).replace(/\.jsonl$/i, '');
    // Dedup streaming partials: same request/message id is logged many times.
    const seen = new Set();
    const isMain = !entry.file.includes(subDir);

    await streamLines(entry.file, (o) => {
      if (!o || o.type !== 'assistant') return;
      const msg = o.message;
      if (!msg || !msg.usage) return;

      const u = msg.usage;
      const input = Number(u.input_tokens) || 0;
      const output = Number(u.output_tokens) || 0;
      const cacheWrite = Number(u.cache_creation_input_tokens) || 0;
      const cacheRead = Number(u.cache_read_input_tokens) || 0;

      // Skip duplicate streaming lines for the same response.
      const dedupId = o.requestId || (msg && msg.id);
      if (dedupId) {
        if (seen.has(dedupId)) return;
        seen.add(dedupId);
      }

      const model = msg.model || 'unknown';
      const cwd = canonPath(o.cwd || decodeDirName(entry.dir));
      const ts = o.timestamp || null;
      const tokens = input + output + cacheWrite + cacheRead;
      const { w5, w1 } = cache.split(u);
      const cost = costOf(model, input, output, w5, w1, cacheRead, overrides);
      const tms = ts ? Date.parse(ts) : 0;

      // rolling 5h window
      if (tms) {
        if (tms >= windowStartMs) { window5h.costUSD += cost; window5h.tokens += tokens; window5h.outputTokens += output; window5h.messages++; }
        if (tms >= spendFromMs) { const b = Math.floor(tms / BUCKET_MS) * BUCKET_MS; spend.set(b, (spend.get(b) || 0) + cost); }
      }

      // Cache state: the main chain only. A sub-agent has its own cache, and a
      // placeholder turn made no request, so neither renews this session's.
      let wake = null;
      if (isMain && !o.isSidechain && model !== '<synthetic>' && tms) {
        let tr = trackers.get(sessionId);
        if (!tr) { tr = cache.tracker(); trackers.set(sessionId, tr); }
        const before = tr.wakes.length;
        cache.feed(tr, tms, u, model, rateFor(model, overrides));
        if (tr.wakes.length > before) wake = tr.wakes[tr.wakes.length - 1];
      }

      // totals
      totals.inputTokens += input;
      totals.outputTokens += output;
      totals.cacheWriteTokens += cacheWrite;
      totals.cacheReadTokens += cacheRead;
      totals.totalTokens += tokens;
      totals.costUSD += cost;

      // by project (case-insensitive key so D:\ and d:\ merge; keep first display path)
      const pk = projKey(cwd);
      let p = projects.get(pk);
      if (!p) {
        p = { path: cwd, tokens: 0, costUSD: 0, sessions: new Set(), lastActive: null, input: 0, output: 0, cacheWrite: 0, cacheRead: 0 };
        projects.set(pk, p);
      }
      p.tokens += tokens;
      p.costUSD += cost;
      p.input += input;
      p.output += output;
      p.cacheWrite += cacheWrite;
      p.cacheRead += cacheRead;
      p.sessions.add(sessionId);
      if (ts && (!p.lastActive || ts > p.lastActive)) p.lastActive = ts;

      // by model
      let m = models.get(model);
      if (!m) {
        m = { model, tokens: 0, costUSD: 0 };
        models.set(model, m);
      }
      m.tokens += tokens;
      m.costUSD += cost;

      // by day
      const dk = ts && dayKey(ts);
      if (dk) {
        let dd = days.get(dk);
        if (!dd) {
          dd = { costUSD: 0, tokens: 0, coldWakes: 0, coldTokens: 0, coldCostUSD: 0 };
          days.set(dk, dd);
        }
        dd.costUSD += cost;
        dd.tokens += tokens;
        if (wake) { dd.coldWakes++; dd.coldTokens += wake.tokens; dd.coldCostUSD += wake.costUSD; }
      }

      // by session
      let s = sessions.get(sessionId);
      if (!s) {
        s = {
          sessionId, project: cwd, tokens: 0, costUSD: 0, lastActive: null,
          input: 0, output: 0, cacheWrite: 0, cacheWrite1h: 0, cacheRead: 0, outputCost: 0,
          coldWakes: 0, coldTokens: 0, coldCostUSD: 0,
          ctxTokens: 0, ctxModel: model, ctxTs: null,
        };
        sessions.set(sessionId, s);
      }
      s.tokens += tokens;
      s.costUSD += cost;
      s.input += input;
      s.output += output;
      s.cacheWrite += cacheWrite;
      s.cacheWrite1h += w1;
      s.cacheRead += cacheRead;
      if (wake) { s.coldWakes++; s.coldTokens += wake.tokens; s.coldCostUSD += wake.costUSD; }
      s.outputCost += (output / 1e6) * rateFor(model, overrides).output;
      if (ts && (!s.lastActive || ts > s.lastActive)) s.lastActive = ts;
      // Latest turn's context size = everything fed to the model that turn
      // (fresh input + cache write + cache read). Tracks the most recent turn so
      // ctxTokens reflects "how full is it right now", which drives the fill gauge.
      if (!s.ctxTs || (ts && ts >= s.ctxTs)) {
        s.ctxTs = ts;
        s.ctxTokens = input + cacheWrite + cacheRead;
        s.ctxModel = model;
      }
    });
  }

  // byProject
  const byProject = Array.from(projects.values())
    .map((p) => {
      const inputSide = p.input + p.cacheWrite + p.cacheRead;
      return {
        project: basenameOf(p.path),
        path: p.path,
        tokens: p.tokens,
        costUSD: p.costUSD,
        sessions: p.sessions.size,
        lastActive: p.lastActive,
        // why two projects with very different token counts can cost the same:
        effRate: p.tokens > 0 ? p.costUSD / (p.tokens / 1e6) : 0,   // $ per million tokens
        cacheHit: inputSide > 0 ? p.cacheRead / inputSide : 0,      // share of input-side tokens served from cache
      };
    })
    .sort((a, b) => b.costUSD - a.costUSD);

  // byModel
  const byModel = Array.from(models.values()).sort((a, b) => b.costUSD - a.costUSD);

  // byDay — last 30 calendar days incl. zero days
  const byDay = [];
  const today = new Date();
  for (let i = 29; i >= 0; i--) {
    const d = new Date(today.getFullYear(), today.getMonth(), today.getDate() - i);
    const y = d.getFullYear();
    const mo = String(d.getMonth() + 1).padStart(2, '0');
    const da = String(d.getDate()).padStart(2, '0');
    const key = `${y}-${mo}-${da}`;
    const hit = days.get(key);
    byDay.push({ date: key, costUSD: hit ? hit.costUSD : 0, tokens: hit ? hit.tokens : 0, coldWakes: hit ? hit.coldWakes : 0, coldTokens: hit ? hit.coldTokens : 0, coldCostUSD: hit ? hit.coldCostUSD : 0 });
  }

  // topSessions — top 10 by cost
  const topSessions = Array.from(sessions.values())
    .map((s) => ({
      sessionId: s.sessionId,
      project: basenameOf(s.project),
      costUSD: s.costUSD,
      tokens: s.tokens,
      lastActive: s.lastActive,
    }))
    .sort((a, b) => b.costUSD - a.costUSD)
    .slice(0, 10);

  // bySession — cost/tokens + efficiency gauges keyed by sessionId, for live
  // per-agent lookup in the agent modal:
  //   outShare  — output's share of spend (output is 5x input; high = verbose)
  //   cacheHit  — fraction of input-side tokens served from cache (high = efficient)
  //   ctxPct    — latest turn's context ÷ model limit (high = near auto-compact)
  //   cache     — when the prompt cache goes cold and what the next prompt then costs
  const bySession = {};
  for (const s of sessions.values()) {
    const inputSide = s.input + s.cacheWrite + s.cacheRead;
    const ctxMax = contextMaxFor(s.ctxModel, s.ctxTokens);
    bySession[s.sessionId] = {
      project: basenameOf(s.project),
      lastActive: s.lastActive,
      costUSD: s.costUSD,
      tokens: s.tokens,
      input: s.input,
      output: s.output,
      cacheWrite: s.cacheWrite,
      cacheWrite1h: s.cacheWrite1h,
      cacheRead: s.cacheRead,
      coldWakes: s.coldWakes,
      coldTokens: s.coldTokens,
      coldCostUSD: s.coldCostUSD,
      cache: trackers.has(s.sessionId) ? cache.stateOf(trackers.get(s.sessionId), rateFor(trackers.get(s.sessionId).model, overrides)) : null,
      outShare: s.costUSD > 0 ? s.outputCost / s.costUSD : 0,
      cacheHit: inputSide > 0 ? s.cacheRead / inputSide : 0,
      ctxTokens: s.ctxTokens,
      ctxMax,
      ctxPct: ctxMax > 0 ? Math.min(1, s.ctxTokens / ctxMax) : 0,
      model: s.ctxModel || '',
      whatIf: whatIf(s),
    };
  }

  return {
    totals,
    byProject,
    byModel,
    byDay,
    topSessions,
    bySession,
    window5h,
    spend: Array.from(spend.entries()).sort((a, b) => a[0] - b[0]),
    generatedAt: new Date().toISOString(),
    fileCount: entries.length,
  };
}

// summary() — public, cached. NOTE: build() is async (readline), but the
// route calls summary() synchronously. We resolve the async build into the
// cache and serve the cached value; the very first call returns an empty
// shell and warms the cache. In practice this is called repeatedly (polling),
// so callers get real data within one TTL window. If you prefer a guaranteed
// fresh first response, await summaryAsync() instead.
// One scan at a time. A scan of every transcript takes tens of seconds, and
// callers arrive more often than that (the 30s burn sampler, the panels). Each
// used to start its own scan once the cache was stale, so scans piled up and
// none finished. Now every caller waits on the same one.
let _inflight = null;
function refresh() {
  if (!_inflight) {
    _inflight = build()
      .then((res) => { _cache = res; _cacheAt = Date.now(); return res; })
      .finally(() => { _inflight = null; });
  }
  return _inflight;
}

function emptyShape() {
  const byDay = [];
  const today = new Date();
  for (let i = 29; i >= 0; i--) {
    const d = new Date(today.getFullYear(), today.getMonth(), today.getDate() - i);
    const y = d.getFullYear();
    const mo = String(d.getMonth() + 1).padStart(2, '0');
    const da = String(d.getDate()).padStart(2, '0');
    byDay.push({ date: `${y}-${mo}-${da}`, costUSD: 0, tokens: 0, coldWakes: 0, coldTokens: 0, coldCostUSD: 0 });
  }
  return {
    totals: { inputTokens: 0, outputTokens: 0, cacheWriteTokens: 0, cacheReadTokens: 0, totalTokens: 0, costUSD: 0 },
    byProject: [],
    byModel: [],
    byDay,
    topSessions: [],
    bySession: {},
    window5h: { costUSD: 0, tokens: 0, outputTokens: 0, messages: 0 },
    spend: [],
    generatedAt: new Date().toISOString(),
    fileCount: 0,
  };
}

async function summaryAsync() {
  const now = Date.now();
  if (_cache && now - _cacheAt < TTL_MS) return _cache;
  return refresh();
}

// Synchronous-facing API expected by the route (sendJson(res, 200, usage.summary())).
// Returns the cached value if fresh; otherwise kicks off a rebuild and returns
// the last-known cache (or an empty shell on the very first call).
function summary() {
  const now = Date.now();
  if (_cache && now - _cacheAt < TTL_MS) return _cache;

  refresh().catch(() => {});

  return _cache || emptyShape();
}

module.exports = { summary, summaryAsync, PRICING, rateFor, costOf, whatIf };
