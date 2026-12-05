#!/bin/bash
# タイムの端の棚卸し（実機の書き出し）: フォルダの書き出しを 1 本ずつ realVideo に通し、REAL_EDGES_OUT に端ごとの行を（案は VARIANTS）。
#   WT=<版の worktree> VARIANTS=base,A bash edges-real.sh <出力フォルダ> <書き出しのフォルダ>...
WT=${WT:-.}; OUT=$1; shift; mkdir -p $OUT/log
(cd $WT && git rev-parse --short HEAD) > $OUT/ver
for d in "$@"; do for v in $d/cubevision-*.mp4; do
  nm=$(basename $v .mp4)
  grep -q "\"name\":\"$nm\"" $OUT/rows.jsonl 2>/dev/null && continue
  (cd $WT && REAL_VIDEO=$v REAL_NAME=$nm REAL_EDGES_OUT=$OUT/rows.jsonl REAL_EDGE_VARIANTS=${VARIANTS:-base,A} \
    npx vitest run -c vitest.debug.config.ts tests/debug/realVideo.debug.test.ts --silent=false > $OUT/log/$nm.log 2>&1)
  echo "$nm $(date +%T)" >> $OUT/progress
done; done
echo alldone >> $OUT/progress
