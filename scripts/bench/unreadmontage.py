#!/usr/bin/env python3
# 指と判定したマスの切り抜き（scripts/bench/unread.sh の crops）を、正解の色・読めていたか ごとに 10 枚ずつ並べた画像にする（目で確かめる用）。
# python3 unreadmontage.py <croplist.json（unreadCells の UNREAD_CROPLIST）> <crops フォルダ> <出力フォルダ> [枚数=10] [名前に含む文字（orig など）]
import json, os, random, sys
from PIL import Image, ImageDraw

lst = json.load(open(sys.argv[1]))
crops, out = sys.argv[2], sys.argv[3]
n = int(sys.argv[4]) if len(sys.argv) > 4 else 10
only = sys.argv[5] if len(sys.argv) > 5 else ""
os.makedirs(out, exist_ok=True)
S = 112
rows = []
for k in sorted(lst):
    keys = [x for x in lst[k] if only in x and os.path.exists(f"{crops}/{x}.ppm")]
    random.Random(1).shuffle(keys)
    rows.append((k, keys[:n], len(keys)))
W = 220 + n * (S + 4)
img = Image.new("RGB", (W, len(rows) * (S + 4)), (30, 30, 30))
d = ImageDraw.Draw(img)
for i, (k, keys, total) in enumerate(rows):
    y = i * (S + 4)
    d.text((4, y + 4), f"row {i}", fill=(255, 255, 255))  # 行の名前は標準出力（既定のフォントは日本語を描けない）
    d.text((4, y + 20), f"n={total}", fill=(200, 200, 200))
    for j, x in enumerate(keys):
        im = Image.open(f"{crops}/{x}.ppm").resize((S, S))
        img.paste(im, (220 + j * (S + 4), y))
img.save(f"{out}/montage{('_' + only) if only else ''}.png")
print("\n".join(f"{i}: {k} ({total})" for i, (k, _, total) in enumerate(rows)))
