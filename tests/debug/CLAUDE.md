# 計測の道具（`tests/debug`）

`npx vitest run -c vitest.debug.config.ts tests/debug/〇〇.debug.test.ts --silent=false` で動かす。使い方（環境変数）は各ファイルの先頭、経緯と数字は `docs/history.md`。
測り方の決まり（決め手の材料・正解・1 本ずつ測る）は、いちばん上の `CLAUDE.md` の「検証」。

| 見たいもの | 道具 |
|---|---|
| 実物の動画を本体のライブと精密解析に通す | `realVideo`（`REAL_VIDEO=…`。ffmpeg で読む）。精密解析だけなら `REAL_NOLIVE=1 REAL_STILL=1`。揃うまでなら `REAL_END=solved` |
| **精密解析を正解（スマートキューブ・目で読んだ手順）と比べる。設定やコードを変えて何度も** | `cubeBench`（`CB_SETS="書き出し.mp4:正解.json,…"`。書き出しの Swift の読みだけを通すので 1 本数秒。`CB_SHOW=1`・`CB_STOP=1`・読みを間引く `CB_THIN=4`・層の回しの読みが入る前の書き出しは `CB_PAIR=1` で足す） |
| シールの貼り方のずれ・傾きを付けて、覚えて直したものと手順を比べる | `placement`（`PL_SETS`・`PL_OUT`・`PL_OFF`・`PL_TURN`・`PL_NOISE`・`PL_PIN` → `cubeBench` の `CB_READS`） |
| 240fps の録画・Swift の読み | `realVideo` の `REAL_NATIVE=`（録画）・`REAL_NATIVE_READS=1`（書き出しに入った読み。`REAL_NATIVE_REFIT=1` で当てはめを今の Swift の設定でやり直す。`REAL_NATIVE_LAT_OUT=` で読みを書き、`cubelattice-run` で Swift が読み直したものを `REAL_NATIVE_SWIFT=` で通す）・`REAL_NATIVE_SIM=焦点距離`（Swift の読みの代わりを JS で作る）・`REAL_LIVE_NATIVE=焦点距離 REAL_LIVE_NATIVE_GAP=15`（ライブ） |
| 当てはめの層が正解と合うか | `layerMiss`（`LM_SEEN=1`: 答えを見ない層の読みの当たりと拾えた割合。`LM_SEEN_WHY=1` で拾えなかった手の内訳）・`latticeBench`（`LB_REF` で前と同じ結果か）・`motionGap`（見えたマスが 3D の同じマスにあるか） |
| 当てはめが回し終えたと見た層が、正解の 90° ごとの手と合うか（書き出しの読みから。1 本数秒） | `layerRead`（`LR_SETS=`・`LR_OPTS=`・`LR_LIST=1`・`LR_PAIR='{}'` で作り直した読み） |
| 実機で 3D に出したものを正解と比べる | `scripts/real/live-shown.mjs` |
| カメラの条件（シャッター・明るさ・ライト・倍率）ごとに読めた数（書き出しの読みから。1 本 1 秒） | `camRead`（`CR_DIR=`・`CR_MATCH=`） |
| レンズ・距離・ゆがみだけを変えたら | `lensGeom`（`realVideo` の `REAL_MOTION_FRAMES=` の書き出しから） |
| 答えがフレームの読みに合うか | `ansCompare`・`betweenMoves`（手と手の間の状態が読めたか） |
| 合成の手順とタイムの誤差 | `seqBench` |
| 1 フレームの時間 | `refineProfile`（`PROFILE=1`）・`realVideo` の `REAL_REFINE_PROFILE=1` |
| 解き直しだけを比べる | `realVideo` の `REAL_OBS=` で書き出し → `obsReplay`・`decodeBench`・`piecesBench`・`refinerCompare`（`REAL_METHODS`） |
| ライブの追跡だけを比べる | `realVideo` の `REAL_READINGS=` で書き出し → `liveReplay`（3D の見せ方は `LIVE_ANIM=1`）・`liveMiss`（外れの内訳・見えている面の物差し） |
| スクランブル中に見失ったところから戻れるか | `liveScramble`（`SC_FILES=`・`SC_GAP=0,3000`・`SC_OPT='{"path":true}'`・`SC_OFF=1`・違う手 `SC_WRONG=1`） |
| スクランブルの案内が進むまでの遅れ・間違えて「ずれています」を出した時間（スマートキューブつきの書き出し） | `guideLag`（`GL_FILES=`・`GL_OPT=`・`GL_SHOW=1`・`GL_WHY=ms`・`GL_SPANS=1`・小さいシールの見込みは `GL_LOSE=v9`） |
| ライブを Swift の読みで回す案（間引き・先を見る・時間） | `liveSwift`（`LS_SETS=`・`LS_VARIANTS=`・`LS_SEEDS=6`。決まった遅れで流す形は `LS_SHOW=0,300`・小さいシールの見込みは `LS_REFIT=swift LS_LOSE=v9`・読み直した読みは `LS_REFIT=swift LS_READS=フォルダ`） |
| 遅らせて流すライブの 3D の動き（傾きのずれ・手の時刻・飛び） | `liveMotion`（`LM_VIDEO=`・`LM_FWDLAG=`） |
| 遅らせて流すライブの 3D の見せ方（遅れ・手の長さ）を 8 秒で比べる | `liveSwift` の `LS_DUMP=` で書き出し → `livePace`（`PACE_DIR=`・`PACE='{"名前":{"delay":300}}'`） |
| 実機のライブの記録を通し直す | `liveLog`（`LIVE_LOG=`。`scripts/real/README.md`） |
| 読めた ID がどこで減るか | `idFunnel`（`REAL_FUNNEL`・`LIVE_FUNNEL`） |
| Web 版の枠なしの読み（塗り替えた動画を 60fps で） | `bareRead`（`BR_LAT` → `cubeBench` の `CB_READS`） |
| タイムの端 | `edgeTable`（`REAL_EDGES_OUT`・`REAL_EDGE_VARIANTS` → `scripts/bench/edgesum.py`） |
| fps を落として比べる | `scripts/fps/`（`REAL_REFINE_FPS`・`REAL_CAPTURE_FPS`・`seqBench` の `FPS`） |
| 3D 再生 | `solveShow`・`easyView`・`stages` |

- ライブの良し悪しは「3D に出した状態が本当の状態と同じだった時間の割合」（遅れ 300ms まで）。対戦向けには「見えている面だけ」の割合も見る
- 精密解析の追跡の設定は本体と同じにする（`controller.engineOptions` の `ARUCO_OBSERVER`）
- 60fps の Web 版を確かめるときは、本体の録画の画質でも通す（元の画質だけでは実機で起きる問題が出ない）:
  `ffmpeg -vf scale=1280:-2 -r 60 -c:v libx264 -profile:v baseline -preset veryfast -tune zerolatency -b:v 5000k -maxrate 5000k -bufsize 2500k -g 60`。
  x264 は既定だと毎回違う動画になる（`-threads 1` なら同じ）
- fps は `REAL_FPS=6・10・15・20` と全フレームで比べる。処理時間で捨てる `REAL_K` はぶれる
- アプリの重さ（fps）を E2E で見るときは、デモの合成カメラ（15〜20fps しか出ない）でなく、偽のカメラに 60fps の合成動画を流す
  （`fakeCamVideo` → `E2E_FAKECAM`・`E2E_SCRAMBLE`・`E2E_VIEWPORT=393x852`・`E2E_PERF` → `scripts/perf-table.mjs`）。Worker の数とメモリも偽のカメラ（Chromium の
  `--use-file-for-fake-video-capture`）で測る。場面ごとの fps は実機の書き出しを `fpsPhases` で
