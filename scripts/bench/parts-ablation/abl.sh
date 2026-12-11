#!/bin/bash
# 部品の棚卸し: 認識の部品を 1 つずつ外して、本体の流れ（Refiner.result）を 1 本ずつ別のプロセスで続けて
# 実機は既定で 4 個の配置の 5 本（2026-12-05 00 時台）。REALGLOB='cubevision-*-std*.mp4' SKIPBENCH=1 で 1×1 の 8 本だけ
#   bash abl.sh <ラベル> '<REAL_REFINE_CFG の JSON>' [REAL_REFINE_GATE]
BENCH=/home/user/bench; WT=/home/user/wt-abl; REAL=/home/user/real/real-2026-12
L=$1; CFG=$2; GATE=${3:-}
OUT=/home/user/audit/abl/$L; mkdir -p $OUT/log
(cd $WT && git rev-parse --short HEAD) > $OUT/ver; echo "$CFG gate=$GATE" > $OUT/cfg
list() {
  for n in IMG_4970 IMG_4971 IMG_4972 IMG_5046 IMG_5047 IMG_5048 IMG_5049; do echo "$n orig"; done
  for n in IMG_4970 IMG_4971 IMG_4972 IMG_5046 IMG_5047 IMG_5048 IMG_5049; do for k in 0 1 2; do echo "$n full_1500k_s${k}"; done; done
  for f in $REAL/${REALGLOB:-cubevision-20261205-00*-quad.mp4}; do echo "REAL $f"; done
}
list | while read n q; do
  [ -n "$SKIPBENCH" ] && [ $n != REAL ] && continue
  if [ $n = REAL ]; then
    nm=R$(basename $q | cut -d- -f3)_; v=$q
    grep -q "\"name\":\"$nm\"" $OUT/rows.jsonl 2>/dev/null && continue
    (cd $WT && env ${GATE:+REAL_REFINE_GATE=$GATE} REAL_REFINE_CFG="$CFG" REAL_VIDEO=$v REAL_NAME=$nm REAL_METHODS=old REAL_METHODS_REUSE=1 REAL_METHODS_OUT=$OUT/rows.jsonl REAL_OUT=$OUT/real.jsonl \
      npx vitest run -c vitest.debug.config.ts tests/debug/realVideo.debug.test.ts --silent=false > $OUT/log/$nm.log 2>&1)
    echo "$nm $(date +%T)" >> $OUT/progress; continue
  fi
  nm=${n}_${q}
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
for l in open('$BENCH/rv/stops.jsonl'):
  r=json.loads(l)
  if r['name']=='$n' and str(r['fps'])=='15': print('%.3f,%.3f'%(r['at']/1000,r['until']/1000)); break
")
  [ -n "$stop" ] && extra="$extra REAL_METHODS_STOP=$stop"
  (cd $WT && env $extra ${GATE:+REAL_REFINE_GATE=$GATE} REAL_REFINE_CFG="$CFG" REAL_LONG=$long REAL_VIDEO=$v REAL_NAME=$nm REAL_NOLIVE=1 REAL_STILL=1 REAL_END=solved \
    REAL_METHODS=old REAL_METHODS_REUSE=1 REAL_METHODS_OUT=$OUT/rows.jsonl \
    npx vitest run -c vitest.debug.config.ts tests/debug/realVideo.debug.test.ts --silent=false > $OUT/log/$nm.log 2>&1)
  echo "$nm $(date +%T)" >> $OUT/progress
done
echo alldone >> $OUT/progress
