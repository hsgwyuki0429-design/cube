#!/usr/bin/env python3
# confirmCheck で印を付けた端の手のうち、edgeTiming だけでは時刻が確かにならないもの（realVideo の行の confirmEdges）を、時刻のある正解と照らす:
# 正解で時刻のいちばん近い手の面が同じか・端の時刻の差（答え − 正解。ms）・old の端（時刻と不確か）。
#   python3 confirmedges.py rows.jsonl [方法 = old-ccall]
# 正解: bench-2 は $BENCH/truth/<動画>.ref.json（IMG_5047 は $BENCH/bm）、実機は /home/user/real/oracle/truth/<日時>.timed.json（時刻を付け直した方。
# <日時>.json は手の時刻が観測の時刻だけ）
import json
import os
import sys

BENCH = os.environ.get("BENCH", "/home/user/bench")
REAL = os.environ.get("REAL_TRUTH", "/home/user/real/oracle/truth")
F = "U R F D L B".split()


def mn(m):
    return F[m // 3] + ["", "2", "'"][m % 3]


method = sys.argv[2] if len(sys.argv) > 2 else "old-ccall"
rows = {}
for line in open(sys.argv[1]):
    r = json.loads(line)
    rows[(r["name"], r["method"])] = r
for (n, m), r in sorted(rows.items()):
    ce = r.get("confirmEdges") or {}
    if m != method or not any(ce.values()):
        continue
    if n.startswith("R"):
        p = f"{REAL}/{n[1:]}.timed.json"
    else:
        b = n[:8]
        p = f"{BENCH}/{'bm' if b == 'IMG_5047' else 'truth'}/{b}.ref.json"
    if not os.path.exists(p):
        print(n, "正解なし")
        continue
    tm = json.load(open(p))["moves"]
    o = rows.get((n, "old"), {})
    for side in ["start", "end"]:
        if not ce.get(side):
            continue
        mv = r["timed"][0] if side == "start" else r["timed"][-1]
        tt = min(tm, key=lambda x: abs(x[side] - mv[side]))
        same = "同じ面" if mv["move"] // 3 == tt["move"] // 3 else "別の面"
        print(
            f"{n} {'始め' if side == 'start' else '終わり'}: 答え {mn(mv['move'])} {round(mv[side])}・正解 {mn(tt['move'])} {round(tt[side])}・{same}・差 {round(mv[side] - tt[side])}ms"
            f"・old の端 {round(o.get(side) or 0)}{'（不確か）' if o.get(side + 'Uncertain') else ''}"
        )
