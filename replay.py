# exact constant-product replay: buy `size` sol at depth d behind a trigger buy, sell all of it at the end of slot s+e.
# pump + creator fee on both legs, flat cost per round trip (priority + tip). our buy stays on the curve for the exit.
# trigger = ok tx with exactly one pump trade, a buy >= min-sol. standard sol curves only (vs - rs = 30 sol).
# d = 1 is right behind the trigger, d = n is after n - 1 more block positions, eos = end of slot s.
# usage: python replay.py [--size 0.5] [--min-sol 0.3] [--depths 1,5,20,50,eos] [--exits 4,10,30,100] [--cost 0.001] flow.jsonl ...
import argparse, bisect, collections, json, os, statistics

ap = argparse.ArgumentParser()
ap.add_argument('--size', type=float, default=0.5)
ap.add_argument('--min-sol', type=float, default=0.3)
ap.add_argument('--depths', default='1,5,20,50,eos')
ap.add_argument('--exits', default='4,10,30,100')
ap.add_argument('--cost', type=float, default=0.001)
ap.add_argument('files', nargs='+')
A = ap.parse_args()
X = A.size * 1e9; COST = A.cost * 1e9
DS = [d if d == 'eos' else int(d) for d in A.depths.split(',')]
ES = [int(e) for e in A.exits.split(',')]

res = collections.defaultdict(list)   # (d, e) -> [(window, net)]
ntrig = 0
for F in A.files:
    w = os.path.basename(F).rsplit('.', 1)[0]
    blocks = sorted((json.loads(l) for l in open(F, encoding='utf-8')), key=lambda b: b['slot'])
    S1 = blocks[-1]['slot']
    K = collections.defaultdict(list); V = collections.defaultdict(list); nonstd = set(); trig = []
    for b in blocks:
        s = b['slot']
        for t in b['txs']:
            if not t['ok']: continue
            evs = [e for e in t['ev'] if e['k'] == 'T']
            for k, e in enumerate(evs):
                if abs(e['vs'] - e['rs'] - 30e9) > 5e7: nonstd.add(e['mint'])
                if e['vt'] > 0: K[e['mint']].append((s, t['i'], k)); V[e['mint']].append((e['vs'], e['vt']))
            if len(evs) == 1 and evs[0]['b'] and evs[0]['sol'] >= A.min_sol * 1e9: trig.append((s, t['i'], evs[0]))

    def st_at(m, s, i):
        j = bisect.bisect_right(K[m], (s, i, 10 ** 9)) - 1
        return V[m][j] if j >= 0 else None

    for s, i, e in trig:
        m = e['mint']
        if s + max(ES) > S1 or m in nonstd: continue
        ntrig += 1; f = (e['fee'] + e['cfee']) / 1e4
        for D in DS:
            st0 = st_at(m, s, 10 ** 9) if D == 'eos' else st_at(m, s, i + D - 1)
            if not st0: continue
            v0, t0 = st0; kk = v0 * t0
            a = X / (1 + f); q = t0 - kk / (v0 + a)   # tokens we get
            for E in ES:
                stE = st_at(m, s + E, 10 ** 9)
                vE = stE[0] + a; tE = kk / vE            # exit curve with our buy still on it
                res[(D, E)].append((w, ((vE - kk / (tE + q)) * (1 - f) - X - COST) / X))

print(f'{ntrig} triggers, size {A.size} sol, cost {A.cost} sol, files {len(A.files)}')
print('d     e    | n      mean     median   win    mean w/o top3 | per-window mean')
for D in DS:
    for E in ES:
        r = res[(D, E)]
        if not r: continue
        v = [x for _, x in r]; vs = sorted(v)
        top3 = statistics.mean(vs[:-3]) if len(vs) > 3 else float('nan')
        pw = collections.defaultdict(list)
        for ww, x in r: pw[ww].append(x)
        per = ' '.join(f'{100 * statistics.mean(xs):+.2f}' for ww, xs in sorted(pw.items()))
        print(f'{str(D):5} {E:<4} | {len(v):<6} {100 * statistics.mean(v):+7.2f}% {100 * statistics.median(v):+7.2f}% {100 * sum(1 for x in v if x > 0) / len(v):5.1f}% {100 * top3:+7.2f}%      | {per}')
