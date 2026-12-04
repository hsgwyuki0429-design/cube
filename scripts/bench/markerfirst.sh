#!/bin/bash
# マーカーを先に読む M1（docs/history.md の「マーカーを先に読む: 伸びしろ」）: ライブ（全フレーム）と精密解析（本体の条件: 止まったフレームを飛ばす）を
# 1 回で通し、認識の各段の記録（REAL_FUNNEL）を $BENCH/mf に。<動画> <orig|5000k|2500k|1500k>。WT は測る版の worktree
BENCH=${BENCH:-/home/user/bench}; WT=${WT:-.}
cd $WT && mkdir -p $BENCH/mf
n=$1; q=$2
if [ "$q" = orig ]; then v=$(ls $BENCH/videos/${n}.*); else v=$BENCH/enc/${n}_${q}.mp4; fi
case $n in
  IMG_5046) extra="REAL_FROM=10.10 REAL_SOLVE_FROM=12.88";;
  IMG_5047) extra="REAL_FROM=10.33 REAL_SOLVE_FROM=14.62";;
  IMG_5048) extra="REAL_FROM=14.35 REAL_SOLVE_FROM=21.04";;
  IMG_5049) extra="REAL_FROM=4.21 REAL_SOLVE_FROM=12.79";;
esac
env $extra REAL_START_FILE=$BENCH/start/${n}.json REAL_VIDEO=$v REAL_STILL=1 REAL_END=solved REAL_FUNNEL=$BENCH/mf/${n}_${q}.funnel.json \
  npx vitest run -c vitest.debug.config.ts tests/debug/realVideo.debug.test.ts --silent=false > $BENCH/mf/${n}_${q}.log 2>&1
