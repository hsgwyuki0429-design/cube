#!/bin/bash
# 部品の棚卸しの材料（bench-2 の作り方のまま）。WT=/home/user/wt-audit
set -x
export BENCH=/home/user/bench WT=/home/user/wt-audit
S=$WT/scripts/bench
cd $WT
for n in IMG_4971 IMG_4972 IMG_5046 IMG_5047 IMG_5048 IMG_5049; do echo $n; done | xargs -P 3 -I{} bash $S/full.sh {}
echo full-done
node --experimental-strip-types $S/startfiles.mjs IMG_5046 IMG_5047 IMG_5048 IMG_5049 > $BENCH/startfiles.log 2>&1
BT_DIR=$BENCH/dump BT_REF=$BENCH/bm BT_OUT=$BENCH/truth npx vitest run -c vitest.debug.config.ts tests/debug/buildTruth.debug.test.ts --silent=false > $BENCH/truth.log 2>&1
echo truth-done
for n in IMG_4970 IMG_4971 IMG_4972 IMG_5046 IMG_5047 IMG_5048 IMG_5049; do for k in 0 1 2; do echo "$n $k"; done; done | xargs -P 4 -L 1 bash -c 'bash '$S'/crop-build.sh enc $0 full 1500 $1'
echo enc-done
mkdir -p $BENCH/rv
live() {
  n=$1; v=$(ls $BENCH/videos/${n}.*)
  case $n in
    IMG_4970|IMG_4971) extra="REAL_END=solved";;
    IMG_4972) extra="REAL_START=scan REAL_SOLVE_FROM=11.4 REAL_END=solved";;
    IMG_5046) extra="REAL_START_FILE=$BENCH/start/IMG_5046.json REAL_FROM=10.10 REAL_SOLVE_FROM=12.88 REAL_END=solved";;
    IMG_5047) extra="REAL_START_FILE=$BENCH/start/IMG_5047.json REAL_FROM=10.33 REAL_SOLVE_FROM=14.62 REAL_END=solved";;
    IMG_5048) extra="REAL_START_FILE=$BENCH/start/IMG_5048.json REAL_FROM=14.35 REAL_SOLVE_FROM=21.04 REAL_END=solved";;
    IMG_5049) extra="REAL_START_FILE=$BENCH/start/IMG_5049.json REAL_FROM=4.21 REAL_SOLVE_FROM=12.79 REAL_END=solved";;
  esac
  ln -sf $BENCH/bm/$n.ref.json $BENCH/rv/ref-$n.json
  env $extra REAL_FPS=15 REAL_REFINE=0 REAL_VIDEO=$v REAL_REF=$BENCH/bm/$n.ref.json REAL_READINGS=$BENCH/rv/read-$n-15.json \
    npx vitest run -c vitest.debug.config.ts tests/debug/realVideo.debug.test.ts --silent=false > $BENCH/rv/$n-15.log 2>&1
}
export -f live
for n in IMG_4970 IMG_4971 IMG_4972 IMG_5046 IMG_5047 IMG_5048 IMG_5049; do echo $n; done | xargs -P 3 -I{} bash -c 'live {}'
TE_DIR=$BENCH/rv TE_SETS="IMG_4970:15:0,IMG_4971:15:0,IMG_4972:15:0,IMG_5046:15:10.10,IMG_5047:15:10.33,IMG_5048:15:14.35,IMG_5049:15:4.21" TE_STOPS_OUT=$BENCH/rv/stops.jsonl \
  npx vitest run -c vitest.debug.config.ts tests/debug/timerEdges.debug.test.ts --silent=false > $BENCH/rv/te.log 2>&1
cd $BENCH && sha256sum enc/*.mp4 cropenc/*.mp4 truth/*.json start/*.json > $BENCH/mysums.txt 2>/dev/null
echo alldone
