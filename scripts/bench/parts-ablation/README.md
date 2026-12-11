# 部品の棚卸し: 認識の部品を 1 つずつ外して測る（docs/parts.md の「外して測る」）

パスは計測した環境のまま（`/home/user/bench` = bench-2 の材料・`/home/user/real/real-2026-12` = 実機の書き出し・`/home/user/wt-abl` = 固定した版の worktree・
`/home/user/audit` = 出力）。別の所で流すときは先頭の変数を直す。

1. `material.sh`: bench-2 の材料を作る（`scripts/bench/README.md` の手順: 原画質の精密解析 `full.sh`・始まりの状態・正解 `buildTruth`・1.5Mbps の切り出し s0〜s2・
   15fps のライブと `timerEdges` の止めた時刻）。`material2.sh` は 5046〜5049 のライブと止めた時刻だけやり直して `queue.sh` へ
2. `queue.sh`: sha256 の確かめ（`crop1500.sha256`・`hist-ts.sha256`）→ cam2 の正解（001714）→ ラベルごとに `abl.sh` と `rc.sh`
3. `abl.sh <ラベル> '<REAL_REFINE_CFG>' [REAL_REFINE_GATE]`: 33 本（原画質 7・1.5Mbps 21・実機 5）を 1 本ずつ別のプロセスで realVideo に通す
   （`REAL_METHODS=old REAL_METHODS_REUSE=1`: 本体の流れ `Refiner.result` の行）
4. `rc.sh <ラベル>`: refinerCompare で正解と比べる（実機は cam2 の正解のある 001714 だけ）
5. `python3 ablsum.py base ラベル…`（base = 外さない）: 表（原画質・1.5Mbps・計・実機）と本ごとの違い
6. `reach.mjs src`: 入口（main・worker）から import でたどれないファイル（docs/parts.md の 4）

長い計測は `setsid bash queue.sh &` で切り離す（1 ラベル 1 時間ほど）。
