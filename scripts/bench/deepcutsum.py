# 2 回目の打ち切り・1 回目の打ち切りの比べ（refinerCompare の RC_OUT）。thinsum.py の表に加えて:
#  - 1 回目でつながった（meet・backward）本を、打ち切りの方法が失っていないか（基準の方法 old と比べる）
#  - 方法ごとの 1 回目の結果の形の数・2 回目が時間切れの本
#  - --wrong 方法: その方法の確定の間違い（状態で照らす）の本ごとの場所と、1 回目・2 回目の形・つないだ時刻
#   python3 deepcutsum.py rc.jsonl old,old-nodeep,… [--wrong old-nodeep]
import json, sys, statistics as st
from collections import Counter
rows = [json.loads(l) for l in open(sys.argv[1])]
order = sys.argv[2].split(',')
base = 'old'
by = {}
for r in rows: by.setdefault(r['name'], {})[r['method']] = r
conn = lambda r: (r.get('passes') or {}).get('first') in ('meet', 'backward')
print('| 方法 | 1 回目でつながった | old から失った | 新しくつながった | 1 回目の形 | 2 回目に入った | 2 回目が時間切れ |')
print('|---|---|---|---|---|---|---|')
for m in order:
    rs = [d[m] for d in by.values() if m in d]
    lost = [n for n, d in by.items() if m in d and base in d and conn(d[base]) and not conn(d[m])]
    new = [n for n, d in by.items() if m in d and base in d and not conn(d[base]) and conn(d[m])]
    c = Counter((r.get('passes') or {}).get('first') for r in rs)
    deep = sum(r.get('stage') in ('deep', 'deep-tried') for r in rs)
    to = sum(bool(r.get('deepTimedOut')) for r in rs)
    print(f"| {m} | {sum(conn(r) for r in rs)} | {len(lost)}{' ' + ','.join(lost) if lost else ''} | {len(new)} | {dict(c)} | {deep} | {to} |")
if '--wrong' in sys.argv:
    w = sys.argv[sys.argv.index('--wrong') + 1]
    print()
    for n, d in sorted(by.items()):
        r = d.get(w)
        if not r or not r['wrongByState']: continue
        p = r.get('passes') or {}
        jt = p.get('firstJoinT')
        print(f"{n:26s} {r['used']:14s} 1回目 {p.get('first')} つなぎ {jt/1000 if jt else '-'} 2回目 {p.get('deep','-')} まとめ {r['wrongSure']} 状態 {r['wrongByState']}: {' '.join(r['wrongByStateAt'])}")
