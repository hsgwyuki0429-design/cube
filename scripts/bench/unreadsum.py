#!/usr/bin/env python3
# 読めないマスを別の読み方で読む: unreadCells の UNREAD_OUT（JSON）から docs/history.md の表を作る。
# python3 unreadsum.py <joined.json> [時間を測り直した unreadCells の UNREAD_OUT（1 本だけ・ほかに何も走らせずに）]
import json, sys

d = json.load(open(sys.argv[1]))
tm = json.load(open(sys.argv[2])) if len(sys.argv) > 2 else None
G = ["orig", "5000k", "2500k", "1500k"]
GN = {"orig": "原画質", "5000k": "5Mbps", "2500k": "2.5Mbps", "1500k": "1.5Mbps"}
COLORS = ["白", "赤", "緑", "黄", "橙", "青"]
S = {g: d["groups"][g]["s"] for g in G}
MS = {g: d["groups"][g]["ms"] for g in G}
pct = lambda a, b: f"{100 * a / b:.0f}%" if b else "-"
pct1 = lambda a, b: f"{100 * a / b:.1f}%" if b else "-"
n = lambda v: v["ok"] + v["bad"] + v["unk"]
prec = lambda v: pct1(v["ok"], v["ok"] + v["bad"])
join = lambda xs: "・".join(xs)
cn = lambda v: "`" + v.replace("|", "\\|") + "`"  # 表の中の読み方の名前（| を逃がす）

print("**1 指の判定（色ごと。場所が合っているマス = 組み立てた面の中・画像の中・回している層でない。値は 原画質・5・2.5・1.5Mbps）**\n")
print("| 正解の色 | マス | 指と判定（今） | そのうち ID が正しく読めていた | L30: 指と判定 | L30: そのうち読めていた | 指で ID が読めていないマスのうち L30 で指でなくなった | fix16: 指と判定 | fix16: 指で読めていないうち外れた |")
print("|---|---|---|---|---|---|---|---|---|")
for i, c in enumerate(COLORS):
    cs = [S[g]["colors"][i] for g in G]
    print(
        f"| {c} | {sum(x['cells'] for x in cs)} | {join(pct(x['skin'], x['cells']) for x in cs)} | {join(pct(x['skinRead'], x['skin']) for x in cs)} | "
        f"{join(pct(x['fix']['L30']['skin'], x['fix']['L30']['n']) for x in cs)} | {join(pct(x['fix']['L30']['skinRead'], x['fix']['L30']['skin']) for x in cs)} | "
        f"{join(pct(x['fix']['L30']['dropUnread'], x['skinUnread']) for x in cs)} | {join(pct(x['fix']['fix16']['skin'], x['fix']['fix16']['n']) for x in cs)} | "
        f"{join(pct(x['fix']['fix16']['dropUnread'], x['skinUnread']) for x in cs)} |"
    )
print()
print("**色ごとの読めた割合（場所が合っているマスのうち、面に ID がある・今の読み方（base）で正しく読めた・別の読み方で正しく読めた。原画質・5・2.5・1.5Mbps）**\n")
RD = ["base", "luma", "g", "sh5", "sh5|g|luma"]
print("| 正解の色 | 面に ID | " + " | ".join(cn(r) for r in RD) + " |")
print("|---|---|" + "---|" * len(RD))
for i, c in enumerate(COLORS):
    cs = [S[g]["colors"][i] for g in G]
    print(f"| {c} | {join(pct(x['withId'], x['cells']) for x in cs)} | " + " | ".join(join(pct(S[g]['vars'][r]['colorRead'][i], S[g]['colors'][i]['cells']) for g in G) for r in RD) + " |")
print()
print("**2 理由（L30 で「指（判定の間違い）」を分けた。1 フレームあたりのマスと割合）**\n")
WHY = ["指", "指（判定の間違い）", "回している層", "ぶれ・圧縮など", "速い動き", "今の読み方で読めた"]
print("| 画質 | 面ありのフレーム | ID のないマス/フレーム | " + " | ".join(WHY) + " |")
print("|---|---|---|" + "---|" * len(WHY))
for g in G:
    s = S[g]
    print(f"| {GN[g]} | {s['frames']} | {s['target'] / s['frames']:.2f} | " + " | ".join(f"{s['why'].get(w, 0) / s['frames']:.2f}（{pct(s['why'].get(w, 0), s['target'])}）" for w in WHY) + " |")
print()
VS = ["r", "g", "b", "luma", "best", "sh2", "sh3", "sh5", "anP", "anA", "best+sh3", "best+anP", "sh3+anP", "g|luma", "sh5|g", "sh5|luma", "sh5|g|luma", "sh3|g|luma", "base|g|luma|sh5|b", "r|g|b|luma|sh2|sh3|sh5|anP|anA"]
def ms_of(name, ms):
    return sum(ms[m][0] / ms[m][1] for m in name.split("|"))
print("**3 救えたマス（今の読み方で読めない、面の中の ID のないマス）: 1 フレームあたり・正しさ（判定できたものの中で）。化け = 面に ID があり今の読み方で読めたマスで違う ID になった 1 フレームあたり**\n")
print("| 読み方 | " + " | ".join(GN[g] for g in G) + " | 化け（4 画質） | 面に ID のあるマスで読んだ ID の正しさ | ms/マス（負荷あり" + ("・1 本だけ" if tm else "") + "） |")
print("|---|" + "---|" * len(G) + "---|---|---|")
for v in VS:
    xs = [S[g]["vars"][v] for g in G]
    bake = join(f"{x['bake'] / S[g]['frames']:.3f}" for x, g in zip(xs, G))
    w = {"ok": sum(x["wrongOnRead"]["ok"] for x in xs), "bad": sum(x["wrongOnRead"]["bad"] for x in xs), "unk": 0}
    msl = sum(ms_of(v, MS[g]) for g in G) / 4
    mst = f"・{ms_of(v, tm['groups']['5000k']['ms']):.2f}" if tm else ""
    print(f"| {cn(v)} | " + " | ".join(f"{n(x['gain']) / S[g]['frames']:.3f}・{prec(x['gain'])}" for x, g in zip(xs, G)) + f" | {bake} | {prec(w)} | {msl:.2f}{mst} |")
print()
print("**4 理由ごとの救えたマス（1 フレームあたり・正しさ。原画質・5・2.5・1.5Mbps）**\n")
KV = ["g", "luma", "sh5", "sh5|g", "sh5|g|luma", "base|g|luma|sh5|b"]
WH = ["指", "指（判定の間違い）", "回している層", "ぶれ・圧縮など", "速い動き"]
print("| 読み方 | " + " | ".join(WH) + " |")
print("|---|" + "---|" * len(WH))
for v in KV:
    cells = []
    for w in WH:
        parts = []
        for g in G:
            x = S[g]["vars"][v]["gainBy"].get(w)
            parts.append(f"{n(x) / S[g]['frames']:.3f}・{prec(x)}" if x else "0")
        cells.append(" / ".join(parts))
    print(f"| {cn(v)} | " + " | ".join(cells) + " |")
print()
print("**5 救えたマスの間違い（4 画質の合計）: ±300ms に広げると正解と合う・同じ色（同じ面の別のステッカー）**\n")
for v in KV:
    xs = [S[g]["vars"][v] for g in G]
    print(f"- {v}: 間違い {sum(x['gain']['bad'] for x in xs)}（±300ms で合う {sum(x['badNear'] for x in xs)}・同じ色 {sum(x['badSame'] for x in xs)}）/ 救えた {sum(n(x['gain']) for x in xs)}")
print()
print("**救えたマス（正しい）の正解の色（1 フレームあたり。" + "・".join(COLORS) + "）**\n")
for v in KV:
    print(f"- {v}: " + " / ".join(GN[g] + " " + "・".join(f"{x / S[g]['frames']:.3f}" for x in S[g]["vars"][v]["gainColor"]) for g in G))
print()
print("**回している層を除いた救えたマス（1 フレームあたり・正しさ）**\n")
for v in KV:
    out = []
    for g in G:
        x = S[g]["vars"][v]
        L = x["gainBy"].get("回している層", {"ok": 0, "bad": 0, "unk": 0})
        ok, bad, tot = x["gain"]["ok"] - L["ok"], x["gain"]["bad"] - L["bad"], n(x["gain"]) - n(L)
        out.append(f"{GN[g]} {tot / S[g]['frames']:.3f}・{pct1(ok, ok + bad)}")
    print(f"- {v}: " + "、".join(out))
print()
print("向きの出どころ（対象のマス。なし・動き・勾配）: " + "、".join(f"{GN[g]} " + "・".join(pct(x, S[g]['target']) for x in S[g]['src']) for g in G))
