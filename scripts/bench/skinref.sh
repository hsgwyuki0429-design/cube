#!/bin/bash
# 指の判定の案（docs/history.md の「指の判定の見間違いを直すと」）を精密解析で: refiner.sh と同じ材料（原画質 7 本 + bench-2 の full 63 本）を
# 本体の流れ（Refiner.result、METHODS=old = 本体の既定の解き直し）で、案ごとに $OUT/<案>/rows.jsonl・carry/<本>.json（ID なし追跡の引き継ぎ）へ。
# 同じ本の 3 つの案を同時に走らせる（止めた後の時間 ms を同じ負荷で比べるため）。WT = 計測の版の worktree
#   WT=<worktree> bash skinref.sh $BENCH/skin2/refine → 案ごとに refinerCompare（RC_ROWS=$OUT/<案>/rows.jsonl）と skinCarry
BENCH=${BENCH:-/home/user/bench}; WT=${WT:-.}; OUT=$1; VS=${VS:-base L30 L30C20}
ver=$(cd $WT && git rev-parse --short HEAD); mkdir -p $OUT; echo $ver > $OUT/ver
one() {
  local sk=$1 n=$2 q=$3 nm=${2}_${3} o=$OUT/$1 v long extra stop
  mkdir -p $o/carry $o/log
  grep -q "\"name\":\"$nm\"" $o/rows.jsonl 2>/dev/null && return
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
  (cd $WT && env $extra REAL_SKIN=$sk REAL_LONG=$long REAL_VIDEO=$v REAL_NAME=$nm REAL_NOLIVE=1 REAL_STILL=1 REAL_END=solved REAL_METHODS=old REAL_METHODS_OUT=$o/rows.jsonl \
    REAL_CARRY=$o/carry/$nm.json npx vitest run -c vitest.debug.config.ts tests/debug/realVideo.debug.test.ts --silent=false > $o/log/$nm.log 2>&1)
  echo "$sk $nm $(date +%T)" >> $OUT/progress
}
export -f one; export OUT BENCH WT
for n in IMG_4970 IMG_4971 IMG_4972 IMG_5046 IMG_5047 IMG_5048 IMG_5049; do
  for q in orig $(for b in 5000 2500 1500; do for k in 0 1 2; do echo full_${b}k_s${k}; done; done); do
    for sk in $VS; do echo "$sk $n $q"; done
  done
done | xargs -P 3 -n 3 bash -c 'one "$@"' _
echo alldone >> $OUT/progress
