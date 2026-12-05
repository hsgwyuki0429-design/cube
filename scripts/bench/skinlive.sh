#!/bin/bash
# 指の判定の案をライブで（docs/history.md の「指の判定の見間違いを直すと」）: 案ごとに 7 本 × 全フレーム・1 秒 20・15・10・6・30 枚の
# ライブの読み（realVideo の REAL_READINGS、引き継ぎは REAL_CARRY）を作り、35 通り（replay35.sh: 3D の一致）と timerEdges（1 秒 10・15・30 枚）に通す。
# 正解（精密解析の結果）は案によらず $BENCH/live/ref-<本>.json（base の全フレームの通しで作ったもの）。同じ本・fps の 3 つの案を同時に。
#   WT=<worktree> bash skinlive.sh $BENCH/skin2/live → <出力>/<案>/{live/,replay35.txt,te.txt}
BENCH=${BENCH:-/home/user/bench}; WT=${WT:-.}; OUT=$1; VS=${VS:-base L30 L30C20}
mkdir -p $OUT; (cd $WT && git rev-parse --short HEAD) > $OUT/ver
one() {
  local sk=$1 n=$2 x=$3 d=$OUT/$1/live e f=""
  mkdir -p $d; [ -s $d/$n-$x.json ] && return
  case $n in
    IMG_4970|IMG_4971) e="REAL_END=solved";;
    IMG_4972) e="REAL_START=scan REAL_SOLVE_FROM=11.4 REAL_END=solved";;
    IMG_5046) e="REAL_START_FILE=$BENCH/start/IMG_5046.json REAL_FROM=10.10 REAL_SOLVE_FROM=12.88 REAL_END=solved";;
    IMG_5047) e="REAL_START_FILE=$BENCH/start/IMG_5047.json REAL_FROM=10.33 REAL_SOLVE_FROM=14.62 REAL_END=solved";;
    IMG_5048) e="REAL_START_FILE=$BENCH/start/IMG_5048.json REAL_FROM=14.35 REAL_SOLVE_FROM=21.04 REAL_END=solved";;
    IMG_5049) e="REAL_START_FILE=$BENCH/start/IMG_5049.json REAL_FROM=4.21 REAL_SOLVE_FROM=12.79 REAL_END=solved";;
  esac
  [ "$x" != 0 ] && f="REAL_FPS=$x"
  (cd $WT && env $e $f REAL_SKIN=$sk REAL_REFINE=0 REAL_VIDEO=$(ls $BENCH/videos/$n.*) REAL_REF=$BENCH/live/ref-$n.json REAL_READINGS=$d/$n-$x.json.tmp \
    REAL_CARRY=$d/$n-$x.carry.json npx vitest run -c vitest.debug.config.ts tests/debug/realVideo.debug.test.ts --silent=false > $d/$n-$x.log 2>&1) && mv $d/$n-$x.json.tmp $d/$n-$x.json
  echo "$sk $n $x $(date +%T)" >> $OUT/progress
}
export -f one; export OUT BENCH WT
for x in 0 20 15 10 6 30; do for n in IMG_4970 IMG_4971 IMG_4972 IMG_5046 IMG_5047 IMG_5048 IMG_5049; do for sk in $VS; do echo "$sk $n $x"; done; done; done | xargs -P 3 -n 3 bash -c 'one "$@"' _
for sk in $VS; do
  d=$OUT/$sk/live; te=$OUT/$sk/te; mkdir -p $te
  for n in IMG_4970 IMG_4971 IMG_4972 IMG_5046 IMG_5047 IMG_5048 IMG_5049; do
    ln -sf $BENCH/live/ref-$n.json $d/ref-$n.json; ln -sf $BENCH/live/ref-$n.json $te/ref-${n#IMG_}.json
    for f in 10 15 30; do ln -sf $d/$n-$f.json $te/read-${n#IMG_}-$f.json; done
  done
  (cd $WT && sed "s#LIVE_DIR=\$BENCH/live#LIVE_DIR=$d#" scripts/bench/replay35.sh > $OUT/$sk/r35.sh && WT=$WT bash $OUT/$sk/r35.sh) > $OUT/$sk/replay35.txt 2>&1
  sets=""; for f in 10 15 30; do sets="$sets,4970:$f:0,4971:$f:0,4972:$f:0,5046:$f:10.10,5047:$f:10.33,5048:$f:14.35,5049:$f:4.21"; done
  (cd $WT && TE_DIR=$te TE_SETS=${sets#,} npx vitest run -c vitest.debug.config.ts tests/debug/timerEdges.debug.test.ts --silent=false) > $OUT/$sk/te.txt 2>&1
done
echo alldone >> $OUT/progress
