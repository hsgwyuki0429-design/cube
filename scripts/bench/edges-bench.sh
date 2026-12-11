#!/bin/bash
# タイムの端の棚卸し（bench-2 の 63 本 + 原画質 7 本）: refiner.sh と同じ条件（本体の今の解き直し・止まったフレームを飛ばす・ライブなし）で、
# REAL_EDGES_OUT に端ごとの行を（案は VARIANTS）。止めた時刻とリアルタイムの開始・停止は、全フレームのライブ（live.sh の fps 0）を timerEdges に
# 通した $BENCH/live/edges.jsonl（TE_EDGES_OUT）・stops.jsonl（TE_STOPS_OUT）から。bench-2 の動画は 4 個の配置（REAL_DESIGN=quad-half）。4 個の配置は 2026-12-11 に消したので、c0d7c79 の版の worktree で走らせる
#   WT=<版の worktree> VARIANTS=base,A bash edges-bench.sh <出力フォルダ>（ONLY=正規表現 で名前を絞る: 並べて走らせるとき）
BENCH=${BENCH:-/home/user/bench}; WT=${WT:-.}; OUT=$1; mkdir -p $OUT/log
export REAL_DESIGN=quad-half
(cd $WT && git rev-parse --short HEAD) > $OUT/ver
list() {
  for n in IMG_4970 IMG_4971 IMG_4972 IMG_5046 IMG_5047 IMG_5048 IMG_5049; do
    echo "$n orig"
    for b in 5000 2500 1500; do for k in 0 1 2; do echo "$n full_${b}k_s${k}"; done; done
  done
}
list | while read n q; do
  nm=${n}_${q}
  [ -n "$ONLY" ] && ! [[ $nm =~ $ONLY ]] && continue
  grep -q "\"name\":\"$nm\"" $OUT/rows.jsonl 2>/dev/null && continue
  if [ $q = orig ]; then v=$(ls $BENCH/videos/${n}.*); long=1280; else v=$BENCH/cropenc/$nm.mp4; long=$(python3 -c "import json;print(max(json.load(open('$v.crop.json'))['size']))"); fi
  case $n in
    IMG_4970|IMG_4971) extra="";;
    IMG_4972) extra="REAL_START=scan REAL_SOLVE_FROM=11.4";;
    IMG_5046) extra="REAL_START_FILE=$BENCH/start/IMG_5046.json REAL_FROM=10.10 REAL_SOLVE_FROM=12.88";;
    IMG_5047) extra="REAL_START_FILE=$BENCH/start/IMG_5047.json REAL_FROM=10.33 REAL_SOLVE_FROM=14.62";;
    IMG_5048) extra="REAL_START_FILE=$BENCH/start/IMG_5048.json REAL_FROM=14.35 REAL_SOLVE_FROM=21.04";;
    IMG_5049) extra="REAL_START_FILE=$BENCH/start/IMG_5049.json REAL_FROM=4.21 REAL_SOLVE_FROM=12.79";;
  esac
  stop=$(python3 -c "
import json
for l in open('$BENCH/live/stops.jsonl'):
  r=json.loads(l)
  if r['name']=='$n': print('%.3f,%.3f'%(r['at']/1000,r['until']/1000)); break
")
  live=$(python3 -c "
import json
for l in open('$BENCH/live/edges.jsonl'):
  r=json.loads(l)
  if r['name']=='$n' and r['startT'] is not None and r['endT'] is not None: print('%.3f,%.3f'%(r['startT']/1000,r['endT']/1000)); break
")
  [ -n "$stop" ] && extra="$extra REAL_EDGE_STOP=$stop"
  [ -n "$live" ] && extra="$extra REAL_LIVE_EDGES=$live"
  (cd $WT && env $extra REAL_LONG=$long REAL_VIDEO=$v REAL_NAME=$nm REAL_NOLIVE=1 REAL_STILL=1 REAL_END=solved REAL_EDGES_OUT=$OUT/rows.jsonl REAL_EDGE_VARIANTS=${VARIANTS:-base,A} \
    npx vitest run -c vitest.debug.config.ts tests/debug/realVideo.debug.test.ts --silent=false > $OUT/log/$nm.log 2>&1)
  echo "$nm $(date +%T)" >> $OUT/progress
done
echo "alldone ${ONLY}" >> $OUT/progress
