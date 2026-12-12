#!/usr/bin/env python3
# 偽の確定の出どころの表（tests/debug/falseConfirm.debug.test.ts の FC_OUT）。引数: 行のファイル（いくつでも）
# 1 手ごとに 1 つの出どころ（上から先に当てはまったもの）:
#   正解が怪しい（truthWeak）> 止めた時刻の解き直し（stop）> 届かず補った（finishDeep・forward）> 答えの方法と、meet・bridge は
#   つないだ所のどちら側か（2 回目は「2 回目」）と、その側の探索が見失っていたか（後ろ向き側・またぐ = 後ろ向き、前向き側 = 前向き）
import json
import sys
from collections import defaultdict

rows = [json.loads(l) for f in sys.argv[1:] for l in open(f)]
videos = [r for r in rows if r.get("video")]
moves = [r for r in rows if not r.get("video")]


def source(m):
    if m["truthWeak"]:
        return "正解が怪しい"
    how = m["how"]
    if how == "stop":
        return "止めた時刻の解き直し"
    if how in ("finishDeep", "forward"):
        return f"届かず補った（{how}）"
    deep = how.startswith("deep-")
    base = how[5:] if deep else how
    pre = "2 回目・" if deep else ""
    if base in ("meet", "bridge") and m["side"]:
        if m["side"] == "head":
            return f"{pre}{base}・前向き側・{'見失い' if m['fLost'] else '見失いなし'}"
        return f"{pre}{base}・後ろ向き側{'（またぐ）' if m['side'] == 'join' else ''}・{'見失い' if m['bLost'] else '見失いなし'}"
    return f"{pre}{base}"


counted = [v for v in videos if v["truth"] and v["solved"] and not v["startDiff"]]
print(f"本: {len(videos)}・数えた（正解あり・完成・始まりが正解と同じ）{len(counted)}・"
      f"確定の間違い まとめた形 {sum(v['sure'] for v in counted)}・状態 {sum(v['state'] for v in counted)}")
print("数えない本: " + "・".join(f"{v['name']}（{'正解なし' if not v['truth'] else '完成しない' if not v['solved'] else '始まり違い'}）" for v in videos if v not in counted))
print()
for measure in ("sure", "state"):
    ms = [m for m in moves if m["measure"] == measure]
    tot = len(ms)
    if not tot:
        continue
    print(f"## {'まとめた形' if measure == 'sure' else '状態で照らす'}（{tot} 手）")
    by = defaultdict(list)
    for m in ms:
        by[source(m)].append(m)
    print("| 出どころ | 手 | 割合 | 本 | 端 1 秒 | 前向きと後ろ向きが一致 | 前向きの最良が正解の道 | 往復 |")
    print("|---|---|---|---|---|---|---|---|")
    for k, l in sorted(by.items(), key=lambda x: -len(x[1])):
        n = len(l)
        vids = len({m["name"] for m in l})
        c = lambda key: sum(1 for m in l if m[key])
        print(f"| {k} | {n} | {100 * n / tot:.0f}% | {vids} | {c('edge')} | {c('fbAgree')} | {c('fTruth')} | {c('roundtrip')} |")
    # 本ごと
    print()
    per = defaultdict(int)
    for m in ms:
        per[m["name"]] += 1
    print("本ごと（多い順）: " + "・".join(f"{n} {c}" for n, c in sorted(per.items(), key=lambda x: -x[1])))
    print()
