// snapshot who runs what: gossip nodes (clientId, gossip ip) + jito kobe validators (running_bam)
// usage: RPC_URL=... node leaders.mjs <outDir>
import fs from 'node:fs';

const DIR = process.argv[2] ?? '.';
fs.mkdirSync(DIR, { recursive: true });
const RPC = process.env.RPC_URL ?? 'https://solana-rpc.publicnode.com';
const KOBE = process.env.KOBE_URL ?? 'https://kobe.mainnet.jito.network/api/v1/validators';

const r = await fetch(RPC, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getClusterNodes', params: [] }) });
const nodes = (await r.json()).result ?? [];
fs.writeFileSync(`${DIR}/nodes.json`, JSON.stringify(nodes));

const k = await fetch(KOBE).then(x => x.json()).catch(() => ({ validators: [] }));
fs.writeFileSync(`${DIR}/kobe.json`, JSON.stringify(k));

const c = {};
for (const n of nodes) c[n.clientId ?? '?'] = (c[n.clientId ?? '?'] ?? 0) + 1;
console.log(`nodes ${nodes.length}, kobe validators ${k.validators?.length ?? 0}, bam ${(k.validators ?? []).filter(v => v.running_bam).length}`);
console.log(Object.entries(c).sort((a, b) => b[1] - a[1]).map(([x, n]) => `${x} ${n}`).join(' | '));
