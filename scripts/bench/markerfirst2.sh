#!/bin/bash
# マーカーを先に読む M2（docs/history.md の「マーカーを先に読む: 試作の上限」）: ライブ（全フレーム）と精密解析（本体の条件: 止まったフレームを飛ばす）を
# 1 回で通し、面を使わずに部品（src/aruco/markerFirst.ts）を動かした記録（REAL_MF2）を $BENCH/mf2 に。<動画> <orig|5000k|2500k|1500k>。
# WT は測る版の worktree。REAL_MF2_OPTS で部品の設定、OUT で出力のフォルダ名
BENCH=${BENCH:-/home/user/bench}; WT=${WT:-.}; OUT=${OUT:-mf2}
cd $WT && mkdir -p $BENCH/$OUT
n=$1; q=$2
if [ "$q" = orig ]; then v=$(ls $BENCH/videos/${n}.*); else v=$BENCH/enc/${n}_${q}.mp4; fi
case $n in
  IMG_5046) extra="REAL_FROM=10.10 REAL_SOLVE_FROM=12.88";;
  IMG_5047) extra="REAL_FROM=10.33 REAL_SOLVE_FROM=14.62";;
  IMG_5048) extra="REAL_FROM=14.35 REAL_SOLVE_FROM=21.04";;
  IMG_5049) extra="REAL_FROM=4.21 REAL_SOLVE_FROM=12.79";;
esac
env $extra REAL_START_FILE=$BENCH/start/${n}.json REAL_VIDEO=$v REAL_STILL=1 REAL_END=solved REAL_MF2=$BENCH/$OUT/${n}_${q}.mf2.json \
  npx vitest run -c vitest.debug.config.ts tests/debug/realVideo.debug.test.ts --silent=false > $BENCH/$OUT/${n}_${q}.log 2>&1
