// The painted sheets the city uses, and the flat text drawn over an exported frame.
import { ATLAS } from '../tower-atlas.js';

function image(src) {
  return new Promise((resolve) => {
    const im = new Image();
    im.onload = () => resolve(im);
    im.onerror = () => resolve(null);      // a missing sheet is not fatal: plain surfaces are drawn
    im.src = src;
  });
}
let loading = null;
export function loadCityArt() {
  if (!loading) {
    // ?v= changes whenever the sheets are re-cut, so a cached old sheet is never paired with new cut positions
    const v = ATLAS.v ? '?v=' + ATLAS.v : '';
    loading = Promise.all([image('/art/tower_rooms.webp' + v), image('/art/tower_sprites.webp' + v), image('/art/tower_backdrop.webp' + v), image('/goose.png'), image('/art/tower_ground.webp' + v), image('/art/tower_mats.webp' + v), image('/art/tower_skyline.webp' + v), image('/art/tower_metals.webp' + v)])
      .then(([rooms, sprites, backdrop, logo, ground, mats, skyline, metals]) => ({ rooms, sprites, backdrop, logo, ground, mats, skyline, metals }));
  }
  return loading;
}

const FONT = 'Inter, "Segoe UI", system-ui, -apple-system, sans-serif';
function rr(ctx, x, y, w, h, r) {
  r = Math.min(r, w / 2, h / 2);
  ctx.beginPath(); ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r); ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
}

// Text over an exported frame (poster, time-lapse). o: { caption:{title,sub,color}, clock, endCard:{alpha,kicker,title,stats}, logo }
export function drawOverlay(ctx, W, H, o) {
  const u = Math.min(W, H) / 1080;
  ctx.save();
  if (o.clock) {
    ctx.font = `700 ${Math.round(34 * u)}px ${FONT}`; ctx.textAlign = 'left'; ctx.textBaseline = 'top';
    const tw = ctx.measureText(o.clock).width;
    ctx.fillStyle = 'rgba(12,10,8,0.6)'; rr(ctx, 36 * u, 36 * u, tw + 44 * u, 62 * u, 14 * u); ctx.fill();
    ctx.fillStyle = '#ffd98a'; ctx.fillText(o.clock, 58 * u, 50 * u);
  }
  if (o.caption) {
    const c = o.caption, y = H - 190 * u;
    const g = ctx.createLinearGradient(0, y - 80 * u, 0, H);
    g.addColorStop(0, 'rgba(0,0,0,0)'); g.addColorStop(1, 'rgba(0,0,0,0.72)');
    ctx.fillStyle = g; ctx.fillRect(0, y - 80 * u, W, H - y + 80 * u);
    ctx.fillStyle = c.color || '#F59E0B'; rr(ctx, 48 * u, y, 10 * u, 104 * u, 5 * u); ctx.fill();
    ctx.textAlign = 'left'; ctx.textBaseline = 'top';
    ctx.font = `800 ${Math.round(52 * u)}px ${FONT}`; ctx.fillStyle = '#ffffff'; ctx.fillText(c.title || '', 78 * u, y - 4 * u, W - 140 * u);
    ctx.font = `500 ${Math.round(34 * u)}px ${FONT}`; ctx.fillStyle = 'rgba(255,255,255,0.86)'; ctx.fillText(c.sub || '', 78 * u, y + 62 * u, W - 140 * u);
  }
  if (o.logo) {
    const s = 56 * u;
    ctx.globalAlpha = 0.92; ctx.drawImage(o.logo, W - s - 150 * u, 40 * u, s, s);
    ctx.font = `800 ${Math.round(34 * u)}px ${FONT}`; ctx.textAlign = 'left'; ctx.textBaseline = 'middle'; ctx.fillStyle = '#ffffff';
    ctx.fillText('Gander', W - 142 * u, 40 * u + s / 2 + 2 * u); ctx.globalAlpha = 1;
  }
  if (o.endCard) {
    const e = o.endCard, a = Math.max(0, Math.min(1, e.alpha));
    ctx.globalAlpha = a * 0.78; ctx.fillStyle = '#0b0a10'; ctx.fillRect(0, 0, W, H);
    ctx.globalAlpha = a; ctx.textAlign = 'center'; ctx.textBaseline = 'top';
    const tall = H > W, top = H * (tall ? 0.24 : 0.16);
    ctx.font = `600 ${Math.round(34 * u)}px ${FONT}`; ctx.fillStyle = '#ffd98a'; ctx.fillText(e.kicker || '', W / 2, top);
    ctx.font = `800 ${Math.round(84 * u)}px ${FONT}`; ctx.fillStyle = '#ffffff'; ctx.fillText(e.title || '', W / 2, top + 54 * u, W - 80 * u);
    const cols = tall ? 2 : 3, rows = Math.ceil(e.stats.length / cols), cw = (W - 160 * u) / cols, ch = 190 * u, y0 = top + 210 * u;
    e.stats.forEach((s, i) => {
      const x = 80 * u + cw * (i % cols) + cw / 2, y = y0 + ch * Math.floor(i / cols);
      ctx.font = `800 ${Math.round(88 * u)}px ${FONT}`; ctx.fillStyle = '#ffd98a'; ctx.fillText(String(s[0]), x, y, cw - 20 * u);
      ctx.font = `500 ${Math.round(32 * u)}px ${FONT}`; ctx.fillStyle = 'rgba(255,255,255,0.85)'; ctx.fillText(s[1], x, y + 100 * u, cw - 20 * u);
    });
    void rows;
  }
  ctx.restore();
}
