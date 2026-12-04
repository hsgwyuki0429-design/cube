#!/bin/bash
# 指の判定の見間違いを直す案（docs/history.md の「指の判定の見間違いを直すと」）: realVideo の REAL_SKIN（base = 今の判定）で通し、
# ID なし追跡が引き継いだ ID（REAL_CARRY）と結果を $BENCH/skin/<案>/ に。WT は測る版の worktree。
#   skin.sh live <案> <動画> <fps>   ライブ（liveReplay の 35 通りの読み。正解は $BENCH/live/ref-<動画>.json: base の fps 0 で作る。ほかはそれを読む）
#   skin.sh refine <案> <動画> <orig|5000k|2500k|1500k>   精密解析（本体の条件: 止まったフレームを飛ばす。ライブは省く）
BENCH=${BENCH:-/home/user/bench}; WT=${WT:-.}
cd $WT
mode=$1; sk=$2; n=$3; x=$4
o=$BENCH/skin/$sk; mkdir -p $o/live $o/refine $BENCH/live
skin=""; [ "$sk" != base ] && skin="REAL_SKIN=$sk"
case $n in
  IMG_4970|IMG_4971) extra="REAL_END=solved";;
  IMG_4972) extra="REAL_START=scan REAL_SOLVE_FROM=11.4 REAL_END=solved";;
  IMG_5046) extra="REAL_START_FILE=$BENCH/start/IMG_5046.json REAL_FROM=10.10 REAL_SOLVE_FROM=12.88 REAL_END=solved";;
  IMG_5047) extra="REAL_START_FILE=$BENCH/start/IMG_5047.json REAL_FROM=10.33 REAL_SOLVE_FROM=14.62 REAL_END=solved";;
  IMG_5048) extra="REAL_START_FILE=$BENCH/start/IMG_5048.json REAL_FROM=14.35 REAL_SOLVE_FROM=21.04 REAL_END=solved";;
  IMG_5049) extra="REAL_START_FILE=$BENCH/start/IMG_5049.json REAL_FROM=4.21 REAL_SOLVE_FROM=12.79 REAL_END=solved";;
esac
if [ "$mode" = live ]; then
  v=$(ls $BENCH/videos/${n}.*)
  ref=$BENCH/live/ref-${n}.json
  if [ "$sk" = base ] && [ "$x" = 0 ]; then rf=""; else rf="REAL_REFINE=0"; fi
  f=""; [ "$x" != 0 ] && f="REAL_FPS=$x"
  env $extra $skin $rf $f REAL_VIDEO=$v REAL_REF=$ref REAL_READINGS=$o/live/${n}-${x}.json REAL_CARRY=$o/live/${n}-${x}.carry.json \
    npx vitest run -c vitest.debug.config.ts tests/debug/realVideo.debug.test.ts --silent=false > $o/live/${n}-${x}.log 2>&1
else
  if [ "$x" = orig ]; then v=$(ls $BENCH/videos/${n}.*); else v=$BENCH/enc/${n}_${x}.mp4; fi
  env $extra $skin REAL_VIDEO=$v REAL_STILL=1 REAL_NOLIVE=1 REAL_REF=$o/refine/${n}_${x}.ref.json REAL_CARRY=$o/refine/${n}_${x}.carry.json \
    npx vitest run -c vitest.debug.config.ts tests/debug/realVideo.debug.test.ts --silent=false > $o/refine/${n}_${x}.log 2>&1
fi
