#!/bin/bash
# 実機の材料（GitHub のリリース）を全部ダウンロードし、sha256 の一覧を作る。材料が足されたら同じコマンドでよい
# （大きさが同じファイルは取り直さない。一覧は毎回作り直し、前の一覧と違う行があれば知らせる）。
#
#   scripts/real/fetch.sh [タグ ...]        既定のタグ: real-2026-12
#   REAL=/home/user/real（既定）の下に タグ/ファイル と タグ/SHA256SUMS
#
# リポジトリは公開なので gh api でアセットの一覧を取り、browser_download_url を curl で取る（認証なし）。
# 材料はリポジトリに入れない（docs/history.md の「実機の材料 real-2026-12」）。
set -euo pipefail
REAL=${REAL:-/home/user/real}
REPO=${REPO:-hsgwyuki0429-design/cube}
TAGS=("$@"); [ ${#TAGS[@]} -eq 0 ] && TAGS=(real-2026-12)
for tag in "${TAGS[@]}"; do
  d=$REAL/$tag; mkdir -p "$d"
  gh api "repos/$REPO/releases/tags/$tag" --jq '.assets[] | "\(.size)\t\(.name)\t\(.browser_download_url)"' > "$d/.assets.tsv"
  while IFS=$'\t' read -r size name url; do
    f=$d/$name
    if [ -f "$f" ] && [ "$(stat -c %s "$f")" = "$size" ]; then echo "あり: $name"; continue; fi
    echo "取る: $name ($size バイト)"
    for i in 1 2 3 4; do
      curl -fsSL --retry 3 -C - -o "$f.part" "$url" && break
      echo "やり直し $i"; sleep $((i * 5))
    done
    [ "$(stat -c %s "$f.part")" = "$size" ] || { echo "大きさが違う: $name"; exit 1; }
    mv "$f.part" "$f"
  done < "$d/.assets.tsv"
  old=$d/SHA256SUMS
  (cd "$d" && cut -f2 .assets.tsv | sort | xargs -d '\n' sha256sum) > "$old.new"
  if [ -f "$old" ] && ! diff -q "$old" "$old.new" > /dev/null; then echo "前の一覧と違う行:"; diff "$old" "$old.new" || true; fi
  mv "$old.new" "$old"
  echo "== $tag: $(wc -l < "$old") 本 → $old"; cat "$old"
done
