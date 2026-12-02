# solana-landing-lab

tools i use to look at where pump.fun bots land inside a solana block, and what a trade is worth depending on how far behind its trigger it lands.

## files

- `flow-pull.mjs` pulls consecutive finalized blocks over rpc and writes one json line per block. failed txs are kept, with the decoded pump ix, compute budget, payer transfers (tips), jitodontfront marker accounts, memos, token deltas and pump trade / create events. vote txs are dropped.
- `leaders.mjs` snapshots gossip nodes (client id, ip) and the jito kobe validator list (bam flag). used to label slot leaders.
- `landing_floor.py` finds the fixed slippage each bot sends, matches every attempt to the curve state it was priced on, and counts how many block positions it landed behind the trade it reacted to (di). grouped by leader client and region.
- `replay.py` exact constant-product replay of a buy at depth d behind a trigger buy, sold at the end of slot s+e, pump + creator fee on both legs.

## run

```
npm install
RPC_URL=<rpc> node flow-pull.mjs data/w1.jsonl -2000 1200 3
node leaders.mjs data
python landing_floor.py --nodes data/nodes.json --kobe data/kobe.json data/w1.jsonl
python replay.py data/w1.jsonl
```

flow-pull takes a start slot (or -n for n slots behind the finalized tip), a slot count and a worker count. public rpc works but is slow. 1200 slots is roughly 150-260 mb.

regions are optional: pass `--geo geo.json` shaped like `{ip: {city, countryCode}}`.

## what it showed

6 windows x 1200 slots, nov 30 2026. 121,451 buy attempts, 497 bots with a fixed slippage, 3,841 reactive landings from 259 of them.

| leader | n | di p10 | di p50 | di <= 10 |
|---|---|---|---|---|
| harmonic | 1385 | 38 | 146 | 4.0% |
| bam | 1085 | 60 | 142 | 2.0% |
| jito | 615 | 37 | 127 | 3.1% |
| vanilla | 232 | 31 | 188 | 8.6% |
| other | 524 | 49 | 157 | 2.3% |

most reactive bots land 100-200 positions behind what they reacted to. landing within 10 is rare on every leader type.

replay on two of the windows (1,992 buy triggers >= 0.3 sol, 0.5 sol in, exit 4 slots later): d1 +0.47% mean, d5 -1.00%, d20 -1.34%, d50 -1.69%, end of slot -2.33%. the value is in the first few positions and gone by d20.

research only. nothing here sends a transaction.
