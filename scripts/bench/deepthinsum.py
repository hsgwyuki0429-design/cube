# deepthin.sh の rows.jsonl のまとめ: 方法 × 画質ごとに 完成・正解と同じ・確定の間違い（まとめた形 / 状態）・2 回目に入った本・止めた後の解き直しの時間
import json, sys, statistics as st
rows = [json.loads(l) for l in open(sys.argv[1])]
Q = ['orig', '5000k', '2500k', '1500k']
QN = {'orig': '原画質', '5000k': '5Mbps', '2500k': '2.5Mbps', '1500k': '1.5Mbps'}
qual = lambda n: 'orig' if 'orig' in n else n.split('_')[3]
methods = sorted({r['method'] for r in rows}, key=lambda m: (m != 'old', m))
print('| 画質 | 方法 | 本 | 完成 | 正解と同じ | 確定の間違い（まとめた形 / 状態） | 推定 | 2 回目に入った | 解き直し 中央 / 最大 | 前向き 中央 / 最大 |')
print('|---|---|---|---|---|---|---|---|---|---|')
for q in Q + ['計']:
    for m in methods:
        rs = [r for r in rows if r['method'] == m and (q == '計' or qual(r['name']) == q)]
        if not rs: continue
        ms = [r['ms'] / 1000 for r in rs]; fw = [r['fwdMs'] / 1000 for r in rs]
        print(f"| {QN.get(q, q)} | {m} | {len(rs)} | {sum(r['reached'] for r in rs)} | {sum(bool(r.get('same')) for r in rs)} | {sum(r.get('wrongSure', 0) for r in rs)} / {sum(r.get('wrongByState', 0) for r in rs)} | {sum(r['inferred'] for r in rs if r['reached'])} | {sum(r['deep'] is not None for r in rs)} | {st.median(ms):.1f} / {max(ms):.1f} 秒 | {st.median(fw):.1f} / {max(fw):.1f} 秒 |")
print()
for r in rows:
    if r['deep'] is not None or (len(sys.argv) > 2 and sys.argv[2] == 'all'):
        s1, s2 = r['s1'], r['s2']
        print(f"{r['name']:26s} {r['method']:5s} 1回目 {r['first']:14s} 後ろ {s1['backMs']/1000:5.1f} 橋 {s1['bridgeMs']/1000:5.1f} 補 {s1['finishMs']/1000:5.1f} | 2回目 {str(r['deep']):22s} 前 {s2['fwdMs']/1000:5.1f} 後ろ {s2['backMs']/1000:5.1f} 橋 {s2['bridgeMs']/1000:5.1f} 補 {s2['finishMs']/1000:5.1f} | 計 {r['ms']/1000:6.1f}s 前向き {r['fwdMs']/1000:4.1f}s {'使った' if r['deepUsed'] else ''} 同じ={r.get('same')} 間違い {r.get('wrongSure')}/{r.get('wrongByState')} 推定 {r['inferred']}")
