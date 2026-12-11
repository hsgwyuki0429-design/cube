# timerEdges の TE_EDGES_OUT（1 本 1 行）から、止めた瞬間のタイムの終わりのずれの表: now = 今・settle = 揃いが落ち着いたフレーム（?stopsettle）・min = 早い方
#   python3 scripts/real/stop-table.py edges.jsonl
import json,sys,statistics as st
rows=[json.loads(l) for l in open(sys.argv[1])]
def fmt(x): return '   -' if x is None else f'{x:+5.0f}'
cols={'now':[], 'settle':[], 'min':[]}
early=0
print('本     how  決めた  now  settle  min')
for d in rows:
  T=d['truthEnd']
  if d['stopDecided'] is None: print(d['name'],'止まらない'); continue
  dec=d['stopDecided']-T
  now=d['endT']-T
  s=None if d.get('settle') is None else d['settle']-T
  sv= now if s is None else s
  mn= now if s is None else min(now,s)
  cols['now'].append(now); cols['settle'].append(sv); cols['min'].append(mn)
  if dec < -100: early+=1
  print(d['name'], d['how'], fmt(dec), fmt(now), fmt(s), fmt(mn))

for k,v in cols.items():
  a=sorted(abs(x) for x in v)
  if a: print(f'{k}: |誤差| 中央 {st.median(a):.0f}・最大 {max(a):.0f}・50ms 以内 {sum(x<=50 for x in a)}/{len(a)}・範囲 {min(v):+.0f}〜{max(v):+.0f}')
print('早すぎる停止', early)
