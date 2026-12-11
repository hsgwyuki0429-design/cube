# 部品の棚卸しのまとめ: python3 ablsum.py base noColorFill ...（/home/user/audit/abl/<ラベル>/rc.jsonl・rows.jsonl・real.jsonl）
import json, sys, statistics as st, os
A = '/home/user/audit/abl'
labels = sys.argv[1:]
def load(p):
    return [json.loads(l) for l in open(p)] if os.path.exists(p) else []
def q(v, p):
    v = sorted(v)
    return v[min(len(v) - 1, int(p * len(v)))] if v else None
def f1(x, d=1):
    return '-' if x is None else f"{x:.{d}f}"
def agg(rc, rows):
    n = len(rc)
    solved = sum(r['solved'] for r in rc); same = sum(r['same'] for r in rc)
    ws = sum(r['wrongSure'] for r in rc); wb = sum(r['wrongByState'] for r in rc)
    an = {k: sum(r['analysis'] == k for r in rc) for k in ['done', 'partial', 'failed']}
    deep = sum(1 for r in rc if (r.get('stage') or '').startswith('deep'))
    ms = [r['ms'] / 1000 for r in rc]
    se = [abs(r['startErr']) for r in rc if r['analysis'] == 'done' and r['startErr'] is not None]
    ee = [abs(r['endErr']) for r in rc if r['analysis'] == 'done' and r['endErr'] is not None]
    rg = {r['name']: r.get('recog') for r in rows}
    meds = [rg[r['name']]['med'] for r in rc if rg.get(r['name'])]
    p99 = [rg[r['name']]['p99'] for r in rc if rg.get(r['name'])]
    return dict(n=n, solved=solved, same=same, ws=ws, wb=wb, an=an, deep=deep, ms_med=st.median(ms) if ms else None, ms_max=max(ms) if ms else None,
                se=(q(se, .5), q(se, .9)), ee=(q(ee, .5), q(ee, .9)), rmed=st.median(meds) if meds else None, rp99=st.median(p99) if p99 else None)
def line(lab, a):
    return (f"| {lab} | {a['n']} | {a['solved']} | {a['same']} | {a['ws']} / {a['wb']} | {a['an']['done']} / {a['an']['partial']} / {a['an']['failed']} | {a['deep']} | "
            f"{f1(a['ms_med'])} / {f1(a['ms_max'])} | {f1(a['rmed'])} / {f1(a['rp99'])} | {f1(a['se'][0],0)} / {f1(a['se'][1],0)} | {f1(a['ee'][0],0)} / {f1(a['ee'][1],0)} |")
H = "| 外した部品 | 本 | 完成 | 正解と同じ | 確定の間違い（まとめた形 / 状態） | 確定 / 一部推定 / 速報値 | 2 回目 | 止めた後 中央 / 最大（秒） | 認識 1 フレーム 中央 / 99%（ms） | 開始の誤差 中央 / 90%（ms） | 終わりの誤差 中央 / 90%（ms） |\n|---|---|---|---|---|---|---|---|---|---|---|"
for part, sel in [('原画質 7 本', lambda r: r['quality'] == 'orig'), ('1.5Mbps 21 本', lambda r: r['quality'] == '1500k'), ('計 28 本', lambda r: r['quality'] in ('orig', '1500k'))]:
    print(f"\n**{part}**\n\n{H}")
    for L in labels:
        rc = [r for r in load(f"{A}/{L}/rc.jsonl") if sel(r)]
        if rc: print(line(L, agg(rc, load(f"{A}/{L}/rows.jsonl"))))
print("\n**実機 5 本**\n\n| 外した部品 | 完成 | 2 回目 | アプリの答えと同じ | 止めた後 中央 / 最大（秒） | 認識 1 フレーム 中央 / 99%（ms） | 001714（cam2 の正解）: 同じ・確定の間違い・開始 / 終わりの誤差（ms） |\n|---|---|---|---|---|---|---|")
for L in labels:
    re = load(f"{A}/{L}/real.jsonl")
    if not re: continue
    solved = sum(r['solved'] for r in re); deep = sum(1 for r in re if (r.get('stage') or '').startswith('deep'))
    same = sum(1 for r in re if r.get('sameAsApp')); ms = [r['solveMs'] / 1000 for r in re]
    meds = [r['recog']['med'] for r in re if r.get('recog')]; p99 = [r['recog']['p99'] for r in re if r.get('recog')]
    t = [r for r in load(f"{A}/{L}/rc.jsonl") if r['name'].startswith('R001714')]
    ts = f"{'○' if t[0]['same'] else '×（距離 %d）' % t[0]['dist']}・{t[0]['wrongSure']} / {t[0]['wrongByState']}・{t[0]['startErr']} / {t[0]['endErr']}" if t else '-'
    print(f"| {L} | {solved}/{len(re)} | {deep} | {same}/{len(re)} | {f1(st.median(ms))} / {f1(max(ms))} | {f1(st.median(meds))} / {f1(st.median(p99))} | {ts} |")
# 本ごとの違い（base と比べて）
if len(labels) > 1:
    b = {r['name']: r for r in load(f"{A}/{labels[0]}/rc.jsonl")}
    bre = {r['file'].split('/')[-1][11:28]: r for r in load(f"{A}/{labels[0]}/real.jsonl")}
    def s(r): return f"{'完' if r['solved'] else '未'}{'同' if r['same'] else '違'} {r['wrongSure']}/{r['wrongByState']} {r['analysis'][0]} {r.get('stage') or '-'} {r['ms']/1000:.1f}s s{r['startErr']} e{r['endErr']}"
    for L in labels[1:]:
        print(f"\n本ごとに {labels[0]} と違う所（{L}）:")
        for r in load(f"{A}/{L}/rc.jsonl"):
            o = b.get(r['name'])
            if not o: continue
            keys = ['solved', 'same', 'wrongSure', 'wrongByState', 'analysis', 'stage']
            if any(o[k] != r[k] for k in keys): print(f"  {r['name']:24s} {s(o)}  →  {s(r)}")
        for r in load(f"{A}/{L}/real.jsonl"):
            k = r['file'].split('/')[-1][11:28]; o = bre.get(k)
            if o and (o['solved'], o.get('stage'), o.get('sameAsApp'), o['moves'], o['inferred']) != (r['solved'], r.get('stage'), r.get('sameAsApp'), r['moves'], r['inferred']):
                print(f"  実機 {k} {o['solved']} {o.get('stage')} 同{o.get('sameAsApp')} {o['moves']}手 推定{o['inferred']} {o['solveMs']/1000:.1f}s  →  {r['solved']} {r.get('stage')} 同{r.get('sameAsApp')} {r['moves']}手 推定{r['inferred']} {r['solveMs']/1000:.1f}s")
