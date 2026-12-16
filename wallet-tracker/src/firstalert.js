import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { usd } from './format.js';
import { log } from './util.js';

/**
 * First-alert button. DRBT (or any alert bot) posts token alerts from several filters into one
 * Telegram channel. When a token that was already alerted there shows up again (another filter,
 * or the same one later), we reply to the new alert with the market cap at the FIRST alert, which
 * filter fired first, how long ago, the change since then, and a button that opens that first
 * alert. We never edit the alert bot's messages (we can't): we only reply to them.
 */

const esc = (s) => String(s ?? '').replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]);

const EVM_RE = /\b0x[a-fA-F0-9]{40}\b/g;
const SOL_RE = /\b[1-9A-HJ-NP-Za-km-z]{32,44}\b/g;
// A label right before the address marks it as the token (not a wallet, deployer or pair).
const TOKEN_LABEL = /(?:\bCA\b|contract|token\s*address|\btoken\b|\bmint\b|\baddress\b)\s*[:=\-–]?\s*[`'"]?\s*$/i;
// ...unless the label right before it says wallet, dev, deployer, pair, pool ("Dev address: 0x..").
const OTHER_LABEL = /(?:wallet|\bdev\b|deployer|creator|owner|maker|holder|\bpair\b|\bpool\b|\blp\b|router)(?:\s*(?:address|addr|wallet))?\s*[:=\-–]?\s*[`'"]?\s*$/i;
// Links whose path names a wallet, not a token.
const WALLET_URL = /\/(?:address|account|wallet|maker|dev|holder|user)s?\/(?:[A-Za-z0-9]+)$|[?&](?:maker|wallet)=/i;
// Links whose path names a token page.
const TOKEN_URL = /\/(?:token|tokens|coin|coins|mint)\/|gmgn\.ai\/[a-z]+\/token\/|birdeye\.so\/token\/|pump\.fun\/(?:coin\/)?|photon[^/]*\/[a-z]*\/?(?:lp|token)\//i;

function looksLikeSolana(s) {
  // Base58 strings that long are almost always addresses; require a digit or a pump suffix so
  // a long word can't pass.
  return /[0-9]/.test(s) || /pump$/.test(s);
}

/** Candidate addresses with a priority score (higher wins), from text and link entities. */
function candidates(text, entities) {
  const out = [];
  const add = (address, chain, score, pos) => out.push({ address, chain, score, pos });

  const scan = (s, base, pos0, ctxBefore = null) => {
    for (const re of [EVM_RE, SOL_RE]) {
      re.lastIndex = 0;
      let m;
      while ((m = re.exec(s))) {
        const a = m[0];
        const chain = re === EVM_RE ? 'evm' : 'solana';
        if (chain === 'solana' && (/^0x/.test(a) || !looksLikeSolana(a))) continue;
        const before = ctxBefore ?? s.slice(Math.max(0, m.index - 24), m.index);
        let score = base;
        if (OTHER_LABEL.test(before)) score -= 8;
        else if (TOKEN_LABEL.test(before)) score += 30;
        add(a, chain, score, pos0 + m.index);
      }
    }
  };

  // 1) Link entities: token pages win, wallet pages are ignored, other links are weak hints.
  for (const e of entities || []) {
    const url = e.type === 'text_link' ? e.url : e.type === 'url' ? text.slice(e.offset, e.offset + e.length) : null;
    if (!url) continue;
    if (WALLET_URL.test(url.replace(/[?#].*$/, '').replace(/\/$/, '')) || /[?&](?:maker|wallet)=/i.test(url)) continue;
    const base = TOKEN_URL.test(url) ? 25 : 5;
    scan(url, base, e.offset, '');
  }
  // 2) Code-formatted spans are usually the CA.
  for (const e of entities || []) {
    if (e.type !== 'code' && e.type !== 'pre') continue;
    scan(text.slice(e.offset, e.offset + e.length), 20, e.offset, text.slice(Math.max(0, e.offset - 24), e.offset));
  }
  // 3) Plain text (URLs written inline included).
  const urlSpans = [];
  const urlRe = /https?:\/\/\S+/g;
  let u;
  while ((u = urlRe.exec(text))) urlSpans.push([u.index, u.index + u[0].length, u[0]]);
  const inWalletUrl = (pos) => urlSpans.some(([a, b, url]) => pos >= a && pos < b && WALLET_URL.test(url.replace(/[?#].*$/, '').replace(/\/$/, '')));
  const inTokenUrl = (pos) => urlSpans.some(([a, b, url]) => pos >= a && pos < b && TOKEN_URL.test(url));
  const before = out.length;
  scan(text, 10, 0);
  for (let i = before; i < out.length; i++) {
    if (inWalletUrl(out[i].pos)) out[i].score = -1;
    else if (inTokenUrl(out[i].pos)) out[i].score += 15;
  }
  return out.filter((c) => c.score >= 0);
}

/** "$23.5K" / "23,519" / "1.2M" -> number */
function money(num, suffix) {
  const n = Number(String(num).replace(/,/g, ''));
  if (!isFinite(n)) return null;
  const mult = { k: 1e3, m: 1e6, b: 1e9 }[String(suffix || '').toLowerCase()] || 1;
  return n * mult;
}

const NUM = String.raw`\$?\s*([0-9][0-9,]*(?:\.[0-9]+)?)\s*([kKmMbB])?\b`;
const MC_LABEL = String.raw`(?:market\s*cap|mkt\.?\s*cap|m\.?cap|\bmc\b)`;

// "ATH MC", "launch mc", "peak mcap" are not the market cap at the alert.
const NOT_NOW = /(?:\bath|peak|high|launch|max|top|initial|start)\W{0,3}$/i;

function firstMatch(re, text) {
  re.lastIndex = 0;
  let m;
  while ((m = re.exec(text))) {
    if (!NOT_NOW.test(text.slice(Math.max(0, m.index - 10), m.index))) return m;
  }
  return null;
}

function parseMcap(text) {
  const after = firstMatch(new RegExp(`${MC_LABEL}[^0-9$\\n]{0,12}${NUM}`, 'gi'), text);
  if (after) return money(after[1], after[2]);
  const before = firstMatch(new RegExp(`\\$\\s*([0-9][0-9,]*(?:\\.[0-9]+)?)\\s*([kKmMbB])?\\s*${MC_LABEL}`, 'gi'), text);
  if (before) return money(before[1], before[2]);
  const fdv = firstMatch(new RegExp(`\\bfdv\\b[^0-9$\\n]{0,12}${NUM}`, 'gi'), text);
  if (fdv) return money(fdv[1], fdv[2]);
  return null;
}

function parseFilter(text) {
  const m = /^[^\w\n]{0,4}\s*(filter\s*#?\d+[^\n]*)/im.exec(text) || /\bfilter\s*[:\-–]\s*([^\n]+)/i.exec(text);
  if (!m) return null;
  return m[1].replace(/<[^>]+>/g, '').trim().slice(0, 64) || null;
}

function parseSymbol(text) {
  const m = /\$([A-Za-z][A-Za-z0-9_.]{0,15})\b/.exec(text);
  return m ? m[1] : null;
}

/**
 * Pull the token, its market cap and the filter name out of an alert message.
 * Formats vary, so this looks for labelled contract addresses, token-page links and money
 * values next to MC / market cap labels. Returns null when there is no token address.
 */
export function parseAlert(text, entities) {
  if (!text) return null;
  const c = candidates(text, entities);
  if (!c.length) return null;
  // Highest score wins; ties go to the earliest mention.
  c.sort((a, b) => b.score - a.score || a.pos - b.pos);
  const best = c[0];
  return {
    address: best.address,
    chain: best.chain,
    mcapUsd: parseMcap(text),
    filter: parseFilter(text),
    symbol: parseSymbol(text),
  };
}

export function tokenKey(parsed) {
  return parsed.chain === 'evm' ? `evm:${parsed.address.toLowerCase()}` : `sol:${parsed.address}`;
}

/**
 * t.me link to one message. Supergroups and channels with a -100 id get t.me/c/<id>/<msg>;
 * public chats with a username get t.me/<username>/<msg>. Basic groups have no message links.
 */
export function messageLink(chat, messageId) {
  const username = typeof chat === 'object' ? chat?.username : null;
  const id = String(typeof chat === 'object' ? chat?.id ?? '' : chat ?? '');
  if (username) return `https://t.me/${username.replace(/^@/, '')}/${messageId}`;
  if (/^@\w+$/.test(id)) return `https://t.me/${id.slice(1)}/${messageId}`;
  if (/^-100\d+$/.test(id)) return `https://t.me/c/${id.slice(4)}/${messageId}`;
  return null;
}

function ago(ms) {
  const m = Math.max(0, Math.floor(ms / 60000));
  if (m < 60) return `${m}m`;
  if (m < 1440) return `${Math.floor(m / 60)}h ${m % 60}m`;
  return `${Math.floor(m / 1440)}d ${Math.floor((m % 1440) / 60)}h`;
}

function xs(a, b) {
  if (!(a > 0) || !(b > 0)) return null;
  const x = b / a;
  return x >= 10 ? `${x.toFixed(1)}x` : `${x.toFixed(2)}x`;
}

/**
 * Reply card for a repeat alert (or for /first). `first` is the stored first alert, `current`
 * the alert being answered ({ mcapUsd }) or null. Returns { text, reply_markup? } in HTML.
 */
export function formatFirstAlertCard(first, current, nowMs, { mode = 'repeat' } = {}) {
  const name = first.symbol ? `$${esc(first.symbol)} ` : '';
  const mc = first.mcapUsd != null ? `<b>${usd(first.mcapUsd)}</b> MC` : 'MC not shown in the alert';
  const lines = [];
  if (mode === 'first') {
    lines.push(`🥇 ${name}first alert at ${mc}`);
  } else {
    lines.push(`↩️ ${name}first alerted at ${mc}`);
    lines.push(`🕐 ${ago(nowMs - first.at)} ago${first.filter ? ` · ${esc(first.filter)}` : ''}`);
    const x = current ? xs(first.mcapUsd, current.mcapUsd) : null;
    if (x) lines.push(`📈 ${usd(current.mcapUsd)} now = <b>${x}</b> since the first alert`);
    if (first.count > 1) lines.push(`🔁 alert #${first.count} for this token`);
    if (!first.link) lines.push('<i>No button: this is a basic group. Convert it to a supergroup or use a channel to get message links.</i>');
  }
  const out = { text: lines.join('\n') };
  if (first.link && mode !== 'first') out.reply_markup = { inline_keyboard: [[{ text: '⏮ First alert', url: first.link }]] };
  return out;
}

/**
 * Store of the first alert per token, persisted to <dataDir>/first-alerts.json.
 * record() returns { duplicate } for a message seen before, else { isFirst, first }.
 */
export function createFirstAlerts({ dataDir, keepDays = 30, maxTokens = 50_000, now = () => Date.now() } = {}) {
  const file = dataDir ? join(dataDir, 'first-alerts.json') : null;
  let tokens = new Map(); // key -> { chatId, messageId, link, mcapUsd, filter, symbol, address, chain, at, count, lastAt, lastMcapUsd }
  const seen = new Map(); // `${chatId}:${messageId}` -> at (redelivery guard)
  let timer = null;

  if (file && existsSync(file)) {
    try {
      const j = JSON.parse(readFileSync(file, 'utf8'));
      tokens = new Map(Object.entries(j.tokens || {}));
      // Telegram re-sends updates that were not confirmed before a restart: remember them.
      for (const [k, at] of Object.entries(j.seen || {})) seen.set(k, at);
    } catch (e) {
      const bad = `${file}.corrupt-${now()}`;
      try {
        renameSync(file, bad);
      } catch {}
      log(`[first-alert] could not read ${file} (${e.message}); moved it to ${bad} and started fresh`);
    }
  }

  function prune() {
    const cutoff = now() - keepDays * 86400_000;
    for (const [k, v] of tokens) if (v.at < cutoff) tokens.delete(k);
    if (tokens.size > maxTokens) {
      const oldest = [...tokens].sort((a, b) => a[1].at - b[1].at).slice(0, tokens.size - maxTokens);
      for (const [k] of oldest) tokens.delete(k);
    }
    for (const [k, at] of seen) if (at < cutoff || seen.size > 5000) seen.delete(k);
  }

  function saveNow() {
    if (!file) return;
    try {
      mkdirSync(dataDir, { recursive: true });
      const tmp = `${file}.tmp`;
      writeFileSync(tmp, JSON.stringify({ v: 1, tokens: Object.fromEntries(tokens), seen: Object.fromEntries(seen) }));
      renameSync(tmp, file);
    } catch (e) {
      log(`[first-alert] save failed: ${e.message}`);
    }
  }

  function save() {
    if (!file || timer) return;
    timer = setTimeout(() => {
      timer = null;
      saveNow();
    }, 2000);
    timer.unref?.();
  }

  return {
    record(chatId, messageId, parsed, at = now(), link = null) {
      const sk = `${chatId}:${messageId}`;
      if (seen.has(sk)) return { duplicate: true };
      seen.set(sk, at);
      const key = tokenKey(parsed);
      const prev = tokens.get(key);
      if (prev && prev.chatId === String(chatId) && prev.messageId === messageId) return { duplicate: true };
      if (prev) {
        prev.count = (prev.count || 1) + 1;
        prev.lastAt = at;
        if (parsed.mcapUsd != null) prev.lastMcapUsd = parsed.mcapUsd;
        if (!prev.symbol && parsed.symbol) prev.symbol = parsed.symbol;
        save();
        return { isFirst: false, first: prev };
      }
      const first = {
        chatId: String(chatId),
        messageId,
        link,
        address: parsed.address,
        chain: parsed.chain,
        mcapUsd: parsed.mcapUsd ?? null,
        filter: parsed.filter ?? null,
        symbol: parsed.symbol ?? null,
        at,
        count: 1,
        lastAt: at,
        lastMcapUsd: parsed.mcapUsd ?? null,
      };
      tokens.set(key, first);
      prune();
      save();
      return { isFirst: true, first };
    },
    /** By contract address (any case for EVM) or by $SYMBOL / SYMBOL (most recent match). */
    lookup(query) {
      const q = String(query || '').trim();
      if (!q) return null;
      const evm = q.match(/0x[a-fA-F0-9]{40}/);
      if (evm) return tokens.get(`evm:${evm[0].toLowerCase()}`) || null;
      if (tokens.has(`sol:${q}`)) return tokens.get(`sol:${q}`);
      const sym = q.replace(/^\$/, '').toLowerCase();
      let best = null;
      for (const v of tokens.values()) if (v.symbol?.toLowerCase() === sym && (!best || v.at > best.at)) best = v;
      return best;
    },
    get size() {
      return tokens.size;
    },
    flush: saveNow,
  };
}

/** Normalise a configured chat reference so "-100123", "123", "@name" all match updates. */
function chatMatcher(list) {
  const ids = new Set();
  const names = new Set();
  for (const raw of list) {
    const v = String(raw).replace(/[\s"'`​-‏﻿]/g, '').replace(/^https?:\/\/t\.me\//, '');
    if (!v) continue;
    if (/^-?\d+$/.test(v)) {
      ids.add(v);
      if (/^\d+$/.test(v)) ids.add(`-100${v}`);
    } else names.add(v.replace(/^@/, '').toLowerCase());
  }
  return (chat) => ids.has(String(chat?.id)) || (chat?.username && names.has(chat.username.toLowerCase()));
}

function fromAllowed(m, bots) {
  if (!bots.size) return true;
  const names = [
    m.from?.username,
    m.via_bot?.username,
    m.author_signature,
    m.forward_origin?.sender_user?.username,
    m.forward_from?.username,
  ]
    .filter(Boolean)
    .map((s) => s.replace(/^@/, '').toLowerCase());
  // Channel posts often carry no author at all: accept those (only admins can post in a channel).
  if (!names.length) return true;
  return names.some((n) => bots.has(n));
}

/**
 * Wire the store to Telegram. `tg` is the client from telegram.js (onPost, sendReply, botId).
 * Returns { handle(message) } so tests can drive it without a network.
 */
export function startFirstAlerts({ tg, chatIds, sourceBots = '', markFirst = false, dataDir, now = () => Date.now() }) {
  const list = String(chatIds || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  if (!list.length) return null;
  const isWatched = chatMatcher(list);
  const bots = new Set(
    String(sourceBots || '')
      .split(',')
      .map((s) => s.trim().replace(/^@/, '').toLowerCase())
      .filter(Boolean)
  );
  const store = createFirstAlerts({ dataDir, now });
  const startedAt = now();
  const perChat = new Map(); // chat id -> { title, posts, parsed, sample, warned }

  function reply(m, card) {
    tg.sendReply(m.chat.id, card.text, { replyTo: m.message_id, replyMarkup: card.reply_markup });
  }

  /** "/first <address or $SYMBOL>" in any chat the bot reads (alerts chat or tracker chat). */
  function answer(query, chatId, replyTo) {
    const q = String(query || '').trim();
    const hit = store.lookup(q);
    if (!hit) {
      const msg = q ? `Not seen in the alerts yet: ${esc(q.slice(0, 60))}` : 'Usage: /first &lt;contract address or $SYMBOL&gt;';
      return tg.sendReply(chatId, msg, { replyTo });
    }
    const card = formatFirstAlertCard(hit, hit.lastMcapUsd != null && hit.count > 1 ? { mcapUsd: hit.lastMcapUsd } : null, now());
    tg.sendReply(chatId, card.text, { replyTo, replyMarkup: card.reply_markup });
  }

  function handle(m) {
    if (!m?.chat || !isWatched(m.chat)) return;
    if (tg.botId && m.from?.id === tg.botId) return; // never our own messages
    const text = m.text ?? m.caption ?? '';
    const entities = m.entities ?? m.caption_entities ?? [];
    const st = perChat.get(String(m.chat.id)) || { title: m.chat.title || m.chat.username || String(m.chat.id), posts: 0, parsed: 0, sample: null, warned: false };
    perChat.set(String(m.chat.id), st);

    const cmd = text.trim().match(/^\/first(?:@\w+)?(?:\s+(.*))?$/is);
    if (cmd) return answer(cmd[1], m.chat.id, m.message_id);

    st.posts++;
    if (!fromAllowed(m, bots)) return;
    const parsed = parseAlert(text, entities);
    if (!parsed) {
      if (!st.sample && text) st.sample = text.slice(0, 300);
      return;
    }
    if (!st.parsed++) log(`[first-alert] seeing alerts in "${st.title}" (first: ${parsed.symbol || parsed.address})`);
    const at = (m.date ? m.date * 1000 : now()) || now();
    const r = store.record(String(m.chat.id), m.message_id, parsed, at, messageLink(m.chat, m.message_id));
    if (r.duplicate) return;
    if (r.isFirst) {
      if (markFirst) reply(m, formatFirstAlertCard(r.first, null, now(), { mode: 'first' }));
      return;
    }
    reply(m, formatFirstAlertCard(r.first, parsed, now()));
  }

  tg.onPost(handle);
  log(`[first-alert] watching ${list.join(', ')}${bots.size ? ` (alerts from ${[...bots].join(', ')})` : ''}`);

  // After 6h, say plainly if nothing could be read, with a sample to tune the parser.
  const iv = setInterval(() => {
    if (now() - startedAt < 6 * 3600_000) return;
    if (!perChat.size) {
      log('[first-alert] no posts received from the watched chat(s) in 6h. Check: this bot is an admin there; the alerts arrive in a CHANNEL (bots never see other bots\' messages in groups); or link a discussion group to the channel and watch that group.');
      clearInterval(iv);
      return;
    }
    for (const st of perChat.values()) {
      if (!st.parsed && st.sample && !st.warned) {
        st.warned = true;
        log(`[first-alert] ${st.posts} posts in "${st.title}" but none had a token address I could read. Sample: ${JSON.stringify(st.sample)}`);
      }
    }
  }, 3600_000);
  iv.unref?.();

  return { handle, answer, store, watches: isWatched };
}
