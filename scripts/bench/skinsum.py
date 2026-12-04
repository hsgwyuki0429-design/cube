#!/usr/bin/env python3
# 指の判定の見間違いを直す案（docs/history.md の「指の判定の見間違いを直すと」）: 精密解析の結果（skin.sh refine の REAL_REF）を案ごと・画質ごとに並べる。
# 手の時刻・タイムの物差しは base の原画質の結果（ソルブの手順が同じ本だけ、手ごとに比べる）。手順の正しさは buildTruth の正解（$BENCH/truth）。
# python3 skinsum.py [$BENCH]
import json, os, sys, statistics as st

B = sys.argv[1] if len(sys.argv) > 1 else "/home/user/bench"
VS = ["base", "L30", "L30C20"]
NS = ["IMG_5046", "IMG_5047", "IMG_5048", "IMG_5049"]
QS = ["orig", "5000k", "2500k", "1500k"]
QN = {"orig": "原画質", "5000k": "5Mbps", "2500k": "2.5Mbps", "1500k": "1.5Mbps"}


def load(p):
    return json.load(open(p)) if os.path.exists(p) else None


def seq(r):
    return [m["move"] for m in r["moves"]]


def q(xs, p):
    xs = sorted(xs)
    return xs[min(len(xs) - 1, int(p * len(xs)))] if xs else float("nan")


truth = {n: load(f"{B}/truth/{n}.ref.json") for n in NS}
ref = {n: load(f"{B}/skin/base/refine/{n}_orig.ref.json") for n in NS}
print("| 案 | 画質 | 完成 | 正解と同じ | 推定の手 | 端が不確か | タイム − base 原画質（ms、本ごと） | 手の時刻の差 中央・90%（ms。回し始め / 回し終わり、手順が base 原画質と同じ本） | base の同じ画質との手の時刻の差 中央・90%（同じ手順の本） |")
print("|---|---|---|---|---|---|---|---|---|")
for v in VS:
    for qq in QS:
        solved = same = inf = unc = 0
        dt = []
        ds, de, bs, be = [], [], [], []
        nb = 0
        for n in NS:
            r = load(f"{B}/skin/{v}/refine/{n}_{qq}.ref.json")
            if not r:
                continue
            nb += 1
            solved += bool(r["solved"])
            t = truth[n]
            same += bool(t and seq(r) == seq(t))
            inf += sum(1 for m in r["moves"] if m.get("inferred"))
            unc += bool(r.get("startUncertain")) + bool(r.get("endUncertain"))
            R = ref[n]
            if R and r["start"] is not None and r["end"] is not None and R["start"] is not None:
                dt.append(round((r["end"] - r["start"]) - (R["end"] - R["start"])))
            if R and seq(r) == seq(R):
                for a, b in zip(r["moves"], R["moves"]):
                    ds.append(abs(a["start"] - b["start"]))
                    de.append(abs(a["end"] - b["end"]))
            bb = load(f"{B}/skin/base/refine/{n}_{qq}.ref.json")
            if v != "base" and bb and seq(r) == seq(bb):
                for a, b in zip(r["moves"], bb["moves"]):
                    bs.append(abs(a["start"] - b["start"]))
                    be.append(abs(a["end"] - b["end"]))
        cmp_base = f"{q(bs, .5):.0f}・{q(bs, .9):.0f} / {q(be, .5):.0f}・{q(be, .9):.0f}（{len(bs)} 手）" if bs else "-"
        mv = f"{q(ds, .5):.0f}・{q(ds, .9):.0f} / {q(de, .5):.0f}・{q(de, .9):.0f}（{len(ds)} 手）" if ds else "-"
        print(f"| {v} | {QN[qq]} | {solved}/{nb} | {same}/{nb} | {inf} | {unc} | {'・'.join(f'{x:+d}' for x in dt)} | {mv} | {cmp_base if v != 'base' else '-'} |")
