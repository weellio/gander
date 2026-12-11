'use strict';
// 🧮 Who used my 5-hour window? The plan percent counts everything on your
// account: Claude Code here, Claude Duet, claude.ai chat, Claude Code on other
// computers. Gander measures only the Claude Code spend on this machine. Sampled
// side by side, the two split the window: a rise in the percent that this
// machine's spend explains is "Claude Code here"; the rest came from elsewhere.
//
// The dollars-per-percent rate is learned as the median over 5-minute steps
// where both moved, so an odd step with Duet working too does not skew it.
// Until three such steps exist, any step with local spend counts as local:
// it never blames elsewhere without evidence. Pure; the bridge feeds samples.

const STEP_MS = 5 * 60e3;
const MAX_SAMPLES = 120;     // 10 hours at one per 5 minutes: more than one window
const MAX_RATES = 60;

function create() { return { samples: [], rates: [] }; }

// { t, pct, resetsAt, spend } — spend = cumulative Claude Code dollars on this machine
function feed(s, x) {
  if (!x || !Number.isFinite(x.pct) || !Number.isFinite(x.spend) || !Number.isFinite(x.t)) return false;
  const last = s.samples[s.samples.length - 1];
  const newWindow = !last
    || (x.resetsAt && last.resetsAt && Math.abs(x.resetsAt - last.resetsAt) > STEP_MS)
    || x.pct < last.pct - 3
    || x.t - last.t > 6 * 3600e3;
  if (newWindow) { s.samples = [{ t: x.t, pct: x.pct, resetsAt: x.resetsAt || 0, spend: x.spend }]; return true; }
  if (x.t - last.t < STEP_MS) return false;
  const dp = x.pct - last.pct, ds = x.spend - last.spend;
  if (dp >= 1 && ds > 0.01) { s.rates.push(ds / dp); if (s.rates.length > MAX_RATES) s.rates.shift(); }
  s.samples.push({ t: x.t, pct: x.pct, resetsAt: x.resetsAt || last.resetsAt || 0, spend: x.spend });
  if (s.samples.length > MAX_SAMPLES) s.samples.shift();
  return true;
}

function rate(s) {
  if (s.rates.length < 3) return null;
  const r = s.rates.slice().sort((a, b) => a - b);
  const m = r.length >> 1;
  return r.length % 2 ? r[m] : (r[m - 1] + r[m]) / 2;
}

// null until two samples exist in the current window
function report(s) {
  const sm = s.samples;
  if (sm.length < 2) return null;
  const r = rate(s);
  let here = 0, elsewhere = 0;
  for (let i = 1; i < sm.length; i++) {
    const dp = Math.max(0, sm[i].pct - sm[i - 1].pct);
    const ds = Math.max(0, sm[i].spend - sm[i - 1].spend);
    const mine = r ? Math.min(dp, ds / r) : (ds > 0.01 ? dp : 0);
    here += mine; elsewhere += dp - mine;
  }
  const first = sm[0], last = sm[sm.length - 1];
  const round = (v) => Math.round(v * 10) / 10;
  return {
    pct: last.pct, resetsAt: last.resetsAt || null, since: first.t, startPct: first.pct,
    herePct: round(here), elsewherePct: round(elsewhere),
    usdPerPct: r == null ? null : Math.round(r * 1000) / 1000, learned: r != null,
  };
}

module.exports = { create, feed, rate, report, STEP_MS };
