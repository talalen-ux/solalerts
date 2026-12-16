import { createHmac } from 'node:crypto';
import { log } from './util.js';

/**
 * Pushes every trade as JSON to one or more HTTP endpoints (e.g. a trading agent),
 * fired at detection time, before any enrichment, so the receiver sees it first.
 *
 * Each request carries:
 *   X-Tracker-Timestamp: unix ms
 *   X-Tracker-Signature: sha256=<hex HMAC-SHA256(secret, `${timestamp}.${body}`)>
 * The receiver should recompute the HMAC with the shared secret, compare in constant
 * time, and reject timestamps older than ~30s (replay protection).
 *
 * No retries beyond one quick one: a stale trade signal is worse than none.
 */
export function createWebhook({ urls, secret }) {
  const targets = (urls || '').split(',').map((u) => u.trim()).filter(Boolean);
  if (targets.length && !secret) {
    log('[webhook] AGENT_WEBHOOK_SECRET is not set: refusing to send unsigned trade signals');
    return { enabled: false, send() {} };
  }
  if (targets.length) log(`[webhook] sending trades to ${targets.length} endpoint(s)`);

  async function deliver(url, body, ts, sig) {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const res = await fetch(url, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-tracker-timestamp': ts, 'x-tracker-signature': sig },
          body,
          signal: AbortSignal.timeout(3000),
        });
        if (res.ok) return;
        log(`[webhook] ${new URL(url).host} answered ${res.status}`);
        if (res.status < 500) return; // receiver rejected it; retrying won't help
      } catch (e) {
        log(`[webhook] ${new URL(url).host}: ${e.message}`);
      }
    }
  }

  return {
    enabled: targets.length > 0,
    send(event) {
      if (!targets.length) return;
      const body = JSON.stringify(event);
      const ts = String(Date.now());
      const sig = 'sha256=' + createHmac('sha256', secret).update(`${ts}.${body}`).digest('hex');
      for (const u of targets) deliver(u, body, ts, sig);
    },
  };
}
