#!/bin/bash
# refinerCompare をラベルごとに（bench の行と 001714）。bash rc.sh <ラベル>
L=$1; O=/home/user/audit/abl/$L; T=/home/user/audit/truth
grep -v '"name":"R00\(1828\|1936\|2217\|2323\)_' $O/rows.jsonl > $O/rows.rc.jsonl
rm -f $O/rc.jsonl
cd /home/user/wt-abl && RC_ROWS=$O/rows.rc.jsonl RC_OUT=$O/rc.jsonl PB_TRUTH=$T PB_BM=/home/user/bench/bm npx vitest run -c vitest.debug.config.ts tests/debug/refinerCompare.debug.test.ts --silent=false > $O/rc.log 2>&1
tail -n 3 $O/rc.log
