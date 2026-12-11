import json, statistics, sys
# 軽い回転途中の形（2026-12-11）の集計: python3 turnlightsum.py <出力の親> <基準のラベル> <ラベル…>
#   実機（real.jsonl）: 認識の中央/99%（ms）・アプリと同じか（違いの中身）・段・手数・推定・両端の時刻の差（基準と）・解き直し ms
#   bench（rows.jsonl・rc.jsonl）: 認識・完成・正解と同じ・確定の間違い（まとめた形 / 状態で照らす）・両端の誤差・推定・解析の結果・止めた後の解析 ms
#   最後に、ラベルごとの合計と、同じ動画の圧縮のゆらぎ（s0〜s2）の幅
root = sys.argv[1]; base = sys.argv[2]; labels = sys.argv[2:]
def load(path):
    try:
        return [json.loads(l) for l in open(path)]
    except FileNotFoundError:
        return []
def real(d):
    return {r['name']: r for r in load(f'{root}/{d}/real.jsonl')}
def bench(d):
    rows = {r['name']: r for r in load(f'{root}/{d}/rows.jsonl')}
    o = {}
    for r in load(f'{root}/{d}/rc.jsonl'):
        if r['name'] in rows:
            r['recog'] = rows[r['name']]['recog']; o[r['name']] = r
    return o
R = {L: real(L) for L in labels}; B = {L: bench(L) for L in labels}
def ms(x):
    return 'なし' if x is None else f'{x:+.0f}'
print('## 実機（名前 | ラベルごとに 認識 中央/99% ms・アプリと同じ・段・手数・推定・両端の差 ms・解き直し ms）')
for n in sorted(R[base]):
    b = R[base][n]; cells = []
    for L in labels:
        r = R[L].get(n)
        if not r: cells.append('-'); continue
        same = '=' if r['sameAsApp'] else ('≠' + ';'.join(r.get('diff') or []) if r['sameAsApp'] is False else '?')
        ends = '' if L == base else f" 端{ms(r['start'] - b['start'] if r['start'] is not None and b['start'] is not None else None)},{ms(r['end'] - b['end'] if r['end'] is not None and b['end'] is not None else None)}"
        cells.append(f"{r['recog']['med']}/{r['recog']['p99']} {same} {r['stage']} {r['moves']}手 推{r['inferred']}{ends} {r['solveMs']}ms")
    print(n, '|', ' | '.join(cells))
print('\n## bench（名前 | 認識 中央/99%・完成・正解と同じ・確定の間違い まとめた/状態・端の誤差 ms・推定・解析・ms）')
for n in sorted(B[base]):
    cells = []
    for L in labels:
        r = B[L].get(n)
        if not r: cells.append('-'); continue
        cells.append(f"{r['recog']['med']}/{r['recog']['p99']} 完{int(r['solved'])} 同{int(r['same'])} 誤{r['wrongSure']}/{r['wrongByState']} 端{r['startErr']},{r['endErr']} 推{r['inferred']} {r['analysis']} {r['ms']}ms")
    print(n, '|', ' | '.join(cells))
def big(e):
    return e is None or abs(e) > 100
print('\n## 合計（ラベル: 認識の中央の中央 ms と基準との比・実機 アプリと同じ / 手数が基準と同じ / 推定の合計・bench 完成 / 正解と同じ / 確定の間違い / 端の誤差 100ms 超 / 推定 / partial / 解析 ms の中央）')
for L in labels:
    rr = [R[L][n] for n in R[base] if n in R[L]]; bb = [B[L][n] for n in B[base] if n in B[L]]
    def ratio(get, xs, bs):
        q = [get(x) / get(y) for x, y in zip(xs, bs)]
        return statistics.median(q) if q else float('nan')
    rb = [R[base][n] for n in R[base] if n in R[L]]; bbb = [B[base][n] for n in B[base] if n in B[L]]
    rec = lambda x: x['recog']['med']
    print(f"{L}: 実機 {len(rr)} 本 認識 {statistics.median([rec(x) for x in rr]) if rr else 0:.2f}ms（基準比 {ratio(rec, rr, rb):.2f}）"
          f" アプリと同じ {sum(1 for x in rr if x['sameAsApp'])} 手数が同じ {sum(1 for x, y in zip(rr, rb) if x['moves'] == y['moves'])} 推定 {sum(x['inferred'] for x in rr)}"
          f" 解き直し合計 {sum(x['solveMs'] for x in rr) / 1000:.1f}s"
          f" | bench {len(bb)} 本 認識 {statistics.median([rec(x) for x in bb]) if bb else 0:.2f}ms（基準比 {ratio(rec, bb, bbb):.2f}）"
          f" 完成 {sum(1 for x in bb if x['solved'])} 同じ {sum(1 for x in bb if x['same'])} 誤 {sum(x['wrongSure'] for x in bb)}/{sum(x['wrongByState'] for x in bb)}"
          f" 端 {sum(big(x['startErr']) + big(x['endErr']) for x in bb)} 推定 {sum(x['inferred'] for x in bb)} partial {sum(1 for x in bb if x['analysis'] == 'partial')}"
          f" 解析 {statistics.median([x['ms'] for x in bb]) if bb else 0:.0f}ms")
