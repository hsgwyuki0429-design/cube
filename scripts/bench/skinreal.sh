#!/bin/bash
# 指の判定の案を実機の書き出し（開発用の「書き出す」の mp4。本体と同じ条件: 始まりの状態・範囲・止めた時刻は書き出しから）の精密解析で。
# ライブは省く（実機のライブの記録は本体の読みそのものなので、指の判定を変えて通し直せない）。同じ本の 3 つの案を同時に。
#   WT=<worktree> bash skinreal.sh <書き出しのフォルダ> <出力> → 案ごとに <出力>/<案>/rows.jsonl・out.jsonl（REAL_OUT）・ref/<本>.json・carry/<本>.json
WT=${WT:-.}; IN=$1; OUT=$2; VS=${VS:-base L30 L30C20}
mkdir -p $OUT; (cd $WT && git rev-parse --short HEAD) > $OUT/ver
one() {
  local sk=$1 f=$2 nm o=$OUT/$1
  nm=$(basename $f .mp4); mkdir -p $o/ref $o/carry $o/log
  grep -q "\"name\":\"$nm\"" $o/rows.jsonl 2>/dev/null && return
  (cd $WT && REAL_SKIN=$sk REAL_VIDEO=$f REAL_NAME=$nm REAL_METHODS=old REAL_METHODS_OUT=$o/rows.jsonl REAL_OUT=$o/out.jsonl REAL_REF=$o/ref/$nm.json \
    REAL_CARRY=$o/carry/$nm.json npx vitest run -c vitest.debug.config.ts tests/debug/realVideo.debug.test.ts --silent=false > $o/log/$nm.log 2>&1)
  echo "$sk $nm $(date +%T)" >> $OUT/progress
}
export -f one; export OUT WT
for f in $IN/*.mp4; do for sk in $VS; do echo "$sk $f"; done; done | xargs -P 3 -n 2 bash -c 'one "$@"' _
echo alldone >> $OUT/progress
