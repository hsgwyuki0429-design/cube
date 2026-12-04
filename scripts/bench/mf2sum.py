#!/usr/bin/env python3
# マーカーを先に読む M2: markerFirst2.debug.test.ts の MF2_OUT（JSON）を docs/history.md の表（Markdown）に。
#   python3 mf2sum.py out.json [変種=v0] [設定=精密解析]
import json
import sys

d = json.load(open(sys.argv[1]))
var = sys.argv[2] if len(sys.argv) > 2 else "v0"
tag = sys.argv[3] if len(sys.argv) > 3 else "精密解析"
CONDS = ["orig", "5000k", "2500k", "1500k"]
NAME = {"orig": "原画質", "5000k": "5Mbps", "2500k": "2.5Mbps", "1500k": "1.5Mbps"}


def pct(a, b):
    return f"{a / b * 100:.1f}%" if b else "-"


def vc(x, frames):
    n = x["ok"] + x["bad"] + x["unk"]
    return f"{n / frames:.2f}・{pct(x['ok'], x['ok'] + x['bad'])}" if frames else "-"


rows = [(c, d["groups"].get(f"{c}:{tag}")) for c in CONDS]
rows = [(c, g) for c, g in rows if g and var in g["vars"]]

print(f"### {tag}・{var}\n")
print("**a 姿勢・b マスの当て方**\n")
print("| 材料 | a 後 中央・90%（px） | a 前の姿勢のまま | a 2 枚 / 3 枚以上 | 姿勢が出なかった（面あり） | b 前 マス・中の位置 | b 後 マス・中の位置 |")
print("|---|---|---|---|---|---|---|")
for c, g in rows:
    v = g["vars"][var]
    a, a0, by, b = v["a"], v["a0"], v["aBy"], v["b"]
    byS = " / ".join(f"{by[k][0]:.1f}・{by[k][1]:.1f}" if k in by else "-" for k in ["2", "3+"])
    print(f"| {NAME[c]} | {a[0]:.1f}・{a[1]:.1f} | {a0[0]:.1f}・{a0[1]:.1f} | {byS} | {pct(v['aNo'], v['fRan'])} | {pct(b[1], b[0])}・{pct(b[2], b[0])} | {pct(b[4], b[3])}・{pct(b[5], b[3])} |")
print("\n**c 増えた ID（1 フレームあたりステッカー・正しい割合。前 → 後 = 外す確かめの前 → 後）**\n")
print("| 材料 | 面 0（部品が動いた） | 面 0: 当てた 前 → 後 | 面 0: 読んだ 前 → 後 | 面ができなかったものだけ: 当てた・読んだ（後） | 面あり: 捨てたマーカー 前 → 後 | 面あり: ID のないマスを読んだ 前 → 後 | 基準（面の組み立ての ID） |")
print("|---|---|---|---|---|---|---|---|")
for c, g in rows:
    v = g["vars"][var]
    z, u, f = g["zero"], g["unbuilt"], g["face"]
    print(
        f"| {NAME[c]} | {z}（{pct(v['zRan'], z)}） | {vc(v['zPlacedB'], z)} → {vc(v['zPlacedA'], z)} | {vc(v['zReadB'], z)} → {vc(v['zReadA'], z)} | {vc(v['zUnbuiltPlacedA'], u)}・{vc(v['zUnbuiltReadA'], u)} | {vc(v['fDropB'], f)} → {vc(v['fDropA'], f)} | {vc(v['fReadB'], f)} → {vc(v['fReadA'], f)} | {pct(g['faceV']['ok'], g['faceV']['ok'] + g['faceV']['bad'])} |"
    )
print("\n**e・f**\n")
print("| 材料 | e 面 0 のうち 3 枚以上の置き場所が決まった（全部正しい） | 面ができなかったものだけ | f ms 中央・99%（面 0 / 面あり） |")
print("|---|---|---|---|")
for c, g in rows:
    v = g["vars"][var]
    print(f"| {NAME[c]} | {pct(v['z3'], g['zero'])}（{pct(v['z3ok'], g['zero'])}） | {pct(v['z3Unbuilt'], g['unbuilt'])} | {v['msZ'][0]:.1f}・{v['msZ'][1]:.1f} / {v['msF'][0]:.1f}・{v['msF'][1]:.1f} |")
print("\n**外した理由ごとの正しさ（面 0。最後の姿勢でいちばん近いマス）**\n")
keys = ["gate", "kind", "orient", "center", "dup", "outlier", "few"]
print("| 材料 | " + " | ".join(keys) + " |")
print("|---|" + "---|" * len(keys))
for c, g in rows:
    v = g["vars"][var]
    print(f"| {NAME[c]} | " + " | ".join(vc(v["whyV"][k], g["zero"]) if k in v["whyV"] else "-" for k in keys) + " |")
print("\n**面 0 の当てたステッカー（後）の正しさ: 姿勢に使ったステッカーの数・前の姿勢**\n")
for c, g in rows:
    v = g["vars"][var]
    print(f"- {NAME[c]}: " + "、".join(f"{k} {vc(x, g['zero'])}" for k, x in sorted(v["zBy"].items())))
print("\n**d 面の中の ID のないマス**\n")
for c, g in rows:
    n = g["dCells"]
    parts = "・".join(f"{k} {pct(x, n)}" for k, x in sorted(g["d"].items(), key=lambda kv: -kv[1]))
    print(f"- {NAME[c]}（{n / g['face']:.2f}/フレーム）: {parts}。部品の格子で読めた {vc(g['dOurs'], g['face'])}・広く探して {vc(g['dWide'], g['face'])}")
