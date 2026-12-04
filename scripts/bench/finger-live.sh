#!/bin/bash
# 指の判定の案ごとのライブの読み（docs/history.md の「指の判定を直す」）: live.sh と同じ条件で、認識だけ（REAL_REFINE=0。正解は live.sh の fps 0 が作った
# $BENCH/live/ref-<動画>.json）を、案 <now|A|B|C> の設定（REAL_LIVE の arucoFinger）で $BENCH/finger-<案>/live/<動画>-<fps>.json に。
# 35 通りは replay35.sh を BENCH=$BENCH/finger-<案> で（ref はリンク）。並べてよい（時間は測らない）。WT は測る版の worktree
#   finger-live.sh <案> <動画> <fps>
BENCH=${BENCH:-/home/user/bench}; WT=${WT:-.}
rule=$1; n=$2; fps=$3; v=$(ls $BENCH/videos/${n}.*)
out=$BENCH/finger-$rule/live; mkdir -p $out
ln -sf $BENCH/live/ref-$n.json $out/ref-$n.json
case $n in
  IMG_4970|IMG_4971) extra="REAL_END=solved";;
  IMG_4972) extra="REAL_START=scan REAL_SOLVE_FROM=11.4 REAL_END=solved";;
  IMG_5046) extra="REAL_START_FILE=$BENCH/start/IMG_5046.json REAL_FROM=10.10 REAL_SOLVE_FROM=12.88 REAL_END=solved";;
  IMG_5047) extra="REAL_START_FILE=$BENCH/start/IMG_5047.json REAL_FROM=10.33 REAL_SOLVE_FROM=14.62 REAL_END=solved";;
  IMG_5048) extra="REAL_START_FILE=$BENCH/start/IMG_5048.json REAL_FROM=14.35 REAL_SOLVE_FROM=21.04 REAL_END=solved";;
  IMG_5049) extra="REAL_START_FILE=$BENCH/start/IMG_5049.json REAL_FROM=4.21 REAL_SOLVE_FROM=12.79 REAL_END=solved";;
esac
f=""; [ "$fps" != 0 ] && f="REAL_FPS=$fps"
cfg='{}'; [ "$rule" != now ] && cfg="{\"arucoFinger\":\"$rule\"}"
cd $WT && env $extra $f REAL_REFINE=0 REAL_LIVE="$cfg" REAL_VIDEO=$v REAL_REF=$BENCH/live/ref-$n.json REAL_READINGS=$out/${n}-${fps}.json \
  npx vitest run -c vitest.debug.config.ts tests/debug/realVideo.debug.test.ts --silent=false > $out/${n}-${fps}.log 2>&1
