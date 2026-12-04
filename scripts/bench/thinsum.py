# refinerCompare の RC_OUT（rc.jsonl）を方法ごとに: 完成・正解と同じ・確定の間違い（まとめた形 / 状態）・推定・done / 一部推定 / 速報値・
# 2 回目に入った本（stage が deep・deep-tried）・止めた後の解き直し（Refiner.result）中央 / 最大・前向きを通し直した時間（thin だけ）
#   python3 thinsum.py rc.jsonl [old,thinA,…]
import json, sys, statistics as st
rows = [json.loads(l) for l in open(sys.argv[1])]
order = sys.argv[2].split(',') if len(sys.argv) > 2 else sorted({r['method'] for r in rows})
Q = ['orig', '5000k', '2500k', '1500k']
QN = {'orig': '原画質', '5000k': '5Mbps', '2500k': '2.5Mbps', '1500k': '1.5Mbps'}
print('| 画質 | 方法 | 本 | 完成 | 正解と同じ | 確定の間違い（まとめた形 / 状態） | 推定 | done / 一部推定 / 速報値 | 2 回目に入った | 解き直し 中央 / 最大 | 前向き（thin で増えた分の目安）中央 / 最大 |')
print('|---|---|---|---|---|---|---|---|---|---|---|')
for q in Q + ['計']:
    for m in order:
        rs = [r for r in rows if r['method'] == m and (q == '計' or r['quality'] == q)]
        if not rs: continue
        an = {k: sum(r['analysis'] == k for r in rs) for k in ['done', 'partial', 'failed']}
        ms = [r['ms'] / 1000 for r in rs]
        fw = [r['fwdMs'] / 1000 for r in rs if r.get('fwdMs') is not None]
        deep = sum(r.get('stage') in ('deep', 'deep-tried') for r in rs)
        fws = f"{st.median(fw):.1f} / {max(fw):.1f} 秒" if fw else '-'
        print(f"| {QN.get(q, q)} | {m} | {len(rs)} | {sum(r['solved'] for r in rs)} | {sum(r['same'] for r in rs)} | {sum(r['wrongSure'] for r in rs)} / {sum(r['wrongByState'] for r in rs)} | {sum(r['inferred'] for r in rs if r['solved'])} | {an['done']} / {an['partial']} / {an['failed']} | {deep} | {st.median(ms):.1f} / {max(ms):.1f} 秒 | {fws} |")
print()
by = {}
for r in rows: by.setdefault(r['name'], {})[r['method']] = r
for nm, d in sorted(by.items()):
    if len({(x['same'], x['wrongSure'], x['wrongByState'], x['analysis'], x['inferred']) for x in d.values()}) > 1 or any(x.get('stage') in ('deep', 'deep-tried') for x in d.values()):
        print(nm, ' | '.join(f"{m}: {d[m]['used']}/{d[m].get('stage')} {'○' if d[m]['solved'] else '×'}{'○' if d[m]['same'] else '×'} {d[m]['wrongSure']}/{d[m]['wrongByState']} 推定{d[m]['inferred']} {d[m]['analysis']} {d[m]['ms']/1000:.1f}s" for m in order if m in d))
