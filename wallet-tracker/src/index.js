import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { loadWallets, parseExtraWallets } from './wallets.js';
import { startSolana } from './solana.js';
import { startEvm, CHAINS } from './evm.js';
import { createTelegram } from './telegram.js';
import { tokenInfo, nativeUsd, startPriceFeed, pricesFor, tokenSupply, marketFor, copycatOf } from './enrich.js';
import { createStats } from './stats.js';
import { createWebhook } from './webhook.js';
import { startFirstAlerts } from './firstalert.js';
import { createLinkWatch, usedBefore, isLinkedName, formatRundown } from './linkwatch.js';
import { formatBuy, formatCompact } from './format.js';
import { createCalls } from './calls.js';
import { createSigns, launchFacts } from './signs.js';
import { createExport } from './export.js';
import { createMemory } from './memory.js';
import { createSettings } from './settings.js';
import { focusCheck } from './focus.js';
import { createScout } from './scout.js';
import { createWatch } from './watch.js';
import { createPeople } from './people.js';
import { tokenSafety, safetyLine } from './safety.js';
import { runnerScore } from './runner.js';
import { hoursArg } from './hours.js';
import { computeTier, parseNames, distinctPeople } from './tier.js';
import { noiseRules, muteReason } from './noise.js';
import { withTimeout, log, rpcUsage } from './util.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
if (existsSync(resolve(root, '.env'))) process.loadEnvFile(resolve(root, '.env'));
const env = process.env;

const DRY = env.DRY_RUN === '1';
if (!DRY && (!env.TELEGRAM_BOT_TOKEN || !env.TELEGRAM_CHAT_ID)) {
  console.error('Set TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID (or DRY_RUN=1 to print alerts).');
  process.exit(1);
}

const NOISE = noiseRules(env);
const muted = new Map(); // reason -> count, logged hourly
const CLUSTER_MS = Number(env.CLUSTER_WINDOW_HOURS || 6) * 3600_000;
const ENRICH_MS = Number(env.ENRICH_TIMEOUT_MS || 900);
// Sell alerts (and the 🚪 "wallets sold" replies) are off unless ALERT_SELLS=1; /sells on|off in the
// channel switches them and the choice is kept in DATA_DIR/settings.json.
const settings = createSettings(resolve(root, env.DATA_DIR || 'data'), { sells: env.ALERT_SELLS === '1' });
const sellsOn = () => settings.get('sells') === true;
// Focus filter (/focus on|off): solo Solana buys only for tokens that launched 18-23 UTC with a description.
const focusOn = () => settings.get('focus') !== false && env.FOCUS !== '0';
// Alert tiers (see src/tier.js). Defaults come from research/report-2026-12-16*.md; override in Railway.
const TIER_FAST_MS = Number(env.TIER_FAST_MINUTES || 10) * 60_000;
const personKey = createPeople(env.PEOPLE);
const toPeople = (set) => new Set([...set].map(personKey));
const BUNDLE_MS = Number(env.BUNDLE_SECONDS ?? 20) * 1000;
const SAFETY = env.SAFETY_CHECK !== '0';
// Solo buys of tokens with no X / Telegram / website won 7% of the time (13 of 190, 2026-12-17 pooled scans):
// 'compact' posts them as one short line, 'mute' drops them, 'full' alerts as normal.
const SOLO_NO_SOCIALS = ['compact', 'mute', 'full'].includes(env.SOLO_NO_SOCIALS) ? env.SOLO_NO_SOCIALS : 'compact';
const CURVE_TIER = env.CURVE_TIER !== '0';
// Off by default (2026-12-22): DexScreener fake pools made it flag real tokens, e.g. the real $Pilly. COPYCAT_CHECK=1 turns it back on.
const COPYCAT_CHECK = env.COPYCAT_CHECK === '1' && env.TOKEN_ANALYSIS === '1';
// Our own token analysis in alerts (safety line, runner score, copycat note) is off (user's call, 2026-12-25);
// trader info stays. The checks still run for the token-factory filter and /calls. TOKEN_ANALYSIS=1 shows them again.
const TOKEN_ANALYSIS = env.TOKEN_ANALYSIS === '1';
const RUNNER_SCORE = env.RUNNER_SCORE !== '0';
// Earliest known launch time (ms) from DexScreener's pair and rugcheck's first sighting.
const earliest = (...ts) => {
  const v = ts.map((t) => (t ? new Date(t).getTime() : NaN)).filter(Number.isFinite);
  return v.length ? Math.min(...v) : null;
};
// Scouts: people who are usually FIRST into tokens that run (2026-12-16/17 scans; override with SCOUT_WALLETS). Their first buy of a
// token is marked 🔭. The list also learns from live calls: 4+ calls in 14 days with 30%+ reaching 3x.
const SCOUT_SEED = parseNames(env.SCOUT_WALLETS ?? 'siris,zinc,coyote pf,gr3g sife,kenzo pf,Tomj pf,Dipwheeler #1,maybe AB');
const TOP_WALLETS = parseNames(env.TOP_WALLETS ?? 'Tomj pf,coyote pf,kenzo pf,CGJ PF,solofnf pf,Corey PF,The caller #1,Xet FOMO');
const WEAK_WALLETS = parseNames(env.WEAK_WALLETS ?? 'Vee alt fomo,Moneyman PF,Venom PF,adam sol,Rookiexbt,Cortez PF,lyxe pf,Xander #1,0xsneaky fomo sol,Jacksondegen,wuzie');

const TOP_PEOPLE = toPeople(TOP_WALLETS);
const WEAK_PEOPLE = toPeople(WEAK_WALLETS);

const wallets = loadWallets(resolve(root, env.WALLETS_FILE || 'wallets.csv'));
// Private wallets kept only in Railway (EXTRA_WALLETS="address=Name; address=Name"), never in the repo.
const extra = parseExtraWallets(env.EXTRA_WALLETS);
for (const [a, n] of extra.solana) wallets.solana.set(a, n);
for (const [a, n] of extra.evm) wallets.evm.set(a, n);
if (extra.solana.size + extra.evm.size) console.log(`[wallets] +${extra.solana.size} Solana, +${extra.evm.size} EVM from EXTRA_WALLETS`);
const tg = createTelegram({ token: env.TELEGRAM_BOT_TOKEN, chatId: env.TELEGRAM_CHAT_ID, dryRun: DRY });
startPriceFeed();

// Wallet hit-rate tracking. Mount a Railway volume at /data and set DATA_DIR=/data to keep
// the history across deploys; otherwise it starts over on every deploy.
const stats = createStats({
  dataDir: resolve(root, env.DATA_DIR || 'data'),
  getPrices: pricesFor,
  // Daily leaderboard post is off unless DAILY_REPORT=1 (2026-12-22: the channel carries buy alerts only).
  post: (t) => (env.DAILY_REPORT === '1' ? tg.post(t) : null),
  hitMultiple: Number(env.HIT_MULTIPLE || 2),
  reportHourUtc: Number(env.REPORT_HOUR_UTC || 0),
});
stats.start();

// Call tracker: replies "🚀 5x since the call" under the original alert (MILESTONES, CALL_TRACK_HOURS).
const calls = createCalls({
  dataDir: resolve(root, env.DATA_DIR || 'data'),
  getPrices: pricesFor,
  getMarket: marketFor,
  showExits: () => sellsOn(),
  // Follow-up replies under alerts (2x/5x since the call, socials added, graduated, heating up, exits)
  // are off by default (2026-12-22, too noisy). The call record still updates for /calls and /mooners. CALL_REPLIES=1 turns them on.
  reply: (text, msgId) => (env.CALL_REPLIES === '1' ? tg.post(text, { replyTo: msgId }) : null),
  // Agent feed: 🚪 exits (2 tracked buyers sold a called token).
  notify: (e) => webhook.enabled && webhook.send({ ...e, at: Date.now() }),
  milestones: String(env.MILESTONES || '2,5,10,25,50,100').split(',').map(Number).filter((x) => x > 1),
  trackHours: Number(env.CALL_TRACK_HOURS || 72),
});
if (env.MILESTONES !== '0') calls.start();

// Quiet one-week test of the under-$20K signs (src/signs.js). Alerts are unchanged. SIGNS=0 turns it off.
const signs = env.SIGNS === '0' ? null : createSigns({
  dataDir: resolve(root, env.DATA_DIR || 'data'),
  getMarket: marketFor,
  facts: (mint) => launchFacts(env.LINK_HISTORY_RPC || 'https://api.mainnet-beta.solana.com', mint),
  post: (t) => tg.post(t),
});
signs?.start();

// Read-only copy of the bot's records for analysis (src/export.js). Off unless DATA_KEY is set.
const plain = (html) => String(html).replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
const data = createExport({
  dataDir: resolve(root, env.DATA_DIR || 'data'),
  key: env.DATA_KEY,
  reports: {
    top: (q) => plain(calls.performers(Math.min(720, Math.max(1, Number(q.get('hours')) || 24)))),
    test: () => (signs ? plain(signs.summary()) : 'The signs test is off.'),
  },
});

// Alert office (src/office.js): a read-only game page where paper traders react to the posted alerts.
// Pretend money only. Off unless OFFICE_KEY is set; loaded on demand, so a fault in it can't stop the bot.
const office = !env.OFFICE_KEY ? null : await import('./office.js')
  .then((m) => m.createOffice({ dataDir: resolve(root, env.DATA_DIR || 'data'), getMarket: marketFor, port: env.PORT || 8080, key: env.OFFICE_KEY, webDir: resolve(root, 'office'), data }))
  .catch((e) => (log(`[office] off: ${e.message}`), null));
if (!office) data?.listen(env.PORT || 8080);

// Daily wallet scout (src/scout.js): early-by-choice buyers of the day's runners, vetted, posted for a human.
const SCOUT_HOUR = Number(env.SCOUT_HOUR ?? 13);
// Scout picks are watched read-only for WATCH_DAYS on the free RPC (no Helius credits, no alerts): src/watch.js.
const watch = createWatch({
  dataDir: resolve(root, env.DATA_DIR || 'data'),
  rpcUrl: env.FREE_RPC_URL || 'https://solana-rpc.publicnode.com',
  days: Number(env.WATCH_DAYS || 7),
  max: Number(env.WATCH_MAX || 30),
});
// Off unless SCOUT=1 (2026-12-22: the channel carries buy alerts only).
const walletScout = env.SCOUT === '1'
  ? createScout({
      dataDir: resolve(root, env.DATA_DIR || 'data'),
      rpcUrl: env.FREE_RPC_URL || 'https://solana-rpc.publicnode.com',
      post: (t) => tg.post(t),
      tracked: () => new Set(wallets.solana.keys()),
      solUsd: () => nativeUsd.SOL,
      onPicks: (top) => {
        if (env.WATCH !== '1') return [];
        const added = [];
        for (const c of top) {
          const note = c.hits.map((h) => `$${h.sym}`).join(', ');
          added.push(...watch.add([c.w], note));
        }
        return added;
      },
      hourUtc: SCOUT_HOUR,
    })
  : null;
const SCOUT_PEOPLE = new Set([...SCOUT_SEED].map(personKey));
function isScout(key) {
  if (SCOUT_PEOPLE.has(key)) return true;
  const s = calls.scoutStats().get(key);
  return !!s && s.n >= 4 && s.hit3 / s.n >= 0.3;
}
function scoutsCard() {
  const live = [...calls.scoutStats()].filter(([, s]) => s.n >= 2).sort((a, b) => b[1].hit3 / b[1].n - a[1].hit3 / a[1].n || b[1].n - a[1].n);
  const lines = ['<b>🔭 Scouts</b> (first into tokens that run)', ''];
  if (!live.length) lines.push('No live call history yet: the list learns from /calls as alerts age.');
  for (const [k, s] of live.slice(0, 15)) lines.push(`${isScout(k) ? '🔭' : '▫️'} ${s.name}: ${s.hit3}/${s.n} calls hit 3x · best ${s.best >= 10 ? Math.round(s.best) : s.best.toFixed(1)}x`);
  return lines.join('\n');
}

// Optional machine feed for a trading agent (see README "Agent webhook").
const webhook = createWebhook({ urls: env.AGENT_WEBHOOK_URL, secret: env.AGENT_WEBHOOK_SECRET });

// First-alert button: reply to repeat alerts in the alerts channel(s) with the first alert's
// market cap and a link to it. Off unless FIRST_ALERT_CHAT_IDS is set (see README).
const firstAlerts = DRY
  ? null
  : startFirstAlerts({
      tg,
      chatIds: env.FIRST_ALERT_CHAT_IDS,
      sourceBots: env.FIRST_ALERT_SOURCE_BOTS,
      markFirst: env.FIRST_ALERT_MARK_FIRST === '1',
      dataDir: resolve(root, env.DATA_DIR || 'data'),
    });

// Channel commands. "/first <address or $SYMBOL>" = first alert of a token (when the
// first-alert feature is on; in a watched alerts chat that module answers /first itself).
const HELP = [
  '<b>Commands</b>',
  '/features: everything the bot does and what is on or off',
  '/top: wallets ranked by PnL (realized + open positions)',
  '/menu: tap-button menu (pin it in the channel)',
  '/calls [24h|7d]: our calls ranked by peak x since the alert, with hit rate per alert type',
  '/topperformers [1d|7d|all]: wallets ranked by their best call (default 1d)',
  '/scouts: who is first into tokens that run',
  '/mooners [24h|7d|30d]: every call that ran 5x+ since the call (default 7d)',
  '/stats: hit-rate leaderboard (buys reaching 2x in 24h)',
  '/stats &lt;wallet&gt;: one wallet in detail',
  '/first &lt;address or $SYMBOL&gt;: first alert of a token',
  '/links: wallets our wallets funded that started trading',
  '/signs: the one-week test of the under-$20K signs, so far',
  '/linkrundown: how linked wallets did in the last 2 days (also posted every 2 days)',
  '/linksweep: linked wallets that are hitting (also posted daily), to add to the tracked list',
  '/sells on|off: show or hide sell alerts (admins)',
  '/scout: latest daily wallet scout (/scout now runs it, admins)',
  '/watching: scout picks on the 7-day read-only watch and how they do',
  '/watch add <address...> [note]: put wallets on that watch by hand (admins)',
  '/focus on|off: solo buys only for evening launches with a description (admins)',
  '/datafile: send the call record and buy log as files, for analysis (admins)',
].join('\n');
/** /features: everything the bot does, with each switch's current state. */
function featuresText() {
  const on = (b) => (b ? '✅' : '⛔');
  const ms = String(env.MILESTONES || '2,5,10,25,50,100');
  return [
    '<b>🤖 What this bot does</b>',
    '',
    `<b>Tracking</b>: ${wallets.solana.size} Solana + ${wallets.evm.size} EVM smart-money wallets, live`,
    '',
    '<b>Alerts</b>',
    `${on(CURVE_TIER)} 🎓 CURVE: a 2nd trader buys while the token is still on its launch curve (best signal)`,
    '✅ 🚨 S / ⚡ A tiers and 🔥 "N IN": several different traders in the same token',
    '✅ 🔭 SCOUT: first buy by a wallet that often finds runners first (/scouts)',
    '✅ 🟢 BUY: single tracked buy',
    `${SOLO_NO_SOCIALS === 'full' ? '✅' : SOLO_NO_SOCIALS === 'compact' ? '▫️' : '⛔'} Solo buys of tokens with no X or website: ${SOLO_NO_SOCIALS === 'full' ? 'full alert' : SOLO_NO_SOCIALS === 'compact' ? 'one quiet line' : 'muted'}`,
    `${on(!!walletScout && env.WATCH === '1')} 👀 Scout picks watched read-only for ${env.WATCH_DAYS || 7} days, then reported (/watching)`,
    `${on(!!walletScout)} 🔎 Daily wallet scout at ${SCOUT_HOUR}:00 UTC: early buyers of the day's runners, vetted (/scout)`,
    `${on(focusOn())} 🎯 Focus: solo buys only for tokens launched 18-23 UTC with a description (/focus on|off)`,
    `${on(sellsOn())} 🔴 Sell alerts and 🚪 "wallets sold" replies (/sells on|off)`,
    `• Muted: trades under $${NOISE.minUsd}, linked wallets of one trader buying within ${BUNDLE_MS / 1000}s count once`,
    '',
    '<b>On every alert</b>',
    '✅ Market cap, liquidity, wallet hit rate and PnL',
    `${on(SAFETY && TOKEN_ANALYSIS)} 🛡 Safety check (rugcheck / honeypot)`,
    `${on(SAFETY && TOKEN_ANALYSIS && process.env.DEV_CHECK !== '0')} 👤 Dump check: dev sold %, top 10 and insider holdings; shown only when something looks wrong`,
    `${on(RUNNER_SCORE && TOKEN_ANALYSIS)} 🚀 Runner score 0-4 on Solana buys at $50K+: fast to $50K, $60K+ 1h volume, few insiders`,
    `${on(COPYCAT_CHECK)} Copycat note when a bigger token has the same ticker`,
    '✅ Links in each alert: Dawn (buy), GMGN, Chart, 𝕏 (account or search), Tx',
    '',
    '<b>Replies under a call</b>',
    `${on(env.MILESTONES !== '0' && env.CALL_REPLIES === '1')} 🚀 Follow-up replies under alerts (${ms}x since the call, socials, graduated, heating up)`,
    '',
    '<b>Other</b>',
    `${on(!!links)} 🔗 New wallets our wallets fund that start trading (/links)`,
    `${on(webhook.enabled)} 🤖 Autobuyer feed (signed webhook)`,
    `✅ Daily report at ${String(Number(env.REPORT_HOUR_UTC || 0)).padStart(2, '0')}:00 UTC`,
    '',
    'Commands: /help · Tap menu: /menu',
  ].join('\n');
}
/** The text a command answers with (null = unknown command). */
const MOONERS_PAGE = 25;
/** A command answer is a string, { text, replyMarkup }, or a list of those (sent in order). */
function deliver(res, send) {
  for (const r of [].concat(res || [])) {
    if (typeof r === 'string') send(r, {});
    else if (r?.text) send(r.text, { replyMarkup: r.replyMarkup });
  }
}
async function commandText(cmd, arg) {
  if (cmd === 'topperformers' || cmd === 'top_performers' || cmd === 'performers' || cmd === 'wallets') return calls.performers(hoursArg(arg));
  if (cmd === 'top') return stats.topPerformers();
  if (cmd === 'mooners' || cmd === 'moon') {
    const h = arg ? hoursArg(arg) : 7 * 24;
    const rest = calls.moonersCount(h) - MOONERS_PAGE;
    const text = calls.mooners(h, 5, MOONERS_PAGE);
    // A button posts the rest of the list (callback_data stays far under Telegram's 64-byte cap).
    return rest > 0 ? { text, replyMarkup: { inline_keyboard: [[{ text: `📜 Show ${rest} more`, callback_data: `moonersmore ${h}` }]] } } : text;
  }
  if (cmd === 'moonersmore') {
    const h = Number(arg) || 7 * 24;
    const pages = [];
    for (let off = MOONERS_PAGE; off < calls.moonersCount(h); off += MOONERS_PAGE) pages.push(calls.mooners(h, 5, MOONERS_PAGE, off));
    return pages.length ? pages : null;
  }
  if (cmd === 'calls') return calls.summary(hoursArg(arg));
  if (cmd === 'scouts') return scoutsCard();
  if (cmd === 'stats') return arg ? stats.walletCard(arg) : stats.leaderboard() || 'Not enough data yet: wallets need 3 buys followed for 24h. Try /top.';
  if (cmd === 'links') return links ? links.summary() : 'Linked-wallet tracking is off (LINK_WATCH=0).';
  if (cmd === 'signs') return signs ? signs.summary() : 'The signs test is off (SIGNS=0).';
  if (cmd === 'linkrundown') return links ? linkRundown() : 'Linked-wallet tracking is off (LINK_WATCH=0).';
  if (cmd === 'linksweep') return links ? links.sweep({ peakFor: stats.peakFor }) || '🔗 No linked wallet is hitting yet (last 7d): needs 3+ buys with half hitting 2x, or one 10x.' : 'Linked-wallet tracking is off (LINK_WATCH=0).';
  if (cmd === 'watching' || cmd === 'watch') return watchingText();
  if (cmd === 'features' || cmd === 'functions') return featuresText();
  if (cmd === 'help' || cmd === 'start') return HELP;
  return null;
}
tg.onCommand(async (cmd, arg, m) => {
  try {
    const priv = m.chat.type === 'private';
    // Private chats: only admins of the alerts channel get answers (wallet names stay inside the channel).
    if (priv && !(m.from && (await tg.isAdmin(m.from.id)))) return tg.sendReply(m.chat.id, 'This bot answers admins of its alerts channel only.');
    if (cmd === 'sells') {
      if (m.chat.type !== 'channel' && !(m.from && (await tg.isAdmin(m.from.id)))) return;
      const want = /^(on|1|yes)$/i.test(arg) ? true : /^(off|0|no)$/i.test(arg) ? false : null;
      if (want !== null) settings.set('sells', want);
      const text = `Sell alerts are <b>${sellsOn() ? 'ON' : 'OFF'}</b>. ${sellsOn() ? 'Turn off: /sells off' : 'Turn on: /sells on'}`;
      return priv ? tg.sendReply(m.chat.id, text) : tg.post(text);
    }
    if (cmd === 'focus') {
      if (m.chat.type !== 'channel' && !(m.from && (await tg.isAdmin(m.from.id)))) return;
      const want = /^(on|1|yes)$/i.test(arg) ? true : /^(off|0|no)$/i.test(arg) ? false : null;
      if (want !== null) settings.set('focus', want);
      const n = (muted.get('focus-hour') || 0) + (muted.get('focus-no-description') || 0);
      const text = `Focus filter is <b>${focusOn() ? 'ON' : 'OFF'}</b>: solo buys alert only for tokens launched 18:00-23:59 UTC with a description (multi-wallet buys always alert). Held back so far: ${n}. ${focusOn() ? 'Turn off: /focus off' : 'Turn on: /focus on'}`;
      return priv ? tg.sendReply(m.chat.id, text) : tg.post(text);
    }
    if (cmd === 'scout') {
      if (!walletScout) return;
      const send = (t) => (priv ? tg.sendReply(m.chat.id, t) : tg.post(t));
      if (/^now$/i.test(arg)) {
        if (m.chat.type !== 'channel' && !(m.from && (await tg.isAdmin(m.from.id)))) return;
        if (walletScout.running) return send('🔎 The scout is already running: results in a few minutes.');
        send('🔎 Scouting now: takes 5-20 minutes.');
        return walletScout.runNow().then((t) => t && send(t));
      }
      return send(walletScout.last() || `🔎 No scout report yet: it runs daily at ${SCOUT_HOUR}:00 UTC. /scout now runs it now.`);
    }
    if ((cmd === 'watch' || cmd === 'watching') && /^add\s/i.test(arg)) {
      // /watch add <address...> [note]: put wallets on the read-only free-RPC watch by hand (admins).
      if (m.chat.type !== 'channel' && !(m.from && (await tg.isAdmin(m.from.id)))) return;
      const send = (t) => (priv ? tg.sendReply(m.chat.id, t) : tg.post(t));
      const words = arg.split(/\s+/).slice(1);
      const addrs = words.filter((w) => /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(w));
      const note = words.filter((w) => !addrs.includes(w)).join(' ').slice(0, 40) || 'added by hand';
      const fresh = addrs.filter((a) => !wallets.solana.has(a));
      const added = watch.add(fresh, note);
      const skipped = addrs.length - added.length;
      return send(addrs.length
        ? `👀 Watching ${added.length} wallet${added.length === 1 ? '' : 's'} read-only for ${env.WATCH_DAYS || 7} days${skipped ? ` (${skipped} skipped: already tracked, already watched or watch full)` : ''}. /watching shows how they do.`
        : 'Usage: /watch add <address> [address...] [note]');
    }
    if (cmd === 'datafile') {
      // /datafile: upload the call record and buy log (last 30 days) to the alerts channel, for analysis (admins).
      if (m.chat.type !== 'channel' && !(m.from && (await tg.isAdmin(m.from.id)))) return;
      const dir = resolve(root, env.DATA_DIR || 'data');
      const sent = [];
      for (const name of ['calls.json', 'buys.json']) {
        const p = resolve(dir, name);
        if (existsSync(p) && (await tg.sendFile(name, readFileSync(p), name === 'calls.json' ? 'Every call (first alert per token) with its peak x' : 'Every tracked-wallet buy'))) sent.push(name);
      }
      return tg.post(sent.length ? `📁 Sent ${sent.join(' and ')}. Forward them to Claude for analysis.` : '📁 No data files found yet (DATA_DIR empty?).');
    }
    if (cmd === 'menu') return priv ? tg.sendReply(m.chat.id, MENU_TEXT, { replyMarkup: MENU }) : postMenu();
    if (cmd === 'first' && firstAlerts && !firstAlerts.watches(m.chat)) return firstAlerts.answer(arg, m.chat.id, m.message_id);
    const res = await commandText(cmd, arg);
    deliver(res, (t, o) => (priv ? tg.sendReply(m.chat.id, t, o) : tg.post(t, o)));
  } catch (e) {
    log(`[command] /${cmd}: ${e.message}`);
  }
});

// Telegram channels have no "/" menu, so the channel gets a pinned message with tap buttons.
// Each button posts its answer to the channel at most once per 10 minutes (anyone can tap).
const MENU_TEXT = '<b>📋 Menu</b>: tap a button';
const MENU = {
  inline_keyboard: [
    [{ text: '📊 Calls 24h', callback_data: 'calls' }, { text: '📊 Calls 7d', callback_data: 'calls 7d' }],
    [{ text: '🏆 Top 1d', callback_data: 'topperformers 1d' }, { text: '🏆 Top 7d', callback_data: 'topperformers 7d' }, { text: '🏆 Top all', callback_data: 'topperformers all' }],
    [{ text: '🏆 Top wallets', callback_data: 'top' }, { text: '🔭 Scouts', callback_data: 'scouts' }],
    [{ text: '🌕 Mooners 5x+', callback_data: 'mooners' }, { text: '🎯 Hit rates', callback_data: 'stats' }],
    [{ text: '🔗 Linked wallets', callback_data: 'links' }, { text: '🤖 Features', callback_data: 'features' }],
    [{ text: '❓ Help', callback_data: 'help' }],
  ],
};
async function postMenu() {
  const id = await tg.post(MENU_TEXT, { replyMarkup: MENU });
  tg.pin(id);
}
const lastTap = new Map(); // command -> time it was last posted from a button
tg.onCallback(async (q) => {
  const [cmd, ...rest] = String(q.data || '').split(' ');
  const inChannel = String(q.message?.chat?.id) === String(tg.chatId);
  if (!inChannel) {
    if (!(await tg.isAdmin(q.from.id))) return tg.answerCallback(q.id, 'Admins only.');
    const res = await commandText(cmd, rest.join(' '));
    tg.answerCallback(q.id, '');
    return deliver(res, (t, o) => tg.sendReply(q.message.chat.id, t, o));
  }
  const ago = Date.now() - (lastTap.get(q.data) || 0);
  if (ago < 600_000) return tg.answerCallback(q.id, `Posted ${Math.max(1, Math.round(ago / 60_000))}m ago: scroll up.`, false);
  lastTap.set(q.data, Date.now());
  tg.answerCallback(q.id, 'Posting…');
  deliver(await commandText(cmd, rest.join(' ')), (t, o) => tg.post(t, o));
});
tg.setCommands([
  { command: 'calls', description: 'Our calls ranked by peak x (add 7d for a week)' },
  { command: 'top', description: 'Wallets ranked by PnL' },
  { command: 'scouts', description: 'Who finds winners first' },
  { command: 'mooners', description: 'Calls that ran 5x+ (add 24h or 30d)' },
  { command: 'stats', description: 'Hit-rate leaderboard, or /stats <wallet>' },
  { command: 'links', description: 'Wallets our wallets funded' },
  { command: 'sells', description: 'Sell alerts: /sells on or /sells off' },
  { command: 'scout', description: 'Daily scout: new wallets worth copying' },
  { command: 'watching', description: 'Scout picks on the 7-day read-only watch' },
  { command: 'focus', description: 'Focus filter: /focus on or /focus off' },
  { command: 'menu', description: 'Post the tap-button menu' },
  { command: 'features', description: 'Everything the bot does, on/off' },
  { command: 'help', description: 'All commands' },
]);

// token -> Map(personKey -> { name, at }) ; used for "N wallets in" clusters.
const holders = new Map();
// `${wallet}:${token}` -> count of buys seen this session.
const buyCount = new Map();
const memory = createMemory({ dataDir: resolve(root, env.DATA_DIR || 'data'), holders, buyCount, holdMs: CLUSTER_MS, repeatMs: NOISE.repeatHours * 3600_000 });
// On a deploy or restart: write everything first (this runs before the stats handler, which exits).
for (const sig of ['SIGTERM', 'SIGINT']) process.prependOnceListener(sig, () => (memory.save(), calls.save()));

function trackCluster(buy) {
  const now = Date.now();
  let m = holders.get(buy.token);
  if (!m) holders.set(buy.token, (m = new Map()));
  // The same person often has a SOL and an EVM wallet with one label; count them once.
  // A linked wallet ("kenzo pf (linked)") is the same person too.
  const key = personKey(buy.name);
  const prev = m.get(key);
  m.set(key, { name: buy.name, at: now, first: prev?.first ?? now });
  for (const [k, v] of m) if (now - v.at > CLUSTER_MS) m.delete(k);
  return { names: [...m.values()].map((v) => v.name), holders: m, joined: !prev, tier: prev ? null : computeTier(m, key, now, { fastMs: TIER_FAST_MS, bundleMs: BUNDLE_MS, top: TOP_PEOPLE, weak: WEAK_PEOPLE }) };
}
setInterval(() => {
  const now = Date.now();
  for (const [t, m] of holders) {
    for (const [k, v] of m) if (now - v.at > CLUSTER_MS) m.delete(k);
    if (!m.size) holders.delete(t);
  }
}, 600_000).unref();

const solanaHttpUrl =
  env.SOLANA_RPC_URL || (env.HELIUS_API_KEY && `https://mainnet.helius-rpc.com/?api-key=${env.HELIUS_API_KEY}`);

async function onBuy(buy) {
  const spentUsd = nativeUsd[buy.spent.symbol] ? buy.spent.amount * nativeUsd[buy.spent.symbol] : null;

  // Linked wallets never alert and don't count towards "N IN": their trades are only recorded,
  // and summed up in the rundown every LINK_RUNDOWN_DAYS.
  if (isLinkedName(buy.name) && env.LINK_ALERTS !== '1') {
    if (buy.side === 'sell') stats.recordSell(buy, spentUsd);
    else if (spentUsd && buy.amount > 0) stats.recordBuy(buy, spentUsd / buy.amount, spentUsd);
    muted.set('linked', (muted.get('linked') || 0) + 1);
    return;
  }

  // Muted buys count here too: the test covers every buy, not only the ones that alert.
  if (signs && buy.side === 'buy' && buy.chain === 'solana' && spentUsd && buy.amount > 0) {
    signs.note({ token: buy.token, person: personKey(buy.name), price: spentUsd / buy.amount });
  }

  let nth = 0;
  let buyers = [];
  let tier = null;
  let repeat = null;
  let cluster = null;
  const person = personKey(buy.name);
  if (buy.side === 'buy') {
    // Per person + token: repeat buys within REPEAT_MUTE_HOURS are adds, not new calls.
    const k = `${person}:${buy.token}`;
    const prev = buyCount.get(k);
    const fresh = !prev || Date.now() - prev.at > NOISE.repeatHours * 3600_000;
    repeat = fresh ? { n: 1, firstUsd: spentUsd, at: Date.now() } : { ...prev, n: prev.n + 1 };
    buyCount.set(k, repeat);
    if (buyCount.size > 100_000) buyCount.delete(buyCount.keys().next().value);
    nth = repeat.n;
    cluster = trackCluster(buy);
    ({ names: buyers, tier } = cluster);
  }

  // Stats before this trade is counted (a wallet's record shouldn't include the call itself).
  const record = buy.side === 'buy' ? stats.lineFor(buy.name) : null;
  const pnl = buy.side === 'sell' ? stats.recordSell(buy, spentUsd) : null;
  if (buy.side === 'sell' && (buy.soldPct == null || buy.soldPct >= 50)) calls.exit(buy.chain, buy.token, buy.name, person);

  // The agent feed goes out first, before any network enrichment.
  if (webhook.enabled) {
    webhook.send({
      type: 'trade',
      side: buy.side,
      chain: buy.chain,
      token: buy.token,
      wallet: buy.wallet,
      walletName: buy.name,
      tokenAmount: buy.amount,
      quote: { amount: buy.spent.amount, symbol: buy.spent.symbol, usd: spentUsd },
      soldPct: buy.soldPct ?? null,
      realizedPnl: pnl,
      buyNumber: nth || null,
      tier: tier && { level: tier.level, wallets: tier.count, secsAfterFirstWallet: Math.round(tier.fastMs / 1000), firstWallet: tier.firstName, topWallets: tier.top },
      clusterWallets: buyers, // tracked people who bought this token within CLUSTER_WINDOW_HOURS
      walletStats: stats.statsFor(buy.name),
      tx: buy.sig,
      detectedAt: buy.detectedAt,
    });
  }

  // Enrichment is capped so a slow API can never hold an alert back.
  const meta = { solanaHttpUrl, evmMeta: buy.meta };
  const weak = WEAK_PEOPLE.has(person);
  const ctx = { side: buy.side, spentUsd, repeat, soldPct: buy.soldPct, weak, people: buyers.length, tier };
  let why = buy.side === 'sell' && !sellsOn() ? 'sells-off' : muteReason(ctx, NOISE);
  const execPrice = spentUsd && buy.amount > 0 ? spentUsd / buy.amount : null;
  if (why) {
    // Muted: keep the bookkeeping (positions, hit rate) without spending API calls on enrichment.
    if (buy.side === 'buy' && execPrice) stats.recordBuy(buy, execPrice, spentUsd);
    muted.set(why, (muted.get(why) || 0) + 1);
    return;
  }
  // Safety check runs alongside the market lookup (rugcheck ~0.4s; cached 15 min per token).
  const safetyP = SAFETY && buy.side === 'buy' ? withTimeout(tokenSafety(buy.chain, buy.token), ENRICH_MS + 1100) : null;
  const scout = buy.side === 'buy' && nth === 1 && buyers.length === 1 && isScout(person);
  const info = { ...((await withTimeout(tokenInfo(buy.chain, buy.token, meta), ENRICH_MS)) || {}) };
  // Brand-new pairs often have no price/mcap on DexScreener yet: derive them from this trade.
  if (!info.mcap && execPrice) {
    const supply = await withTimeout(tokenSupply(buy.chain, buy.token, meta), 800);
    if (supply > 0) {
      info.mcap = execPrice * supply;
      info.mcapEstimated = true;
    }
    info.priceUsd ||= execPrice;
  }
  if (buy.side === 'buy') {
    // Entry = the wallet's own execution price when we know the USD paid; else the market price.
    const entry = spentUsd && buy.amount > 0 ? spentUsd / buy.amount : info.priceUsd;
    stats.recordBuy(buy, entry, spentUsd, info.symbol);
  }
  // Curve tier: a 2nd different person buying while the token is still on the launch curve
  // (2026-12-17 pooled scans: 12 winners vs 1 flop, the strongest pattern found).
  if (CURVE_TIER && cluster?.joined && info.onCurve && !WEAK_PEOPLE.has(person)) {
    const people = distinctPeople(cluster.holders, { bundleMs: BUNDLE_MS, weak: WEAK_PEOPLE });
    if (people.length >= 2 && people.some(([k]) => k === person) && people[0][0] !== person) {
      const [, first] = people[0];
      tier = {
        level: 'S',
        curve: true,
        count: people.length,
        fastMs: cluster.holders.get(person).first - first.first,
        firstName: first.name,
        top: people.filter(([k]) => TOP_PEOPLE.has(k)).map(([, v]) => v.name),
      };
    }
  }
  why = muteReason({ ...ctx, tier, mcap: info.mcap }, NOISE);
  if (why) {
    muted.set(why, (muted.get(why) || 0) + 1);
    return;
  }
  // Solo buy, token with no socials at all: the weakest pattern. Short line or muted (SOLO_NO_SOCIALS).
  if (buy.side === 'buy' && !tier && buyers.length < 2 && info.known && !info.hasSocials && SOLO_NO_SOCIALS !== 'full') {
    muted.set('solo-no-socials', (muted.get('solo-no-socials') || 0) + 1);
    if (SOLO_NO_SOCIALS === 'compact') {
      // A launch of the known token factory never alerts, not even as a short line.
      if ((await safetyP)?.farm) return void muted.set('farm-dev', (muted.get('farm-dev') || 0) + 1);
      // Recorded as a call too, so early no-socials tokens that moon show up in /calls and /mooners.
      tg.post(formatCompact(buy, info, { spentUsd, nth, scout })).then((msgId) => {
        if (msgId) calls.record({ chain: buy.chain, token: buy.token, symbol: info.symbol, price: info.priceUsd || execPrice, mcap: info.mcap, who: buy.name, whoKey: person, msgId, tier: scout ? 'SCOUT' : 'QUIET', hasSocials: false, onCurve: info.onCurve });
        if (msgId && buy.chain === 'solana') office?.alert({ token: buy.token, symbol: info.symbol, price: info.priceUsd || execPrice, mcap: info.mcap, person, people: buyers.length });
      });
    }
    return;
  }
  const copycatP = COPYCAT_CHECK && buy.side === 'buy' && info.symbol ? withTimeout(copycatOf(buy.chain, buy.token, info.symbol, info), 1200) : null;
  const [safetyRes, copycat] = await Promise.all([safetyP, copycatP]);
  // Known token-factory ring among the holders (src/safety.js FARM_WALLETS): never alert, so nobody buys into it.
  if (buy.side === 'buy' && safetyRes?.farm) {
    muted.set('farm-dev', (muted.get('farm-dev') || 0) + 1);
    return;
  }
  // Runner score (src/runner.js): fast to $50K, strong volume, few insiders. Solana buys only.
  const runner = RUNNER_SCORE && buy.side === 'buy' && buy.chain === 'solana'
    ? runnerScore({ mcap: info.mcap, launchAt: earliest(info.pairCreatedAt, safetyRes?.launchAt), vol1h: info.vol1h, dump: safetyRes?.dump })
    : null;
  const safety = TOKEN_ANALYSIS && safetyRes ? safetyLine(safetyRes) : null;
  if (focusOn() && buy.side === 'buy' && buy.chain === 'solana' && !tier && buyers.length < 2 && safetyRes) {
    const f = focusCheck({ launchAt: safetyRes.launchAt, description: safetyRes.description });
    if (!f.pass) {
      muted.set(f.reason, (muted.get(f.reason) || 0) + 1);
      return;
    }
  }
  // Not awaited: the send queue paces posts, and detection must never wait on it.
  tg.post(
    formatBuy(buy, info, { spentUsd, buyers, nth, record, pnl, tier, safety, runner: TOKEN_ANALYSIS ? runner : null, scout, copycat, top: TOP_PEOPLE, personKey })
  ).then((msgId) => {
    // Agent feed: the alert as posted, with everything the filters need (see README "Agent webhook").
    if (buy.side === 'buy' && webhook.enabled) {
      webhook.send({
        type: 'alert',
        chain: buy.chain,
        token: buy.token,
        symbol: info.symbol || null,
        wallet: buy.wallet,
        walletName: buy.name,
        person,
        tier: tier?.curve ? 'CURVE' : tier?.level || null,
        scout,
        people: buyers.length,
        buyers,
        buyNumber: nth,
        weak: WEAK_PEOPLE.has(person),
        spentUsd,
        priceUsd: info.priceUsd || execPrice || null,
        mcap: info.mcap || null,
        liquidity: info.liquidity || null,
        onCurve: !!info.onCurve,
        hasSocials: !!info.hasSocials,
        twitter: info.twitter || null,
        copycat: !!copycat,
        safety: safetyRes?.level || null,
        pairCreatedAt: info.pairCreatedAt || null,
        tx: buy.sig,
        detectedAt: buy.detectedAt,
        at: Date.now(),
      });
    }
    if (buy.side === 'buy' && msgId) {
      calls.record({ chain: buy.chain, token: buy.token, symbol: info.symbol, price: info.priceUsd || execPrice, mcap: info.mcap, who: buy.name, whoKey: person, msgId, tier: tier?.curve ? 'CURVE' : tier?.level || (scout ? 'SCOUT' : null), hasSocials: info.hasSocials, onCurve: info.onCurve, spread: safetyRes?.dump ? (safetyRes.dump.warn ? 'warn' : safetyRes.dump.clean ? 'clean' : 'mid') : null, runner: runner?.score ?? null });
      if (buy.chain === 'solana') office?.alert({ token: buy.token, symbol: info.symbol, price: info.priceUsd || execPrice, mcap: info.mcap, person, people: buyers.length });
    }
  });
  log(
    `[${buy.side}${tier ? ` ${tier.level}-tier` : ''}] ${buy.chain} ${buy.name} ${info.symbol || buy.token} ${buy.spent.amount.toFixed(3)} ${buy.spent.symbol} ` +
      `(+${Date.now() - buy.detectedAt}ms enrich)`
  );
}

const started = [];

// Linked wallets (src/linkwatch.js): a tracked Solana wallet that sends SOL/USDC/USDT to a new
// wallet gets that wallet watched silently; its first buy confirms the link. No alerts, only the rundown.
const LINK_WATCH = env.LINK_WATCH !== '0';
let sol = null;
const links = LINK_WATCH
  ? createLinkWatch({
      dataDir: resolve(root, env.DATA_DIR || 'data'),
      // "New linked wallet" posts are off unless LINK_POSTS=1.
      post: (t) => (env.LINK_POSTS === '1' ? tg.post(t) : null),
      addWallet: (a, name) => sol?.addWallet(a, name),
      removeWallet: (a) => sol?.removeWallet(a),
      isTracked: (a) => wallets.solana.has(a) || wallets.evm.has(a.toLowerCase()),
      watchDays: Number(env.LINK_WATCH_DAYS || 7),
      maxWatch: Number(env.LINK_MAX_WATCH || 150),
      // Linked wallets dropped for weak results (2026-12-22, user's call): under 20% hit 2x, no runners.
      dropParents: String(env.LINK_DROP ?? 'Top30 #14,Top30 #16,Hero FOMO SOL,Top30 #1').split(','),
      // Only new wallets count as linked: one already in use before the payment is someone else's.
      // Uses the public RPC, which has full history, so it costs no Helius credits.
      wasUsed: (l) => usedBefore(env.LINK_HISTORY_RPC || 'https://api.mainnet-beta.solana.com', l),
      // People who pay many wallets (giveaways, payments) don't spawn links.
      maxPayees: Number(env.LINK_MAX_PAYEES || 5),
      skipParents: String(env.LINK_SKIP ?? 'Unipcs #2').split(','),
      dropBefore: Date.parse(env.LINK_DROP_BEFORE || '2026-12-22T20:00:00Z'),
    })
  : null;

const RUNDOWN_DAYS = Number(env.LINK_RUNDOWN_DAYS ?? 2); // 0 = off
async function linkRundown() {
  const days = RUNDOWN_DAYS || 2;
  const since = Date.now() - days * 86400_000;
  const rows = stats.windowStats(isLinkedName, since);
  // Linked buys are recorded without a lookup, so fetch the names of the best tokens here.
  await Promise.all(
    rows.slice(0, 12).filter((r) => r.best?.peak >= 1.5 && !r.best.symbol).map(async (r) => {
      const info = await withTimeout(tokenInfo(r.best.chain, r.best.token, { solanaHttpUrl }), 4000);
      if (info?.symbol) r.best.symbol = info.symbol;
    })
  );
  return formatRundown(rows, { days, counts: links.counts(since) });
}

// Trades from candidate (unconfirmed) linked wallets never alert: a buy confirms the link.
function watchLine(a, w) {
  const x = watch.summarize(w);
  return x.tokens
    ? `${x.tokens} tokens bought (~${x.perDay}/day) · ${x.sold} sold, ${x.wins} in profit, ${x.big} at 3x+ · net ${x.netSol >= 0 ? '+' : ''}${x.netSol} SOL on ${x.spentSol} SOL in`
    : w.polledAt ? 'no trades seen yet' : 'first check within 6h';
}
function watchingText() {
  const rows = watch.entries();
  if (!rows.length) return '👀 No wallets on the read-only watch. The daily /scout adds its picks.';
  const lines = [`<b>👀 Read-only watch</b> (${rows.length}): checked every 6h on a free RPC, no alerts`, 'Net SOL counts sells only; tokens still held count as spent.', ''];
  for (const [a, w] of rows) {
    const d = Math.floor((Date.now() - w.since) / 86400_000);
    lines.push(`<code>${a}</code> · day ${d + 1} of ${env.WATCH_DAYS || 7}${w.note ? ` · found on ${w.note}` : ''}`, `   ${watchLine(a, w)}`);
  }
  return lines.join('\n');
}
async function onSolanaTrade(trade) {
  if (links?.status(trade.wallet) === 'watching' && !wallets.solana.has(trade.wallet)) {
    if (trade.side !== 'buy') return;
    const info = await withTimeout(tokenInfo(trade.chain, trade.token, { solanaHttpUrl }), ENRICH_MS);
    links.onTrade(trade, { symbol: info?.symbol });
    return;
  }
  if (links?.status(trade.wallet) === 'dropped' && !wallets.solana.has(trade.wallet)) return; // rejected while in flight
  links?.noteBuy(trade);
  return onBuy(trade);
}

if (wallets.solana.size && solanaHttpUrl) {
  const mode = env.SOLANA_STREAM === 'helius' ? 'helius' : 'logs';
  const wsUrl =
    env.SOLANA_WS_URL ||
    (mode === 'helius'
      ? `wss://atlas-mainnet.helius-rpc.com/?api-key=${env.HELIUS_API_KEY}`
      : `wss://mainnet.helius-rpc.com/?api-key=${env.HELIUS_API_KEY}`);
  sol = startSolana({
    wallets: wallets.solana,
    wsUrl,
    httpUrl: solanaHttpUrl,
    mode,
    onBuy: onSolanaTrade,
    onLink: links ? (l) => links.onLink(l) : null,
    // Only original and confirmed wallets spawn candidates (not unconfirmed candidates).
    isLinkSource: (a) => links?.status(a) !== 'watching',
    linkMinSol: Number(env.LINK_MIN_SOL || 0.5),
    linkMinUsd: Number(env.LINK_MIN_USD || 25),
  });
  started.push(`Solana (${wallets.solana.size})`);
  if (links) {
    links.start();
    started.push(`Linked-wallet watch (${links.size})`);
    // Rundown every RUNDOWN_DAYS at RUNDOWN_HOUR UTC; retried within the hour if the post fails.
    const RUNDOWN_HOUR = Number(env.LINK_RUNDOWN_HOUR ?? 14);
    let sending = false;
    if (RUNDOWN_DAYS > 0) {
      setInterval(async () => {
        if (sending || new Date().getUTCHours() !== RUNDOWN_HOUR || !links.rundownDue(RUNDOWN_DAYS)) return;
        sending = true;
        try {
          if (await tg.post(await linkRundown())) links.rundownSent();
        } catch (e) {
          log(`[links] rundown failed: ${e.message}`);
        } finally {
          sending = false;
        }
      }, 5 * 60_000).unref();
      started.push(`Linked-wallet rundown (every ${RUNDOWN_DAYS}d, ${RUNDOWN_HOUR}:00 UTC)`);
    }
    // Daily sweep: post linked wallets that are hitting, to move onto the tracked list.
    const SWEEP_HOUR = Number(env.LINK_SWEEP_HOUR ?? 14);
    let lastSweepDay = null;
    if (env.LINK_SWEEP === '1') setInterval(() => {
      const d = new Date();
      if (d.getUTCHours() !== SWEEP_HOUR || lastSweepDay === d.toISOString().slice(0, 10)) return;
      lastSweepDay = d.toISOString().slice(0, 10);
      const text = links.sweep({ peakFor: stats.peakFor });
      tg.post(text || '🔗 Linked-wallet sweep: no linked wallet is hitting yet (last 7d).');
    }, 5 * 60_000).unref();
    if (env.LINK_SWEEP === '1') started.push(`Linked-wallet sweep (${SWEEP_HOUR}:00 UTC)`);
  }
} else if (wallets.solana.size) {
  log('[solana] skipped: set HELIUS_API_KEY or SOLANA_RPC_URL + SOLANA_WS_URL');
}

for (const chain of Object.keys(CHAINS)) {
  const wsUrl = env[`${chain.toUpperCase()}_WS_URL`];
  if (!wsUrl || !wallets.evm.size) continue;
  startEvm({ chain, wsUrl, wallets: wallets.evm, onBuy });
  started.push(`${chain} (${wallets.evm.size})`);
}

if (walletScout) {
  walletScout.start();
  started.push(`Daily wallet scout (${SCOUT_HOUR}:00 UTC)`);
}
if (firstAlerts) started.push('First-alert button');
if (!started.length) {
  console.error('No chains configured. See .env.example.');
  process.exit(1);
}
log(`tracking: ${started.join(', ')}`);
if (!DRY) await tg.check(); // logs exactly what's wrong with the token / chat / admin rights
if (env.STARTUP_MESSAGE === '1') tg.post(`✅ Wallet tracker online\n${started.join('\n')}`);

// Read-only watch: polled every 6h on the free RPC; when a wallet's week is over its record is posted.
if (env.WATCH === '1') {
  watch.start((done) => {
    const lines = ['<b>👀 Watch week over</b>: how the scout picks traded (read-only, no alerts were sent)', ''];
    for (const [a, w] of done) lines.push(`<code>${a}</code>${w.note ? ` (found on ${w.note})` : ''}`, `   ${watchLine(a, w)}`, '');
    lines.push('Net SOL counts sells only. To track one for real, add it to wallets.csv.');
    tg.post(lines.join('\n'));
  });
}

// Hourly line: how many trades were muted and why (MIN_BUY_USD, REPEAT_MUTE_HOURS, SELL_MIN_PCT, ...).
setInterval(() => {
  if (muted.size) log(`[noise] muted in the last hour: ${[...muted].map(([k, n]) => `${k}=${n}`).join(', ')}`);
  muted.clear();
}, 3600_000).unref();

// Daily usage line so RPC credit burn is visible in the logs (getTransaction ~1 credit, getAsset ~10).
setInterval(() => {
  log(`[usage] Solana RPC calls in the last 24h: ${[...rpcUsage].map(([m, n]) => `${m}=${n}`).join(', ') || 'none'}`);
  rpcUsage.clear();
}, 24 * 3600_000).unref();

process.on('unhandledRejection', (e) => log('[unhandled]', e?.message || e));
