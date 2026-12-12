#!/usr/bin/env python3
# 偽の確定の合図の決め方を試す（tests/debug/falseConfirm.debug.test.ts の FC_ALL=1 FC_SERIES=1 の行）。引数: 行のファイル（いくつでも）
# 確定の手ごとに「手を出した側（つないだ所より前 = 前向き、後 = 後ろ向き、またぐ・つないでいない = 両方）の探索が見失っていたか」を
# いくつかの決め方で出し、拾える確定の間違い（状態で照らす・まとめた形）と、巻き込む正しい確定の手を数える。
#   run n・±w: 手の回し始め − w 〜 回し終わり + w に、最良の矛盾が 3 以上の観測が n 個以上続いた所がかかる
#   differ: 手の前か後の観測で、前向きの最良と後ろ向きの最良の状態が違う（後ろ向きが届いていない観測は数えない）
#   back n: その側の探索がこの手に来るまでに（前向きは始まり〜手、後ろ向きは手〜終わり）n 個以上続けて見失ったことがある
import json
import sys

LOST = 3
rows = [json.loads(l) for f in sys.argv[1:] for l in open(f)]
vids = [r for r in rows if r.get("video") and "series" in r]


def runs(ts, cs, n):
    # 矛盾 LOST 以上が n 個以上続いた区間 [t0, t1]
    out = []
    i = 0
    N = len(cs)
    while i < N:
        if cs[i] is not None and cs[i] >= LOST:
            j = i
            while j + 1 < N and cs[j + 1] is not None and cs[j + 1] >= LOST:
                j += 1
            if j - i + 1 >= n:
                out.append((ts[i], ts[j]))
            i = j + 1
        else:
            i += 1
    return out


def flags(v, kind, n, w):
    ts = v["series"]["t"]
    rf = runs(ts, v["series"]["f"], n)
    rb = runs(ts, v["series"]["b"], n)
    j = v.get("joinT")
    out = []
    for s, e, inf, ws, wm, *rest in v["ans"]:
        if inf:
            continue
        if kind == "differ":
            out.append((bool(rest and rest[0]), ws, wm))
            continue
        side = "" if j is None else "head" if e <= j else "tail" if s >= j else "join"
        if kind == "run":
            hit = lambda R: any(a <= e + w and b >= s - w for a, b in R)
        else:  # back
            hit_f = any(a <= e for a, b in rf)
            hit_b = any(b >= s for a, b in rb)
            hit = lambda R: hit_f if R is rf else hit_b
        f = hit(rf)
        b = hit(rb)
        flag = f if side == "head" else b if side == "tail" else (f or b)
        out.append((flag, ws, wm))
    return out


W = sum(v["state"] for v in vids)
WS = sum(v["sure"] for v in vids)
C = sum(v["confirmed"] for v in vids)
print(f"本 {len(vids)}・確定 {C}・確定の間違い 状態 {W}・まとめた形 {WS}（まとめた形は、まとめる前の手に分けて数える）")
print("| 合図 | 印を付ける確定の手 | 割合 | 状態の間違い | まとめた形の間違い（手） | 巻き込む正しい手 | 印のある本 | 間違いを拾う本 |")
print("|---|---|---|---|---|---|---|---|")
for kind, n, w in [("run", 1, 300), ("run", 1, 1000), ("run", 2, 300), ("run", 3, 300), ("run", 4, 300), ("run", 4, 1000), ("run", 6, 300), ("run", 6, 1000), ("run", 10, 1000), ("back", 4, 0), ("back", 10, 0), ("differ", 0, 0)]:
    tot = fl = sw = mw = 0
    vv = 0
    vw = 0
    for v in vids:
        fs = flags(v, kind, n, w)
        k = sum(1 for f, _, _ in fs if f)
        fl += k
        sw += sum(1 for f, s, _ in fs if f and s)
        mw += sum(1 for f, _, m in fs if f and m)
        vv += k > 0
        vw += any(f and (s or m) for f, s, m in fs)
    name = f"{n} 個続く・±{w}ms" if kind == "run" else f"それまでに {n} 個続けて見失った" if kind == "back" else "手の前後で前向きと後ろ向きの最良が違う"
    print(f"| {name} | {fl} | {100 * fl / C:.1f}% | {sw}/{W} | {mw} | {fl - len([1 for v in vids for f, s, m in flags(v, kind, n, w) if f and (s or m)])} | {vv} | {vw} |")
