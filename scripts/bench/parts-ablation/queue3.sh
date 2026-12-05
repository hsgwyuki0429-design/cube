#!/bin/bash
# 1×1（std）の実機 8 本で、外さない・ID なし追跡・回転途中の形（queue2 の後）
A=/home/user/audit
until grep -q alldone2 $A/queue.log; do sleep 120; done
for x in "std-base {}" 'std-noIdTrack {"arucoIdTrack":false}' 'std-noTurn {"arucoTurn":false}'; do
  set -- $x; REALGLOB='cubevision-*-std*.mp4' SKIPBENCH=1 bash $A/abl.sh $1 "$2"; echo "$1 done $(date +%T)" >> $A/queue.log
done
echo alldone3 >> $A/queue.log
