#!/bin/bash
# マーカーを先に読む M3: 本体の流れ（Refiner.result）を、面 0 のフレームの弱い読みなし（off）・v0・c250 で。1 本ずつ別のプロセスで、続けて
# （ほかの重い処理なし）。ONLY=正規表現 で名前を絞る（試すとき）。材料は refiner.sh と同じ（mat/ の原画質と cropenc/ の full 63 本、止めた時刻は $BENCH/rv/stops.jsonl）。
# 版の worktree で: WT=<worktree> bash scripts/bench/mf3.sh $BENCH/mf3 → まとめ:
#   RC_ROWS=$BENCH/mf3/rows.jsonl RC_OUT=$BENCH/mf3/rc.jsonl PB_TRUTH=$BENCH/truth PB_BM=$BENCH/bm npx vitest run -c vitest.debug.config.ts tests/debug/refinerCompare.debug.test.ts
#   python3 scripts/bench/mf3sum.py $BENCH/mf3/rc.jsonl
BENCH=${BENCH:-/home/user/bench}; WT=${WT:-.}; OUT=$1; METHODS=${METHODS:-off v0 c250}; mkdir -p $OUT/log
ver=$(cd $WT && git rev-parse --short HEAD); echo $ver > $OUT/ver
list() {
  for n in IMG_4970 IMG_4971 IMG_4972 IMG_5046 IMG_5047 IMG_5048 IMG_5049; do
    echo "$n orig"
    for b in 5000 2500 1500; do for k in 0 1 2; do echo "$n full_${b}k_s${k}"; done; done
  done
}
list | while read n q; do
  nm=${n}_${q}
  [ -n "$ONLY" ] && ! [[ $nm =~ $ONLY ]] && continue
  for m in $METHODS; do
    grep -q "\"name\":\"$nm\",\"method\":\"$m\"" $OUT/rows.jsonl 2>/dev/null && continue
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
    mf=""; [ $m != off ] && mf="REAL_MF=$m"
    (cd $WT && env $extra $mf REAL_LONG=$long REAL_VIDEO=$v REAL_NAME=$nm REAL_NOLIVE=1 REAL_STILL=1 REAL_END=solved REAL_ROW_OUT=$OUT/rows.jsonl REAL_ROW_METHOD=$m \
      npx vitest run -c vitest.debug.config.ts tests/debug/realVideo.debug.test.ts --silent=false > $OUT/log/${nm}_$m.log 2>&1)
    echo "$nm $m $(date +%T)" >> $OUT/progress
  done
done
echo alldone >> $OUT/progress
