# マーカーを先に読む M3 のまとめ: refinerCompare の RC_OUT（mf3.sh の行）を、画質 × 方法（off・v0・c250）で
#   python3 scripts/bench/mf3sum.py $BENCH/mf3/rc.jsonl [--per]
import json, sys, statistics as st
rows = [json.loads(l) for l in open(sys.argv[1])]
Q = ['orig', '5000k', '2500k', '1500k']
QN = {'orig': '原画質', '5000k': '5Mbps', '2500k': '2.5Mbps', '1500k': '1.5Mbps', '計': '計'}
M = [m for m in ['off', 'v0', 'c250'] if any(r['method'] == m for r in rows)]
def sel(q, m): return [r for r in rows if r['method'] == m and (q == '計' or r['quality'] == q)]
def med(xs): return st.median(xs) if xs else float('nan')
def p(xs, q):
  xs = sorted(xs)
  return xs[min(len(xs) - 1, int(q * len(xs)))] if xs else float('nan')

print('**1 本体の流れ（Refiner.result）**\n')
print('| 画質 | 方法 | 本 | 完成 | 正解と同じ | 確定の間違い（まとめた形 / 状態） | 確定 | 推定 | done / 一部推定 / 速報値 | 深い解き直しに入った（使った） | 解き直し 中央 / 最大 |')
print('|---|---|---|---|---|---|---|---|---|---|---|')
for q in Q + ['計']:
  for m in M:
    rs = sel(q, m)
    if not rs: continue
    ok = sum(r['okSure'] for r in rs); want = sum(r['n'] for r in rs)
    an = [sum(r['analysis'] == k for r in rs) for k in ['done', 'partial', 'failed']]
    deep = sum(1 for r in rs if (r.get('decodeStage') or '').startswith('deep'))
    used = sum(1 for r in rs if r.get('decodeStage') == 'deep')
    ms = [r['ms'] / 1000 for r in rs]
    inf = sum(r['inferred'] for r in rs if r['solved'])
    print(f"| {QN[q]} | {m} | {len(rs)} | {sum(r['solved'] for r in rs)} | {sum(r['same'] for r in rs)} | {sum(r['wrongSure'] for r in rs)} / {sum(r['wrongByState'] for r in rs)} | {100*ok/want:.0f}%（{ok}/{want}） | {inf} | {an[0]} / {an[1]} / {an[2]} | {deep}（{used}） | {med(ms):.1f} / {max(ms):.1f} 秒 |")

print('\n**2 観測と観測のない区間（正解のソルブの範囲。1 本あたり）・弱い観測の読みの正しさ**\n')
print('| 画質 | 方法 | 面の観測 | 弱い観測 | 観測のない 1 秒より長い区間（計の秒） | いちばん長い（中央） | 弱い観測の読み 正しい（判定できない） |')
print('|---|---|---|---|---|---|---|')
for q in Q + ['計']:
  for m in M:
    rs = [r for r in sel(q, m) if r.get('mf')]
    if not rs: continue
    n = len(rs)
    o = [r['mf']['obs'] for r in rs]
    wr = [r['mf']['weakRead'] for r in rs]
    okk = sum(x['ok'] for x in wr); bad = sum(x['bad'] for x in wr); unk = sum(x['unknown'] for x in wr)
    acc = f"{100*okk/(okk+bad):.1f}%（{okk}/{okk+bad}・{unk}）" if okk + bad else '-'
    print(f"| {QN[q]} | {m} | {sum(x['face'] for x in o)/n:.1f} | {sum(x['weak'] for x in o)/n:.1f} | {sum(x['gaps1'] for x in o)}（{sum(x['gaps1Sec'] for x in o):.1f} 秒） | {med([x['longest'] for x in o]):.2f} 秒 | {acc} |")

print('\n**3 面 0 のフレーム（正解のソルブの範囲。v0・c250）: フレーム数・マーカーあり・前の姿勢あり・姿勢が出た・当てたステッカー（1 フレームあたり、姿勢が出たフレームあたり）**\n')
print('| 画質 | 方法 | 面ができなかった: 枚・マーカーあり・前の姿勢・姿勢 | ステッカー/枚（/姿勢） | 組んだ面を捨てた: 枚・マーカーあり・前の姿勢・姿勢 | ステッカー/枚（/姿勢） | 前の姿勢なし（マーカーあり）: 間引き・面のない間 | つないだ姿勢 |')
print('|---|---|---|---|---|---|---|---|')
for q in Q + ['計']:
  for m in M:
    if m == 'off': continue
    rs = [r for r in sel(q, m) if r.get('mf')]
    if not rs: continue
    def g(k):
      a = {x: sum(r['mf']['weakFrames'][k][x] for r in rs) for x in ['n', 'withMarkers', 'prior', 'own', 'pose', 'stickers']}
      return a
    a = g('none'); b = g('dropped')
    thin = sum(r['mf']['weakFrames']['noPriorThin'] for r in rs); nf = sum(r['mf']['weakFrames']['noPriorNoFace'] for r in rs)
    f = lambda a: f"{a['n']}・{a['withMarkers']}・{a['prior']}・{a['pose']}"
    h = lambda a: f"{a['stickers']/max(1,a['n']):.2f}（{a['stickers']/max(1,a['pose']):.1f}）"
    print(f"| {QN[q]} | {m} | {f(a)} | {h(a)} | {f(b)} | {h(b)} | {thin}・{nf} | {a['own']+b['own']} |")

print('\n**4 精密解析の認識の 1 フレームの時間（ms。正解のソルブの範囲。本ごとの中央・99% を、本の間で中央にしたもの）**\n')
print('| 画質 | 方法 | 全部のフレーム 中央・99% | 面 0 のフレーム 中央・99% |')
print('|---|---|---|---|')
for q in Q + ['計']:
  for m in M:
    rs = [r for r in sel(q, m) if r.get('mf')]
    if not rs: continue
    R = [r['mf']['rec'] for r in rs]
    print(f"| {QN[q]} | {m} | {med([x['med'] for x in R]):.1f}・{med([x['p99'] for x in R]):.1f} | {med([x['med0'] for x in R if x['med0'] is not None]):.1f}・{med([x['p990'] for x in R if x['p990'] is not None]):.1f} |")

if '--per' in sys.argv:
  print('\n**本ごと（off と違うものだけ）**\n')
  by = {}
  for r in rows: by.setdefault(r['name'], {})[r['method']] = r
  def s(r): return f"{'○' if r['solved'] else '×'}{'○' if r['same'] else '×'} {r['wrongSure']}/{r['wrongByState']} 推定{r['inferred']} {r['analysis']} {(r.get('decodeStage') or '-')} {r['ms']/1000:.1f}s"
  for nm, d in sorted(by.items()):
    if 'off' not in d: continue
    key = lambda r: (r['solved'], r['same'], r['wrongSure'], r['wrongByState'], r['inferred'], r['analysis'])
    if all(key(d[m]) == key(d['off']) for m in M if m in d): continue
    print(f"- {nm}: " + ' ／ '.join(f"{m}: {s(d[m])}" for m in M if m in d))
