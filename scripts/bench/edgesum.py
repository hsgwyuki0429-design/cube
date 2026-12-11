#!/usr/bin/env python3
# タイムの端の棚卸しの表（docs/history.md の「タイムの端」）。tests/debug/edgeTable.debug.test.ts の ET_OUT の行を読む。
#   python3 edgesum.py out.jsonl [--variants base,A] [--group real|bench|all] [--per]
# 端が決まらない理由: 端の手の層がカメラから見てどこか（カメラを向いた面・奥・下・上・横）× 端のまわり（回し始めの 250ms 前〜150ms 後、
# 回し終わりの 150ms 前〜250ms 後）で層の側面のマスが写ったか（2 フレーム以下なら写らない）・指（3 割以上）・読めたか（3 割未満なら読めない）。端の手が推定・解析の範囲より前・完成しないは先に分ける
import json, sys, collections, statistics

args = sys.argv[1:]
files = [a for a in args if not a.startswith("--") and "=" not in a]
opt = {a.split("=")[0][2:]: (a.split("=")[1] if "=" in a else True) for a in args if a.startswith("--")}
variants = opt.get("variants", "base").split(",")
rows = [json.loads(l) for f in files for l in open(f)]

def group(r):
    return "bench" if r["name"].startswith("IMG_") else ("real7" if r["name"] >= "cubevision-20261205-2310" else "real")

def quality(r):
    n = r["name"]
    if not n.startswith("IMG_"):
        return "実機"
    return "原画質" if n.endswith("_orig") else n.split("_")[3].replace("k", "") + "k"

GEO = {"front": "カメラを向いた面", "back": "奥の層", "bottom": "下の面", "top": "上の面", "side": "横の面"}

def reason(r, side):
    if r["analysis"] == "failed" or (side == "end" and not r["solved"]):
        return ("完成しない", "")
    e = r["edges"][side]
    if side == "start" and r["beforeWindow"]:
        return ("範囲より前", "")
    if e is None:
        return ("手なし", "")
    by = r["edgeInfo"]["startByLayer" if side == "start" else "endByLayer"]
    if e["inferred"] and not by:
        return ("端の手が推定", GEO[e["side"]])
    s = e["sight"]
    if s["layerFrames"] <= 2:
        vis = "層が写らない"
    elif s["layerMasked"] >= 0.3 * s["layerCells"]:
        vis = "指"
    elif s["layerRead"] < 0.3 * s["layerCells"]:
        vis = "読めない"
    else:
        vis = "層は読めた"
    return (GEO[e["side"]], vis)

# 終わりが決まらない: 解析が終わりを決めなかった、か完成しなかった（記録の終わりはリアルタイムの時刻）
def eo(r):
    return r.get("endOpen", r["endUncertain"])

def pct(a, q):
    if not a:
        return None
    a = sorted(a)
    return a[min(len(a) - 1, int(round(q * (len(a) - 1))))]

def errstats(a):
    a = [abs(x) for x in a if x is not None]
    if not a:
        return "-"
    return f"n={len(a)} 中央 {pct(a,0.5)}・90% {pct(a,0.9)}・最大 {max(a)}・50ms 以内 {sum(x<=50 for x in a)}/{len(a)}・100ms 超 {sum(x>100 for x in a)}"

for g in (["real", "real7", "bench"] if opt.get("group", "all") == "all" else [opt["group"]]):
    for v in variants:
        rs = [r for r in rows if group(r) == g and r["variant"] == v]
        if not rs:
            continue
        print(f"\n== {g} / {v}: {len(rs)} 本")
        part = [r for r in rs if r["analysis"] == "partial"]
        fail = [r for r in rs if r["analysis"] == "failed"]
        ok = [r for r in rs if r["analysis"] != "failed"]
        ns, ne = sum(r["startUncertain"] for r in ok), sum(eo(r) for r in ok)
        print(f"一部推定 {len(part)}・速報値 {len(fail)}・決まらない端 {ns + ne}（始め {ns}・終わり {ne}）・完成 {sum(r['solved'] for r in rs)}・確定の間違い（状態） {sum(r['wrong'] or 0 for r in rs if r['wrong'] is not None)}")
        c = collections.Counter()
        for r in rs:
            if r["analysis"] == "failed":
                continue
            for side in ("start", "end"):
                if (r["startUncertain"] if side == "start" else eo(r)):
                    c[(side, *reason(r, side))] += 1
        closed = sum(1 for r in part if not r["startUncertain"] and not eo(r))
        if closed:
            print(f"  端は決まったが完成しない（隠れた区間のある答え）{closed}")
        for k, n in sorted(c.items(), key=lambda x: (x[0][0], -x[1])):
            print(f"  {'始め' if k[0]=='start' else '終わり'}: {k[1]}{('・' + k[2]) if k[2] else ''} {n}")
        if opt.get("per"):
            for r in rs:
                if r["startUncertain"] or eo(r) or r["analysis"] != "done":
                    print(f"    {r['name']:44s} {r['analysis']:7s} 始 {reason(r,'start') if r['startUncertain'] else '-'} 終 {reason(r,'end') if eo(r) else '-'}")
        # 案 A を端の手に直接当てた時刻と、今の方法で確かな端の時刻の差（A が決めた端だけ）
        vs = [r["ftStartVsNow"] for r in rs if r["ftStartVsNow"] is not None and not r["startUncertain"]] + [r["ftEndVsNow"] for r in rs if r["ftEndVsNow"] is not None and not r["endUncertain"]]
        if vs:
            print(f"  A と今の確かな端の差 {errstats(vs)}（符号つき: {sorted(vs)}）")
        # リアルタイムの開始・停止の時刻と、解析の確かな端の差（符号つきの中央も）
        for k, lab in (("liveVsSureStart", "開始"), ("liveVsSureEnd", "停止")):
            a = [r[k] for r in rs if r.get(k) is not None]
            if a:
                print(f"  リアルタイムの{lab} − 解析の確かな端: {errstats(a)}・符号つき中央 {pct(a,0.5)}・範囲 {min(a)}〜{max(a)}")
        # 誤差（正解のある本）
        t = [r for r in rs if r["hasTruth"] and r["analysis"] != "failed"]
        if t:
            sure_s = [r["startErr"] for r in t if not r["startUncertain"]]
            sure_e = [r["endErr"] for r in t if not r["endUncertain"]]
            print(f"  確かな端の誤差 始め {errstats(sure_s)}")
            print(f"  確かな端の誤差 終わり {errstats(sure_e)}")
            print(f"  決まらない端の解析の時刻の誤差 始め {errstats([r['startErr'] for r in t if r['startUncertain']])}・終わり {errstats([r['endErr'] for r in t if r['endUncertain']])}")
            print(f"  リアルタイムの時刻の誤差 開始 {errstats([r['liveStartErr'] for r in t])}")
            print(f"  リアルタイムの時刻の誤差 停止 {errstats([r['liveEndErr'] for r in t])}")
            print(f"  記録のタイムの誤差（決まらない端はリアルタイム） {errstats([r['recTimeErr'] for r in t])}")
            print(f"  記録の端の誤差 開始 {errstats([r['recStartErr'] for r in t])}・停止 {errstats([r['recEndErr'] for r in t])}")
