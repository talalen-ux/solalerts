import WebSocket from 'ws';
import { EventEmitter } from 'node:events';

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function log(...args) {
  console.log(new Date().toISOString(), ...args);
}

/** Bounded set that forgets the oldest entries (for dedupe). */
export class LruSet {
  constructor(max = 50_000) {
    this.max = max;
    this.set = new Set();
  }
  has(k) {
    return this.set.has(k);
  }
  /** Returns true if newly added, false if it was already present. */
  add(k) {
    if (this.set.has(k)) return false;
    this.set.add(k);
    if (this.set.size > this.max) this.set.delete(this.set.values().next().value);
    return true;
  }
}

/** Run at most `n` async tasks at once. */
export function limiter(n) {
  let active = 0;
  const queue = [];
  const next = () => {
    if (active >= n || queue.length === 0) return;
    active++;
    const { fn, resolve, reject } = queue.shift();
    fn().then(resolve, reject).finally(() => {
      active--;
      next();
    });
  };
  return (fn) =>
    new Promise((resolve, reject) => {
      queue.push({ fn, resolve, reject });
      next();
    });
}

export async function fetchJson(url, { timeout = 3000, ...opts } = {}) {
  const res = await fetch(url, { ...opts, signal: AbortSignal.timeout(timeout) });
  if (!res.ok) throw new Error(`HTTP ${res.status} ${url.split('?')[0]}`);
  return res.json();
}

/** Resolve with the promise's value, or `fallback` after `ms`. Never rejects. */
export function withTimeout(promise, ms, fallback = null) {
  return Promise.race([
    promise.catch(() => fallback),
    sleep(ms).then(() => fallback),
  ]);
}

/**
 * JSON-RPC over a WebSocket that reconnects forever, keeps itself alive with
 * ping frames, and re-runs `onOpen` (used to re-subscribe) after every reconnect.
 * Emits 'notification' for subscription pushes.
 */
export class RpcSocket extends EventEmitter {
  constructor(url, { name, onOpen, pingMs = 20_000, requestTimeout = 10_000 }) {
    super();
    this.url = url;
    this.name = name;
    this.onOpen = onOpen;
    this.pingMs = pingMs;
    this.requestTimeout = requestTimeout;
    this.id = 0;
    this.pending = new Map();
    this.backoff = 500;
    this.connect();
  }

  connect() {
    const ws = (this.ws = new WebSocket(this.url, { perMessageDeflate: false, agent: globalThis.__wsAgent }));
    let alive = true;
    let pinger;

    ws.on('open', async () => {
      log(`[${this.name}] connected`);
      this.backoff = 500;
      pinger = setInterval(() => {
        if (!alive) return ws.terminate();
        alive = false;
        ws.ping();
      }, this.pingMs);
      try {
        await this.onOpen?.(this);
      } catch (e) {
        log(`[${this.name}] subscribe failed: ${e.message}`);
        ws.terminate();
      }
    });
    ws.on('pong', () => (alive = true));
    ws.on('message', (buf) => {
      alive = true;
      let msg;
      try {
        msg = JSON.parse(buf);
      } catch {
        return;
      }
      if (msg.id != null && this.pending.has(msg.id)) {
        const p = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        clearTimeout(p.timer);
        msg.error ? p.reject(new Error(msg.error.message || JSON.stringify(msg.error))) : p.resolve(msg.result);
      } else if (msg.method) {
        this.emit('notification', msg.params, msg.method);
      }
    });
    ws.on('error', (e) => log(`[${this.name}] ws error: ${e.message}`));
    ws.on('close', () => {
      clearInterval(pinger);
      for (const p of this.pending.values()) {
        clearTimeout(p.timer);
        p.reject(new Error('socket closed'));
      }
      this.pending.clear();
      const wait = this.backoff;
      this.backoff = Math.min(this.backoff * 2, 15_000);
      log(`[${this.name}] disconnected, reconnecting in ${wait}ms`);
      setTimeout(() => this.connect(), wait);
    });
  }

  request(method, params = []) {
    return new Promise((resolve, reject) => {
      if (this.ws.readyState !== WebSocket.OPEN) return reject(new Error('socket not open'));
      const id = ++this.id;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`${method} timed out`));
      }, this.requestTimeout);
      this.pending.set(id, { resolve, reject, timer });
      this.ws.send(JSON.stringify({ jsonrpc: '2.0', id, method, params }));
    });
  }
}

/** Plain HTTP JSON-RPC call with keep-alive (undici pools connections). */
export const rpcUsage = new Map(); // method -> calls since the last daily log
export async function rpcHttp(url, method, params, timeout = 5000) {
  rpcUsage.set(method, (rpcUsage.get(method) || 0) + 1);
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    signal: AbortSignal.timeout(timeout),
  });
  const j = await res.json();
  if (j.error) throw new Error(j.error.message || JSON.stringify(j.error));
  return j.result;
}
