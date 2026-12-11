'use strict';
// 🤫 Wait for a quiet moment. While you are typing prompts, a low-priority alert
// (a session finished, context nearly full, a plan-limit note) waits until you
// stop for a while, then lands as one batch. Alerts that need you now (a
// question, a permission, a held command, runaway cost, an error, two sessions
// on one file) never wait. Pure: the bridge feeds it times and sends what it returns.

const URGENT = new Set(['awaiting', 'permission', 'danger', 'runaway', 'error', 'collision']);
const MAX_HELD = 50;

function normalize(c) {
  const o = c && typeof c === 'object' ? c : {};
  const num = (v, min, max, d) => { const n = Number(v); return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : d; };
  return {
    enabled: o.lullEnabled !== false,
    seconds: num(o.lullSeconds, 15, 600, 60),
    maxMinutes: num(o.lullMaxMinutes, 1, 60, 10),
  };
}

function create() { return { lastActive: -Infinity, held: [] }; }   // nobody has typed yet

// a prompt you typed (any session) counts as "you are busy"
function note(l, now) { l.lastActive = Math.max(l.lastActive, now); }

function shouldHold(l, kind, c, now) {
  if (!c.enabled || URGENT.has(kind)) return false;
  return now - l.lastActive < c.seconds * 1000;
}

function hold(l, item, now) {
  l.held.push({ ...item, at: now });
  if (l.held.length > MAX_HELD) l.held.splice(0, l.held.length - MAX_HELD);
}

// Everything held, once you have been quiet long enough (or the oldest has waited
// the longest allowed). Turning the setting off releases the lot at once.
function due(l, c, now) {
  if (!l.held.length) return [];
  const quietLongEnough = now - l.lastActive >= c.seconds * 1000;
  const waitedTooLong = now - l.held[0].at >= c.maxMinutes * 60000;
  if (c.enabled && !quietLongEnough && !waitedTooLong) return [];
  const out = l.held; l.held = [];
  return out;
}

// One pop-up for several held desktop alerts.
function combineDesktop(items) {
  if (items.length === 1) return { title: items[0].title, message: items[0].message };
  const lines = items.map((x) => String(x.title || '').replace(/^Gander\s*[—-]\s*/, '') + (x.message ? ': ' + x.message : ''));
  return { title: `Gander — ${items.length} updates while you were busy`, message: lines.join(' · ') };
}

module.exports = { URGENT, normalize, create, note, shouldHold, hold, due, combineDesktop };
