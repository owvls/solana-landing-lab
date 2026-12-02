# landing depth per leader type, from flow-pull windows.
# every landed pump buy (ok or failed) with a decodable buy ix gets a slippage ratio r against each curve state its mint had
# earlier in the block: the pre-block state (rebuilt from the first trade) and the state after each earlier ok trade.
# most bots send a fixed slippage, so a payer's r values pile up on one number. an attempt that hits that number on a post-trade
# state was priced on that trade, and di = its index - that trade's index (how many block positions it landed behind what it saw).
# standard sol curves only (vs - rs = 30 sol).
# usage: python landing_floor.py --nodes nodes.json --kobe kobe.json [--geo geo.json] [--out out.txt] flow.jsonl ...
import argparse, collections, json, math

ap = argparse.ArgumentParser()
ap.add_argument('--nodes', required=True)
ap.add_argument('--kobe', required=True)
ap.add_argument('--geo')
ap.add_argument('--out')
ap.add_argument('files', nargs='+')
A = ap.parse_args()

nodes = {n['pubkey']: n for n in json.load(open(A.nodes, encoding='utf-8'))}
bam = {v['identity_account'] for v in json.load(open(A.kobe, encoding='utf-8')).get('validators', []) if v.get('running_bam')}
geo = json.load(open(A.geo, encoding='utf-8')) if A.geo else {}

# buy discriminators: max-cost style (amount out, max sol in) and exact-in style (sol in, min tokens out)
MAXC = {'66063d1201daebea', 'b817ee6167c5d33d', '07051dc4f5176550'}
EXIN = {'38fc74089edfcd5f', 'e1f7501ed5b38488', 'c2ab1c46684d5b2f'}
V1 = {'66063d1201daebea', '33e685a4017f83ad', '38fc74089edfcd5f'}   # mint is account 2 on these, account 1 on the rest
EU = {'NL', 'DE', 'GB', 'IE', 'FR', 'SE', 'PL', 'LT', 'FI', 'CH', 'AT', 'CZ', 'IT', 'ES', 'BE', 'DK', 'NO', 'RO', 'BG', 'LV', 'EE', 'HU', 'PT', 'UA', 'LU'}

def region(ip):
    g = geo.get(ip)
    if not g: return '?'
    c, cc = g.get('city', ''), g.get('countryCode', '')
    if any(x in c for x in ('Frankfurt', 'Rödelheim', 'Fechenheim', 'Offenbach', 'Eschborn')): return 'fra'
    if c == 'Amsterdam': return 'ams'
    if cc in EU: return 'eu'
    if cc in ('US', 'CA'): return 'na'
    if cc in ('SG', 'JP', 'HK', 'KR', 'TW', 'IN', 'AU'): return 'apac'
    return 'other'

def lclass(L):
    n = nodes.get(L, {}); c = n.get('clientId') or '?'; ip = (n.get('gossip') or '').split(':')[0]
    if c.startswith('Harmonic'): fam = 'harmonic'
    elif L in bam or c in ('AgaveBam', 'FireBAM'): fam = 'bam'
    elif c == 'JitoLabs': fam = 'jito'
    elif c in ('Agave', 'Firedancer'): fam = 'vanilla'
    else: fam = 'other'
    return fam, region(ip)

att = []   # (payer, leader class, [(r, priced idx or -1)], idx, ok)
for F in A.files:
    for line in open(F, encoding='utf-8'):
        b = json.loads(line); lc = lclass(b['leader'])
        trades = collections.defaultdict(list); nonstd = set()
        for t in b['txs']:
            if not t['ok']: continue
            for e in t['ev']:
                if e['k'] != 'T': continue
                if abs(e['vs'] - e['rs'] - 30e9) > 5e7: nonstd.add(e['mint'])
                trades[e['mint']].append((t['i'], e))
        for t in b['txs']:
            x = next((ix for ix in t['ix'] if ix[0] in MAXC or ix[0] in EXIN), None)
            if not x: continue
            mint = x[3] if x[0] in V1 else x[4]
            if mint in nonstd or mint not in trades: continue
            tr = trades[mint]; first = tr[0][1]
            pre = (first['vs'] - first['sol'], first['vt'] + first['tok']) if first['b'] else (first['vs'] + first['sol'], first['vt'] - first['tok'])
            fee = (first['fee'] + first['cfee']) / 1e4
            rs = []
            for pi, (vs, vt) in [(-1, pre)] + [(i, (e['vs'], e['vt'])) for i, e in tr if i < t['i']]:
                if x[0] in MAXC:
                    amt = x[1]
                    c = vs * amt / (vt - amt) * (1 + fee) if vt > amt else float('nan')
                    r = x[2] / c if c == c and c > 0 else float('nan')
                else:
                    net = x[1] / (1 + fee); tok = vt * net / (vs + net)
                    r = tok / x[2] if x[2] > 0 else float('nan')
                rs.append((r, pi))
            att.append((t['p'], lc, rs, t['i'], t['ok']))

# per payer slippage constant: densest 2e-4 log bin, >= 3 attempts and >= 40% of them
byp = collections.defaultdict(list)
for a in att: byp[a[0]].append(a)
const = {}
for p, AA in byp.items():
    if len(AA) < 3: continue
    vals = sorted((math.log(r), k) for k, a in enumerate(AA) for r, pi in a[2] if r == r and 0.5 < r < 20)
    best, bestN, z = None, 0, 0
    for j in range(len(vals)):
        while vals[z][0] < vals[j][0] - 2e-4: z += 1
        n = len({vals[q][1] for q in range(z, j + 1)})
        if n > bestN: bestN, best = n, vals[j][0] - 1e-4
    if bestN >= 3 and bestN >= 0.4 * len(AA): const[p] = math.exp(best)

react = []   # (payer, leader class, di, ok)
for p, lc, rs, i, ok in att:
    c = const.get(p)
    if not c: continue
    m = [pi for r, pi in rs if r == r and abs(r / c - 1) < 3e-4]
    if not m or m[-1] < 0: continue
    react.append((p, lc, i - m[-1], ok))

lines = []
def P(s): lines.append(s); print(s, flush=True)
def q(v, p): v = sorted(v); return v[min(len(v) - 1, int(p * (len(v) - 1)))] if v else None
def share(v, k): return 100 * sum(1 for x in v if x <= k) / len(v)

P(f'attempts {len(att)}, payers with a constant {len(const)}, reactive landings {len(react)} (ok {sum(1 for r in react if r[3])}) from {len({r[0] for r in react})} payers')
P('leader (client, region) | n | di p5 / p10 / p25 / p50 | di<=5 / <=10 / <=20')
g = collections.defaultdict(list)
for p, lc, d, ok in react: g[lc].append(d)
for lc in sorted(g, key=lambda k: -len(g[k])):
    v = g[lc]
    if len(v) < 15: continue
    P(f'  {lc[0]:9} {lc[1]:5} | {len(v):5} | {q(v, .05)} / {q(v, .1)} / {q(v, .25)} / {q(v, .5)} | {share(v, 5):4.1f}% / {share(v, 10):4.1f}% / {share(v, 20):4.1f}%')
P('by client only:')
gf = collections.defaultdict(list)
for p, lc, d, ok in react: gf[lc[0]].append(d)
for k, v in sorted(gf.items(), key=lambda z: -len(z[1])):
    P(f'  {k:9} n {len(v):5} | di p10 {q(v, .1)} p25 {q(v, .25)} p50 {q(v, .5)} | <=10 {share(v, 10):4.1f}%')
P('fastest 15 payers (>= 20 reactive landings): p10 / p50 di, where they land:')
pp = collections.defaultdict(list)
for p, lc, d, ok in react: pp[p].append((d, lc))
rows = sorted((q([d for d, l in v], .1), q([d for d, l in v], .5), p, len(v), collections.Counter(l[0] for d, l in v).most_common(2)) for p, v in pp.items() if len(v) >= 20)
for f in rows[:15]: P(f'  {f[2][:8]} n {f[3]:4} p10 {f[0]} p50 {f[1]} | {f[4]}')
if A.out: open(A.out, 'w', encoding='utf-8').write('\n'.join(lines) + '\n')
