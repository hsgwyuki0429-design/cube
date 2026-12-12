#!/bin/bash
# 実機の書き出し（cubevision-….mp4）の画質を落とす: x264 -threads 1（毎回同じ動画）で圧縮し直し、元の最上位の uuid ボックス
# （書き出しのメタデータ・ライブの記録）を付け直す。フレームの時刻（pts・µs）は元のまま（realVideo の REAL_VIDEO= にそのまま渡せる）
#   scripts/real/degrade.sh 元.mp4 kbps 出力.mp4（例: 2500・1500。→ docs/history.md の「難所だけ深く解き直すを本体で」）
set -euo pipefail
in=$1; k=$2; out=$3
tmp=$out.v.mp4
ffmpeg -nostdin -v error -y -i "$in" -map 0:v:0 -fps_mode passthrough -copyts -enc_time_base demux -c:v libx264 -threads 1 -profile:v baseline -preset veryfast -tune zerolatency \
  -b:v ${k}k -maxrate ${k}k -bufsize $((k/2))k -g 60 -pix_fmt yuvj420p -color_range pc -video_track_timescale 1000000 -an "$tmp"
python3 -I - "$in" "$tmp" "$out" <<'P'
import struct,sys
src,v,out=sys.argv[1:]
b=open(src,'rb').read(); boxes=[]; i=0
while i<len(b):
  s,t=struct.unpack('>I4s',b[i:i+8])
  if t==b'uuid': boxes.append(b[i:i+s])
  i+=s
open(out,'wb').write(open(v,'rb').read()+b''.join(boxes))
P
rm "$tmp"
