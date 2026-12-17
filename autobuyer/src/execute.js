import { loadKeypair, signTx, rpc, SOL_MINT } from './solana.js';

const JUP = 'https://lite-api.jup.ag/swap/v1';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Paper executor: fills at the screen price made PAPER_SLIPPAGE worse, no transactions.
 * buy -> { ok, entryPrice }, sell -> { ok, solOut }.
 */
export function paperExecutor(cfg) {
  return {
    mode: 'paper',
    async buy(token, sol, priceUsd) {
      if (!(priceUsd > 0)) return { ok: false, error: 'no price' };
      return { ok: true, entryPrice: priceUsd * (1 + cfg.paperSlippage) };
    },
    async sell(pos, pct, priceUsd) {
      if (!(priceUsd > 0)) return { ok: false, error: 'no price' };
      const frac = pos.held * (pct / 100);
      return { ok: true, solOut: pos.costSol * frac * ((priceUsd * (1 - cfg.paperSlippage)) / pos.entryPrice) };
    },
  };
}

/**
 * Live executor: Jupiter quote + swap, signed locally, sent through the RPC.
 * Entry price for exit math = screen price at fill time (the position is judged on screen prices).
 */
export function liveExecutor(cfg) {
  const kp = loadKeypair(cfg.privateKey);

  async function swap(inputMint, outputMint, amountRaw) {
    const q = await fetch(`${JUP}/quote?inputMint=${inputMint}&outputMint=${outputMint}&amount=${amountRaw}&slippageBps=${cfg.slippageBps}`, {
      signal: AbortSignal.timeout(8000),
    }).then((r) => r.json());
    if (!q?.outAmount) throw new Error(`no route: ${q?.error || 'unknown'}`);
    const s = await fetch(`${JUP}/swap`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        quoteResponse: q,
        userPublicKey: kp.publicKey,
        wrapAndUnwrapSol: true,
        dynamicComputeUnitLimit: true,
        prioritizationFeeLamports: cfg.priorityLamports,
      }),
      signal: AbortSignal.timeout(8000),
    }).then((r) => r.json());
    if (!s?.swapTransaction) throw new Error(`swap build failed: ${s?.error || 'unknown'}`);
    const signed = signTx(s.swapTransaction, kp);
    const sig = await rpc(cfg.rpcUrl, 'sendTransaction', [signed, { encoding: 'base64', skipPreflight: true, maxRetries: 3 }]);
    for (let i = 0; i < 40; i++) {
      await sleep(1500);
      const st = (await rpc(cfg.rpcUrl, 'getSignatureStatuses', [[sig]]))?.value?.[0];
      if (st?.err) throw new Error(`tx failed: ${JSON.stringify(st.err)} (${sig})`);
      if (st?.confirmationStatus === 'confirmed' || st?.confirmationStatus === 'finalized') return { sig, outAmount: Number(q.outAmount) };
    }
    throw new Error(`not confirmed after 60s (${sig})`);
  }

  async function tokenBalanceRaw(mint) {
    const r = await rpc(cfg.rpcUrl, 'getTokenAccountsByOwner', [kp.publicKey, { mint }, { encoding: 'jsonParsed' }]);
    let total = 0n;
    for (const a of r?.value || []) total += BigInt(a.account.data.parsed.info.tokenAmount.amount);
    return total;
  }

  return {
    mode: 'live',
    publicKey: kp.publicKey,
    async balanceSol() {
      return (await rpc(cfg.rpcUrl, 'getBalance', [kp.publicKey])).value / 1e9;
    },
    async buy(token, sol, priceUsd) {
      try {
        const { sig, outAmount } = await swap(SOL_MINT, token, Math.round(sol * 1e9));
        return { ok: true, sig, tokensRaw: outAmount, entryPrice: priceUsd };
      } catch (e) {
        return { ok: false, error: e.message };
      }
    },
    async sell(pos, pct) {
      try {
        const bal = await tokenBalanceRaw(pos.token);
        if (bal === 0n) return { ok: true, solOut: 0, note: 'no tokens left in wallet' };
        // pct is a share of what we still hold; the wallet balance is exactly that.
        const amount = pct >= 100 ? bal : (bal * BigInt(Math.round(pct * 100))) / 10000n;
        const { sig, outAmount } = await swap(pos.token, SOL_MINT, amount.toString());
        return { ok: true, sig, solOut: outAmount / 1e9 };
      } catch (e) {
        return { ok: false, error: e.message };
      }
    },
  };
}
