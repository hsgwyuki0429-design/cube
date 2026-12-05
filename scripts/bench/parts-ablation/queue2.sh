#!/bin/bash
# 作業環境の再起動で止まった続き（abl.sh は済んだ本を飛ばす）
A=/home/user/audit
run() { bash $A/abl.sh "$@"; bash $A/rc.sh $1 >> $A/queue.log; echo "$1 done $(date +%T)" >> $A/queue.log; }
echo "resume $(date +%T)" >> $A/queue.log
run noTurn '{"arucoTurn":false}'
run noGrid '{"arucoGrid":false}'
run noEdgeRefine '{"arucoQuad":{"refine":false}}'
run noGate '{}' 0
echo alldone2 >> $A/queue.log
