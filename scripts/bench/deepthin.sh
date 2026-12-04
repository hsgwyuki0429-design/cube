#!/bin/bash
# 深い解き直しの調べ・読みが薄い区間だけ広げる設定（docs/history.md の「深い解き直しを待たないために」）: 書き出した観測で、1 本ずつ別のプロセスで続けて
#   WT=<版の worktree> bash deepthin.sh <出力フォルダ> <DT_METHOD> [DT_THIN の JSON] [DT_TRACK=1 なら track]
# 材料: $BENCH/mat の原画質 7 本と $BENCH/cropmat の画面全体 1280 の 63 本（crop-build.sh mat）。まとめ: python3 deepthinsum.py <出力フォルダ>/rows.jsonl
BENCH=${BENCH:-/home/user/bench}; WT=${WT:-.}; OUT=$1; M=${2:-old}; TH=${3:-{\}}; TR=${4:-}
mkdir -p $OUT/log; (cd $WT && git rev-parse --short HEAD) > $OUT/ver
list() {
  for n in IMG_4970 IMG_4971 IMG_4972 IMG_5046 IMG_5047 IMG_5048 IMG_5049; do
    echo "mat ${n}_orig"
    for b in 5000 2500 1500; do for k in 0 1 2; do echo "cropmat ${n}_full_${b}k_s${k}"; done; done
  done
}
list | while read d nm; do
  grep -q "\"name\":\"$nm\"" $OUT/rows.jsonl 2>/dev/null && continue
  (cd $WT && env DT_DIR=$BENCH/$d DT_ONLY="^${nm}\$" DT_METHOD=$M DT_THIN="$TH" ${TR:+DT_TRACK=1 DT_TRACK_OUT=$OUT/track.jsonl} PB_TRUTH=$BENCH/truth PB_BM=$BENCH/bm DT_OUT=$OUT/rows.jsonl \
    npx vitest run -c vitest.debug.config.ts tests/debug/deepThin.debug.test.ts --silent=false > $OUT/log/$nm.log 2>&1)
  echo "$nm $(date +%T)" >> $OUT/progress
done
echo alldone >> $OUT/progress
