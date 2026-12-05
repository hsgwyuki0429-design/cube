# 部品の一覧（棚卸し）

アプリが育つうちに増えた部品の一覧と、外して測った効き目。**今の決まりは `CLAUDE.md`、経緯と数字は `docs/history.md`**（ここの「入れたとき」の
数字はそこから引いた）。この一覧は main `deccc5c`（2026-12-05）の時点のもの。測った数字はその版に対するもの（下の「外して測る」）。

- 「ライブ」「精密」= 本体の既定でその経路で使うか（○ 使う・× 使わない・△ 条件つき）
- 「切り替え」= 本体の設定・URL・`PipelineConfig` などの名前。src を変えずに外せないものは「なし」
- 「入れた PR」: このリポジトリの git の履歴は #94（`0106345`、2026-11-14）から。それより前に入った部品は「#94 以前」
- 重さは分かる範囲で（Node の 1 フレームの時間。iPhone は 2〜3 倍）

部品の数: 認識 27・精密解析の解き直し 26・ライブ 30・使っていない / お蔵入り 12（重なりあり）。

---

## 1. 認識（`src/aruco`・`src/vision/arucoFrame.ts`・`src/vision/pipeline.ts`）

ライブは `controller.liveConfig()` = `stickerPipeline(STICKERS)` + `arucoRegion`・`arucoTrack`・`arucoGrid` + `arucoTurn: false`・`arucoColorFill: false`
（`arucoUnslotted` は `?unslotted=1` だけ）。精密解析は `Refiner` が `DEFAULT_PIPELINE` + `REFINE_PIPELINE`（`arucoReread: 0`・`arucoGrid`・`arucoFineWindows: false`）+
`controller.pipelineConfig()` に、**`arucoThorough: true`・`arucoRegion: true` を最後に上書き**する（`refine.ts` の constructor）。`arucoThorough` のとき縮めない・
`liveMarkers` を通らない（毎フレーム検出）。精密解析の `arucoRegion` は入力の設定では外せない。

| 部品 | 何をしているか | ライブ | 精密 | 切り替え | 呼ばれる所 | 重さ | 入れた PR・そのとき測った効き目 |
|---|---|---|---|---|---|---|---|
| 専用の検出（`quadDetect.ts`・`threshWasm.ts`） | max(RGB) → 局所二値化（窓 11・5・15）→ ラン → 連結成分 → 4 頂点 → 符号を読む | ○ | ○ | `arucoQuad`（`false` で OpenCV） | `processAruco` → `detectorFor` | 画像全体 8.2〜9.4ms・切り出し 3.9〜5.7ms | #94 以前（2026-11）。OpenCV の 0.55〜0.6 倍の時間・精密解析 28.0 → 20.6ms、手順は同じ |
| 二値化の窓 3 通り | 窓 11・5・15 を順に。前の窓で fit 0.97 以上の四角は読み直さない | ○ | ○ | `arucoQuad: {windows}` | `QuadDetector` | 窓 1 つで二値化 1 回分 | #94 以前。2 通りはライブの一致 27% に、1 通りはライブが少し下がる |
| 辺を合わせ直す（`refine`） | 辺ごとに明暗の境目に直線を当てて角を出す | ○ | ○ | `arucoQuad: {refine: false}` | `QuadDetector` | 不明（今回測る） | #94 以前。角の誤差 平均 1.37 → 0.41 画素（OpenCV 比）。手の時刻の後段を直した |
| 欠けたマーカーは隣の同じ ID があるときだけ（`weak`・`sibling`） | 枠が欠けた・細くつぶれたマーカーは、2×2 の隣に同じ ID が読めたときだけ使う | ○ | ○ | `arucoQuad: {weakFit}`（下げると外れる方向。オフにはできない） | `QuadDetector` | 軽い | #94 以前。符号の空きが少ない（512 中 216 が ID）ので偽の ID を出さない |
| 直前のマーカーの周りだけ検出（`arucoRegion`） | 直前のマーカーの範囲（辺の 2.5 倍か長辺の 6%）だけ二値化。縁に触れたら全体でやり直す | ○ | ○（上書き） | `arucoRegion`（**精密解析は外せない**） | `detectMarkers`・`liveMarkers` | キューブが画面の半分で 106 → 77ms | #94 以前。合成の 2171 枚中 2168 枚が全体の検出と同じ位置 |
| 大きく映れば縮める（`SHRINK_SIDE`） | マーカーが 40px 以上なら切り出しを半分に縮めて検出 | ○ | ×（`arucoThorough` で縮めない） | `arucoShrink` | `liveMarkers`・`detectMarkers` | 大きく映る場面で 90 → 78ms | #94 以前。**実機では一度も効いていない**（マーカーが 40px 未満: history の「実機（iPhone）の録画とライブの記録を比べた」） |
| 面の格子で追う（`liveMarkers`・`readKnown`） | 最近の面の格子のマスで明暗を直接読み、検出を省く。外れた面だけ検出 | ○ | × | `arucoGrid` + `arucoTrack`（ライブ） | `processAruco` | 1 マス 0.1〜0.3ms | #94 以前（2026-11 に作り直し）。実物で 77 → 108 マス・違う ID 0。ライブの読めるマスは毎フレーム検出より 3〜12% 少ない |
| 格子で読む（`gridRead.ts` の `gridReadFaces`） | 組み立てた面の読めなかったマスを、格子からマーカーの位置を決めて読む | ○（`liveMarkers` の中） | ○ | `arucoGrid` | `processAruco` | +1ms ほど | #94 以前。1 枚のフレームで新しく読めるのは 1 割ほど（ライブは検出を省けるのが主） |
| 面の組み立て（`reconstructFaces`） | ID と向きから面の真ん中を決めて 3×3 の格子を当てる | ○ | ○ | なし | `processAruco` | 不明 | #94 以前 |
| 4 個を 1 枚にまとめる（`virtualMarkers`） | 同じ ID のマーカー 2 個以上で位置を決め、仮想の 1 個にする。1 個なら 4 通りの仮説を ID の揃い方で選ぶ | ○ | ○ | なし（配置で決まる） | `reconstructFaces` | 不明 | #94 以前。M1 で「4 個の配置で位置が決まらない」で捨てた 0.5〜0.8 ID/フレームの 7 割が正しかった |
| 1 列・1 枚の面（`partial`） | 3×3 でない面も、キューブの傾きに合えば使う（3D の傾きには使わない） | ○ | ○ | なし | `reconstructFaces` | 軽い | #94 以前 |
| 正面は 62° まで（`FRONT_MIN_Z`） | いちばんカメラを向いた面でも 62° より傾いていれば正面にしない | ○ | ○ | なし | `reconstructFaces` | 軽い | #94 以前。上の面を正面として観測して R' L D で辻褄を合わせていたのを止めた |
| 回している層を別の格子に（`splitLayer`） | 外側の 1 列だけ格子からずれていれば別の格子 | ○ | ○ | なし | `reconstructFaces` | 軽い | #94 以前 |
| 面の割り当ての入れ替わり（`slotJump`） | 消えた面の代わりにスロットが入れ替わったフレームを捨てる | ○ | ○ | なし | `processAruco` | 軽い | #94 以前。捨てた ID の 96〜98% は正しかった（idFunnel、history の「読めた ID はどこで捨てられているか」） |
| 同じステッカーは 1 か所（`dedupeStickers`） | 2 つの面が同じステッカーを持てば少ない方の面を捨てる | ○ | ○ | なし | `processAruco` | 軽い | #94 以前。上の段がずれた正面を 2 面に組んで見失っていたのを直した |
| 回転途中の形（`turn.ts`・`applyTurnLayers`・`turnSnapshot`） | 回している層・角度を形から求め、層の列を層の格子で置き、追跡の手がかりにする | × | ○ | `arucoTurn` | `processAruco` | 数 ms（ライブで外して 50 → 32ms） | #94 以前。回転途中の合成で誤った色のマス 101 → 32 |
| 色で補う（`colorFill.ts`） | 読めなかったマスに、マーカーの黒枠のすぐ外の色で色だけ付ける（確からしさ 0.5） | × | ○ | `arucoColorFill` | `processAruco` | ライブで外して 16 → 11ms | #94 以前。指が半分までのマスで色が分かる 23% → 62%。ライブでは読み違いで作り変えが起きたので外した |
| ID なし追跡（`idTrack.ts`） | ID が読めなくなったマスに、直前の同じマスのステッカーを引き継ぐ（150ms まで） | ○ | ○ | `arucoIdTrack` | `processAruco` | 軽い | #94 以前。引き継いだ ID はライブ 0.43・精密解析 0.18〜0.23 /フレームで 98〜100% 正しい（idFunnel） |
| 指の判定（`skinFraction`） | 肌らしい点が 15% 超のマスを指とする（ID なし追跡の引き継ぎ止め・`masked`） | ○ | ○ | なし | `processAruco`・`IdTracker` | 軽い | #94 以前。赤・橙の 93〜94% を指と見ている（history の「読めないマスを別の読み方で読む」）。直すと確定の間違いが増えた（依頼文より） |
| 層の側面のずれ（`cellShifts`） | 読んだマーカーの格子からのずれ（手の時刻の材料） | ○ | ○ | なし | `processAruco` → `timing.ts` | 軽い | #94 以前 |
| 色の確かめ（`frameColorFilter`） | 読んだマーカーの色をフレームの中で比べ、合わない ID を捨てる | ○ | ○ | なし | `reconstructFaces`・`gridRead` | 軽い | #94 以前 |
| 読み直し（`reread.ts`） | 読めなかったマスを切り出して拡大し OpenCV で読み直す | × | × | `arucoReread`（数） | `processAruco` | 1 フレームの 3 割 | #94 以前。手順・タイムは同じでフレームを捨てた → どちらも外した（下の 4） |
| 細かい窓（`arucoFineWindows`・`THOROUGH_PARAMS`） | 二値化の窓を 5〜20 に | × | × | `arucoFineWindows` | `detectorFor`（**OpenCV のときだけ効く**） | 1 フレームの 2 割 | #94 以前。手順・タイムに効かず外した |
| マーカーを 1 つずつ追う（`markerTrack.ts`） | 前のフレームのマーカーを少しずらして探す | × | × | `arucoTrack`（`arucoGrid` なしのときだけ） | `liveMarkers`・`detectMarkers` | 不明 | #94 以前。速く回すと毎回外れて検出になった → 格子で追うに置き換え（下の 4） |
| スロットなしの見え方（`arucoUnslotted`） | 捨てたフレームの面をソルブ中の状態の推定だけに渡す | △（`?unslotted=1`） | × | `arucoUnslotted`・`?unslotted=1` | `processAruco` → `liveState` | 軽い | #129。3D の一致は少し上がるが停止の判定が動いた |
| 動きの小さいフレームを選ぶ（`pickFrame`） | 待っている 3 枚から動きのいちばん小さいものを処理 | ○ | × | なし | `vision.worker.ts` | 縮小画像 0.1ms | #94 以前。合成で手順 18 → 19/20・1 フレーム 36 → 21ms |
| 止まったフレームを飛ばす（`StillSkipper`・`Refiner.gate`） | 画素の差と、前のマスの色 25 点で止まったフレームを飛ばす | × | ○ | `RefineInput.gate`（`REAL_REFINE_GATE=0`） | `vision.worker.ts`・`Refiner.push` | 0.1ms | #94 以前。30fps の場面で 1 フレーム 62 → 50ms、手順・手の時刻は同じ |

## 2. 精密解析の解き直し（`src/track/decoder.ts`・`offline.ts`・`src/vision/refine.ts` ほか）

**この作業では測らない**（一覧だけ）。別のセッションがここを変えている最中なので、版 `deccc5c` の時点。

| 部品 | 何をしているか | 既定（精密） | 切り替え | 呼ばれる所 | 重さ | 入れた PR・効き目 |
|---|---|---|---|---|---|---|
| ビームサーチのデコーダ（`MoveDecoder`） | 仮説（状態・姿勢）に 0〜4 手 + 持ち替えを足して観測と照らす | ○（候補 64・4 手・深くは上位 16） | `REFINE_ENGINE`・`engineOptions` | `TrackerEngine` | 解き直しの主 | #94 以前 |
| ID で姿勢を絞る（`idOrientations`）・枝刈り | 読んだセンターの ID で姿勢候補を絞り、子の評価を枝刈り | ○ | なし | `decoder.ts` | 速くする（結果は同じ） | #94 以前（`tests/idPrune.test.ts`） |
| 観測器（`ARUCO_OBSERVER`・`transient`） | 同じ読みが続いたら観測。1 枚だけ見えた状態も観測にする | ○ | `engine.observer` | `observer.ts` | 軽い | #94 以前 |
| 手順の知識（`prior.ts`・`algorithms.ts`）と自分のソルブ（`personal`） | 知らない並びにコストを足す | ○ | `priorWeight`・`personal` | `decoder.ts` | 軽い | #94 以前 |
| 回転途中の形の手がかり（`turnHint`） | 層の回転と合わない手の並びにコスト | ○ | 認識の `arucoTurn` | `decoder.ts` | 軽い | #94 以前 |
| 前向き（`OfflineForward`） | スクランブル後から観測ごとに進めておく（ソルブ中） | ○ | なし | `Refiner.full` | 中央 2.5・最大 10 秒（bench-2 70 本） | #94 以前 |
| 後ろ向き・つなぐ（meet） | 完成から後ろ向き、同じ観測で同じ状態・姿勢になる所でつなぐ | ○ | `backwardMs`（30 秒） | `decodeOffline` | — | #94 以前 |
| 見失いの打ち切り（`STOP_MARGIN`） | 後ろ向きが見失ったら打ち切る | ○ | なし | `offline.ts` | — | #94 以前 |
| 橋渡し（bridge） | 隠れた区間を 10 秒までの表でつなぐ | ○ | なし（`BRIDGE_MS`） | `offline.ts` | 最大 10 秒 | #94 以前 |
| 前向きを補う（`forward-finish`・`finishDeep`） | 届かなければ見えなかった手を足して完成へ（inferred） | ○ | なし | `refine.ts` | — | #100 |
| 後ろ向きだけの答えの確かめ（`startCheck.ts`） | 始まりの状態が違う答えを、回し始める前の確かな読みで照らす | ○ | `startCheck` | `decodeOffline` | 軽い | #101・#102。1.5Mbps の実物 2 本で違う始まりを完成にしていたのを止めた |
| 2 回目の深い解き直し（`DEEP_DECODER`） | 1 回目でつながらなければ候補 256・4 手・後ろ向き 60 秒で解き直す | ○ | `RefineInput.deep: false` | `Refiner.result` | 最大 120 秒（bench-2）・実機 32.8・50.4 秒の待ち | #94 以前。bench-2 70 本で役に立ったのは 15 本中 6 本、確定の間違いも足す。実機では 2 本を完成させた |
| 読みが薄い区間だけ広げる（`thin`） | 1 回目の薄い観測だけ候補を広げる | × | `RefineInput.thin`・`?thin=1` | `offline.ts` | 前向き約 3 倍 | #138。既定にしない（下の 4） |
| ピース方式（`src/track/pieces` の解き直し） | ステッカーの動きの方程式を表の AND で解く | × | `RefineInput.pieces`・`?pieces=1` | `Refiner.decodeByPieces` | — | #100。お蔵入り（下の 4） |
| 手の時刻（`timing.ts`） | 層の側面のマーカーのずれで動き出し・止まり | ○ | なし | `TrackerEngine.timing` | 軽い | #94 以前 |
| 端の時刻を画素で詰める（`fineTiming.ts`） | タイムの両端を画素レベルで | ○ | なし | `Refiner.result` | 軽い | #94 以前 |
| 端の手と時刻を分ける（`edgeTiming`） | 端の手が inferred でも層の動きが見えれば時刻は確か | ○ | なし | `Refiner.result` | 軽い | #100 |
| まとめる前の端の手（`RAW_SLACK_MS`） | 打ち消し合って消えた端の手が 100ms より外なら端を不確かに | ○ | なし | `Refiner.result` | 軽い | #94 以前 |
| インスペクション中の手を端にしない（`isolatedLead`・`clampEarlyStart`） | 離れて残った最初の手を inferred にし時刻を寄せる | ○ | なし | `Refiner.result` | 軽い | #102 |
| 止めた後の手は数えない（`stopCut.ts`） | ライブが止めた時刻の後の手を切る・解き直す | ○ | `RefineInput.stop` | `Refiner.result` | 解き直し 1 回分 | #110 |
| 手をまとめる（`simplifyMoves`・`separateMotions`） | 同じ面の手をまとめ、打ち消しを除く。止まったのを見た無駄は残す | ○ | なし | `merge.ts` | 軽い | #94 以前（`separateMotions` は #100） |
| インスペクションを間引く（`INSPECT_EVERY_MS`） | 回し始めの知らせまで 60ms に 1 枚 | ○ | なし | `vision.worker.ts` | — | #94 以前 |
| 進まなければやり直す（`STALL_MS`） | 30 秒進みが届かなければ Worker を作り直す | ○ | なし | `controller.ts` | — | #94 以前 |
| 解析中に落ちたら残す（`crashGuard.ts`） | 段階を端末に残す | ○ | なし | `controller.ts` | — | #94 以前 |
| 検出を別の Worker に（`DetectPool`） | 精密解析の検出を別の Worker で並べる | △（動画ファイルだけ） | `?refinepool=` | `vision.worker.ts` | — | #94 以前 |
| 止めた後の画面への知らせ（`showFeed.ts`） | 読み・探索の枝を 1 秒 10 回まで | ○ | `RefineInput.show` | `Refiner.onFrame`・`onSearch` | 結果・時間は変わらない | #128 |

## 3. ライブ（`src/track/engine.ts`・`liveState.ts`・`src/app` ほか）

**この作業では測らない**（一覧だけ）。

| 部品 | 何をしているか | 既定（ライブ） | 切り替え | 呼ばれる所 | 重さ | 入れた PR・効き目 |
|---|---|---|---|---|---|---|
| 観測器（`LIVE_OBSERVER`・`repeatMs`） | ID の矛盾 2 倍・1 フレームで観測、合わなければ 250ms ごとに 2 回まで出し直す | ○ | `liveEngineOptions` | `observer.ts` | 軽い | #94 以前 |
| デコーダ（`confirmMargin` 1.0・`priorWeight: 0`） | 手順の知識なし・確定は差 1.0 以内が一致する手まで | ○ | `liveEngineOptions` | `decoder.ts` | — | #94 以前。確定した手の正しさ 15/20 → 18/20（合成） |
| 5 手まで探す（`bridgeDepth`） | 3 手で説明できなければ読みが全部合う手順を 5 手まで | ○ | `bridgeDepth` | `decoder.ts` | — | #94 以前 |
| 向きを手とは別に追う（`orient.ts`・`trackedOrient`） | 動いていないステッカーで持ち替えを安く、動かす層の手に +1.5 | ○ | `orient`・`LIVE_TRACKED_ORIENT` | `engine.ts` | 軽い | #113 |
| ソルブ中の状態の推定（`liveState.ts`） | 表の AND でピース 20 個とセンターの向きを推定 | ○（計測中だけ） | `?livepieces=0`・`setLivePieces` | `engine.ts` | — | #114 |
| 置き直し（`fixRun`・`fixChain`）・決める（`deduce`） | 同じ位置に 3 回続けて読めて食い違うピースを置き直す | ○ | なし | `liveState.ts` | 軽い | #122 |
| 候補が同じ手順になるまで待つ（`agreeWait`） | 3D を候補が一致するまで待つ | × | `agreeWait`（既定で使わない） | `liveState.ts`・`engine.ts` | — | #114。3D の一致が下がった（下の 4） |
| 作り変え（`snap.ts`） | 合わなければ見えている色に合う状態を作って一番にする | ○（スクランブル中は ×） | `snapToView`・`setLiveSnap` | `engine.ts` | — | #94 以前 |
| 見失いからの復帰（`recover.ts`） | 錨から読みが全部合う 8 手までを前後から探す | ○ | `recover` | `engine.ts` | — | #94 以前 |
| スロットがありえないフレーム（`slotCheck.ts`・`sight.ts`） | 置き方に合わないフレームを「何も見えない」として渡す | ○ | なし | `engine.ts` | 軽い | #99 |
| 層が動いた手だけ回して見せる（`liveShow.ts`） | `MoveTiming.moved` の手だけ層を回し、ほかは塗り替え | ○ | なし | `LiveCube3D.tsx` | 軽い | #109 |
| 開始の判定（`homeView.ts`・`startDetect.ts`） | ID で見え方が変わった かつ 層が動いた手 | ○ | なし | `timer.ts` | 軽い | #94 以前・#106 |
| 停止の判定（`stopDetect.ts`） | 揃いの見え方が 10 枚以上で 0.2 秒、追跡の揃いは見え方が食い違わないとき | ○ | なし | `timer.ts` | 軽い | #106 |
| スクランブルの案内（`scrambleGuide.ts`） | 外れたら 3 手以内で戻る手を出す | ○ | なし | `timer.ts` | 軽い | #94 以前 |
| 2 Worker で交互に認識 | コア 4 以上で補助の Worker | ○ | なし | `visionClient.ts` | — | #94 以前 |
| 取りかかり 3 枚まで（`MAX_INFLIGHT`） | 結果の来ていないフレームは 3 枚まで | ○ | なし | `visionClient.ts` | — | #94 以前 |
| VideoFrame のまま渡す（`frameGate.ts`） | 画像にせず Worker と録画へ | ○ | `?solveload=default` | `visionClient.ts`・`recorder.ts` | 実機ソルブ中 36〜38 → 52〜55fps | #117・#124 |
| ソルブ中の重さの配り方（`solveLoad.ts`） | pause・duty50・helperoff・lazy（比べる用） | × | `?solveload=` | `controller.ts` | — | #117（下の 4） |
| 止めた後は休む（`liveRest.ts`） | 精密解析が終わるまでライブの認識を止める | ○ | なし | `controller.ts` | — | #117 |
| 処理の様子（`perfLog.ts`） | 1 秒ごとの処理を書き出しに | ○（書き出し用） | なし | `controller.ts` | 軽い | #116 |
| 撮り方の案内（`captureAdvice.ts`・`captureGuide.ts`） | 近づける・明るく など 1 行 | ○ | 設定で消せる | `PlayScreen.tsx` | 250ms に 1 回 | #116 |
| ライブの記録（`liveLog.ts`） | 読みを残して通し直せるように | ○（書き出し用） | なし | `controller.ts` | — | #94 以前 |
| 3D の揺れをならす（`gyro.ts`） | 姿勢の揺れだけならす | ○ | なし | `LiveCube3D.tsx` | 軽い | #94 以前 |
| GAN タイマー（`ganTimer.ts`） | Bluetooth のタイマーのタイム | △（つないだとき） | 設定 | `timer.ts` | — | #94 以前（実機で未確認） |
| 縮める（`workWidth` 1280） | 長辺 1280 に | ○ | なし | `visionClient.ts` | — | #94 以前 |
| 先に読み直すマス（`cellBelief`・`focusCells`） | 追跡が未確定のマスを Worker に返す | ○（計算だけ） | なし | `engine.ts` → `vision.worker.ts` | 不明 | #94 以前。**読み直しがオフなので効かない**（下の 4） |
| スクランブル中は作り変えない（`setLiveSnap`） | 案内の道筋を乱さない | ○ | なし | `controller.ts` | — | #94 以前 |
| 精密解析の結果でライブを書き換えない | ライブは見えているキューブに従う | ○ | なし | — | — | 決まり |
| ID の矛盾 2 倍（`idBoost`） | 読めた ID を強く信じる | ○ | `LIVE_OBSERVER` | `observer.ts` | — | #94 以前 |
| 1 フレームで観測（`stableFrames: 1`） | 1 フレームでも観測にする | ○ | `LIVE_OBSERVER` | `observer.ts` | — | #94 以前 |

## 4. 使っていない・お蔵入りのコード（消すのはこの作業ではしない）

到達できるかは入口（`src/main.tsx`・`vision.worker.ts`・`solver.worker.ts`・`aruco.worker.ts`）からの import をたどった（型だけの import は数えない）。
**どこからも import されないのは `src/aruco/markerFirst.ts` だけ**。ほかは import されているが、本体の既定では通らない（設定・URL のときだけ）。

| コード | 状態 | 行数（目安） | 消したときに影響するもの |
|---|---|---|---|
| `src/aruco/markerFirst.ts`（M2） | どこからも import されない（M3 は見送り、コードはブランチ `claude/m3-marker-first-refine-dgxhf6`） | 505 | `tests/debug/markerFirst2.debug.test.ts`・`lib/markerFirstTap.ts`・realVideo の `REAL_MF2`・`pose.ts` のコメント |
| ピース方式の解き直し（`src/track/pieces/decode.ts`・`solve.ts`、`table.ts` の `buildTable` まわり、`tables.ts` の `sequencesBetweenStates`、`refine.ts` の `decodeByPieces`・`sights`） | お蔵入り（再開しない: 2026-12-04）。`?pieces=1` だけ | 約 2,950（decode 1,369・solve 938・table の buildTable 約 560・refine 約 80） | `tests/piecesDecode.test.ts`・`piecesBench`・`islandBound`・`refinerCompare` の and・realVideo の `REAL_PIECES`。**`pieces/model.ts`・`tables.ts` の表（`seqTable`・`solveExact`）・`table.ts` の `MEASURED_EPS`・`bitsOf`・`lenBucket` はライブの `liveState` が使うので残す** |
| 読み直し（`src/aruco/reread.ts`・`arucoFrame.ts` の `rereader`・`focus`、`engine.ts` の `cellBelief`・`focusCells`） | ライブ・精密解析とも 0 | 168 + 約 40 | `PipelineConfig.arucoReread`・`focus`、`TrackUpdate.cells`（画面が使っていなければ）。OpenCV の `ArucoBench` は ArUco の画面のテストモードに残る |
| マーカーを 1 つずつ追う（`src/aruco/markerTrack.ts`、`arucoFrame.ts` の `detectMarkers` の追う分・`liveMarkers` の `!grid` の分） | 本体は `arucoGrid` なので通らない | 190 + 約 40 | `PipelineConfig.arucoTrack` の意味（今は「ライブの道に入る」の印も兼ねる: `opts.track && !thorough && opts.region`）、`tests/` の追う方式のテスト |
| 細かい窓（`arucoFineWindows`・`THOROUGH_PARAMS`） | 専用の検出では効かない（OpenCV のときだけ） | 約 10 | ArUco の画面のテストモード・比較用（`arucoQuad: false`） |
| 読みが薄い区間だけ広げる（`thin`、`offline.ts` の `thinAt`・`ThinOptions`） | 既定にしない（`?thin=1`） | 約 60 | `deepThin.debug.test.ts`・realVideo の `REAL_THIN(S)` |
| 候補が同じ手順になるまで待つ（`agreeWait`・`TrackUpdate.agreed`・`AGREE_WAIT_MS`） | 既定で使わない | 約 50 | `liveReplay` の比べ |
| スロットなしの見え方（`arucoUnslotted`・`FrameResult.unslotted`・`unslottedFaces`） | `?unslotted=1` だけ | 約 60 | `liveState` の `unslotted` の入口・`timerEdges` の `TE_UNSLOTTED` |
| ソルブ中の重さの配り方の候補（`solveLoad.ts` の pause・duty50・helperoff・lazy） | 比べる用（既定は vframe） | 22 + `controller.ts` の分岐 | `?solveload=` |
| 検出を別の Worker に（`DetectPool`）のタイマーの解析 | タイマーは `?refinepool=1` だけ（動画ファイルの解析は既定で使う） | （残す） | 動画ファイルの解析 |
| 回転途中の形・色で補うのライブの道 | ライブは外した（精密解析は使う） | （残す） | — |
| 縮める（`SHRINK_SIDE`） | 実機では一度も効いていない（マーカーが 40px 未満） | 約 15 | ライブで近くから撮ったとき |

不要なら消せる量の目安: どこからも import されない 505 行 + お蔵入り・既定で通らない約 3,400 行（ピース方式の解き直し 2,950・読み直し 210・
マーカーを 1 つずつ追う 230 ほか）= src 33,337 行の約 1 割。

---

## 外して測る（1 回目: 認識の部品・精密解析だけ）

**版**: 本体（src）は main `deccc5c`。測る道具は `b8f1eed`（src は `deccc5c` と同じ。realVideo に認識の 1 フレームの時間・`REAL_METHODS_REUSE` を足しただけ）。
git worktree で固定し、計測中は触っていない。1 本ずつ別のプロセスで続けて流した（`scripts/bench/parts-ablation/`）。

**測り方**: 本体の流れ（`Refiner.result`: 解き直し・端の時刻・止めた後の打ち切り）を、精密解析の認識の部品を 1 つだけ外し（`REAL_REFINE_CFG`）、ほかは既定で。
- 材料: bench-2 の原画質 7 本と 1.5Mbps 21 本（7 本 × 切り出しのずらし s0・s1・s2。sha256 は history の「ベンチの材料 bench-2」と 32 本とも一致）、
  実機の書き出し 5 本（`real-2026-12`。sha256 一致）。正解は bench-2 の `buildTruth`、実機は 001714 だけ cam2 の正解（作り直して history の行と同じ:
  完成・93 手・まとめた形でアプリと同じ・開始の差 78ms）
- 始まりの状態・範囲・止めた時刻は CLAUDE.md の表と同じ（止めた時刻は 15fps のライブで `timerEdges`: 4970 5.403・4971 9.522・4972 26.613・
  5046 34.067・5047 41.053・5048 47.138・5049 44.972 秒。history と同じ）
- 数えたもの: `refinerCompare` の行（完成・正解と同じ・確定の間違い（まとめた形 / 状態で照らす）・記録の状態・段・止めた後の待ち = `Refiner.result` の時間・
  端の誤差は「確定」の本だけ）。認識の 1 フレームの時間は `processFrame` の時間（Node・1 本ずつ。他の重い処理と同時に走らせていない）
- 「2 回目」= 2 回目の深い解き直しに入った本（`deep-tried`・`deep`）

**ゆらぎの幅**（外さないときの 1.5Mbps の s0・s1・s2 ごと、各 7 本）: 完成 6・4・6、正解と同じ 4・3・6、確定の間違い（まとめた形 / 状態）15/26・5/7・0/6、
確定 4・4・5、2 回目 4・4・4、止めた後の中央 27.3・50.0・28.6 秒。**ずらしだけで完成が 2 本・正解と同じが 3 本・確定の間違いが 15 動く**ので、
21 本の合計でこれより小さい差は「どちらでもない」とする（1 本ずつの入れ替わりは本ごとの表で見る）。

### 外さないとき（基準）

**原画質 7 本**

| 外した部品 | 本 | 完成 | 正解と同じ | 確定の間違い（まとめた形 / 状態） | 確定 / 一部推定 / 速報値 | 2 回目 | 止めた後 中央 / 最大（秒） | 認識 1 フレーム 中央 / 99%（ms） | 開始の誤差 中央 / 90%（ms） | 終わりの誤差 中央 / 90%（ms） |
|---|---|---|---|---|---|---|---|---|---|---|
| なし | 7 | 7 | 7 | 0 / 0 | 5 / 2 / 0 | 0 | 2.4 / 5.2 | 18.4 / 49.2 | 100 / 742 | 8 / 100 |

**1.5Mbps 21 本**

| 外した部品 | 本 | 完成 | 正解と同じ | 確定の間違い（まとめた形 / 状態） | 確定 / 一部推定 / 速報値 | 2 回目 | 止めた後 中央 / 最大（秒） | 認識 1 フレーム 中央 / 99%（ms） | 開始の誤差 中央 / 90%（ms） | 終わりの誤差 中央 / 90%（ms） |
|---|---|---|---|---|---|---|---|---|---|---|
| なし | 21 | 16 | 13 | 20 / 39 | 13 / 8 / 0 | 12 | 28.6 / 120.7 | 15.9 / 45.6 | 40 / 327 | 45 / 78 |

**実機 5 本**

| 外した部品 | 完成 | 2 回目 | アプリの答えと同じ | 止めた後 中央 / 最大（秒） | 認識 1 フレーム 中央 / 99%（ms） | 001714（cam2 の正解）: 同じ・確定の間違い・開始 / 終わりの誤差（ms） |
|---|---|---|---|---|---|---|
| なし | 5/5 | 2 | 5/5 | 1.5 / 72.3 | 13.5 / 47.0 | ○・0 / 0・116 / -5 |

（止めた後の待ちは Node で 1 本ずつ。2 回目の深い解き直しは時間で切れるまで走るので、1.5Mbps の中央は 2 回目に入った本の多さで決まる。）

### 部品ごと

表の 1 行目は外さないとき（上と同じ）。「本ごと」は外さないときと完成・正解と同じ・確定の間違い・記録の状態・段のどれかが違った本
（完 = 完成・未 = 届かない、同 = 正解と同じ・違 = 違う、確定の間違い まとめた形 / 状態、d = 確定・p = 一部推定、止めた後の秒）。

#### 色で補う（`arucoColorFill: false`）

| 外した部品 | 本 | 完成 | 正解と同じ | 確定の間違い | 確定 / 一部推定 / 速報値 | 2 回目 | 止めた後 中央 / 最大（秒） | 認識 中央 / 99%（ms） | 開始の誤差 中央 / 90% | 終わりの誤差 中央 / 90% |
|---|---|---|---|---|---|---|---|---|---|---|
| 原画質 なし | 7 | 7 | 7 | 0 / 0 | 5 / 2 / 0 | 0 | 2.4 / 5.2 | 18.4 / 49.2 | 100 / 742 | 8 / 100 |
| 原画質 色で補う | 7 | 7 | 7 | 0 / 0 | 5 / 2 / 0 | 0 | 1.7 / 3.1 | 17.5 / 50.5 | 100 / 742 | 8 / 67 |
| 1.5Mbps なし | 21 | 16 | 13 | 20 / 39 | 13 / 8 / 0 | 12 | 28.6 / 120.7 | 15.9 / 45.6 | 40 / 327 | 45 / 78 |
| 1.5Mbps 色で補う | 21 | 15 | 12 | **146 / 215** | 13 / 8 / 0 | 12 | 24.8 / 101.3 | 16.1 / 45.9 | 40 / 107 | 45 / 80 |

| 実機 5 本 | 完成 | 2 回目 | アプリの答えと同じ | 止めた後 中央 / 最大（秒） | 認識 中央 / 99%（ms） | 001714（cam2） |
|---|---|---|---|---|---|---|
| なし | 5/5 | 2 | 5/5 | 1.5 / 72.3 | 13.5 / 47.0 | ○・0 / 0・116 / -5 |
| 色で補う | 5/5 | 2 | **0/5** | 1.3 / **133.8** | 13.3 / 44.2 | ○・0 / 0・116 / -5 |

本ごと（1.5Mbps）: 4970_s0 完違 7/10 → 完違 12/29・4972_s1 完違 5/7 → 未・5047_s0 完同 0/6 → **完違 17/30**・5047_s2 完同 → 未・
5049_s0 完違 8/10（1.0 秒）→ 未（100.9 秒）・**5049_s1 未 → 完違 117/156（確定）**・5049_s2 未 → 完同。
実機: 深い解き直しに入る 2 本が崩れる（001936: アプリ meet・100 手・推定 0 → bridge・182 手・推定 26・72.3 → 133.8 秒、002323: meet → bridge・推定 6・
44.2 → 82.6 秒）。ほかの 3 本は手順がまとめた形で同じで、手の時刻だけ 8〜77 手違う（色で補った読みが手の時刻を決める読みに入っている）。

**分け方: 効いている（磨く候補）。** 外して軽くなるのは認識 1 フレーム 0〜1ms（中央 18.4 → 17.5・15.9 → 16.1、ゆらぎの中）で、ほぼ只。
外すと 1.5Mbps の確定の間違いが 20 → 146（ゆらぎの幅 15 を超える。5049_s1 の 117 を除いても 29 / 59）、実機は 2/5 本の答えが崩れて推定の手が
6〜26 になる。完成・正解と同じの差（−1・−1）はゆらぎの中。**bench-2 より実機で効き目がはっきり出る部品**（実機の深い解き直しの 2 本）。

#### ID なし追跡（`arucoIdTrack: false`）

| 外した部品 | 本 | 完成 | 正解と同じ | 確定の間違い | 確定 / 一部推定 / 速報値 | 2 回目 | 止めた後 中央 / 最大（秒） | 認識 中央 / 99%（ms） | 開始の誤差 中央 / 90% | 終わりの誤差 中央 / 90% |
|---|---|---|---|---|---|---|---|---|---|---|
| 原画質 なし | 7 | 7 | 7 | 0 / 0 | 5 / 2 / 0 | 0 | 2.4 / 5.2 | 18.4 / 49.2 | 100 / 742 | 8 / 100 |
| 原画質 ID なし追跡 | 7 | 7 | 7 | 0 / 0 | 5 / 2 / 0 | 0 | 2.9 / 6.1 | 18.8 / 52.5 | 100 / 742 | 8 / 100 |
| 1.5Mbps なし | 21 | 16 | 13 | 20 / 39 | 13 / 8 / 0 | 12 | 28.6 / 120.7 | 15.9 / 45.6 | 40 / 327 | 45 / 78 |
| 1.5Mbps ID なし追跡 | 21 | 16 | 13 | 20 / 38 | 13 / 8 / 0 | 12 | 27.7 / 124.7 | 16.1 / 44.6 | 40 / 327 | 45 / 78 |

| 実機 5 本 | 完成 | 2 回目 | アプリの答えと同じ | 止めた後 中央 / 最大（秒） | 認識 中央 / 99%（ms） | 001714（cam2） |
|---|---|---|---|---|---|---|
| なし | 5/5 | 2 | 5/5 | 1.5 / 72.3 | 13.5 / 47.0 | ○・0 / 0・116 / -5 |
| ID なし追跡 | 5/5 | 2 | 1/5 | 2.0 / 75.0 | 12.1 / 38.2 | ○・0 / 0・116 / -5 |

本ごと（bench-2 28 本）: 違ったのは 4970_s0 の状態で照らす間違い 10 → 9 だけ。ほかの 27 本は完成・正解と同じ・確定の間違い・状態・段・端の誤差が全部同じ。
実機: 001714・001828・002217 は手順が同じで手の時刻だけ 7〜8 手違う。**002323（深い解き直し）は最後の 30 手ほどが別の手順になり、推定 0 の
確定のまま**（アプリ 89 手 → 91 手。終わりが `R2 D' U2 B2 F2 D2 B2 F2 D2` と半回転が並ぶ形で、間違いの疑いが強い。002323 は cam2 の正解がないので
どちらが正しいかは決められない）。

**分け方: どちらでもない（bench-2 では効き目も重さもない。実機では 1 本の確定の答えを変える）。** 外しても認識 1 フレームの時間は縮まない
（中央 18.4 → 18.8・15.9 → 16.1、実機 13.5 → 12.1。ゆらぎの中）。bench-2 の 28 本では何も変わらない。**bench-2 と実機で食い違う部品**:
実機では深い解き直しの 1 本で確定の手順を変え、変えた先は間違いの疑いが強い（外すと悪くなる側）。2 回目で 002323 に正解を作れれば決められる。

（ほかの部品は計測中: 回転途中の形・格子で読む・辺を合わせ直す・止まったフレームを飛ばす）
