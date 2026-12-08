// What to show for a session's prompt cache. The bridge sends `agent.cache`:
//   { ttl, coldAt, wakeTokens, wakeUSD, wakePct, big }
// coldAt is a time, so every view counts down on its own clock with no wait.
// Only a 1-hour cache that is big enough to matter gets a mark (`big`): a
// 5-minute cache is cold most of the time, and a small one costs little.

export const LEAD_MS = 10 * 60e3;   // "going cold soon"
const HOUR = 3600e3;

export function wakePrice(c) {
  if (!c) return '';
  if (c.wakePct != null) return `about ${c.wakePct}% of your 5-hour window`;
  return `about $${(Number(c.wakeUSD) || 0).toFixed(2)} at API rates`;
}
export function wakePriceShort(c) {
  if (!c) return '';
  return c.wakePct != null ? `${c.wakePct}%` : `$${(Number(c.wakeUSD) || 0).toFixed(2)}`;
}
const kTok = (n) => (n >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : Math.round((Number(n) || 0) / 1000) + 'k');

export function cacheView(c, now) {
  if (!c || !c.big || c.ttl !== '1h' || !c.coldAt) return null;
  const left = c.coldAt - now;
  const cold = left <= 0;
  const mins = Math.max(1, Math.ceil(left / 60000));
  const what = `the next prompt re-caches ${kTok(c.wakeTokens)} tokens: ${wakePrice(c)}`;
  return {
    cold,
    soon: !cold && left <= LEAD_MS,
    mins,
    warmth: cold ? 0 : Math.min(1, left / HOUR),   // 1 = just used, 0 = cold
    label: cold ? '🧊 cold' : `🔥 ${mins}m`,
    text: cold ? 'Cache is cold' : `Cache stays warm for ${mins} more min`,
    detail: cold
      ? `Now ${what}. A fresh session costs less if you do not need the whole chat.`
      : `After that ${what}.`,
  };
}
