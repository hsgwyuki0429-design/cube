# 解き直しのベンチの材料（`docs/history.md` の「ベンチの材料 bench-2」）

実物 7 本 × 原画質・5Mbps・2.5Mbps・1.5Mbps = 28 本を、本体の条件（ソルブだけ・止まったフレームを飛ばす・インスペクションを間引く・ライブなし）で
`realVideo` に通した読み（`.read.json`）と観測（`.obs.json`）、正解（`buildTruth`）、原画質の動画全体の精密解析（`.ref.json`）、始まりの状態。
`BENCH`（既定 `/home/user/bench`）に置き、`WT`（材料を作る版の `git worktree`）で走らせる。材料はリポジトリにもリリースにも入れない
（作り直す。作り直したものが同じかは `docs/history.md` の sha256 で確かめる）。

**この 7 本は 4 個の配置（`quad-half`）のステッカー。** 本体の既定が 1 個（`standard`）になった後（2026-12-05）は、どのスクリプトも
`export REAL_DESIGN=quad-half` をしてから走らせる（しないと Node では既定の 1 個で読み、`IMG_5046` の原画質の動画全体が完成に届かない
343 手になる: 2026-12-11）。読み・観測の書き出しには解き直しの設定（`options`）も入るようになったので、`.obs.json` の sha256 は前の表と違う。

### 作り方

1. 動画: GitHub のリリース `test-videos-1`（`IMG_4970`〜`4972.MOV`）・`Testvideo2`（`IMG_5046`〜`5049.mov`）を `$BENCH/videos` へ
2. `encode.sh`: 5・2.5・1.5Mbps に圧縮（**`-threads 1`**: x264 は既定の複数スレッドだと同じコマンドでも毎回違う動画になり、低い画質の 1 本は
   それだけで「完成」と「届かない」が入れ替わる。`-threads 1` なら毎回同じ）
3. `full.sh <動画>`（7 本）: 原画質の動画全体の精密解析 → `$BENCH/bm`・`$BENCH/dump`
4. `node --experimental-strip-types startfiles.mjs IMG_5046 IMG_5047 IMG_5048 IMG_5049`: Testvideo2 の始まりの状態 → `$BENCH/start`
5. `solve.sh <動画> <orig|5000k|2500k|1500k>`（28 本）: ソルブだけの読み・観測 → `$BENCH/mat`
6. 正解: `BT_DIR=$BENCH/dump BT_REF=$BENCH/bm BT_OUT=$BENCH/truth npx vitest run -c vitest.debug.config.ts tests/debug/buildTruth.debug.test.ts --silent=false`
7. 確かめる: `cd $BENCH && sha256sum enc/*.mp4 mat/*.json truth/*.json start/*.json` を `docs/history.md` の表と比べる

使う: `PB_DIR=$BENCH/mat PB_TRUTH=$BENCH/truth PB_BM=$BENCH/bm npx vitest run -c vitest.debug.config.ts tests/debug/piecesBench.debug.test.ts --silent=false`。
時間を測るときは `timed.sh`（`METHODS="old:版の worktree new:… and:…"`、1 本ずつ別のプロセスで、ほかの重い処理と並べない）→ `python3 summarize.py $BENCH/timed/rows.jsonl`

## 4 個の配置で撮った動画（消す前の版 `c0d7c79` の worktree でだけ通る）

| 動画 | リリース | 中身 | 本体のタイマーと同じ条件 |
|---|---|---|---|
| `IMG_4970.MOV` | `test-videos-1` | 速い T-perm 2 回（28 手・3.2 秒） | `REAL_END=solved` |
| `IMG_4971.MOV` | `test-videos-1` | ゆっくりの T-perm 2 回 | `REAL_END=solved` |
| `IMG_4972.MOV` | `test-videos-1` | インスペクションの後のソルブ（約 80 手・14.5 秒） | `REAL_START=scan REAL_SOLVE_FROM=11.4 REAL_END=solved` |
| `IMG_5046`〜`5049.mov` | `Testvideo2` | 崩すところからのソルブ（30 秒前後・80〜90 手） | 崩す手のあと（手の番号 32・35・79・30 から）。下 |
| `cubevision-…-quad.mp4`（8 本）・`cam2-.IMG_1014.MOV` | `real-2026-12` | 実機の書き出しと、同じソルブを 2 台目（iPad・1080p 60fps）で横から撮った 7.5 分（6 ソルブ） | 書き出しは `REAL_VIDEO=` だけ。cam2 は `scripts/real/cam2-truth.mjs` |

`Testvideo2` をソルブだけで通すとき: 元の画質で全体を解析した結果の、インスペクション（いちばん長い間）の後の状態を `REAL_START_FILE`（`{"startState":[…]}`）にし、
`REAL_FROM`（崩し終わり + 0.3 秒）・`REAL_SOLVE_FROM`（回し始め − 0.5 秒）・`REAL_END=solved`。値: 5046 は 10.10・12.88、5047 は 10.33・14.62、5048 は 14.35・21.04、5049 は 4.21・12.79 秒

## 録画の切り出しの比べ（精密解析 1b）

- `crop.mjs`: 動画を「画面全体 1280」「1280 から切り出し」「元の解像度から切り出し」で圧縮する（`-threads 1`、開始をずらす数を選べる。
  切り出しの位置は `<出力>.crop.json`）。切り出す範囲は `$BENCH/dump/<動画>_orig.read.json`（`full.sh` の読み）の面の外枠から
- `crop-build.sh enc|mat <動画> <full|crop1280|croporig> <kbps> <ずらし>`: 圧縮（`$BENCH/cropenc`）と、ソルブだけの材料（`$BENCH/cropmat`。
  長辺は切り出しの大きさのまま）。7 本 × 3 × 3 × 3 = 189 本は `xargs -P` で並べてよい（材料づくりは時間を測らない）
- 解き直しは `piecesBench`（`PB_DIR=$BENCH/cropmat`）を 1 本ずつ別のプロセスで → `rows.jsonl` → `python3 cropsum.py`（`BENCH` を読む）
- 確かめる: `cd $BENCH && sha256sum -c` に `crop-1b.sha256` を渡す（1a の元の解像度の材料 `native/` も入っている）

## 実機の録画と比べる読める量（精密解析 1c の前に）

- `stats.sh <動画> <5000k|2500k>`: 本体の条件のソルブだけで、読める量の物差し（1 フレームに読めたマス・ピース、確かな読みのない区間、fps・抜け）を
  `$BENCH/stats/rows_<画質>.jsonl` に 1 行ずつ。5000k を先に（その結果の範囲を 2500k にも使う）。まとめは `RS_ROWS=… tests/debug/recordingStats.debug.test.ts`
- 実機の録画（設定画面の「録画を書き出す」）は `REAL_VIDEO=書き出したファイル REAL_STATS_OUT=… REAL_STATS_LABEL=実機` で同じ行を足す（`docs/history.md` の
  「実機の録画を書き出して比べる道具」）

## 島に分けて解く案の上限（精密解析 3 の前）

- 材料: 上の bench-2（`mat/` の原画質）と、切り出しの比べの「画面全体 1280」（`crop-build.sh enc|mat <動画> full <kbps> <ずらし>`、7 本 × 3 × 3 = 63 本）。
  `crop-1b.sha256` の cropenc・cropmat の full の行で確かめる
- 1 本ずつ別のプロセスで: `IB_DIR=<mat か cropmat> IB_ONLY="^<名前>$" IB_TRUTH=$BENCH/truth IB_BM=$BENCH/bm IB_ORIG=$BENCH/mat IB_OUT=rows.jsonl
  npx vitest run -c vitest.debug.config.ts tests/debug/islandBound.debug.test.ts --silent=false`
- 今の方式だけ: 同じ材料を `piecesBench` の `PB_METHOD=old PB_OUT=old.jsonl` で 1 本ずつ
- まとめ: `python3 islandsum.py rows.jsonl`（本ごと・ビットレートごと・隙間）、`python3 islandfb.py rows.jsonl`（今の方式に戻った本だけ）、
  `python3 islandold.py rows.jsonl old.jsonl`（今の方式だけとの比べ）

## ライブの物差しの 35 通り（`liveReplay`）

- 上の 1・3・4（動画・`full.sh`・`startfiles.mjs`）のあと、`live.sh <動画> <fps>`（fps 0 = 全フレーム。先に 0 を: その精密解析が
  `$BENCH/live/ref-<動画>.json` になり、ほかの fps はそれを読む）を 7 本 × 0・6・10・15・20（タイマーの `timerEdges` には 30 も）→ `$BENCH/live`
- `replay35.sh`（`WT=版の worktree`）。直す前の数は `docs/history.md` の「ソルブ中のライブの状態を表の AND で推定する」の「推定（既定）」と同じになる
- `timerEdges` は `TE_DIR` に `read-<番号>-<fps>.json`・`ref-<番号>.json` の名前で置く（`$BENCH/live` のファイルへのリンクでよい）

## 既定の切り替えの判断（精密解析 4）

- 材料: 上の「島に分けて解く案の上限」と同じ（`mat/` の原画質と `cropenc/` の full 63 本）。止めた時刻は原画質のライブの読み（`realVideo` の
  `REAL_FPS=15 REAL_REFINE=0 REAL_REF=$BENCH/bm/<名前>.ref.json REAL_READINGS=$BENCH/rv/read-<名前>-15.json`）を `timerEdges` の `TE_STOPS_OUT=$BENCH/rv/stops.jsonl` に通す
- `refiner.sh <出力フォルダ>`: 本体の流れ（`Refiner.result`）を old・and で 1 本ずつ（`REAL_METHODS`・`REAL_METHODS_STOP`。読み・観測も書き出すので
  sha256 で材料と同じか確かめられる）→ `refinerCompare` → `python3 refinersum.py rc.jsonl`
- `real.sh`: 実機の録画（`$BENCH/real/*.mp4`）を書き出しの条件のまま old・and で。正解の代わり（本体の結果）は録画ごとに別のフォルダへ
  （`truthOf` は名前の先頭 8 文字で探すので: `$BENCH/realm/t<時刻>/`）、読み・観測は `$BENCH/m1/rr` にリンクする
- `cutoff.sh <ラベル> '<PB_SOLVE>'`: 打ち切りの設定を変えて piecesBench（and）を 1 本ずつ（`PB_TIMELINE` も）→ `python3 cutoffsum.py base <ラベル>…`

## マーカーを先に読む M1（伸びしろ）

- 上の 1〜4・6（Testvideo2 の 4 本の動画・`encode.sh`・`full.sh`・`startfiles.mjs`・正解）のあと、`markerfirst.sh <動画> <orig|5000k|2500k|1500k>`（16 本。
  `WT=記録を足した版の worktree`。ライブと精密解析を 1 回で通して `$BENCH/mf/<名前>.funnel.json`。並べてよい: 時間は測らない）
- 集計: `MF_DIR=$BENCH MF_SETS="IMG_5046_orig:mf/IMG_5046_orig.funnel.json:truth/IMG_5046.ref.json,…" MF_SOLVE="IMG_5046=12.88,IMG_5047=14.62,IMG_5048=21.04,IMG_5049=12.79"
  MF_OUT=$BENCH/mf/mf.json npx vitest run -c vitest.debug.config.ts tests/debug/markerFirst.debug.test.ts --silent=false`（`MF_PER=1` で本ごと、`MF_ANGLE` で見えているはずの面の角度）

## マーカーを先に読む M2（試作の上限）

- M1 と同じ材料のあと、`markerfirst2.sh <動画> <orig|5000k|2500k|1500k>`（16 本。`WT=測る版の worktree`。ライブと精密解析を 1 回で通し、面を使わずに部品
  `src/aruco/markerFirst.ts` を動かした記録を `$BENCH/mf2/<名前>.mf2.json`。`REAL_MF2_OPTS` で部品の設定。並べてよいが、時間（f）は 1 本だけで測り直す:
  `OUT=mf2t REAL_NOLIVE=1`）
- 集計: `MF2_DIR=$BENCH MF2_SETS="IMG_5046_orig:mf2/IMG_5046_orig.mf2.json:truth/IMG_5046.ref.json,…" MF2_SOLVE="IMG_5046=12.88,IMG_5047=14.62,IMG_5048=21.04,IMG_5049=12.79"
  MF2_OUT=$BENCH/mf2/mf2.json npx vitest run -c vitest.debug.config.ts tests/debug/markerFirst2.debug.test.ts --silent=false`（`MF2_PER=1` で本ごと、`MF2_VARS` で前の姿勢の
  決め方 v0・c250・c500・c1000、`MF2_MINST`・`MF2_NOSLAB` で姿勢を出す決まりを後から厳しく、`MF2_BAD` で間違えたフレーム）→ `python3 mf2sum.py $BENCH/mf2/mf2.json v0 精密解析`

## 読めないマスを別の読み方で読む（指の判定・明るさの取り方・向きのあるシャープ）

- M1 と同じ材料のあと、`unread.sh <動画> <orig|5000k|2500k|1500k>`（16 本。`WT=測る版の worktree`。精密解析（本体の条件で止まったフレームを飛ばす）を通し、
  組み立てた面のマスごとに指の判定・直接読めた ID・読み方ごとの ID（`tests/debug/lib/unreadTap.ts`、`realVideo` の `REAL_UNREAD`）を `$BENCH/unread/<名前>.unread.json`、
  指と判定したマスの切り抜きを `$BENCH/unread/crops`。並べてよいが、時間は 1 本だけで測り直す: `OUT=unread-time CROPS=`）
- 指の判定の直し方を足したときは、指の判定だけを測り直す: `OUT=unread-skin CROPS= REAL_UNREAD_ONLY=base`（読み方は base だけ読む）
- 集計: `UNREAD_DIR=$BENCH UNREAD_SETS="IMG_5046_orig:unread/IMG_5046_orig.unread.json:truth/IMG_5046.ref.json,…" UNREAD_SKIN="IMG_5046_orig:unread-skin/IMG_5046_orig.unread.json,…"
  UNREAD_FIX=L30 UNREAD_SOLVE="IMG_5046=12.88,IMG_5047=14.62,IMG_5048=21.04,IMG_5049=12.79" UNREAD_OUT=$BENCH/unread/joined.json UNREAD_CROPLIST=$BENCH/unread/croplist.json
  npx vitest run -c vitest.debug.config.ts tests/debug/unreadCells.debug.test.ts --silent=false`（`UNREAD_PER=1` で本ごと、`UNREAD_UNIONS` で組み合わせ）
  → `python3 unreadsum.py $BENCH/unread/joined.json [$BENCH/unread-time/time.json]`（表）・`python3 unreadmontage.py $BENCH/unread/croplist.json $BENCH/unread/crops <出力> 10 _orig`
  （色 × 読めていたか ごとに 10 枚ずつ並べた画像。行の名前は標準出力）

## 深い解き直しを待たないために（読みが薄い区間だけ広げる。2026-12-04）

- 材料: 上の「既定の切り替えの判断」と同じ（`mat/` の原画質 7 本と `cropmat/` の画面全体 1280 の 63 本、止めた時刻 `rv/stops.jsonl`）
- 書き出した観測で 1 本ずつ: `WT=版の worktree bash deepthin.sh <出力> <old|thin> ['<DT_THIN の JSON>'] [track]`（`deepThin`。段ごとの時間・
  2 回目に入ったか・正解が前向き / 後ろ向きの候補から消えた所）→ `python3 deepthinsum.py <出力>/rows.jsonl`。消えた所の前後の読みは `DT_PER=1`
- 本体の流れ（`Refiner.result`）: `METHODS=old,old-nodeep,thinA,thinF,thinF-nodeep THINS='{"A":{…},"F":{…}}' WT=… bash refiner.sh <出力>`（前向きだけ広げる Ff は
  `METHODS=thinFf,thinFf-nodeep THINS='{"Ff":{…,"backward":false}}'`）
  （`-nodeep` は 2 回目を省く: `RefineInput.deep: false`）→ `refinerCompare`（上と同じ）→ `python3 thinsum.py <出力>/rc.jsonl old,old-nodeep,thinA,thinF,thinF-nodeep`

## 軽い回転途中の形（2026-12-11。`src/aruco/turn.ts`・`arucoTurnGate`・`arucoTurnStep`）

- 材料: 実機の書き出し `real-2026-12`（1×1 の 8 本・4 個の 5 本: `scripts/real/fetch.sh`）と、上の「既定の切り替えの判断」と同じ bench-2 の画面全体 1280
  （`cropenc/`。4 個の配置なので `REAL_DESIGN=quad-half`: 4 個の配置を消した `0894715` より前の版（`c0d7c79` まで）でだけ測れる。始まりの状態 `start/`・止めた時刻 `rv/stops.jsonl`・正解 `truth/`・`bm/`）
- 1 本ずつ: `bash turnlight.sh <ラベル> <worktree> '<REAL_REFINE_CFG の JSON>' R:<書き出し> B:<動画>:<5000|2500>:<0|1|2> …`（`TL=出力の親`。済んだ本は飛ばす。
  実機は `realVideo` の `REAL_VIDEO` だけ（アプリと同じか・段・認識の時間 `recog`）、bench は `REAL_METHODS=old`・`REAL_METHODS_REUSE=1` のあと `refinerCompare`）
- 全部を本ごとに版・設定を続けて: `OLD=元の版の worktree NEW=測る版の worktree bash turnlight-full.sh`（4 通り × 55 本で 5 時間ほど）
- 集計: `python3 turnlightsum.py <TL> f-old f-exact f-gate05 f-step6`（実機・bench の行と、ラベルごとの合計）
- 関数ごとの時間: `realVideo` の `REAL_REFINE_PROFILE=1 REAL_NOLIVE=1`（読む間だけ node:inspector で取る。`TOP=関数の数`）。
  合図の見落とし: `REAL_TURN_PROBE=0.05,0.1,0.2 REAL_TURN_PROBE_OUT=probe.jsonl`（回転途中の形はいつも掛けて、合図のしきい値ごとに、形が見つかったのに掛けなかったフレームを数える）
