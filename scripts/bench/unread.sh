#!/bin/bash
# 読めないマスを別の読み方で読む（docs/history.md の「読めないマスを別の読み方で読む」）: 精密解析（本体の条件: 止まったフレームを飛ばす。ライブは省く）を通し、
# 組み立てた面のマスごとに指の判定・直接読めた ID・読み方ごとの結果（tests/debug/lib/unreadTap.ts）を $BENCH/$OUT/<名前>.unread.json に、
# 指と判定したマスの切り抜きを $BENCH/$OUT/crops に。<動画> <orig|5000k|2500k|1500k>。WT は測る版の worktree
BENCH=${BENCH:-/home/user/bench}; WT=${WT:-.}; OUT=${OUT:-unread}
cd $WT && mkdir -p $BENCH/$OUT
n=$1; q=$2
if [ "$q" = orig ]; then v=$(ls $BENCH/videos/${n}.*); else v=$BENCH/enc/${n}_${q}.mp4; fi
case $n in
  IMG_5046) extra="REAL_FROM=10.10 REAL_SOLVE_FROM=12.88";;
  IMG_5047) extra="REAL_FROM=10.33 REAL_SOLVE_FROM=14.62";;
  IMG_5048) extra="REAL_FROM=14.35 REAL_SOLVE_FROM=21.04";;
  IMG_5049) extra="REAL_FROM=4.21 REAL_SOLVE_FROM=12.79";;
esac
env $extra REAL_START_FILE=$BENCH/start/${n}.json REAL_VIDEO=$v REAL_STILL=1 REAL_NOLIVE=1 REAL_END=solved REAL_UNREAD=$BENCH/$OUT/${n}_${q}.unread.json \
  REAL_UNREAD_CROPS=${CROPS-$BENCH/$OUT/crops} REAL_UNREAD_NAME=${n}_${q} \
  npx vitest run -c vitest.debug.config.ts tests/debug/realVideo.debug.test.ts --silent=false > $BENCH/$OUT/${n}_${q}.log 2>&1
