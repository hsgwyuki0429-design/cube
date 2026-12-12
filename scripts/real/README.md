# 実機の材料（GitHub のリリース `real-2026-12` など）

実機（iPhone）の開発用の「書き出す」（録画・ライブの記録・要約が 1 つの MP4: `cubevision-日時-タイム-配置.mp4`）と、2 台目の端末のカメラアプリで
同じソルブを横から撮った動画（`cam2-….MOV`。1 本に何ソルブ入っていてもよい）を、手元の物差しとして使う道具。材料はリポジトリに入れない
（リリースから取る）。経緯と結果は `docs/history.md` の「実機の材料 real-2026-12 と 2 台目のカメラの正解」。

材料が足されたら、上から順に同じコマンドでよい（取ってあるファイル・前の結果は使い回す）:

1. 材料: `scripts/real/fetch.sh [タグ ...]`（既定 `real-2026-12`）→ `/home/user/real/<タグ>/`（`REAL=` で変える）と `SHA256SUMS`。大きさが同じファイルは
   取り直さず、一覧が前と違えば知らせる
2. ソルブごとの表: `node scripts/real-table.mjs /home/user/real/real-2026-12 --group stickers --md 表.md --json 行.jsonl`（cam2 の動画は読み飛ばす）。
   配置・待ち・解析と段・fps・渡し方・休み・録画の抜け・ライブの通し直し・**手元の解き直し**（アプリの結果と同じか・段・解き直しの Node の時間・
   認識の時間・処理した枚数）。時間を見るなら他の重い処理と同時に走らせない
3. cam2 の正解: `node scripts/real/cam2-truth.mjs /home/user/real/real-2026-12`（→ `/home/user/real/out/cam2/`。1 区間 3〜6 分）
   - 区切り（`tests/debug/cam2Scan.debug.test.ts`）: 見え方が揃っている所（`solvedView`）が続いた所の間を 1 ソルブの区間にする
   - 書き出しとの組: cam2 の作成時刻と書き出しの記録の日時から、書き出しの回し始めが入る区間
   - 精密解析（realVideo。縮めない 1920・`REAL_SEEK=1`・止まったフレームも読む）: 書き出しのある区間は書き出しの始まりの状態からインスペクションの
     後を、ない区間は揃いからスクランブルごと（`--from-solved` で書き出しのある区間も）。区切りが見つからなければ書き出しの時刻で（`--manual` でいつも）
   - 正解（`tests/debug/cam2Truth.debug.test.ts`）: `truth/<書き出しの名前>.ref.json`（buildTruth の形 + `solved`・`start`・`end`。時刻は書き出しの
     時間軸。cam2 が完成に届かなければ書かない）・`rows.jsonl`・`cam2.md`（アプリの結果との比べ: 手順・状態が同じだった時間・時刻の差・違う所・
     両方のカメラの確かな読みと食い違うフレーム）
   - 正解を使う: `idFunnel` の `FUNNEL_SETS="名前:認識の記録:truth/….ref.json"`、`markerFirst` の `MF_SETS`、realVideo の `REAL_STATS_REF=truth/….ref.json`
     （読める量の範囲）・`REAL_REF=truth/….ref.json REAL_REFINE=0`（ライブの 3D の一致の正解）

画質を落とした材料: `scripts/real/degrade.sh 元.mp4 2500 出力.mp4`（x264 `-threads 1` で毎回同じ動画。元の uuid ボックスを付け直し、フレームの時刻も
元のまま: `REAL_VIDEO=出力.mp4` だけで本体と同じ条件）。1×1 の 8 本 × 2.5・1.5Mbps で使った（docs/history.md の「難所だけ深く解き直すを本体で」）
