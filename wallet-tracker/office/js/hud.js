// Everything drawn on top of the 3D scene: start screen, status, alerts, leaderboard, trader card.
// All text goes in through textContent. Nothing here ever calls preventDefault on an arrow key.
import { TRADERS } from './layout.js';

const SVG = 'http://www.w3.org/2000/svg';
const INK = '#120a3a';
const SKIN = '#ffdcc2';

// ---------- small helpers ----------

/** h('div.card.big', { title: 'x', onclick }, child, 'text') */
function h(sel, props = {}, ...kids) {
  const [tag, ...cls] = sel.split('.');
  const el = document.createElement(tag || 'div');
  if (cls.length) el.className = cls.join(' ');
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  el.append(...kids.filter((k) => k != null));
  return el;
}

function s(tag, attrs, ...kids) {
  const el = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  el.append(...kids);
  return el;
}

const ICONS = {
  close: 'M5 5l14 14M19 5L5 19',
  prev: 'M15 4l-8 8 8 8',
  next: 'M9 4l8 8-8 8',
  out: 'M9 5H5v14h14v-4M13 4h7v7M20 4l-9 9',
  help: 'M8.5 9a3.5 3.5 0 1 1 5.2 3.1c-1.1.6-1.7 1.2-1.7 2.4M12 19v.1',
  trophy: 'M7 4h10v6a5 5 0 0 1-10 0zM7 6H3c0 4 2 5 4 5M17 6h4c0 4-2 5-4 5M12 15v4M8 20h8',
  bolt: 'M13 3L5 14h6l-1 7 8-11h-6z',
};
function icon(name) {
  return s('svg', { viewBox: '0 0 24 24', class: 'icon', 'aria-hidden': 'true' }, s('path', { d: ICONS[name] }));
}

function text(el, value) {
  if (el.textContent !== value) el.textContent = value;
}

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** $950, $12,340, $1.25M. compact=true shortens from $10K up. */
function usd(v, { sign = false, compact = false } = {}) {
  if (num(v) == null) return '–';
  const a = Math.abs(v);
  const cut = (d, u) => (a / d).toFixed(a / d < 9.995 ? 2 : a / d < 99.95 ? 1 : 0) + u;
  let body;
  if (a >= 999.5e12) body = '999T+';
  else if (a >= 999.5e9) body = cut(1e12, 'T');
  else if (a >= 999.5e6) body = cut(1e9, 'B');
  else if (a >= 999.5e3) body = cut(1e6, 'M');
  else if (compact && a >= 9999.5) body = cut(1e3, 'K');
  else if (a > 0 && a < 1) body = a.toFixed(2);
  else body = Math.round(a).toLocaleString('en-US');
  const zero = /^0(\.00)?$/.test(body);
  return (zero ? '' : v < 0 ? '-' : sign ? '+' : '') + '$' + (zero ? '0' : body);
}

function pct(v) {
  if (num(v) == null) return '–';
  const a = Math.abs(v);
  const body = a >= 1e9 ? '999M' : a >= 1e6 ? Math.round(a / 1e6) + 'M' : a >= 1e4 ? (a / 1e3).toFixed(0) + 'K' : a >= 100 ? Math.round(a).toLocaleString('en-US') : a.toFixed(1);
  return (v < 0 && body !== '0.0' ? '-' : v > 0 && body !== '0.0' ? '+' : '') + body + '%';
}

function times(v) {
  if (num(v) == null) return '–';
  return (v >= 1e9 ? '999M' : v >= 1e6 ? (v / 1e6).toFixed(v < 1e7 ? 1 : 0) + 'M' : v >= 1e4 ? Math.round(v / 1e3) + 'K' : v >= 100 ? Math.round(v) : v >= 10 ? v.toFixed(1) : v.toFixed(2)) + 'x';
}

function ago(at, now) {
  if (num(at) == null || num(now) == null) return '';
  const m = Math.max(0, Math.floor((now - at) / 60000));
  if (m < 1) return 'just now';
  if (m < 60) return m + 'm ago';
  if (m < 48 * 60) return Math.floor(m / 60) + 'h ago';
  return Math.floor(m / 1440) + 'd ago';
}

const KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '0', '-', '='];   // jump keys, in desk order
const long = (x) => (x.side > 0 ? 'Long' : 'Short');
const at = (v) => (num(v) == null ? '' : '$' + v.toLocaleString('en-US', { maximumFractionDigits: v >= 1000 ? 0 : v >= 100 ? 1 : 2 }));
const sym = (x) => '$' + (String(x ?? '').trim().replace(/^\$+/, '') || 'unnamed');
const dir = (v) => (num(v) == null || Math.abs(v) < 0.005 ? 'flat' : v > 0 ? 'up' : 'down');
const plain = (r) => { const t = String(r ?? '').trim(); return t && t[0].toUpperCase() + t.slice(1); };

/** Only https links; otherwise build one from the token address. */
function coinLink(x) {
  try {
    if (x.link) { const u = new URL(x.link); if (u.protocol === 'https:') return u.href; }
  } catch { /* fall through */ }
  if (x.perp) return 'https://app.hyperliquid.xyz/trade/' + encodeURIComponent(x.token);
  return x.token ? 'https://dexscreener.com/solana/' + encodeURIComponent(x.token) : null;
}

/** Keyed list update: rows are kept, so focus, hover and scroll survive every snapshot. */
function sync(box, items, keyOf, make, update) {
  const rows = box._rows || (box._rows = new Map());
  const seen = new Set();
  const hadFocus = box.contains(document.activeElement) ? document.activeElement : null;
  let at = box.firstElementChild;
  items.forEach((item, i) => {
    let key = keyOf(item);
    while (seen.has(key)) key += '+';
    seen.add(key);
    let row = rows.get(key);
    if (!row) rows.set(key, (row = make(item)));
    update(row, item, i);
    if (row === at) at = at.nextElementSibling;
    else box.insertBefore(row, at);
  });
  for (const [key, row] of rows) if (!seen.has(key)) { row.remove(); rows.delete(key); }
  if (hadFocus?.isConnected && document.activeElement !== hadFocus) hadFocus.focus({ preventScroll: true });
}

// ---------- the drawn portraits ----------

/** Back hair, front hair and extras per hairstyle. Coordinates live in a 200 x 200 box, face centred on 100,100. */
const HAIR = {
  spiky: {
    back: 'M54 112L38 104 50 90 28 74 52 68 38 40 66 48 70 18 92 38 112 12 120 38 150 22 146 50 172 48 154 72 174 88 152 94 160 112 146 114Z',
    front: 'M60 92C56 58 76 44 100 44 126 44 144 58 140 94L130 76 124 92 112 72 102 94 90 72 80 92 72 76Z',
  },
  long: {
    back: 'M100 26C52 26 44 66 46 104 48 144 40 168 30 192L170 192C160 168 152 144 154 104 156 66 148 26 100 26Z',
    front: 'M58 118C52 66 66 38 102 38 136 38 148 66 142 118 138 104 136 90 126 76 116 66 108 60 104 50 98 70 80 78 70 86 64 96 62 106 58 118Z',
  },
  mohawk: {
    back: 'M60 92C58 62 74 50 100 50 126 50 142 62 140 92L134 100 66 100Z', shade: true,
    front: 'M82 68L70 50 80 44 66 22 88 26 90 2 108 18 128 4 124 28 142 26 128 48 134 56 118 70 108 60 100 78 92 62Z',
  },
  twintails: {
    back: 'M62 60C30 44 12 70 18 104 22 132 12 146 6 160 32 158 48 134 48 106 48 90 56 82 62 78ZM138 60C170 44 188 70 182 104 178 132 188 146 194 160 168 158 152 134 152 106 152 90 144 82 138 78ZM100 34C64 34 54 62 58 104L142 104C146 62 136 34 100 34Z',
    front: 'M58 112C52 62 68 38 100 38 132 38 148 62 142 112 138 100 136 92 132 84 124 90 118 90 112 82 104 92 94 92 88 82 82 90 74 90 68 84 64 92 62 100 58 112Z',
  },
  short: {
    back: 'M58 104C52 60 66 36 102 36 136 36 148 62 142 104Z',
    front: 'M58 98C50 62 64 36 96 34 126 30 148 48 142 98L134 80C122 80 112 76 104 68 96 78 82 84 68 80Z',
  },
  bob: {
    back: 'M100 30C54 30 42 66 44 100 46 122 40 134 44 148 58 156 72 150 78 142L122 142C128 150 142 156 156 148 160 134 154 122 156 100 158 66 146 30 100 30Z',
    front: 'M56 122C48 64 66 36 100 36 134 36 152 64 144 122 140 110 138 98 136 86L118 88 114 80 108 89 90 89 84 80 80 88 64 86C62 98 60 110 56 122Z',
  },
  ponytail: {
    back: 'M118 42C140 12 180 22 184 62 188 100 168 118 174 152 150 146 142 118 150 92 154 74 144 66 130 64ZM100 34C62 34 54 64 58 104L142 104C146 64 138 34 100 34Z',
    front: 'M58 114C50 62 68 36 102 36 134 36 148 60 142 114 140 96 134 82 122 70 108 82 86 86 72 82 64 90 62 102 58 114Z',
  },
  slick: {
    back: 'M58 100C48 58 64 30 102 30 142 30 152 60 142 100Z',
    front: 'M58 96C52 58 68 34 102 34 136 34 148 60 142 96 138 80 134 68 124 62 106 56 88 58 74 66 66 74 62 84 58 96Z',
    lines: 'M84 58C90 48 104 42 118 44M104 57C112 50 122 50 130 56',
  },
};

function portrait(look, mood = 'flat', { crop = false } = {}) {
  const line = { stroke: INK, 'stroke-width': 4.5, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' };
  const p = (d, fill, more = {}) => s('path', { d, fill, ...line, ...more });
  const dot = (cx, cy, rx, ry, fill, more = {}) => s('ellipse', { cx, cy, rx, ry, fill, ...more });
  const g = s('svg', { viewBox: crop ? '34 24 132 132' : '0 0 200 200', class: 'portrait', 'aria-hidden': 'true' });
  const hair = HAIR[look.hair] || HAIR.short;
  const acc = look.accessory;

  g.append(p(hair.back, look.hairColor));
  g.append(p(hair.back, INK, { stroke: 'none', opacity: hair.shade ? 0.45 : 0.24 }));
  if (acc === 'catears') {
    g.append(p('M58 58L50 14 86 36ZM142 58L150 14 114 36Z', look.hairColor), p('M61 46L57 26 74 37ZM139 46L143 26 126 37Z', look.accent, { 'stroke-width': 0 }));
  }

  // body
  const wide = look.build === 'broad' ? 14 : 0;
  g.append(p(`M${36 - wide} 206C${38 - wide} 172 62 164 84 158L116 158C138 164 ${162 + wide} 172 ${164 + wide} 206Z`, look.outfit));
  g.append(p('M86 142L86 160C92 170 108 170 114 160L114 142Z', '#f1b795'));
  if (acc === 'scarf') g.append(p('M66 158C84 170 116 170 134 158L138 176C116 188 84 188 62 176ZM116 176L136 172 142 204 120 204Z', look.accent));
  else g.append(p('M84 156L62 170 84 192 100 172 116 192 138 170 116 156C110 168 90 168 84 156Z', look.accent));

  // head
  g.append(dot(59, 106, 8, 11, SKIN, line), dot(141, 106, 8, 11, SKIN, line));
  g.append(p('M60 92C60 56 74 48 100 48 126 48 140 56 140 92 140 124 124 142 104 151 102 152 98 152 96 151 76 142 60 124 60 92Z', SKIN));
  g.append(dot(72, 126, 8, 4, '#ff8f8f', { opacity: 0.55 }), dot(128, 126, 8, 4, '#ff8f8f', { opacity: 0.55 }));

  // eyes
  const up = mood === 'up', down = mood === 'down';
  if (acc !== 'shades' && acc !== 'visor') {
    for (const m of [-1, 1]) {
      const x = 100 + m * 21;
      g.append(
        dot(x, 108, 12, 14, '#fff'),
        dot(x, 109, 9, 12.5, look.eyes),
        dot(x, 104, 9, 8, INK, { opacity: 0.4 }),
        dot(x, 109, 4, 6, INK),
        dot(x - 3.5, 103, 3.6, 4.4, '#fff'),
        dot(x + 3.5, 115, 2, 2.4, '#fff'),
        p(`M${x - m * 11} 100C${x - m * 4} 90 ${x + m * 9} 91 ${x + m * 14} 103`, 'none', { 'stroke-width': 6 }),
        p(`M${x - 6} 122Q${x} 124.5 ${x + 6} 122`, 'none', { 'stroke-width': 2.5 }),
        p(down ? `M${x - m * 10} 83L${x + m * 9} 89` : up ? `M${x - m * 9} 86Q${x} 79 ${x + m * 11} 85` : `M${x - m * 10} 88L${x + m * 10} 84`, 'none', { 'stroke-width': 4 }),
      );
    }
  }
  g.append(p('M100 121L98 126', 'none', { 'stroke-width': 3, opacity: 0.6 }));
  if (up) g.append(p('M89 131C96 134 104 134 111 131 110 143 90 143 89 131Z', '#a8203f', { 'stroke-width': 3.5 }), p('M94 134Q100 136 106 134', 'none', { stroke: '#fff', 'stroke-width': 3 }));
  else g.append(p(down ? 'M92 138Q100 132 108 138' : 'M93 134Q101 138 108 133', 'none', { 'stroke-width': 3.5 }));

  if (acc === 'shades') g.append(p('M66 98L96 98 100 102 104 98 134 98 131 116C128 122 112 122 107 114L102 107 98 107 93 114C88 122 72 122 69 116Z', '#191433'), p('M74 104L84 104M112 104L122 104', 'none', { stroke: look.accent, 'stroke-width': 4 }));
  if (acc === 'visor') g.append(p('M58 94L142 94 140 116 112 119 100 112 88 119 60 116Z', '#1b2138'), p('M68 105L132 105', 'none', { stroke: look.eyes, 'stroke-width': 6 }), dot(116, 105, 4, 4, '#fff'));

  g.append(p(hair.front, look.hairColor));
  if (hair.lines) g.append(p(hair.lines, 'none', { 'stroke-width': 3, opacity: 0.55 }));
  g.append(p('M78 54C84 48 92 46 100 46', 'none', { stroke: '#fff', 'stroke-width': 5, opacity: 0.6 }));

  if (acc === 'headphones') g.append(p('M52 104C44 20 156 20 148 104', 'none', { 'stroke-width': 15 }), p('M52 100C46 24 154 24 148 100', 'none', { stroke: look.accent, 'stroke-width': 6.5 }), s('rect', { x: 40, y: 90, width: 20, height: 34, rx: 9, fill: look.accent, ...line }), s('rect', { x: 140, y: 90, width: 20, height: 34, rx: 9, fill: look.accent, ...line }));
  if (acc === 'glasses') g.append(s('rect', { x: 63, y: 94, width: 32, height: 28, rx: 9, fill: '#dff6ff', 'fill-opacity': 0.25, ...line }), s('rect', { x: 105, y: 94, width: 32, height: 28, rx: 9, fill: '#dff6ff', 'fill-opacity': 0.25, ...line }), p('M95 106L105 106', 'none'));
  if (acc === 'bow') g.append(p('M100 38L72 20 74 52ZM100 38L128 20 126 52Z', look.accent), dot(100, 38, 8, 8, look.accent, line));
  if (acc === 'goggles') g.append(p('M58 74C76 60 124 60 142 74', 'none', { 'stroke-width': 13 }), p('M58 74C76 60 124 60 142 74', 'none', { stroke: look.accent, 'stroke-width': 5 }), s('rect', { x: 66, y: 50, width: 31, height: 25, rx: 11, fill: '#8fe9ff', ...line }), s('rect', { x: 103, y: 50, width: 31, height: 25, rx: 11, fill: '#8fe9ff', ...line }), p('M75 58L82 58M112 58L119 58', 'none', { stroke: '#fff', 'stroke-width': 4 }));
  if (down) g.append(p('M146 74C152 82 153 90 146 91 139 90 140 82 146 74Z', '#7fe0ff', { 'stroke-width': 3 }));
  return g;
}

// ---------- the HUD ----------

export function createHud(root, { onTalk, onLeave, onJump, onSpeed, onPlay } = {}) {
  const cast = new Map(TRADERS.map((t, i) => [t.id, Object.assign(t, { index: i })]));
  let snap = null;
  let status = { mode: 'replay' };
  let openId = null;
  let nearId = null;
  let started = false;
  let ready = true;

  const hud = h('div.hud', { 'data-screen': 'start' });
  root.replaceChildren(hud);
  const live = h('p.sr', { 'aria-live': 'polite' });
  let liveTimer = 0;
  const say = (msg) => { clearTimeout(liveTimer); liveTimer = setTimeout(() => text(live, msg), 500); };
  const nowMs = () => num(status.clock) ?? num(snap?.at) ?? Date.now();
  const indexOf = (id) => cast.get(id)?.index ?? 0;

  // ----- title plate -----
  const modeText = h('span', {}, 'Replay');
  const clock = h('span.clock');
  const speeds = [1, 2, 4].map((n) => h('button.speed', { type: 'button', 'aria-label': `Speed ${n} times`, 'aria-pressed': 'false', onclick: () => { setSpeed(n); onSpeed?.(n); } }, n + 'x'));
  const speedBox = h('div.speeds', { role: 'group', 'aria-label': 'Replay speed' }, ...speeds);
  const mode = h('span.mode', {}, h('i'), modeText);
  const plate = h('header.plate', {},
    h('p.logo', {}, 'Alert office'),
    h('div.status', {}, mode, clock, speedBox),
    h('p.paper', {}, 'Paper trading · pretend money'));

  // ----- latest alerts -----
  const alertList = h('ul');
  const alertBox = h('section.alerts', { 'aria-label': 'Latest alerts' }, h('h2', {}, icon('bolt'), 'Latest alerts'), alertList, h('p.none', {}, 'No alerts yet. The next one shows up here.'));

  // ----- trade toasts -----
  const toasts = h('div.toasts', { 'aria-hidden': 'true' });

  // ----- leaderboard -----
  const rows = h('ol', { id: 'office-board' });
  const boardLead = h('span.lead');
  const boardBtn = h('button.boardbtn', { type: 'button', 'aria-controls': 'office-board', onclick: () => setBoard(board.dataset.open !== 'true') }, icon('trophy'), h('span.bt', {}, 'Leaderboard'), boardLead);
  const board = h('section.board', { 'aria-label': 'Leaderboard' }, boardBtn, rows);
  function setBoard(open) {
    board.dataset.open = String(open);
    boardBtn.setAttribute('aria-expanded', String(open));
  }
  setBoard(matchMedia('(min-width: 1000px) and (min-height: 640px)').matches);

  // ----- talk prompt -----
  const promptName = h('b');
  const promptRole = h('small');
  const prompt = h('button.prompt', { type: 'button', hidden: true, onclick: () => nearId && onTalk?.(indexOf(nearId)) },
    h('kbd.keys', { 'aria-hidden': 'true' }, 'E'), h('span', {}, h('span.keys', {}, 'Press E to talk to '), h('span.touch', {}, 'Tap to talk to '), promptName, promptRole));

  // ----- controls -----
  const key = (...k) => h('span.caps', {}, ...k.map((x) => h('kbd', {}, x)));
  const arrows = () => h('span.arrows', { role: 'img', 'aria-label': 'Arrow keys' }, ...['M12 6l6 9H6z', 'M6 12l9-6v12z', 'M12 18l6-9H6z', 'M18 12l-9-6v12z'].map((d) => h('kbd', {}, s('svg', { viewBox: '0 0 24 24', class: 'solid', 'aria-hidden': 'true' }, s('path', { d })))));
  const controls = () => h('div.controls', {},
    h('dl.keys', {},
      h('div', {}, h('dt', {}, arrows()), h('dd', {}, 'Walk')),
      h('div', {}, h('dt', {}, key('Shift')), h('dd', {}, 'Run')),
      h('div', {}, h('dt', {}, key('E')), h('dd', {}, 'Talk')),
      h('div', {}, h('dt', {}, key('1'), ' to ', key('=')), h('dd', {}, 'Jump to a trader')),
      h('div', {}, h('dt', {}, key('Esc')), h('dd', {}, 'Leave'))),
    h('dl.touch', {},
      h('div', {}, h('dt', {}, 'Drag the stick'), h('dd', {}, 'Walk')),
      h('div', {}, h('dt', {}, 'Tap a trader'), h('dd', {}, 'Talk')),
      h('div', {}, h('dt', {}, 'Open the leaderboard'), h('dd', {}, 'Jump to a trader'))));
  const helpPop = h('div.helppop', { id: 'office-help', hidden: true }, h('h2', {}, 'Controls'), controls());
  const helpBtn = h('button.round.help', { type: 'button', 'aria-label': 'Controls', 'aria-controls': 'office-help', 'aria-expanded': 'false', onclick: () => setHelp(helpPop.hidden) }, icon('help'));
  function setHelp(open) { helpPop.hidden = !open; helpBtn.setAttribute('aria-expanded', String(open)); }

  // ----- trader card -----
  const c = {
    art: h('div.art', { 'aria-hidden': 'true' }), rank: h('span.rank'), name: h('h2'), role: h('p.role'), bio: h('p.bio'),
    pnl: h('strong'), pct: h('span.pct'), equity: h('dd'), cash: h('dd'), rate: h('dd'), record: h('small'),
    open: h('ul.coins'), openCount: h('span.count'), openNone: h('p.none', {}, 'Nothing open. Waiting for the right alert.'),
    recent: h('ul.trades'), trainTitle: h('h3', { hidden: true }, 'Training'), train: h('ul.past'), pastTitle: h('h3', { hidden: true }, 'Who had this desk before'), past: h('ul.past'), recentNone: h('p.none', {}, 'No trades yet.'),
  };
  c.score = h('div.score', {}, h('span.lab', {}, 'Profit and loss'), c.pnl, c.pct);
  const step = (n) => { if (openId) onTalk?.((indexOf(openId) + n + TRADERS.length) % TRADERS.length); };
  const scroller = h('div.scroll', {},
    c.bio, c.score,
    h('dl.stats', {},
      h('div', {}, h('dt', {}, 'Account'), c.equity),
      h('div', {}, h('dt', {}, 'Cash'), c.cash),
      h('div', {}, h('dt', {}, 'Win rate'), c.rate, c.record)),
    h('h3', {}, 'Open positions', c.openCount), c.open, c.openNone,
    h('h3', {}, 'Recent trades'), c.recent, c.recentNone,
    c.trainTitle, c.train, c.pastTitle, c.past);
  const card = h('section.card', { role: 'dialog', 'aria-label': 'Trader', tabindex: '-1', hidden: true },
    h('div.head', {}, c.art, h('div.who', {}, c.rank, c.name, c.role)),
    h('div.tools', {},
      h('button.round', { type: 'button', 'aria-label': 'Previous trader', onclick: () => step(-1) }, icon('prev')),
      h('button.round', { type: 'button', 'aria-label': 'Next trader', onclick: () => step(1) }, icon('next')),
      h('button.round.close', { type: 'button', 'aria-label': 'Leave trader', onclick: () => onLeave?.() }, icon('close'))),
    scroller);

  // ----- start screen -----
  const playText = h('span', {}, 'Play');
  const playBar = h('i.bar');
  const play = h('button.play', { type: 'button', onclick: begin }, playBar, playText);
  const keyInput = h('input', { id: 'office-key', type: 'password', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', placeholder: 'Paste your office key' });
  const keyNote = h('p.keynote', { role: 'status' });
  const forget = h('button.plain', { type: 'button', hidden: true, onclick: () => saveKey('') }, 'Forget saved key');
  try { forget.hidden = !localStorage.getItem('officeKey'); } catch { /* storage blocked */ }
  function saveKey(value) {
    try {
      if (value) localStorage.setItem('officeKey', value); else localStorage.removeItem('officeKey');
    } catch { text(keyNote, 'This browser is blocking storage, so the key could not be saved.'); return; }
    // A key in the address would win over the one just saved.
    if (/(^|[#&])key=/.test(location.hash)) history.replaceState(null, '', location.pathname + location.search);
    location.reload();
  }
  const start = h('section.start', { 'aria-label': 'Start' },
    h('div.poster', {},
      h('h1', {}, h('span', {}, 'Alert'), h('span', {}, 'office')),
      h('p.pitch', {}, 'Eight traders chase real Solana coin alerts. Four trade Hyperliquid with leverage. Walk up and see who is winning.'),
      h('p.paper', {}, 'Paper trading · pretend money'),
      play,
      controls(),
      // Copies hosted away from the bot (claude.ai, Vercel) can only replay, so they never ask for the key.
      h('details', { hidden: /claude|vercel/i.test(location.hostname) },
        h('summary', {}, 'Connect to my live alerts'),
        h('form', { onsubmit: (e) => { e.preventDefault(); const v = keyInput.value.trim(); if (v) saveKey(v); else { text(keyNote, 'Paste your key first.'); keyInput.focus(); } } },
          h('label', { for: 'office-key' }, 'Office key'),
          h('div.field', {}, keyInput, h('button.save', { type: 'submit' }, 'Connect')),
          h('p', {}, 'Live alerts only work on the page served by the bot.'),
          keyNote, forget))));

  hud.append(h('div.left', {}, plate, alertBox), toasts, board, prompt, card, helpPop, helpBtn, start, live);

  function screen() {
    hud.dataset.screen = !started ? 'start' : openId ? 'talk' : 'play';
    start.hidden = started;
    for (const el of [plate, alertBox, board, helpBtn, toasts]) el.inert = !started;
    prompt.hidden = !started || !nearId || !!openId;
  }

  function begin() {
    if (started || !ready) return;
    started = true;
    document.activeElement?.blur?.();
    screen();
    onPlay?.();
    root.dispatchEvent(new CustomEvent('office:play', { bubbles: true }));
  }

  // ----- keys -----
  // While the start screen is up, Enter plays and the talk/jump keys wait. Arrow keys always pass through.
  window.addEventListener('keydown', (e) => {
    const t = e.target;
    const typing = t instanceof HTMLElement && t.matches('input, textarea');
    if (typing) { e.stopImmediatePropagation(); return; }
    if (e.key === 'Escape' && !helpPop.hidden) { setHelp(false); e.stopImmediatePropagation(); return; }
    if (started) return;
    if (e.key === 'Enter' && !(t instanceof HTMLElement && t.closest('button, summary, a'))) { e.preventDefault(); if (!e.repeat) begin(); }
    if (/^([0-9e=-]|Enter|Escape)$/i.test(e.key)) e.stopPropagation();
  }, true);
  // Enter or Space on a focused HUD control presses that control and does not also reach the game.
  hud.addEventListener('keydown', (e) => {
    if ((e.key === 'Enter' || e.key === ' ') && e.target.closest('button, summary, a')) {
      e.stopPropagation();
      if (e.repeat) e.preventDefault();
    }
  });
  for (const type of ['pointerdown', 'mousedown', 'touchstart', 'click']) hud.addEventListener(type, (e) => e.stopPropagation(), { passive: true });
  // After a mouse or touch press, hand the keyboard straight back to the game.
  hud.addEventListener('click', (e) => { if (e.detail > 0) e.target.closest('button, a')?.blur(); });

  // ----- drawing -----
  function setSpeed(n) { speeds.forEach((b, i) => b.setAttribute('aria-pressed', String([1, 2, 4][i] === n))); }

  function drawAlerts() {
    const list = [...(snap?.alerts || [])].sort((a, b) => (b.at || 0) - (a.at || 0)).slice(0, 4);
    alertBox.classList.toggle('empty', !list.length);
    sync(alertList, list, (a) => String(a.id ?? a.token + a.at), () => {
      const el = h('li', {}, h('a', { target: '_blank', rel: 'noopener' }, h('b.sym'), h('span.cap'), h('span.sub')));
      el.classList.add('new');
      return el;
    }, (el, a) => {
      const [name, cap, sub] = el.firstChild.children;
      const link = coinLink(a);
      if (link && el.firstChild.getAttribute('href') !== link) el.firstChild.href = link;
      text(name, sym(a.symbol));
      text(cap, num(a.mcap) == null ? '' : usd(a.mcap, { compact: true }) + ' cap');
      text(sub, [a.people > 1 ? a.people + ' smart wallets' : a.who, ago(a.at, nowMs())].filter(Boolean).join(' · '));
    });
  }

  function drawBoard() {
    const list = [...(snap?.traders || [])].sort((a, b) => (a.rank ?? 99) - (b.rank ?? 99) || (b.equity || 0) - (a.equity || 0));
    board.hidden = !list.length;
    sync(rows, list, (t) => t.id + ':' + (t.gen || 1), (t) => {
      const base = cast.get(t.id);
      const btn = h('button', { type: 'button', onclick: () => { if (matchMedia('(max-width: 999px)').matches) setBoard(false); onJump?.(indexOf(t.id)); } },
        h('span.pos'), h('span.face', {}, base ? portrait(base.look, 'flat', { crop: true }) : ''), h('b'), h('span.money'), h('kbd.keys', { 'aria-hidden': 'true' }, KEYS[indexOf(t.id)]));
      if (base?.venue) btn.classList.add('hl');
      if (base) btn.style.setProperty('--c', base.look.hairColor);
      return h('li', {}, btn);
    }, (li, t, i) => {
      const [pos, , name, money] = li.firstChild.children;
      text(pos, String(i + 1));
      text(name, t.name || '');
      text(money, usd(t.pnl, { sign: true, compact: true }));
      money.dataset.dir = dir(t.pnl);
      li.firstChild.setAttribute('aria-label', `Go to ${t.name}, place ${i + 1}, ${usd(t.pnl, { sign: true })}`);
    });
    const top = list[0];
    text(boardLead, top ? `${top.name} ${usd(top.pnl, { sign: true, compact: true })}` : '');
  }

  function coinRow() {
    return h('li', {}, h('a', { target: '_blank', rel: 'noopener' }, h('span.l', {}, h('b.sym'), h('span.sub')), h('span.r', {}, h('b.val'), h('span.sub')), h('span.x'), icon('out')));
  }

  function drawCard(t) {
    if (!t) return;
    const base = cast.get(t.id) || {};
    const look = base.look || TRADERS[0].look;
    const mood = t.mood || dir(t.pnl);
    const artKey = t.id + ':' + (t.gen || 1) + mood;
    if (c.art.dataset.key !== artKey) {
      c.art.dataset.key = artKey;
      c.art.replaceChildren(portrait(look, mood));
      card.style.setProperty('--c', look.hair === 'slick' || look.hair === 'short' ? look.outfit : look.hairColor);
      card.style.setProperty('--c2', look.accent);
      card.setAttribute('aria-label', `${t.name || base.name}, ${t.role || base.role}`);
    }
    text(c.rank, !(num(t.rank) >= 1) ? 'New' : `No. ${t.rank}`);
    c.rank.classList.toggle('first', t.rank === 1);
    text(c.name, t.name || base.name || '');
    text(c.role, (t.role || base.role || '') + (t.level > 1 ? ` · Level ${t.level}` : ''));
    text(c.bio, t.out ? 'Out of money. Every trade is being reviewed and a replacement is being tested.' : t.bio || base.bio || '');
    c.score.dataset.dir = dir(t.pnl);
    text(c.pnl, usd(t.pnl, { sign: true }));
    text(c.pct, pct(t.pnlPct));
    text(c.equity, usd(t.equity, { compact: Math.abs(t.equity) >= 1e5 }));
    text(c.cash, usd(t.cash, { compact: Math.abs(t.cash) >= 1e5 }));
    const closed = (t.wins || 0) + (t.losses || 0);
    text(c.rate, closed ? Math.round((t.wins / closed) * 100) + '%' : '–');
    text(c.record, closed ? `${t.wins} won, ${t.losses} lost` : 'none closed yet');

    drawTraining(t);
    drawPast(t.past);
    const now = nowMs();
    const open = t.open || [];
    text(c.openCount, open.length ? String(open.length) : '');
    c.openNone.hidden = open.length > 0;
    text(c.openNone, t.out ? 'The desk is closed.' : base.venue ? 'Nothing open. Watching the charts.' : 'Nothing open. Waiting for the right alert.');
    sync(c.open, open, (o) => o.token + ':' + o.at, coinRow, (li, o) => {
      const a = li.firstChild, [l, r, x] = a.children;
      const link = coinLink(o);
      if (link && a.getAttribute('href') !== link) a.href = link;
      text(l.children[0], o.perp ? `${long(o)} ${o.symbol} ${o.lev}x` : sym(o.symbol));
      l.children[0].dataset.side = o.perp ? long(o) : '';
      text(l.children[1], o.perp ? `in at ${at(o.entry)} · liq. ${at(o.liq)}` : [num(o.mcap) == null ? '' : `in at ${usd(o.mcap, { compact: true })} cap`, ago(o.at, now)].filter(Boolean).join(' · '));
      text(r.children[0], usd(o.value, { compact: true }));
      text(r.children[1], `from ${usd(o.cost, { compact: true })}`);
      text(x, times(o.x));
      x.dataset.dir = num(o.x) == null ? 'flat' : dir(o.x - 1);
    });

    // Newest first, whichever way the engine keeps them.
    const recent = [...(t.recent || [])].sort((a, b) => (b.at || 0) - (a.at || 0)).slice(0, 8);
    c.recentNone.hidden = recent.length > 0;
    sync(c.recent, recent, (e) => [e.type, e.token, e.at, e.reason].join(':'), () => {
      const li = coinRow();
      li.querySelector('.x').remove();
      li.firstChild.prepend(h('span.side'));
      return li;
    }, (li, e) => {
      const a = li.firstChild, [side, l, r] = a.children;
      const sell = e.type === 'sell';
      const link = coinLink(e);
      if (link && a.getAttribute('href') !== link) a.href = link;
      side.dataset.side = sell ? 'sell' : 'buy';
      text(side, e.wiped ? 'Wiped' : e.perp ? (sell ? 'Closed' : 'Opened') : sell ? 'Sold' : 'Bought');
      text(l.children[0], e.perp ? `${long(e)} ${e.symbol} ${e.lev}x` : sym(e.symbol));
      text(l.children[1], [plain(e.reason), ago(e.at, now)].filter(Boolean).join(' · '));
      text(r.children[0], sell && num(e.pnl) != null ? usd(e.pnl, { sign: true, compact: true }) : usd(e.usd, { compact: true }));
      r.children[0].dataset.dir = sell ? dir(e.pnl) : 'flat';
      text(r.children[1], sell && num(e.x) != null ? times(e.x) : '');
    });
  }

  /** What each training session changed, newest first, and the last check that changed nothing. */
  function drawTraining(t) {
    const list = [...(t.checked ? [{ ...t.checked, level: 0 }] : []), ...(t.training || [])];
    c.trainTitle.hidden = !list.length;
    sync(c.train, list, (p) => p.level + ':' + p.at, (p) => h('li', {}, h('b', {}, p.level ? `Level ${p.level}` : 'Latest check'), h('span', {}, new Date(p.at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })),
      h('p', {}, p.note, p.level ? ` Account then: ${usd(p.equity)}.` : '')), () => {});
  }

  /** The reviews of the traders who went broke at this desk, newest first. */
  function drawPast(past = []) {
    c.pastTitle.hidden = !past.length;
    sync(c.past, past, (p) => p.name + p.at, (p) => h('li', {},
      h('b', {}, `${p.name} went broke`), h('span.money', { 'data-dir': 'down' }, usd(p.pnl, { sign: true, compact: true })),
      h('p', {}, `${p.days == null ? '' : `Lasted ${p.days < 1 ? 'less than a day' : Math.round(p.days) + (Math.round(p.days) === 1 ? ' day' : ' days')}. `}${p.notes.join(' ')}`),
      h('p', {}, h('b', {}, `Why ${p.next}: `), p.why)), () => {});
  }

  const find = (id) => (snap?.traders || []).find((t) => t.id === id);

  const api = {
    setSnapshot(next) {
      snap = next;
      drawAlerts();
      drawBoard();
      if (openId) drawCard(find(openId));
    },

    setStatus(st) {
      const was = status.mode;
      status = { ...status, ...st };
      const isLive = status.mode === 'live';
      mode.dataset.mode = isLive ? 'live' : 'replay';
      text(modeText, isLive ? 'Live' : 'Replay');
      speedBox.hidden = isLive;
      const at = num(status.clock);
      text(clock, at == null ? '' : new Date(at).toLocaleString('en-GB', isLive ? { hour: '2-digit', minute: '2-digit' } : { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }));
      if (num(status.speed) != null) setSpeed(status.speed);
      if (was !== status.mode) say(isLive ? 'Live alerts connected.' : 'Showing a replay.');
    },

    /** Buys of one coin in a row fold into a single toast, since one alert can set off all eight desks. */
    event(e) {
      if (!e || !started) return;
      const base = cast.get(e.traderId);
      const who = base?.name || 'A trader';
      if (['broke', 'hire', 'learn'].includes(e.type)) {
        const el = h('div.toast', { 'data-dir': e.type === 'broke' ? 'down' : 'buy' }, h('span.msg', {}, h('b', {}, e.name), e.type === 'learn' ? ` trained up to level ${e.level}` : e.type === 'hire' ? ` takes over ${e.old}'s desk` : ' is out of money'));
        toasts.append(el);
        while (toasts.children.length > 4) toasts.firstElementChild.remove();
        arm(el);
        return;
      }
      const last = toasts.lastElementChild;
      const deal = e.perp ? `${long(e).toLowerCase()} ${e.symbol} ${e.lev}x` : e.token;
      if (e.type === 'buy' && last?._buy?.deal === deal) {
        last._buy.names.add(who);
        text(last._who, last._buy.names.size === 2 ? [...last._buy.names].join(' and ') : `${last._buy.names.size} traders`);
        arm(last);
        return;
      }
      const sell = e.type === 'sell';
      const whoEl = h('b', {}, who);
      const el = h('div.toast', { 'data-dir': sell ? dir(e.pnl) : 'buy' },
        h('span.face', {}, base ? portrait(base.look, sell ? dir(e.pnl) : 'flat', { crop: true }) : ''),
        h('span.msg', {}, whoEl, e.wiped ? ' got liquidated on ' : e.perp ? (sell ? ' closed ' : ' went ') : sell ? ' sold ' : ' bought ', h('span.sym', {}, e.perp ? deal : sym(e.symbol))),
        sell && num(e.pnl) != null ? h('strong', {}, usd(e.pnl, { sign: true, compact: true })) : null);
      if (base) el.style.setProperty('--c', base.look.hairColor);
      el._who = whoEl;
      if (!sell) el._buy = { deal, names: new Set([who]) };
      toasts.append(el);
      while (toasts.children.length > 4) toasts.firstElementChild.remove();
      arm(el);
    },

    nearby(trader) {
      const id = trader?.id ?? null;
      if (id === nearId) return;
      nearId = id;
      if (id) {
        const base = cast.get(id) || trader;
        text(promptName, base.name);
        text(promptRole, base.role);
        if (started && !openId) say(`${base.name}, ${base.role}, is in front of you. Press E to talk.`);
      }
      screen();
    },

    openTrader(trader) {
      const id = trader?.id ?? TRADERS[trader]?.id;
      if (!id) return;
      if (!started) begin();
      const fresh = id !== openId;
      openId = id;
      drawCard(find(id) || { ...cast.get(id), ...(typeof trader === 'object' ? trader : null) });
      card.hidden = false;
      setHelp(false);
      screen();
      if (fresh) {
        scroller.scrollTop = 0;
        card.classList.remove('enter');
        void card.offsetWidth;
        card.classList.add('enter');
        if (!card.contains(document.activeElement)) card.focus({ preventScroll: true });
      }
    },

    closeTrader() {
      if (!openId) return;
      openId = null;
      if (card.contains(document.activeElement)) document.activeElement.blur();
      card.hidden = true;
      screen();
    },

    /** Accepts 0..1 or 0..100; null means everything is loaded. */
    loading(p) {
      ready = p == null;
      const shown = ready ? 0 : Math.max(0, Math.min(100, Math.round(p <= 1 ? p * 100 : p)));
      play.toggleAttribute('disabled', !ready);
      playBar.hidden = ready;
      playBar.style.width = shown + '%';
      text(playText, ready ? 'Play' : `Loading ${shown}%`);
    },

    /** How much of the window the open card covers, so the camera can centre the face in what is left. */
    insets() {
      if (!openId) return { right: 0, bottom: 0 };
      // offset* ignores the entry animation, so this is right on the first frame too.
      const { offsetLeft: x, offsetTop: y, offsetWidth: w } = card;
      return w > innerWidth * 0.75 ? { right: 0, bottom: innerHeight - y } : { right: innerWidth - x, bottom: 0 };
    },
    get started() { return started; },
  };

  function arm(el) {
    clearTimeout(el._t);
    el._t = setTimeout(() => { el.classList.add('out'); setTimeout(() => el.remove(), 250); }, 4500);
  }

  api.setStatus(status);
  drawAlerts();
  drawBoard();
  screen();
  return api;
}
