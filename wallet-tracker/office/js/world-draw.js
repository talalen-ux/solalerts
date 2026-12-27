// Everything drawn on 2D canvases for the world: floor, holo boards, desk monitors, wall screen, ticker.
import { ROOM, DESKS, TRADERS, VISIT_Z, SEAT_Z, toWorld } from './layout.js';
import { seeded } from './world-kit.js';

export const UP = '#4dffa0', DOWN = '#ff6b86', FLAT = '#ffffff';
const INK = '#17103a';

let family = null;
export function font(size, weight = 900) {
  if (!family) {
    const css = (st => (st.getPropertyValue('--body') || st.getPropertyValue('--display')).trim())(getComputedStyle(document.documentElement));
    family = (css ? css + ',' : '') + '"Arial Black","Segoe UI Black",Verdana,system-ui,sans-serif';
  }
  return `${weight} ${size}px ${family}`;
}

const num = v => (Number.isFinite(+v) ? +v : 0);
export function usd(v) {
  v = num(v);
  const a = Math.abs(v), s = v < 0 ? '-' : '';
  if (a >= 1e9) return `${s}$${(a / 1e9).toFixed(1)}B`;
  if (a >= 1e6) return `${s}$${(a / 1e6).toFixed(1)}M`;
  if (a >= 1e4) return `${s}$${(a / 1e3).toFixed(1)}K`;
  return `${s}$${Math.round(a).toLocaleString('en-US')}`;
}
export const signed = v => (num(v) > 0 ? '+' : '') + usd(v);
/** pnlPct is a percentage; fall back to equity against cash put in if it is missing. */
export function pct(v) {
  v = num(v);
  const a = Math.abs(v);
  if (a < 0.05) return '0.0%';
  return `${v > 0 ? '+' : ''}${v.toFixed(a >= 100 ? 0 : 1)}%`;
}
const tone = v => (num(v) > 0 ? UP : num(v) < 0 ? DOWN : FLAT);
const clean = s => String(s ?? '').replace(/[\u0000-\u001f]/g, ' ').trim();
const clock = ms => {
  const d = new Date(num(ms));
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};

function rr(c, x, y, w, h, r) { c.beginPath(); c.roundRect(x, y, w, h, r); }
/** Text shrunk, then cut, to fit maxW. */
function text(c, s, x, y, maxW, size, color, align = 'left', weight = 900) {
  s = clean(s);
  c.textAlign = align; c.textBaseline = 'middle'; c.fillStyle = color;
  let f = size;
  c.font = font(f, weight);
  while (f > size * 0.6 && c.measureText(s).width > maxW) c.font = font(--f, weight);
  if (c.measureText(s).width > maxW) {
    let a = [...s];
    while (a.length > 1 && c.measureText(a.join('') + '…').width > maxW) a.pop();
    s = a.join('') + '…';
  }
  c.fillText(s, x, y);
  return Math.min(maxW, c.measureText(s).width);
}
function slant(c, x, y, w, h, k) {
  c.beginPath(); c.moveTo(x + k, y); c.lineTo(x + w, y); c.lineTo(x + w - k, y + h); c.lineTo(x, y + h); c.closePath();
}
function arrow(c, x, y, s, v) {
  c.fillStyle = tone(v);
  c.beginPath();
  if (num(v) > 0) { c.moveTo(x, y + s * 0.45); c.lineTo(x + s / 2, y - s * 0.45); c.lineTo(x + s, y + s * 0.45); }
  else if (num(v) < 0) { c.moveTo(x, y - s * 0.45); c.lineTo(x + s / 2, y + s * 0.45); c.lineTo(x + s, y - s * 0.45); }
  else c.rect(x, y - s * 0.12, s, s * 0.24);
  c.closePath(); c.fill();
}

// ---------------------------------------------------------------- floor
export function drawFloor({ ctx: c, w, h }, depth) {
  const S = w / ROOM.w;
  const px = x => (x + ROOM.w / 2) * S, pz = z => (z + ROOM.d / 2) * S;
  c.fillStyle = '#7f8cf5'; c.fillRect(0, 0, w, h);
  const rnd = seeded(5), T = 2;
  for (let i = 0; i < ROOM.w / T; i++) for (let j = 0; j < depth / T; j++) {
    c.fillStyle = (i + j) % 2 ? '#8794fa' : '#7986f0';
    c.fillRect(i * T * S, j * T * S, T * S, T * S);
    if (rnd() < 0.1) { c.fillStyle = 'rgba(255,255,255,.10)'; rr(c, (i * T + .12) * S, (j * T + .12) * S, (T - .24) * S, (T - .24) * S, .2 * S); c.fill(); }
  }
  c.strokeStyle = 'rgba(52,40,140,.35)'; c.lineWidth = 0.035 * S;
  for (let i = 0; i <= ROOM.w; i += T) { c.beginPath(); c.moveTo(i * S, 0); c.lineTo(i * S, h); c.stroke(); }
  for (let j = 0; j <= depth; j += T) { c.beginPath(); c.moveTo(0, j * S); c.lineTo(w, j * S); c.stroke(); }
  // Centre aisle with chevrons that lead to the big screen.
  const g = c.createLinearGradient(0, pz(3 - ROOM.d / 2 - 1), 0, pz(ROOM.d / 2));
  g.addColorStop(0, '#a44bff'); g.addColorStop(.5, '#5a5cff'); g.addColorStop(1, '#22b8ff');
  c.fillStyle = '#2f2482'; rr(c, px(-2.5), pz(2.4 - ROOM.d / 2), 5 * S, (ROOM.d + 1) * S, .7 * S); c.fill();
  c.fillStyle = g; rr(c, px(-2.3), pz(2.6 - ROOM.d / 2), 4.6 * S, (ROOM.d + 1) * S, .55 * S); c.fill();
  c.save(); rr(c, px(-2.3), pz(2.6 - ROOM.d / 2), 4.6 * S, (ROOM.d + 1) * S, .55 * S); c.clip();
  c.lineJoin = 'round'; c.lineCap = 'round';
  for (let z = 4 - ROOM.d / 2; z < ROOM.d / 2 + 2; z += 2.5) {
    c.strokeStyle = 'rgba(255,255,255,.2)'; c.lineWidth = .42 * S;
    c.beginPath(); c.moveTo(px(-1.25), pz(z + .6)); c.lineTo(px(0), pz(z - .3)); c.lineTo(px(1.25), pz(z + .6)); c.stroke();
  }
  c.restore();
  // The Hyperliquid pit: its own dark-teal carpet, named on the floor.
  const pit = DESKS.filter((_, i) => TRADERS[i].venue === 'hl').map(d => d.z);
  if (pit.length) {
    const z0 = Math.min(...pit) - 2.4, z1 = Math.max(...pit) + 2.2;
    for (const x of [-10.8, 3]) {
      c.fillStyle = '#0c5a5c'; rr(c, px(x), pz(z0), 7.8 * S, (z1 - z0) * S, .8 * S); c.fill();
      c.strokeStyle = '#5ff0cf'; c.lineWidth = .1 * S; c.stroke();
      text(c, 'HYPERLIQUID', px(x + 3.9), pz(z1 - .55), 6 * S, .8 * S, 'rgba(151,252,228,.9)', 'center');
    }
  }
  // A pad in the trader's colour under every desk, and a ring where a visitor stands.
  DESKS.forEach((d, i) => {
    const a = TRADERS[i].look.accent;
    const at = (lx, lz) => { const p = toWorld(d, lx, lz); return [px(p.x), pz(p.z)]; };
    let [x, y] = at(0, -0.3);
    c.fillStyle = 'rgba(40,28,120,.28)'; c.beginPath(); c.arc(x, y + .08 * S, 2.25 * S, 0, 7); c.fill();
    c.fillStyle = '#4a3fb8'; c.beginPath(); c.arc(x, y, 2.15 * S, 0, 7); c.fill();
    c.strokeStyle = a; c.lineWidth = .11 * S; c.beginPath(); c.arc(x, y, 2.0 * S, 0, 7); c.stroke();
    c.fillStyle = '#5a4fd0'; c.beginPath(); c.arc(x, y, 1.82 * S, 0, 7); c.fill();
    // Soft contact shadow under the desk and the chair.
    c.save(); c.translate(...at(0, 0)); c.rotate(-d.ry); c.filter = `blur(${.12 * S}px)`;
    c.fillStyle = 'rgba(22,14,70,.55)'; rr(c, -1.15 * S, -.5 * S, 2.3 * S, 1.05 * S, .3 * S); c.fill();
    c.beginPath(); c.arc(0, SEAT_Z * S, .42 * S, 0, 7); c.fill();
    c.restore();
    [x, y] = at(0, VISIT_Z);
    c.fillStyle = 'rgba(255,255,255,.22)'; c.beginPath(); c.arc(x, y, .5 * S, 0, 7); c.fill();
    c.strokeStyle = a; c.lineWidth = .07 * S; c.setLineDash([.3 * S, .16 * S]);
    c.beginPath(); c.arc(x, y, .5 * S, 0, 7); c.stroke(); c.setLineDash([]);
  });
}

// ---------------------------------------------------------------- holo board above a trader
/** What the board shows, as a string: redraw only when this changes. */
export function boardKey(v) {
  return [v.gen, v.out, usd(v.equity), pct(v.pnlPct), signed(v.pnl), v.wins, v.losses, v.rank, (v.open || []).length, (v.open || []).slice(0, 1).map(o => (o.perp ? o.side : '') + o.symbol + num(o.x).toFixed(1))].join('|');
}
export function drawBoard({ ctx: c, w, h }, trader, v) {
  const a = trader.look.accent;
  c.clearRect(0, 0, w, h);
  c.lineJoin = 'round';
  const body = c.createLinearGradient(0, 0, 0, h);
  body.addColorStop(0, 'rgba(46,30,130,.95)'); body.addColorStop(1, 'rgba(22,14,66,.95)');
  rr(c, 12, 12, w - 24, h - 24, 44); c.fillStyle = body; c.fill();
  c.save(); c.clip();
  c.fillStyle = 'rgba(255,255,255,.05)';
  for (let x = -h; x < w; x += 90) { c.beginPath(); c.moveTo(x, h); c.lineTo(x + h, 0); c.lineTo(x + h + 34, 0); c.lineTo(x + 34, h); c.fill(); }
  c.fillStyle = a; slant(c, -40, 12, w * .69 + 40, 104, 0); c.beginPath();
  c.moveTo(0, 0); c.lineTo(w * .70, 0); c.lineTo(w * .64, 116); c.lineTo(0, 116); c.fill();
  c.restore();
  rr(c, 12, 12, w - 24, h - 24, 44); c.strokeStyle = a; c.lineWidth = 12; c.stroke();
  text(c, trader.name.toUpperCase(), 48, 68, w * .56, 82, INK);
  if (!v) {
    text(c, trader.role, 48, 190, w - 96, 56, '#fff');
    text(c, 'Opening the desk', 48, 290, w - 96, 44, '#b9b2ff');
    return;
  }
  const rank = num(v.rank);
  if (rank) {
    c.fillStyle = rank === 1 ? '#ffd23f' : 'rgba(255,255,255,.16)';
    rr(c, w - 188, 34, 146, 76, 26); c.fill();
    text(c, `#${rank}`, w - 115, 74, 130, 56, rank === 1 ? INK : '#fff', 'center');
  }
  const p = v.pnlPct;
  const moved = pct(p) !== '0.0%';
  if (moved) arrow(c, 50, 214, 78, p);
  text(c, pct(p), moved ? 150 : 48, 218, w - 200, 136, moved ? tone(p) : FLAT);
  text(c, usd(v.equity), 50, 338, w * .46, 64, '#fff');
  text(c, signed(v.pnl), w - 50, 338, w * .42, 64, tone(v.pnl), 'right');
  if (v.out) { text(c, 'Broke. Reviewing every trade', 50, 424, w - 100, 44, '#ffd23f'); return; }
  const open = (v.open || []).length;
  text(c, `${num(v.wins)}W  ${num(v.losses)}L`, 50, 424, w * .4, 44, '#c9c3ff');
  const p0 = (v.open || [])[0];
  const now = p0?.perp ? `${p0.side > 0 ? 'Long' : 'Short'} ${p0.symbol} ${p0.lev}x${open > 1 ? ` +${open - 1}` : ''}` : open ? `${open} open` : 'No open trades';
  text(c, now, w - 50, 424, w * .56, 44, p0?.perp ? '#5ff0cf' : '#c9c3ff', 'right');
}

// ---------------------------------------------------------------- monitors (cells of one atlas)
export function monitorKey(v) { return v.gen + '|' + v.out + '|' + (v.open || []).slice(0, 4).map(o => (o.perp ? o.side : '') + o.symbol + num(o.x).toFixed(1)).join('|') + '|' + (num(v.pnl) >= 0) + '|' + num(v.wins) + '|' + num(v.losses); }
export function drawMonitors(c, x, y, w, h, i, trader, v) {
  const a = trader.look.accent, rnd = seeded(97 + i * 13 + num(v?.wins) * 7 + num(v?.losses) * 3);
  const up = num(v?.pnl) >= 0;
  c.save(); c.beginPath(); c.rect(x, y, w * 2, h); c.clip();
  c.fillStyle = '#1a1250'; c.fillRect(x, y, w * 2, h);
  // Decorative candles. The numbers live on the boards and in the trader panel.
  c.strokeStyle = 'rgba(255,255,255,.09)'; c.lineWidth = 2;
  for (let k = 1; k < 5; k++) { c.beginPath(); c.moveTo(x, y + k * h / 5); c.lineTo(x + w, y + k * h / 5); c.stroke(); }
  let p = up ? .3 : .7;
  for (let k = 0; k < 16; k++) {
    const q = Math.min(.9, Math.max(.1, p + (rnd() - (up ? .4 : .6)) * .2)), cx = x + 14 + k * (w - 26) / 16, top = y + h - Math.max(p, q) * h;
    c.fillStyle = q >= p ? UP : DOWN;
    c.fillRect(cx + 3, top - rnd() * 14, 3, Math.abs(q - p) * h + 24 * rnd() + 6);
    rr(c, cx, top, 9, Math.max(6, Math.abs(q - p) * h), 3); c.fill();
    p = q;
  }
  c.fillStyle = a; c.fillRect(x, y, w, 8); c.fillRect(x + w, y, w, 8);
  const open = (v?.open || []).slice(0, 4);
  if (!open.length) text(c, v?.out ? 'Broke' : trader.venue ? 'Watching the charts' : 'Waiting for alerts', x + w * 1.5, y + h / 2, w - 24, 24, '#c9c3ff', 'center');
  open.forEach((o, k) => {
    const yy = y + 34 + k * 34;
    c.fillStyle = 'rgba(255,255,255,.09)'; rr(c, x + w + 10, yy - 14, w - 20, 28, 8); c.fill();
    text(c, o.perp ? `${o.side > 0 ? 'L' : 'S'} ${o.symbol}` : o.symbol, x + w + 20, yy + 1, w * .5, 20, '#fff');
    text(c, `${num(o.x).toFixed(1)}x`, x + w * 2 - 20, yy + 1, w * .3, 20, num(o.x) >= 1 ? UP : DOWN, 'right');
  });
  c.restore();
}

/** Name plate on the front of a desk. */
export function drawPlate(c, x, y, w, h, trader) {
  const a = trader.look.accent;
  c.fillStyle = a; c.fillRect(x, y, w, h);
  c.fillStyle = 'rgba(255,255,255,.35)';
  c.beginPath(); c.moveTo(x + w * .74, y); c.lineTo(x + w * .84, y); c.lineTo(x + w * .76, y + h); c.lineTo(x + w * .66, y + h); c.fill();
  text(c, trader.name.toUpperCase(), x + 26, y + h * .39, w - 50, 72, INK);
  text(c, trader.role, x + 28, y + h * .79, w - 50, 32, INK);
}

/** Sign over the entrance, seen when you turn round. */
export function drawSign({ ctx: c, w, h }) {
  c.clearRect(0, 0, w, h);
  c.fillStyle = '#35e4ff'; slant(c, 0, 14, w, h - 14, 60); c.fill();
  c.fillStyle = '#2c2366'; slant(c, 14, 0, w - 28, h - 14, 60); c.fill();
  text(c, 'PAPER TRADING FLOOR', w / 2, h * .36, w - 170, 96, '#ffd23f', 'center');
  text(c, 'Real prices, pretend money', w / 2, h * .71, w - 190, 50, '#ffffff', 'center');
}

// ---------------------------------------------------------------- wall screen
export function wallKey(alerts, views) {
  return alerts.slice(0, 6).map(a => a.id + ':' + a.people).join('|') + '#' + views.map(v => v ? v.rank + pct(v.pnlPct) + usd(v.equity) : '').join('|');
}
export const newestFirst = alerts => [...(alerts || [])].sort((a, b) => num(b.at) - num(a.at));

export function drawWall({ ctx: c, w, h }, alerts, views) {
  const bg = c.createLinearGradient(0, 0, w, h);
  bg.addColorStop(0, '#2a1a86'); bg.addColorStop(.55, '#1d1260'); bg.addColorStop(1, '#3a1378');
  c.fillStyle = bg; c.fillRect(0, 0, w, h);
  c.fillStyle = 'rgba(255,255,255,.035)';
  for (let x = -h; x < w; x += 150) { c.beginPath(); c.moveTo(x, h); c.lineTo(x + h * .5, 0); c.lineTo(x + h * .5 + 60, 0); c.lineTo(x + 60, h); c.fill(); }
  const L = 1190, head = (x, ww, s, col) => {
    c.fillStyle = col; slant(c, x, 30, ww, 96, 26); c.fill();
    text(c, s, x + 52, 80, ww - 90, 66, INK);
  };
  head(36, 760, 'LATEST ALERTS', '#35e4ff');
  head(L + 40, w - L - 76, 'LEADERBOARD', '#ffd23f');
  const rows = alerts.slice(0, 5), top = 152, rh = 118;
  if (!rows.length) text(c, 'Waiting for the first alert', L / 2 + 10, h / 2 + 40, L - 200, 58, '#b9b2ff', 'center');
  rows.forEach((a, i) => {
    const y = top + i * rh;
    c.fillStyle = i ? 'rgba(255,255,255,.08)' : 'rgba(53,228,255,.26)';
    rr(c, 36, y, L - 36, rh - 14, 24); c.fill();
    if (!i) { c.strokeStyle = '#35e4ff'; c.lineWidth = 5; c.stroke(); }
    const m = y + (rh - 14) / 2 + 2;
    text(c, clock(a.at), 64, m, 150, 42, '#b9b2ff');
    text(c, '$' + clean(a.symbol).replace(/^\$/, ''), 226, m, 380, 66, '#fff');
    text(c, a.mcap ? usd(a.mcap) : '', 840, m, 210, 54, '#ffd23f', 'right');
    const n = num(a.people) || 1;
    c.fillStyle = n > 1 ? '#ff5fa8' : 'rgba(255,255,255,.16)';
    rr(c, 872, y + 18, 282, rh - 50, 22); c.fill();
    text(c, n > 1 ? `${n} wallets in` : clean(a.who) || '1 wallet', 1013, m, 258, 36, '#fff', 'center');
  });
  const list = views.map((v, i) => ({ v, t: TRADERS[i] })).filter(o => o.v)
    .sort((a, b) => (num(a.v.rank) || 99) - (num(b.v.rank) || 99) || num(b.v.equity) - num(a.v.equity));
  const lh = list.length > 8 ? 49.5 : 73, k = lh / 73;
  list.forEach(({ v, t }, i) => {
    const y = top + i * lh, x = L + 40, ww = w - L - 76, m = y + 33 * k;
    c.fillStyle = i ? 'rgba(255,255,255,.08)' : 'rgba(255,210,63,.25)';
    rr(c, x, y, ww, lh - 9, 18); c.fill();
    text(c, String(i + 1), x + 40, m, 50, 42 * k ** .7, i ? '#b9b2ff' : '#ffd23f', 'center');
    c.fillStyle = t.look.accent; rr(c, x + 78, y + 12 * k, 14, lh - 9 - 24 * k, 7); c.fill();
    text(c, t.name, x + 112, m, 210, 46 * k ** .7, '#fff');
    if (t.venue) { c.fillStyle = '#5ff0cf'; rr(c, x + 236, y + 9, 60, lh - 27, 8); c.fill(); text(c, 'HL', x + 266, m, 54, 28, INK, 'center'); }
    text(c, usd(v.equity), x + 520, m, 200, 40 * k ** .7, '#d9d5ff', 'right');
    text(c, pct(v.pnlPct), x + ww - 24, m, 200, 46 * k ** .7, tone(v.pnlPct), 'right');
  });
}

/** Scrolling strip above the screen. The texture repeats, so the motion costs nothing to draw. */
export function drawTicker({ ctx: c, w, h }, alerts) {
  c.fillStyle = '#120b38'; c.fillRect(0, 0, w, h);
  const items = alerts.slice(0, 5);
  if (!items.length) { for (let k = 0; k < 3; k++) text(c, 'PAPER TRADING FLOOR', w * (k + .5) / 3, h / 2 + 3, w / 3 - 60, 56, '#35e4ff', 'center'); return; }
  const cw = w / items.length;
  items.forEach((a, i) => {
    const s = '$' + clean(a.symbol).replace(/^\$/, '');
    const used = text(c, s, i * cw + 24, h / 2 + 3, cw * .56, 52, '#fff');
    text(c, a.mcap ? usd(a.mcap) : '', i * cw + 24 + used + 18, h / 2 + 3, cw - used - 64, 46, '#ffd23f');
    c.fillStyle = '#ff5fa8'; c.beginPath(); c.arc((i + 1) * cw - 6, h / 2, 7, 0, 7); c.fill();
  });
}
