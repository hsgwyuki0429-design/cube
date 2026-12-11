#!/bin/bash
export BENCH=/home/user/bench WT=/home/user/wt-audit
cd $WT
source <(sed -n '/^live() {/,/^}/p' /home/user/audit/material.sh)
export -f live
for n in IMG_5046 IMG_5047 IMG_5048 IMG_5049; do echo $n; done | xargs -P 2 -I{} bash -c 'live {}'
rm -f $BENCH/rv/stops.jsonl
TE_DIR=$BENCH/rv TE_SETS="IMG_4970:15:0,IMG_4971:15:0,IMG_4972:15:0,IMG_5046:15:10.10,IMG_5047:15:10.33,IMG_5048:15:14.35,IMG_5049:15:4.21" TE_STOPS_OUT=$BENCH/rv/stops.jsonl \
  npx vitest run -c vitest.debug.config.ts tests/debug/timerEdges.debug.test.ts --silent=false > $BENCH/rv/te.log 2>&1
echo m2done
bash /home/user/audit/queue.sh
