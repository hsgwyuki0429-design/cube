#!/bin/bash
# 指の判定の案ごとに実機の書き出し（$REAL の *.mp4）を REAL_VIDEO= で（書き出しの条件のまま。精密解析の設定に REAL_REFINE_CFG の arucoFinger を足す）。
# 結果は $BENCH/finger-real/<案>/<名前>.ref.json・.log。1 本ずつ別のプロセスで続けて（ほかの重い処理なし）。WT は測る版の worktree
#   finger-real.sh <案 …>
BENCH=${BENCH:-/home/user/bench}; WT=${WT:-.}; REAL=${REAL:-/home/user/real/real-2026-12}
for rule in "$@"; do
  out=$BENCH/finger-real/$rule; mkdir -p $out
  cfg='{}'; [ "$rule" != now ] && cfg="{\"arucoFinger\":\"$rule\"}"
  for v in $REAL/cubevision-*.mp4; do
    nm=$(basename $v .mp4)
    [ -f $out/$nm.ref.json ] && continue
    (cd $WT && REAL_REFINE_CFG="$cfg" REAL_VIDEO=$v REAL_REF=$out/$nm.ref.json /usr/bin/time -v npx vitest run -c vitest.debug.config.ts tests/debug/realVideo.debug.test.ts --silent=false > $out/$nm.log 2>&1)
  done
done
