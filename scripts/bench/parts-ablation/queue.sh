#!/bin/bash
# 材料の確かめ → cam2 の正解（001714）→ 部品を 1 つずつ外して
A=/home/user/audit; BENCH=/home/user/bench
cd $BENCH && { sha256sum -c $A/crop1500.sha256; sha256sum -c $A/hist-ts.sha256; } > $A/shacheck.txt 2>&1; echo "sha: $(grep -c ': OK' $A/shacheck.txt) OK / $(grep -vc ': OK' $A/shacheck.txt) NG" >> $A/queue.log
# 止めた時刻（history: 4970 5.403・4971 9.522・4972 26.613・5046 34.067・5047 41.053・5048 47.138・5049 44.972）
python3 -c "
import json
for l in open('$BENCH/rv/stops.jsonl'):
  r=json.loads(l)
  if str(r['fps'])=='15': print(r['name'], r['at']/1000, r['until']/1000)
" >> $A/queue.log
cd /home/user/wt-abl && node scripts/real/cam2-truth.mjs /home/user/real/real-2026-12 --only 001714 > $A/cam2.log 2>&1
mkdir -p $A/truth && ln -sf $BENCH/truth/*.json $A/truth/ && cp /home/user/real/out/cam2/truth/cubevision-20261205-001714*.ref.json $A/truth/R001714_.ref.json 2>>$A/queue.log
echo "cam2 done $(date +%T)" >> $A/queue.log
run() { bash $A/abl.sh "$@"; bash $A/rc.sh $1 >> $A/queue.log; echo "$1 done $(date +%T)" >> $A/queue.log; }
run base '{}'
run noColorFill '{"arucoColorFill":false}'
run noIdTrack '{"arucoIdTrack":false}'
run noTurn '{"arucoTurn":false}'
run noGrid '{"arucoGrid":false}'
run noEdgeRefine '{"arucoQuad":{"refine":false}}'
run noGate '{}' 0
echo alldone >> $A/queue.log
