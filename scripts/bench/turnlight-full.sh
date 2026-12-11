#!/bin/bash
# 軽い回転途中の形（2026-12-11）の全部: 実機の 1×1 8 本・4 個 5 本・bench-2 の 5Mbps・2.5Mbps（s0〜2）を、本ごとに
# 元の版・速くした版・合図 0.05・刻み 6° を続けて（機械の速さのゆれを本ごとに打ち消す）
#   OLD=<元の版の worktree> NEW=<速くした版の worktree> bash turnlight-full.sh
D=$(cd $(dirname $0) && pwd); REAL=${REAL:-/home/user/real/real-2026-12}
ITEMS=$(cd $REAL && ls cubevision-20261205-20*-std*.mp4 cubevision-20261205-00*-quad.mp4 | sed 's/^/R:/')
for n in IMG_4970 IMG_4971 IMG_4972 IMG_5046 IMG_5047 IMG_5048 IMG_5049; do for b in 5000 2500; do for k in 0 1 2; do ITEMS="$ITEMS B:$n:$b:$k"; done; done; done
for it in $ITEMS; do
  bash $D/turnlight.sh f-old $OLD '{}' $it
  bash $D/turnlight.sh f-exact $NEW '{}' $it
  bash $D/turnlight.sh f-gate05 $NEW '{"arucoTurnGate":0.05}' $it
  bash $D/turnlight.sh f-step6 $NEW '{"arucoTurnStep":6}' $it
done
