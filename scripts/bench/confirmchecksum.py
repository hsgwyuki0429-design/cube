#!/usr/bin/env python3
# confirmCheck の比べのまとめ（tests/debug/confirmCheck.debug.test.ts の CC_OUT の行）。
#   python3 confirmchecksum.py cc.jsonl [cc2.jsonl …]
# 方法ごとの合計（完成・確定の間違い まとめた形 / 状態・直った間違い・推定になった正しい手・done / 一部推定 / 速報値・端が old と違う本）と、
# old と記録の状態・端の時刻・完成が違う本の一覧
import json
import sys
from collections import defaultdict

rows = []
for p in sys.argv[1:]:
    for line in open(p):
        line = line.strip()
        if line:
            rows.append(json.loads(line))

by = defaultdict(dict)
for r in rows:
    by[r["name"]][r["method"]] = r
methods = []
for r in rows:
    if r["method"] not in methods:
        methods.append(r["method"])

print("方法 | 本 | 完成 | 正解と比べた本 | 確定の間違い まとめた形 | 状態 | 直った | 推定になった正しい手 | 確定で正しい手 | 推定にした手 | done | 一部推定 | 速報値 | 端が old と違う")
for m in methods:
    rs = [by[n][m] for n in by if m in by[n]]
    # 正解と比べられるのは完成した本だけ（完成しなかった本の間違いは -1）
    t = [r for r in rs if r.get("truth") and r["solved"] and r["sure"] >= 0]
    a = defaultdict(int)
    for r in rs:
        a[r["analysis"]] += 1
    diff = sum(1 for r in rs if not r.get("edgesSame", True))
    print(
        f"{m} | {len(rs)} | {sum(r['solved'] for r in rs)} | {len(t)} | {sum(r['sure'] for r in t)} | {sum(r['state'] for r in t)}"
        f" | {sum(r.get('fixed', 0) for r in t)} | {sum(r.get('demoted', 0) for r in t)} | {sum(r.get('okConfirmed', 0) for r in t)} | {sum(r.get('confirmChecked', 0) for r in rs)}"
        f" | {a['done']} | {a['partial']} | {a['failed']} | {diff}"
    )

print()
print("old と違う本（記録の状態・完成・端の時刻）")
for n in sorted(by):
    o = by[n].get("old")
    if not o:
        continue
    for m, r in by[n].items():
        if m == "old":
            continue
        if r["analysis"] != o["analysis"] or r["solved"] != o["solved"] or not r.get("edgesSame", True):
            print(f"  {n} {m}: {o['analysis']} → {r['analysis']}・完成 {o['solved']} → {r['solved']}・端 {o['start']}–{o['end']} → {r['start']}–{r['end']}")

print()
print("確かめで推定にした手のある本（old の確定の間違い → この方法）")
for n in sorted(by):
    o = by[n].get("old")
    for m, r in by[n].items():
        if m == "old" or not r.get("confirmChecked"):
            continue
        tr = "正解あり" if r.get("truth") else "正解なし"
        ow = f"{o['sure']}/{o['state']}" if o and r.get("truth") else "-"
        print(f"  {n} {m}: {r['used']}・{r['stage']}・推定にした {r['confirmChecked']}・{tr}・間違い {ow} → {r['sure']}/{r['state']}・推定になった正しい手 {r.get('demoted', 0)}")
