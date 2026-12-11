#!/bin/bash
# 軽い回転途中の形: 版（worktree）と設定ごとに、本体の流れ（Refiner.result）を 1 本ずつ別のプロセスで
#   bash turnlight.sh <ラベル> <worktree> '<REAL_REFINE_CFG>' <項目…>
#   項目: R:<書き出しのファイル名>（実機）・B:<動画>:<5000|2500|1500>:<ずらし>（bench-2 の full）
#   bench-2 の動画・4 個の書き出しは 4 個の配置（REAL_DESIGN=quad-half）。4 個の配置は main から消した（0894715）ので、それより前の版（c0d7c79 まで）の worktree で測る
BENCH=${BENCH:-/home/user/bench}; REAL=${REAL:-/home/user/real/real-2026-12}; TL=${TL:-/home/user/audit/tl}
L=$1; WT=$2; CFG=$3; shift 3
OUT=$TL/$L; mkdir -p $OUT/log
(cd $WT && git rev-parse --short HEAD) > $OUT/ver; echo "$CFG" > $OUT/cfg
for it in "$@"; do
  case $it in
  R:*)
    f=${it#R:}; nm=R$(echo $f | cut -d- -f3)_
    grep -q "\"name\": *\"$nm\"" $OUT/real.jsonl 2>/dev/null && continue
    (cd $WT && env REAL_REFINE_CFG="$CFG" REAL_VIDEO=$REAL/$f REAL_NAME=$nm REAL_OUT=$OUT/real.tmp \
      npx vitest run -c vitest.debug.config.ts tests/debug/realVideo.debug.test.ts --silent=false > $OUT/log/$nm.log 2>&1)
    python3 -c "
import json,sys
for l in open('$OUT/real.tmp'): r=json.loads(l); r['name']='$nm'; print(json.dumps(r))
" >> $OUT/real.jsonl; rm -f $OUT/real.tmp
    echo "$nm $(date +%T)" >> $OUT/progress;;
  B:*)
    IFS=: read -r _ n b k <<< "$it"; nm=${n}_full_${b}k_s${k}; v=$BENCH/cropenc/$nm.mp4
    grep -q "\"name\":\"$nm\"" $OUT/rows.jsonl 2>/dev/null && continue
    long=$(python3 -c "import json;print(max(json.load(open('$v.crop.json'))['size']))")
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
    (cd $WT && env $extra REAL_DESIGN=quad-half REAL_REFINE_CFG="$CFG" REAL_LONG=$long REAL_VIDEO=$v REAL_NAME=$nm REAL_NOLIVE=1 REAL_STILL=1 REAL_END=solved \
      REAL_METHODS=old REAL_METHODS_REUSE=1 REAL_METHODS_OUT=$OUT/rows.jsonl \
      npx vitest run -c vitest.debug.config.ts tests/debug/realVideo.debug.test.ts --silent=false > $OUT/log/$nm.log 2>&1)
    echo "$nm $(date +%T)" >> $OUT/progress;;
  esac
done
if [ -s $OUT/rows.jsonl ]; then
  rm -f $OUT/rc.jsonl
  (cd $WT && RC_ROWS=$OUT/rows.jsonl RC_OUT=$OUT/rc.jsonl PB_TRUTH=$BENCH/truth PB_BM=$BENCH/bm npx vitest run -c vitest.debug.config.ts tests/debug/refinerCompare.debug.test.ts --silent=false > $OUT/rc.log 2>&1)
fi
echo "done $(date +%T)" >> $OUT/progress
