// pull consecutive finalized blocks and keep what most tape readers drop:
// failed txs with decoded pump ix, outer programs, payer transfers (tips / fees), jitodontfront markers,
// memos, payer token deltas, ata creations, pump trade + create events. vote txs dropped.
// usage: RPC_URL=... node flow-pull.mjs <out.jsonl> <startSlot | -N> <nSlots> [conc=3]
import fs from 'node:fs';
import bs58 from 'bs58';

const [OUT, Ss, Ns, Cs] = process.argv.slice(2);
if (!OUT || !Ss || !Ns) { console.error('usage: node flow-pull.mjs <out.jsonl> <startSlot | -N> <nSlots> [conc]'); process.exit(1); }
const N = +Ns, CONC = +(Cs ?? 3);
const RPC = process.env.RPC_URL ?? 'https://solana-rpc.publicnode.com';
const GAP = +(process.env.GAP_MS ?? 150);

let next = 0;
const gate = async () => { const now = Date.now(), t = Math.max(now, next); next = t + GAP; if (t > now) await new Promise(z => setTimeout(z, t - now)); };
const call = async (m, p) => {
  for (let i = 0; i < 10; i++) {
    await gate();
    const r = await fetch(RPC, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: m, params: p }) }).catch(() => null);
    if (r?.ok) {
      const j = await r.json().catch(() => null);
      if (j?.result !== undefined) return j.result;
      if (j?.error?.code === -32007 || j?.error?.code === -32009) return null; // skipped slot
    }
    await new Promise(z => setTimeout(z, 600 * (i + 1)));
  }
  return undefined;
};

const PUMP = '6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P', PSWAP = 'pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA';
const CB = 'ComputeBudget111111111111111111111111111111', SYS = '11111111111111111111111111111111';
const ATA = 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL', VOTE = 'Vote111111111111111111111111111111111111111';
const WSOL = 'So11111111111111111111111111111111111111112';
const MEMO = new Set(['MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr', 'Memo1UhkJRfHyvLMcVucJwxXeuD728EqVDDwQDxFMNo']);
const TE = Buffer.from([189, 219, 127, 211, 78, 230, 97, 238]), CE = Buffer.from('1b72a94ddeeb6376', 'hex'), CPI = Buffer.from('e445a52e51cb9a1d', 'hex');

const pk = (b, o) => bs58.encode(b.subarray(o, o + 32)), u64 = (b, o) => Number(b.readBigUInt64LE(o));
// pump trade event: fee / cfee are basis points
const parseTE = b => b.length >= 225 && b.subarray(0, 8).equals(TE)
  ? { k: 'T', mint: pk(b, 8), sol: u64(b, 40), tok: u64(b, 48), b: b[56] === 1 ? 1 : 0, user: pk(b, 57), vs: u64(b, 97), vt: u64(b, 105), rs: u64(b, 113), fee: u64(b, 161), cfee: u64(b, 209) }
  : null;
const parseCE = b => {
  if (b.length < 40 || !b.subarray(0, 8).equals(CE)) return null;
  try {
    let o = 8;
    const str = () => { const n = b.readUInt32LE(o); const s = b.subarray(o + 4, o + 4 + n).toString('utf8'); o += 4 + n; return s; };
    const name = str(), symbol = str(), uri = str();
    return { k: 'C', name: name.slice(0, 40), symbol: symbol.slice(0, 16), uri: uri.slice(0, 120), mint: pk(b, o), curve: pk(b, o + 32), user: pk(b, o + 64), creator: b.length >= o + 128 ? pk(b, o + 96) : null };
  } catch { return null; }
};

let S = +Ss;
if (Ss.startsWith('-')) { const tip = await call('getSlot', [{ commitment: 'finalized' }]); S = tip + S; }
const out = fs.createWriteStream(OUT, { flags: 'a' });
let done = 0, miss = 0, kept = 0;
const t0 = Date.now();

const doBlock = async s => {
  const B = await call('getBlock', [s, { encoding: 'json', transactionDetails: 'full', rewards: true, maxSupportedTransactionVersion: 1, commitment: 'finalized' }]);
  if (!B) { miss++; return null; }
  const txs = []; let nVote = 0;
  B.transactions.forEach((t, idx) => {
    const m = t.transaction.message;
    const keys = [...m.accountKeys, ...(t.meta.loadedAddresses?.writable ?? []), ...(t.meta.loadedAddresses?.readonly ?? [])];
    if (keys.includes(VOTE)) { nVote++; return; }
    const payer = keys[0], pid = i => keys[i];
    const progs = [], ix = [], xf = [], atas = [];
    let cuPrice = 0, cuLimit = 0, memo = null, bigXfer = false;
    const onIx = (x, inner) => {
      const p = pid(x.programIdIndex); const b = x.data ? Buffer.from(bs58.decode(x.data)) : Buffer.alloc(0);
      if (p === CB) { if (b[0] === 3 && b.length >= 9) cuPrice = u64(b, 1); if (b[0] === 2 && b.length >= 5) cuLimit = b.readUInt32LE(1); return; }
      if (p === SYS && b.length >= 12 && b.readUInt32LE(0) === 2) {
        const src = keys[x.accounts[0]], dst = keys[x.accounts[1]], lam = u64(b, 4);
        if (src === payer) { xf.push([dst, lam, inner ? 1 : 0]); if (lam >= 1e7) bigXfer = true; }
        return;
      }
      // [disc, arg1, arg2, acct2, acct1, inner]: mint is acct2 on v1 buy/sell, acct1 on the v2/v3 variants
      if (p === PUMP && b.length >= 8) { ix.push([b.subarray(0, 8).toString('hex'), b.length >= 16 ? u64(b, 8) : 0, b.length >= 24 ? u64(b, 16) : 0, x.accounts?.length > 2 ? keys[x.accounts[2]] : null, x.accounts?.length > 1 ? keys[x.accounts[1]] : null, inner ? 1 : 0]); return; }
      if (p === ATA && x.accounts?.length >= 4) { atas.push([keys[x.accounts[3]], keys[x.accounts[2]]]); return; }
      if (MEMO.has(p) && !memo) { memo = b.toString('utf8').slice(0, 60); return; }
      if (!inner && p !== SYS) progs.push(p);
    };
    for (const x of m.instructions) onIx(x, false);
    for (const ii of t.meta.innerInstructions ?? []) for (const x of ii.instructions) onIx(x, true);
    const touch = keys.includes(PUMP) || keys.includes(PSWAP) || atas.length || memo !== null;
    if (!touch && !bigXfer) return;

    const ev = [];
    for (const l of t.meta.logMessages ?? []) if (l.startsWith('Program data: ')) { const bb = Buffer.from(l.slice(14), 'base64'); const e = parseTE(bb) ?? parseCE(bb); if (e) ev.push(e); }
    if (!ev.some(e => e.k === 'T')) {
      for (const ii of t.meta.innerInstructions ?? []) for (const x of ii.instructions) {
        if (pid(x.programIdIndex) !== PUMP || !x.data) continue;
        const bb = Buffer.from(bs58.decode(x.data));
        if (bb.subarray(0, 8).equals(CPI)) { const e = parseTE(bb.subarray(8)) ?? parseCE(bb.subarray(8)); if (e) ev.push(e); }
      }
    }
    const pre = {}, post = {}, dTok = {};
    for (const q of t.meta.preTokenBalances ?? []) if (q.owner === payer) pre[q.mint] = (pre[q.mint] ?? 0n) + BigInt(q.uiTokenAmount.amount);
    for (const q of t.meta.postTokenBalances ?? []) if (q.owner === payer) post[q.mint] = (post[q.mint] ?? 0n) + BigInt(q.uiTokenAmount.amount);
    for (const mm of new Set([...Object.keys(pre), ...Object.keys(post)])) { const d = (post[mm] ?? 0n) - (pre[mm] ?? 0n); if (d !== 0n) dTok[mm === WSOL ? 'WSOL' : mm] = d.toString(); }
    const err = t.meta.err ? JSON.stringify(t.meta.err).match(/Custom":(\d+)/)?.[1] ?? JSON.stringify(t.meta.err).slice(0, 24) : null;
    const dfront = keys.find(k => k.startsWith('jitodontfront')) ?? null;
    const pkp = keys.filter(k => k.endsWith('pump') || k.endsWith('bonk')).slice(0, 4);
    const first = m.instructions[0];
    const nonce = first && pid(first.programIdIndex) === SYS && Buffer.from(bs58.decode(first.data)).readUInt32LE(0) === 4 ? 1 : 0;
    txs.push({ i: idx, sig: t.transaction.signatures[0].slice(0, 16), p: payer, ns: m.header.numRequiredSignatures, ok: t.meta.err ? 0 : 1, err, fee: t.meta.fee, cu: cuPrice, cul: cuLimit,
      cuu: t.meta.computeUnitsConsumed ?? null, pr: [...new Set(progs)], ix, xf, atas, memo, df: dfront, pkp, ev, dTok, dSol: t.meta.postBalances[0] - t.meta.preBalances[0], nonce });
  });
  const leader = B.rewards?.find(r => r.rewardType === 'Fee')?.pubkey ?? null;
  return { slot: s, bt: B.blockTime, leader, ntx: B.transactions.length, nVote, txs };
};

const slots = Array.from({ length: N }, (_, k) => S + k);
const res = new Map(); let w = 0, wrote = 0;
const worker = async () => {
  while (w < slots.length) {
    const s = slots[w++]; res.set(s, await doBlock(s)); done++;
    if (done % 100 === 0) console.error(`${done}/${N} blocks (miss ${miss}), ${((Date.now() - t0) / 1e3).toFixed(0)} s`);
  }
};
// write in slot order
const flush = () => {
  while (wrote < slots.length && res.has(slots[wrote])) {
    const r = res.get(slots[wrote]);
    if (r) { out.write(JSON.stringify(r) + '\n'); kept += r.txs.length; }
    res.delete(slots[wrote]); wrote++;
  }
};
const iv = setInterval(flush, 1000);
await Promise.all(Array.from({ length: CONC }, worker));
clearInterval(iv); flush(); out.end();
console.error(`done slots ${S}-${S + N - 1}: ${done - miss} blocks, ${miss} missing, ${kept} kept txs, ${((Date.now() - t0) / 1e3).toFixed(0)} s`);
