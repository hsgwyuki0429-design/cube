#!/usr/bin/env python3
# 指の判定の案（docs/history.md の「指の判定の見間違いを直すと」）の精密解析: skinref.sh の結果を案ごとに refinerCompare（RC_TIMES_BM=1）に
# 通した <dir>/<案>/rc.jsonl を並べる。タイムの端の誤差（解析 − 正解。|誤差| の中央・90%・100ms 超の本の数）・手の時刻のずれ・完成・
# 正解と同じ・確定の間違い・止めた後の解き直しの時間。本ごとに案で違うところも出す。
#   python3 skinrc.py <dir> [案…]
# IMG_4972 は除く（SKIN_EXCLUDE で変える）: 正解（truthOf の PB_BM の「いちばん長い間」）がソルブの途中の止まりを始まりにしていて、
# どの案も開始が −6.2〜−6.9 秒・確定の間違いが 23〜28 / 75〜79 になる（物差しの誤り。案の違いではない）
import json, os, sys, statistics as st

D = sys.argv[1]
VS = sys.argv[2:] or ["base", "L30", "L30C20"]
QS = [("原画質", ["orig"]), ("5Mbps", ["5000k"]), ("2.5Mbps", ["2500k"]), ("1.5Mbps", ["1500k"]), ("圧縮", ["5000k", "2500k", "1500k"]), ("計", ["orig", "5000k", "2500k", "1500k"])]
rows = {v: {json.loads(l)["name"]: json.loads(l) for l in open(f"{D}/{v}/rc.jsonl")} for v in VS}


def q(xs, p):
    xs = sorted(xs)
    return xs[min(len(xs) - 1, int(p * len(xs)))] if xs else None


def err(xs):
    a = [abs(x) for x in xs if x is not None]
    if not a:
        return "-"
    return f"{q(a, .5):.0f}・{q(a, .9):.0f}（{sum(1 for x in a if x > 100)}/{len(a)}）"


EX = [x for x in os.environ.get("SKIN_EXCLUDE", "IMG_4972").split(",") if x]
names = sorted(n for n in set.intersection(*[set(r) for r in rows.values()]) if not any(n.startswith(x) for x in EX))
print(f"共通の本: {len(names)}（除いた: {'・'.join(EX) or 'なし'}）")
print("| 画質 | 案 | 完成 | 正解と同じ | 確定の間違い（まとめた形 / 状態） | 推定 | done / 一部 / 速報 | 開始の誤差 |中央・90%|（100ms 超/本） | 終わりの誤差 | タイムの誤差（done） | 手の時刻 回し始め・回し終わり |中央・90%| | 解き直し 中央 / 最大 |")
print("|---|---|---|---|---|---|---|---|---|---|---|---|")
for ql, qq in QS:
    for v in VS:
        rs = [rows[v][n] for n in names if rows[v][n]["quality"] in qq]
        if not rs:
            continue
        an = {k: sum(r["analysis"] == k for r in rs) for k in ["done", "partial", "failed"]}
        ms_ = [abs(x) for r in rs for x in r["moveErr"]["s"]]
        me = [abs(x) for r in rs for x in r["moveErr"]["e"]]
        ms = [r["ms"] for r in rs]
        print(
            f"| {ql} | {v} | {sum(r['solved'] for r in rs)}/{len(rs)} | {sum(r['same'] for r in rs)} | {sum(r['wrongSure'] for r in rs)} / {sum(r['wrongByState'] for r in rs)} | {sum(r['inferred'] for r in rs if r['solved'])} | {an['done']} / {an['partial']} / {an['failed']} | {err([r['startErr'] for r in rs])} | {err([r['endErr'] for r in rs])} | {err([r['timeErr'] for r in rs])} | {q(ms_, .5)}・{q(ms_, .9)} / {q(me, .5)}・{q(me, .9)}（{len(ms_)} 手） | {st.median(ms) / 1000:.1f} / {max(ms) / 1000:.1f} 秒 |"
        )
print()
print("本ごとに案で違うところ（完成・同じ・確定の間違い・推定・状態・開始/終わりの誤差 ms）:")
for n in names:
    def s(r):
        return f"{'○' if r['solved'] else '×'}{'○' if r['same'] else '×'} {r['wrongSure']}/{r['wrongByState']} 推{r['inferred']} {r['analysis'][0]} {r['startErr']}/{r['endErr']}"
    ss = [s(rows[v][n]) for v in VS]
    if len(set(ss)) > 1:
        print(f"  {n:26s} " + " | ".join(f"{v}: {x}" for v, x in zip(VS, ss)))
