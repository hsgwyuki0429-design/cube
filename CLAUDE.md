# CLAUDE.md — CubeVision

カメラ1つで、各ステッカーに色付き ArUco マーカーを貼った 3x3 ルービックキューブの回転を追跡し、3D キューブで再現する PWA。
このファイルは**今の決まり**だけを書く。実装前に必ず参照すること。

- 使い方・しくみの概要: `README.md`
- **経緯・計測の数字・試してやめたこと: `docs/history.md`**（設定を変える・新しい方式を試す前に検索して、同じことを試していないか
  確かめる。分かったことはそこに足す）
- **これからの計画・作業の順番・決めた方針: `docs/roadmap.md`**（作業を始める前に読み、済んだら状態を書き換える）
- ArUco の初期の調査: `docs/aruco-phase0.md`。元の企画: `docs/cube-vision-plan.md`（オンライン対戦などはまだ範囲外）

---

## 全体像

スキャン → 追跡 → 3D 再現 → タイマー → 履歴 まで動く。経路は 2 つ:

- **ライブ**（リアルタイムの追跡と 3D）: **見えているキューブに従う**。3D は見えているキューブと同じ色の組み合わせ・同じ傾きにする
  ことを最優先にし、手順を追えたときだけ回して見せる。追えなければその場で見えている色に作り変える（`src/track/snap.ts`）。手順の知識は
  使わず、精密解析の結果でライブを書き換えない
- **精密解析**（録画を解析してタイム・手順を確定）: タイマーのインスペクションから裏で進め、止めたら残りを解析して確定する。正確さは
  ここで出す。覚えた手順（PLL・OLL・F2L・自分のソルブ）は見分けにくい区間の手を選ぶのに使う

品質の基準は、合成カメラ（デモ）での E2E と、実物の動画（下の「検証」）。

**認識は ArUco マーカー専用。** マーカーの ID から色（センターの面）が決まるので、揃ったキューブならスキャンなしで始められる。
普通の色のステッカー・ステッカーレス・手の検出（MediaPipe）は削除した。

- **ステッカーは既定で 4 個の配置**（`STICKERS`、`src/aruco/design.ts`）: 自作 3×3 の 54 種類 `unique54`（マスごとに違う。
  ID = facelet 番号で向きも決めて貼る。1 枚の ID と向きから面の真ん中が分かる `centerOffset`）のマーカーを、幅 1/2 で 2×2 に 4 個
  （`quad-half`。同じ ID・同じ向き）。印刷用 PDF は `docs/stickers/cubevision_unique54_designs.pdf` の 5 ページ目
  （`node scripts/aruco-stickers.mjs designs`）。4 個は指に強く、ぶれ・遠さに弱い。デモ・E2E の合成キューブもこれを描く
- **1 個の配置**（`standard`。1 枚に大きいマーカー 1 個・PDF の 2 ページ目 16mm）を**設定の画面の「ステッカー」**か URL の **`?stickers=standard`**
  で選べる（下の「認識」の「配置の切り替え」）。**既定は 4 個のまま**（実機で比べてから決める: `docs/roadmap.md` の「マーカーの配置」）
- 認識の部品（`src/aruco/`）はほかの符号（`aruco12`・`aruco`）と配置（1 個 `standard` など）も扱える（`PipelineConfig.stickers`・
  `arucoDesign`。テスト・ArUco の画面のテストモード・比較用）
- **検出は専用の検出器**（`src/aruco/quadDetect.ts`。二値化は WASM SIMD `src/aruco/threshWasm.ts`、同じ結果の JS もある）。認識の Worker は
  OpenCV を読み込まない。OpenCV.js は ArUco の画面のテストモード・ほかの符号と配置・比較用（`arucoQuad: false`）だけ
- **3D キューブ**は three.js で直接描く（`src/ui/cubeScene.ts` 1 つ: ライブ `LiveCube3D.tsx`・記録のリプレイと X クロス `ReplayCube.tsx`・
  動画の解析 `src/aruco/timedCube.tsx`）。cubing.js の TwistyPlayer は使わない。状態は facelet の色で持ち、手は層を回して見せ（1 手 190ms・
  半回転 270ms、溜まれば速める: `src/ui/turnTiming.ts`）、回し終えたら塗り替える。**ライブで層を回して見せるのは、その手の層が動いたのを
  フレームで見た手だけ**（`MoveTiming.moved`。見ていない手・推定した手は順番が来たら回さずに塗り替える。見せ方の決まりは
  `src/ui/liveShow.ts`、追跡の状態は変えない。傾けただけで面の割り当てが入れ替わったのを手で説明したものを回して見せないため。
  カメラを向いた面の手・隠れた層の手も塗り替えになる: `docs/history.md`）。ソルブ中（下の「ライブの状態の推定」）も同じ。候補の状態が
  どれも同じ手順になるまで待つ見せ方（`agreeWait`・`TrackUpdate.agreed`・`AGREE_WAIT_MS`）は残してあるが既定では使わない（3D の一致が下がった）。作り変えはソルバーを通さずその場で塗る。**向きはカメラの映像と全く同じ**
  （キューブ固定 → カメラ = 傾き R · 持ち方。鏡像のプレビューなら 3D も CSS で鏡像）。揺れだけならす（`src/ui/gyro.ts`）。定点の表示は
  少し上・右から見下ろす（`setEye(false)`）。記録のリプレイの 1 手は 200ms より短くしない

---

## アーキテクチャ原則

### 1. 状態と観測を完全に分離する

```
src/cube   CubeState（真実）   ← 純粋な状態機械。カメラも DOM も知らない
src/track  TrackerEngine      ← 観測から「どの手が起きたか」を推定。カメラも DOM も知らない
src/vision Vision             ← 映像 → マーカー → 見えている面・各セルの Lab・ステッカーの ID（src/aruco の部品を使う）
```

`src/cube` と `src/track` は Node（Vitest）でそのまま動くこと。DOM やカメラの依存を混ぜたら設計ミス。

### 2. カメラは「観測」でしかない

**映像から直接手順を組み立てない。** 仮説（キューブ状態 + 24 通りの姿勢）に候補手を適用し、予測される見え方と照合して選ぶ
（`src/track/decoder.ts` のビームサーチ）。回転途中の形で見えた層の回転も、手を決めるのではなく合わない手の並びのコストを上げる手がかり
としてだけ使う（手を**安くはしない**）。

### 3. 認識できないときは正直に出す

矛盾が続いたら `uncertain` → `lost` に落とし、UI に明示する。推定した手（直接見えなかった手）は `inferred` として区別する。
**無理に推測して誤った手順・タイムを「確定」として記録するのが最悪。** 一方で、解析は必ず何かの結果を出す（下の「タイマーと精密解析」）。

### 4. メインスレッドを塞がない

- 画像認識と追跡エンジンは `src/vision/vision.worker.ts`。ソルバーは `src/cube/solver.worker.ts`
- 精密解析は同じ Worker スクリプトの**別インスタンス**（`RefineClient`）。動画ファイルの解析もさらに別のインスタンス
- ライブの認識はコアが 4 つ以上なら Worker 2 つで交互に処理する（補助の Worker は認識だけ。追跡は主の Worker が通し番号の順に。
  録画の圧縮が詰まっている間・止めた後の精密解析の間は補助を休ませる: `FrameRecorder.congested`）
- フレーム取得は `requestVideoFrameCallback`。結果の来ていないフレームは 3 枚まで（`MAX_INFLIGHT`）、Worker は空いたら待っている中で
  **動きのいちばん小さいもの**を処理する（`pickFrame`）。時刻は撮影時刻（`captureTime`）。タイム・手の時刻はすべてこの時間軸
- ライブの認識はフレームを長辺 `workWidth`（既定 1280。1280 未満にしない）に縮める
- 精密解析の検出を別の Worker に分ける `DetectPool`（`src/vision/detectPool.ts`）は動画ファイルの解析だけ既定で使う。タイマーの解析は
  URL の `?refinepool=1` で試せる（既定で使わない理由は `docs/history.md`）
- **cubing.js のソルバーはブラウザでは必ず `solver.worker.ts` 経由**（`src/cube/solver.ts`）。メインのバンドルから使うと、cubing.js の Worker が
  アプリ本体のチャンクを読み込んで落ちる
- **ソルブ中の重さ**（ライブ 2.5）: ソルブ中は精密解析の Worker が 1 コアを使い切り（実機で止めた時 6〜12 秒遅れ）、カメラのフレームが本体に
  届く数が落ちる。**カメラのフレームは `VideoFrame` のままライブの Worker と録画に渡す**（`vframe`。画像にする・縮める・描くのはメインスレッドで
  しない。実機の iPhone でソルブ中のカメラ 36〜38 → 52〜55fps・メインスレッド 580 → 30ms/秒）。**今までのやり方に戻すのは、VideoFrame がない・Worker で描けないと分かった・映像が届いているのに
  30 回続けて作れない・渡せない（`MAX_FAILS`）ときだけ**（`src/vision/frameGate.ts`。ライブと録画で同じ）。映像のフレームがまだない
  （`readyState` が `HAVE_CURRENT_DATA` より前・InvalidStateError）ときは、そのフレームだけ渡さずに次を待つ（1 回の失敗で戻すと、iPhone で
  ずっと bitmap になりソルブ中が 42fps だった）。書き出しの `framePath` に一時的に渡さなかった回数（`liveWaits`・`recorderWaits`）。URL の `?solveload=default` で今までのやり方（ほかの候補 `pause`・`duty50`・`helperoff`・`lazy` は
  比べる用: `src/app/solveLoad.ts`）。**止めた後は精密解析が終わるまでライブの認識を止める**（`src/app/liveRest.ts`。時間では切らない。
  間引いて 0.5 秒に 1 枚でも遅くなった。20 秒で切っていたら、ライブが戻った後の精密解析が 1 秒 49 → 4.5 枚に落ち、待ちが 38.7 秒になった）。
  ただし**「次のソルブ」でタイマーの場面が done から離れたら休みを解く**（休み中に回したスクランブルをライブが見ず、スクランブル中は作り変えないので
  案内が崩れる。精密解析はそのまま続ける）。1 秒ごとの処理の様子（`src/app/perfLog.ts`。休んで送らなかったフレームは `rest`）・実際に使ったフレームの
  渡し方（`framePath`・戻した理由）・休みの区間と終わった理由（`rests`）を書き出しに入れる: `docs/history.md` の「ライブ 2.5」
- **`solver.worker.ts` の受け口は、名前（`cubevision-solver`）で自分の Worker の中だけ、自分の形のメッセージ（数字の id と決まった種類）だけを
  受けること。** cubing.js の探索の Worker も同じまとまりを読み込むので、そうしないと Worker が際限なく増える（iPhone でタブごと落ちた
  本当の原因だった）。Worker の数とメモリは偽のカメラ（Chromium の `--use-file-for-fake-video-capture`）で測る

### 5. カメラなしで検証できる状態を保つ

- `tests/arucoCube.ts`（ソフトウェアレンダラ: 崩した状態・向き・視点・回転途中の層とぶれ・指・ぶれ・マーカーの配置）で合成画像を作り、
  認識・追跡・精密解析を Node で試験する。場面の集まりは `tests/arucoScenes.ts`
- `src/synthetic/`（three.js の合成カメラ）でアプリ全体をヘッドレス Chromium で動かす（`npm run e2e`）
- 重い計測は `tests/debug/*.debug.test.ts`（`npx vitest run -c vitest.debug.config.ts …`）。使い方は各ファイルの先頭
- **実機の書き出しは 1 つのファイル**（開発用の「書き出す」: `src/ui/bundleExport.ts`）: `?debug` か設定の「開発用の書き出し」がオンなら、止めた後の画面に
  「書き出す」と最後のソルブの様子（要約: `src/app/solveSummary.ts`。止めた後の待ち・解析の結果と段・フレームの渡し方・休み・ソルブ中のカメラ fps・
  ライブの枚数・読めたマスの中央・面なしの割合・録画の抜け）を出す（`src/ui/DevExport.tsx`）。押せるのは精密解析が終わってから（「解析中」）。
  ファイルは今の録画の MP4（`cubevision-日時-タイム-配置.mp4`: 配置は `quad`（4 個）・`std`（1 個）。iPhone は共有シートの「ファイルに保存」）に、そのソルブを通し直せる分のライブの記録
  （`LiveLog.toJSON(from)`: 録画の始まりの 2 秒前より前でいちばん新しい始まりの候補から。gzip した JSON を uuid ボックス `LIVE_LOG_UUID`）と、
  メタデータに要約（`summary`）・組の印（`pair`: 記録の番号）を入れたもの。材料は解析が終わったときに作る（押したらすぐ共有シート）。
  手元の道具はこの 1 つをそのまま読む: `REAL_VIDEO=`・`LIVE_LOG=`（`LIVE_LOG_REC` を省ける）・`FPS_REC=`・`RS_FILES=`。まとめて表にするのは
  `node scripts/real-table.mjs フォルダ`（今までの録画とライブの記録の組も読む。配置の列・`--group stickers` で配置ごとの中央の行と
  recordingStats の「配置ごと」と同じ表: `tests/debug/lib/layoutTable.ts`）。E2E は `E2E_MODE=timer E2E_BUNDLE=フォルダ E2E_EXPORT_CHECK=1`
- 実機のライブの記録: 設定画面の「ライブの記録を書き出す」（`src/track/liveLog.ts`）→ 手元で `LIVE_LOG=ファイル` で
  `tests/debug/liveLog.debug.test.ts` に通し直す（追跡は読みだけで決まる）。古い読みを捨てるときは区切りの始まりを追跡が落ち着いていた時点
  （`TrackerEngine.checkpoint`）に進めるので、捨てた後も通し直せる（版 2。版 1 は `LIVE_LOG_FROM=inspect`）。正解は `LIVE_LOG_REC=同じソルブの録画の書き出し`
  か書き出しに添えた `analysis`（記録の `Solve.moves` の時刻は精密解析の回し始めからで、`timer.startT` からではない）。`LIVE_LOG_PIECES`（`off`・`'{}'`）で推定のあり・なしを比べる。
  記録に直前のソルブの解析がなければ `liveLogTruth.debug.test.ts` で読みから正解の代わりを作り `LIVE_LOG_TRUTH` に渡す。E2E は `E2E_LIVELOG=フォルダ`
- 実機の録画: 設定画面の「録画を書き出す」→ 手元で `REAL_VIDEO=ファイル` で精密解析し直す（下の「検証」の「実機の録画で確かめる」）
- 重さ（fps）を E2E で見るときは、デモの合成カメラ（メインスレッドで描くので 1 秒 15〜20 枚しか出ない）ではなく、偽のカメラに 60fps の合成動画を
  流す（`tests/debug/fakeCamVideo.debug.test.ts` → `E2E_FAKECAM`・`E2E_SCRAMBLE`・`E2E_VIEWPORT=393x852`・`E2E_PERF` → `scripts/perf-table.mjs`）。
  場面ごとの fps は実機の書き出しを `tests/debug/fpsPhases.debug.test.ts` で

---

## キューブ状態モデル仕様（この通りに実装済み。変えないこと）

facelet の直接置換テーブルを手書きすると必ず間違える。**3D座標モデルで実装する**（`src/cube/model.ts`）。

### 状態の表現

54 枚のステッカー色（`Uint8Array`）。センターは動かない（フェイスターンのみ）ので、**色 = そのセンターの面番号**。
どんな配色のキューブでも同じ扱いになる。facelet 番号は `face * 9 + row * 3 + col`（face は U R F D L B の順）。
中層回しはセンター基準では両側の面を回したのと同じになる。

### 面の法線

| 面 | 法線 |
|---|---|
| U | [0, 1, 0] |
| R | [1, 0, 0] |
| F | [0, 0, 1] |
| D | [0,-1, 0] |
| L | [-1,0, 0] |
| B | [0, 0,-1] |

### 回転（時計回り、面の外向き法線側から見て）

座標にもステッカー法線にも同じ変換を適用する。

| 手 | 対象レイヤ | 変換 (x,y,z) → |
|---|---|---|
| U | y == 1 | (-z, y, x) |
| D | y == -1 | (z, y, -x) |
| R | x == 1 | (x, z, -y) |
| L | x == -1 | (x, -z, y) |
| F | z == 1 | (y, -x, z) |
| B | z == -1 | (-y, x, z) |

キューブ全体回転: `x` = 全キュービーに R の変換、`y` = U の変換、`z` = F の変換。

### facelet 抽出フレーム

面 `f` のセル (row, col) に対応するキュービー座標: `pos = normal + rowdir * (row - 1) + coldir * (col - 1)`

| 面 | rowdir | coldir |
|---|---|---|
| U | [0,0,1] | [1,0,0] |
| R | [0,-1,0] | [0,0,-1] |
| F | [0,-1,0] | [1,0,0] |
| D | [0,0,-1] | [1,0,0] |
| L | [0,-1,0] | [0,0,1] |
| B | [0,-1,0] | [-1,0,0] |

この向きは「各面を F の隣に開いたとき、カメラから見える向き」と一致する。カメラフレームの面（正面=F、上=U、右=R…）の
セル並びにも同じ表を使う（`src/vision/layout.ts`）。

### 姿勢

`ORIENTATIONS[o]` はキューブ固定フレーム → カメラフレーム（+x = 画像の右、+y = 上、+z = カメラ側）の回転行列（24 通り）。
`VIEW[(o*6 + c)*9 + cell]` は「姿勢 o のとき、カメラの面 c のセル cell に見える facelet」。
「自分視点」（カメラが自分の方を向いている）での表示・表記は、カメラフレームを y2 回したもの。

### 必須のユニットテスト（`tests/model.test.ts`）

1つでも落ちたらモデルが壊れている。

- `U` を4回 → 初期状態 / 各18手とその逆手 → 初期状態
- `(R U R' U')` ×6、T-perm ×2 → 初期状態 / 任意のスクランブルとその逆順 → 初期状態
- 各色は常に9枚 / `y` を4回 → 初期状態 / `x y x' y'` 系の整合性
- cubing.js の KPuzzle と同じ状態になること（`tests/pattern.test.ts`）

---

## 認識（`src/vision/arucoFrame.ts`・`src/aruco`）

1 フレームは `processFrame`（`src/vision/pipeline.ts`）→ `processAruco`: 検出 → 面の組み立て → 格子で読む → 色で補う → ID なし追跡 →
回転途中の形。面の各セルを代表色（`ARUCO_REFS`）の Lab にして `FrameResult` で返すので、観測器・デコーダ・スキャン・精密解析は色の読みと
同じ形で動く。`memory`（フレームの間で引き継ぐもの）は映像ごとに 1 つ。

- **検出**: 明るさは max(R, G, B)。直前のフレームのマーカーの周りだけで検出する（`arucoRegion`）。二値化の窓は 3 通り（減らすと
  ライブも精密解析も崩れた）
- **面の組み立て**（`reconstructFaces`、`src/aruco/cube.ts`）: マーカーの ID と向きから面の真ん中を決め、3×3 の格子を当てる。4 個の配置は
  同じ ID のマーカーをステッカーにまとめ、2 枚以上で位置が決まる（`virtualMarkers`）。1 枚だけならマスごとに読んだ ID の揃い方で選ぶ。
  1 列・1 枚の面も使う（`partial`）。正面は、いちばんカメラを向いた面でも 62° より傾いていれば作らない（`FRONT_MIN_Z`）
- **回している途中の層は別の格子**（`splitLayer`・`applyTurnLayers`）。同じステッカーは 1 か所だけ（`dedupeStickers`）
- **格子で読む**（`src/aruco/gridRead.ts`、`arucoGrid`）: 面の格子からマーカーの位置を決めて明暗を直接読む
- **色で補う**（`src/aruco/colorFill.ts`）: マーカーの黒い枠のすぐ外側だけで色を測る。**ライブでは使わない**
- **ID なし追跡**（`src/aruco/idTrack.ts`）・**回転途中の形**（`src/aruco/turn.ts`。**精密解析だけ**: `arucoTurn`）
- **面の割り当ての入れ替わり**（`slotJump`）・**スロットがありえないフレーム**（`src/track/slotCheck.ts`。センターの ID と面どうしの接し方から
  決まる置き方に合わないフレームは、ライブの追跡に「何も見えなかった」として渡す。見え方は `src/track/sight.ts`）。`slotJump`・正面なしの
  フレームの面を、スロットなしの見え方（`FrameResult.unslotted`・`arucoUnslotted`）としてソルブ中の推定だけに渡す道は **`?unslotted=1` のときだけ**
  （3D の一致は少し上がるが停止の判定が動いた: `docs/history.md` の「読めた ID はどこで捨てられているか」）
- **読めた ID が各段でどれだけ残ったか**は `tests/debug/idFunnel.debug.test.ts`（`realVideo` の `REAL_FUNNEL`・`liveReplay` の `LIVE_FUNNEL`。正解は
  `buildTruth`。精密解析の結果を正解にすると、まとめた手の途中の状態がなく読みの 4〜7% が間違いに見える）。認識の記録（`idFunnel`・`setFaceTrace`）は
  調査用で、本体では使わない
- 読み直し（`src/aruco/reread.ts`、`arucoReread`）はライブ・精密解析とも使わない

**配置の切り替え**（設定の「ステッカー」= `Settings.stickerLayout`、または `?stickers=standard`。既定は `quad-half`）: `STICKERS` は起動したときに
決まる（`stickersAtStart`: URL が優先、なければ設定。設定の画面で変えたら保存して `?stickers=` を外して読み込み直す。解析中のソルブがあれば
確かめてから。Worker は受け取った `PipelineConfig.arucoDesign` を使う）→
`stickerPipeline`（認識の設定。1 個の配置も専用の検出: `arucoQuad: true`。`arucoQuad` を省いたときの既定 `usesQuad` は変えないので、配置だけを
指定したテスト・比較は今まで通り OpenCV）→ `controller.pipelineConfig` を通るので、ライブ・精密解析・スキャン・開始と停止の判定・動画ファイルの
解析が同じ配置。デモの合成キューブも `STICKERS` を描く（E2E は `E2E_QUERY='&stickers=standard'`、偽のカメラの動画は `FAKE_DESIGN=standard`）。
記録の `Solve.stickers`・録画とライブの記録の書き出しの `stickers` に残し、手元の解析し直し（`realVideo`）は書き出しの配置に従う
（`tests/debug/lib/recording.ts` の `exportLayout`。ふつうの動画は `REAL_DESIGN=`）。1 個の配置の決まり:
- 格子で読む（`gridRead.ts`）: マーカーの間がないので、明るい所はマーカーの外の色の縁（ステッカーの 0.42〜0.5）の真ん中を回る点。縁は細いので
  明るさの基準は符号の明るいマス（上から 1/4）と比べて明るい方、色は符号の明るいマス（検出の `Marker.rgb` と同じ）。4 個の配置は今まで通り
- ライブの格子で読めたとみなす数は 4 個の配置の 8 個（`TRACK_MIN`）に対し 4 枚（`gridMin`）。外れた面の範囲を広げる量はステッカーの辺で同じ
- 専用の検出の、枠の欠けた・細くつぶれたマーカーは隣に同じ ID が読めたときだけ使う決まり（`weak`）は、1 個の配置では隣がないので使わない
  （捨てる）。指で隠れたマーカーはそのマスごと読めない（4 個の配置のように残りのマーカーで読むことはない）
- 面の組み立ては 1 枚 = 1 個（`virtualMarkers` は 4 個の配置だけ）。手の時刻のずれ（`cellShifts`）・色で補う縁（`ringGeometry`）・回転途中の形
  （`turnMarkers`）は配置の `at` から決まる

**ライブの認識は面の格子で追う**（`liveMarkers`）: 最近見えていた面の格子の各マスで、位置を少し合わせてマーカーの明暗を直接読み、
検出を省く。検出するのは、面の割り当てが変わった・面が 250ms 戻らない（`MISSING_MS`）・正面が 500ms たって 3 枚以上（`GRID_REDETECT_*`）
とき。正面がないだけ（回している・指）なら検出せずに待つ。格子で読みに行くのは前のフレームで面が組み立てられたときだけ。

### ライブと精密解析の設定の違い（ここを崩さないこと）

| | ライブ（`controller.liveConfig`・`liveEngineOptions`） | 精密解析（`REFINE_PIPELINE`・`engineOptions`・`DEFAULT_OFFLINE`） |
|---|---|---|
| 検出 | 格子で追えれば省く。大きく映れば縮める（`SHRINK_SIDE`） | 毎フレーム・縮めない |
| 回転途中の形・色で補う | 使わない | 使う |
| 観測器 | `LIVE_OBSERVER`（ID の矛盾 2 倍・1 フレームで観測） | `ARUCO_OBSERVER`（1 枚だけ見えた状態も観測: `transient`） |
| デコーダ | 手順の知識なし（`priorWeight: 0`）・`confirmMargin` 1.0・`bridgeDepth` 5・作り変え・`recover` | 手順の知識 + 自分のソルブ・候補 128・1 観測 4 手（深くは上位 16） |
| 向きを別に追う | 使う（`orient`・`trackedOrient: LIVE_TRACKED_ORIENT`） | 使わない |
| 状態の推定（表の AND） | タイマーの計測中だけ（`pieces`: `controller.setLivePieces`） | 使わない（解き直しはピース方式か今の方式） |

ライブは処理できる枚数がそのまま正確さになる（1 フレームを軽くすることが正確さ）。精密解析は間引かない。

---

## 追跡（`src/track`）

- **観測器**（`observer.ts`）: 同じ読みが `stableMs` 続き、前回と違うときだけ観測を出す。ライブは最良でも合わない読みが続けば 250ms ごとに
  2 回まで出し直す（`repeatMs`）
- **デコーダ**（`decoder.ts`）: 仮説 = (状態, 姿勢)。中心の色・読んだ ID から姿勢候補を絞り（`idOrientations`）、0〜`maxMovesPerStep` 手 + 持ち替えで
  展開。コスト = 手数 + 持ち替え × `rotationCost` + 色の矛盾 + ID の矛盾 + 回転途中の形との矛盾。読んだ ID で子の評価を枝刈りする
  （結果は同じ: `tests/idPrune.test.ts`）。ライブは 3 手で説明できなければ、読んだステッカーが全部合う手順を 5 手まで探す（`bridgeDepth`）
- **手順の知識**（`prior.ts`・`src/cube/algorithms.ts`）は**精密解析だけ**。知らない並びにコストを上乗せするだけで、手を安くはしない
- **確定表示**は「最良からコスト差 `confirmMargin` 以内の仮説が全て一致する手」まで。ライブの「回した手」は確定した手だけ
- **向きを手とは別に追う**（`orient.ts`。**ライブだけ**: `EngineOptions.orient`・`DecoderOptions.trackedOrient`）: 前後のフレームで同じ面
  （センターの ID → 同じステッカーの ID → 外枠の近さ。スロットのラベルには頼らない）を突き合わせ、外枠の 4 隅の移り先で格子のマスを
  対応させ、同じマスに残ったステッカーを「回していない層にいる」とする。観測ごとに前の観測から動いていないステッカーを渡し
  （`Observation.orient`。`push` に `sight` を渡したときだけ）、デコーダは 3 枚以上なら持ち替えを 0.2 にし、120ms 以内の突き合わせで
  動いていないと分かったステッカーを動かす層の手に +1.5（禁じない）。角を向けて持つと割り当ては 1 つの回転にならない入れ替わり方を
  するので、向きそのもの（回転）は決めず、どの向きかは今までどおり見え方で決まる。400ms 離れた突き合わせでコストを足すと、1 観測
  遅れて手を足す直しを止めて悪くなった（`docs/history.md`）
- **ソルブ中のライブの状態の推定**（`liveState.ts`・`EngineOptions.pieces`。**ライブのタイマーの計測中だけ**。スクランブル中・インスペクション・
  開始の判定は今までの追跡）: 開始と決めた時点の一番合う状態と手順から、ピース 20 個（取り得る位置のビット）とセンターの向きを推定する。
  面の置き方はセンターの ID と面の接し方だけ（センター 1 つの面は仮説のセンターの向きで、その面だけが見えるときは画像の上の向きの続きを
  既定に。続きの基準はほかの面と接して置き方が決まったフレームからだけ取る）。仮説ごとに 0〜2 手を表の行き先で全部照らし、合わなければ
  3〜6 手、続けば錨から 8 手までを表の AND（`solveExact`）で探す。仮説は上位で切らない（14 ビットより悪いものを落とす）。見えていないピースは
  推測で埋めない（食い違い続けたら読めたピースをその位置にし、そこにいたはずのピースは「分からない」）。**1 つのピースだけが同じ位置に
  3 回続けて読めて仮説と食い違うときも、そのピースを置き直す**（`fixRun`。置き方の決まった面か、センター 1 つの面でほかの読みが 3 つ以上合い
  食い違いがそれだけのとき: `fixChain`。食い違いの点数は続いた分の差分しか足さないので、1 つのピースでは食い違いの合計の上限 `lostBits` に
  届かず、置き直しの後は錨もないので、読みと食い違ったまま最後まで戻らなかった）。置き直した直後だけ、決まらないピースが 3 つまでなら、
  物理的にありえる置き方（ねじれ・反転の和・偶奇）が 1 つしかないピースを決める（`deduce`。ふだんの仮説では使わない: 決まったピースが
  間違っているとき 3D の見込みを上書きする）。止めたら状態と手順をデコーダに戻す（`MoveDecoder.adopt`）。今までのライブとは `liveReplay` の `LIVE_OLD=1`・`timerEdges` の `TE_OLD=1`・URL の `?livepieces=0` で比べる
- **ライブの作り変え**（`snap.ts`・`snapToView`）: 一番合う仮説でも観測と合わなければ、見えている色に合う物理的にありえる状態を作り
  （`mostLikelyState`）、仮説に足して一番にする（元の仮説も残す）。**タイマーのスクランブル中は作り変えない**（`setLiveSnap`）
- **見失いからの復帰**（`recover.ts`。ライブだけ）: 最後によく合っていた仮説（錨。作り変えた仮説は全ステッカーを見直してから）から、
  読めたステッカーが全部合う 8 手までの手順を前後から探してつなぐ
- **手の時刻**（`timing.ts`）: 回した層の**側面**のマーカーの位置のずれ（`cellShifts`）で動き出し・止まりを決める。読めないセル（指）は
  使わない。タイムの両端は `src/vision/fineTiming.ts` で画素レベルに詰める
- **回転途中の形の手がかり**（`Observation.turns`・`turnHint`）: 量が合わなければ `turnCost`、軸がなければ `turnAxisCost` を足すだけ
- 結果を整える `simplifyMoves`（`merge.ts`）: 同じ面の手をまとめ、打ち消し合えば除く。ただし層が止まったのをフレームで見た無駄な動きは
  残す（`separateMotions`）。**`RefineResult.raw` もまとめた後**なので、正解として使うときは途中の状態が読みと合わないことに注意

---

## タイマーと精密解析（`src/app/timer.ts`・`src/vision/refine.ts`・`src/track/offline.ts`）

**2 つの経路を分ける。** タイム（止めた瞬間はリアルタイムの速報値 → 解析で確定）と、手順の再構成（正確に。1 分程度まで）。

- **開始と停止はフレームの見え方を ID で直接見る**（`src/track/homeView.ts`。追跡の仮説・スロットには頼らない。Worker が `FrameMessage.sight`
  を送る）。早く始める・早く止めるより、少し遅れる方がよい（タイムは精密解析が決める）
- **開始**（`src/app/startDetect.ts`）: 見え方がスクランブルの状態から ID で確かに変わった（面ごとにいちばん合う置き方で 1 面 2 枚以上
  合わないフレームが 2 枚続く: `changedFrom`）**かつ**追跡の手の層が動いたのをフレームで見た（`MoveTiming.moved`）とき。持ち替え・作り変え・
  1 フレームの読み違いでは始めない
- **停止**（`src/app/stopDetect.ts`）: 読めたステッカーが全部「揃ったときの自分の場所」にいる（置き方はセンターと面の接し方から:
  `solvedView`）見え方が 10 枚以上で 0.2 秒続いたら。追跡が揃ったときは、見え方が揃いと食い違わない（5 枚以上・1 面でもよい）ときだけ。
  PLL の途中は止めない。**1 面しか見えないと ID の停止は効かない**（10 枚に届かない。追跡の揃いだけが頼り: README・使い方に書いた）。
  始めた・止めた理由は記録の `Solve.edges` に残す（画面には出さない）。**GAN タイマー**（`src/app/ganTimer.ts`、Web Bluetooth）をつないでいれば、タイムはタイマーのもの
  （実機ではまだ試していない）
- **録画**（`src/vision/recorder.ts`）: 精密解析を始めたときから WebCodecs で圧縮して保持。H.264 Baseline（ハードウェア優先）・**5Mbps**
  （`BITRATES`。圧縮で読めるマスが減るのが精密解析の一番の弱点）。詰まったら間引き、間引きが 3% を超えたら次から 1 段下げる仕組みがある。
  映像は保存も送信もしない（開発用の「録画を書き出す」を利用者が押したときだけ書き出す。直近のソルブの録画は次の録画を始めるまで持つ:
  `controller.lastRecording`。持つ量の上限 `MAX_BYTES` は変えていない）
- **インスペクションから進める**（`controller.startAnalysis`）: 録画を 250ms ごとに解析の Worker へ渡す（`stream-feed`）。回し始めの知らせ
  （`stream-solving`）までは 60ms に 1 枚だけ処理し（`INSPECT_EVERY_MS`、その間は録画を 3 秒遅らせて復号）、**ソルブ中は間引かない**。
  止まったフレームは飛ばす（`StillSkipper`・`Refiner.gate`）。途中結果はライブに反映しない
- **解き直し**（`decodeOffline`）: スクランブル後から前向き（観測ごとに進めておく `OfflineForward`）、完成から後ろ向きにビームサーチして、
  同じ観測で同じ状態・姿勢になる所でつなぐ（meet）。だめなら隠れた区間を橋渡し（bridge、10 秒まで）。後ろ向きは見失ったら打ち切り
  （`STOP_MARGIN`）、30 秒まで（`BACKWARD_MS`）。つながらなければ 2 回目に深く解き直す（`DEEP_DECODER`）。それでも届かなければ
  見えなかった手を足してつなぐ（`finishDeep`。足した手は inferred）
- **後ろ向きだけの答え**（`backward`: 渡された始まりの状態と違う状態に着いた = スクランブルを間違えて回した）は、回し始める前（その答えの
  最初の手より前、インスペクションの終わりが分かればそこまで）に確かに読めたステッカーと照らす（`src/track/startCheck.ts`。確かな読みの決め方は
  正解づくりの `buildTruth` と同じ）。後ろ向きの状態と食い違うフレームがほとんどなく（5% まで）、案内の状態と食い違うフレームがはっきりある
  （3 枚以上・2 割以上）ときだけ認める。認めなければ橋渡し・前向きを補う・届かないへ進む（**完成にしない**）。画質が悪いと後ろ向きが途中で
  別の道に入ったまま最初の観測に着き、違う始まりの状態を完成として返していた（1.5Mbps の実物 2 本）
- **必ず結果を出す**: 30 秒（`STALL_MS`）進みが届かなければ Worker を作り直して録画全体をやり直す（設定は軽くしない）。解析中に落ちたら
  段階を端末に残す（`src/app/crashGuard.ts`）が、次からも同じ設定で解析する。端が決まらなければその端だけリアルタイムの時刻で
  「確定（一部推定）」（`Solve.analysis = "partial"`）。「速報値」（failed）は完成に届かなかったときだけ
- **タイム = 最初の手の回し始め 〜 最後の手の回し終わり**。層が見えず時刻をフレームから決められない・まとめる前の端の手
  （打ち消し合って消えた手も実際に回している）が 100ms より外にありそう（`RAW_SLACK_MS`）なら、その端は不確か。**誤ったタイムを「確定」に
  しない**ことを優先する。「どの手か」と「いつか」は分ける: 端の手が inferred でも、その手の層が動き出して止まったのがフレームから
  分かれば時刻は確か（`edgeTiming`。`RefineResult.startMoveInferred`・`endMoveInferred`、記録の `Solve.liveEdges`）。
  インスペクション中（回し始めの判定 `inspectUntil` より前）に回し終わり、その後 600ms（`EARLY_GAP_MS`）より長く次の手がない最初の手は、
  タイムの端にしない（`isolatedLead`: 手順には残すが inferred にし、時刻を回し始めに寄せる）。本当に回した手なら止まっている間にリアルタイムが
  回し始めを判定するので、離れて残った手は持ち替えの読み違いか、案内と違うスクランブルを最初の観測で手として説明したもの。
  開始の時刻をフレームから決められなかった最初の手の開始は、インスペクションの終わりより前にしない（`clampEarlyStart`）
- **止めた後の手は数えない**（`src/track/stopCut.ts`・`RefineInput.stop`。WCA でタイマーを止めた時点でタイムが決まるのと同じ）: ライブが揃ったと
  判断して止めたら（見え方: 揃いが見え始めたフレーム〜止めると決めたフレーム。追跡: その観測の時刻）、精密解析は完成までつながった答えに
  止めた時刻より後に回し終わる手があるとき、(1) 手順の途中で止めた時点の前後（前 1.5 秒・後 250ms）に揃いがあればそこで切る、(2) なければ
  止めると決めたフレームまでの観測だけで完成を終わりとして解き直し（止めた時刻の 3 秒前から。それより前は元の答えのまま）、前後がつながり推定の手が増えず最後の手が止めた時点の近くで回し終わる
  ときだけ使う（止めた後の往復を前の手とまとめて読んでいると、途中に揃いが出てこない: IMG_5049）。どちらもだめなら今のまま（ライブの
  誤判定に引きずられない）。外した手は手順・手数・TPS・CFOP の区切りに入らない（記録の `Solve.edges.stop.cut`・`cutBy`）。打ち切った最後の手の
  回し終わりが層から決まらなければ、回し始め（フレームから）と止めた時刻の間（150ms 以内）の真ん中（確定のまま。近似の印として
  `Solve.edges.stop.endApprox`・`approxMs` = その間の長さを残す）。手動・GAN タイマー・速報値（failed）は
  今のまま
- **メモリ**: 復号したフレームは `VideoFrame.copyTo` で YUV のまま取り出す（canvas の getImageData を繰り返すと iPhone で落ちた）。
  橋渡しの表は直近の観測分だけ持つ。解析が終わったら解析の Worker を閉じる
- **動画ファイルの解析**（`src/ui/VideoAnalysis.tsx`・`controller.analyzeVideo`）: スロー撮影（120・240fps）の動画を同じ `Refiner` に通す。
  120fps を超える分は間引く。誤ったタイムは記録に足さない

## ステッカーの動きの方程式による解き直し（`src/track/pieces`。`RefineInput.pieces`、既定 false）

精密解析の解き直しを「ステッカーの動きの方程式」として作り直したもの。**本体の既定は今の解き直し（`decodeOffline`）のまま**。
**既定の切り替えは精密解析 4（2026-11-28）で見送った**: 本体の流れ（`Refiner`）で並べると確定の間違いが減らず（2.5Mbps でまとめた形 0 → 3・
状態で照らして 8 → 16）、実機の録画 2 本ともピース方式がつながらずに戻って、止めた後の待ちが 2〜6 秒延びる（設定だけの打ち切りでは
1 秒以内にならない）。端の手の時刻が前後の手と逆のまま確定になる本もある。考え直す条件は `docs/roadmap.md` の精密解析 4。
`RefineInput.pieces`（URL の `?pieces=1`・`REAL_PIECES=1`・`E2E_QUERY='&pieces=1'`）で先に試し、完成までつながらなければ今の解き直しに戻す
（`Refiner.decodeByPieces`。記録の `refineMethod` は `pieces`）。区間の手順は**連立方程式を表の AND で解く**（`solve.ts`・`tables.ts`。
2026-11-21）。最初の版（ビームで手を 1 つずつ足す `decode.ts` の `decodePieces`）は比べるために残す（`pieces: "v1"`・`?pieces=v1`・
`REAL_PIECES=v1`、`refineMethod` は `pieces-v1`）。切り替えは確認待ち。経緯は `docs/history.md`。

- **式**: 時刻 t のフレームで「ステッカー a がマス b に見えた」= 「t までの手を合わせると a は b」。同じピースのステッカーは同じ式なので、
  ピース 20 個（各 24 通りの位置。`model.ts` の `REF_AT`）で持つ。**センターの向き 6 つも状態に入れる**（センターのマーカーの格子に対する
  向き − 面の置き方 = 最初の向き + その面を回した回数。1 面だけ見えているとき、面を回したのかキューブを回したのかをこれで分ける）
- **位置はキューブ固定の座標**（`table.ts`）: 面の置き方はセンターの ID と、面どうしが画像の上で接する辺だけで決める（スロットには頼らない）。
  決まらない面は候補つき: センター 1 つ = 4 通り（既定は画像の上の向きの続き）、センターなし = 24 通り（既定は前後のピースの位置、
  それも決まらなければ近くのカメラの姿勢とスロット）、1 列・1 枚の面はスロット。既定と違う置き方のコストは**続いた間で 1 回**（枚数で割る）
- **点数（ビット）**: 1 手 = log2(13.35) ≈ 3.74。食い違い 1 本 = log2((1 − ε)·23/ε)。**同じマスに続いた同じ読みは 1 つの証拠**（重みを枚数で
  割る）。どの置き方でもありえない読みは除く。ε は種類 × 続いた長さで測った値（`MEASURED_EPS`。直接・4 マス以上の面 1 枚 3.7% → 10 枚以上
  0.25%、欠片 6% → 1%、引き継いだ ID 15〜20%、センターの向き 13% → 0.2%）。置き方の既定の誤り: 決まった面 0.3%（10 ビット/フレーム）・
  センター 1 つ 11%（4.5 ビット）・センターなし 44%（4.9 ビット）
- **区間の式**（`solve.ts`）: 見え方（食い違わないフレームのまとまり、`decode.ts` の `buildSights`）の間が区間。仮説（状態）ごとに、次の
  見え方の**確かな読み**（推測に頼らない置き方の面で、続いた読みの重みが `strongBits` = 読み違い 2% 以下）1 ピース = 式 1 本
  「区間の始めに x にいたピースは y へ」。同じピースの 2 枚目・3 枚目は読み違いの確かめにだけ使う。センターの向きの式
  「面 f を回した量 ≡ 向きの差（mod 4）」も足す（センター 1 つの面は、回した量ごとに置き方を変えた式の組）
- **表**（`tables.ts`。初めて使うとき作る）: 冗長でない k 手の手順（同じ面が続かない・反対の面は番号の小さい方が先）ごとの行き先と、
  `T[k][種類][x][y]`（ビットの列）・`C[k][面][量]`。k = 0〜4 で 1 / 18 / 243 / 3240 / 43254 本、11.3MB、作るのに Node で 75ms ほど。
  式を全部満たす手順 = 表の AND。5〜8 手は前 ⌈k/2⌉ 手と後ろ ⌊k/2⌋ 手を真ん中で突き合わせる（後ろ側は型付きのハッシュ）
- **区間の解き方**: k は 0 から増やし、解のある最小の k の解を全部仮説にする（2 つ以上なら `multi`）。k + 1・k + 2 の解は弱い読みが手の分を
  ほぼ取り返すもの（`extraBits` 1）だけ。AND が空なら**外す式の重みがいちばん小さい解**（3 手までは何本でも: 手順ごとに満たさない式を
  ビットごとに数える。4 手は 1 本）、その区間の手は inferred の候補（`misread`）。弱い読み（引き継いだ ID・欠片・1 枚だけ・推測の置き方）は
  確かな式の解の中から選ぶ点数にだけ使う。ただし**確かな式のない見え方**では、一番よい仮説（`weakParentBits` 0）に、読みに合う手を手の
  コストだけで足す（速い区間で確かな読みのない見え方が続くと、回した手を後ろの区間に押し込めない）。5〜8 手の突き合わせは、表の範囲の
  計画が `longGateBits` より高い見え方だけ・1 見え方 `maxMeets` 12 組まで
- **つなぎ方**: 区間を時刻の順に、前向き・後ろ向きを 1 歩ずつ交互に進め、同じ見え方で同じ状態になったらつなぐ。仮説は「上位何個」で
  切らず、一番よい仮説から `keepBits` 20 より悪いものだけ落とす。上限（`capHyps` 256・`solLimit`・`maxPlans`・`maxMeets`・`maxEval`）は
  解が爆発する区間で時間を守るためのもので、当たった区間の手は inferred の候補。見失ったら（1.5 秒で食い違いが 200 ビット増えた）その向きを
  やめる。つながらないまま 8 秒であきらめる（`budgetMs`。28 本では使っていない）
- **答えの確かめ**（`verifyPath`。最初の版と同じで、手順を漏れなく探す所を表で: `sequencesBetweenStates`）: 推測に頼らない読みが、
  **どの 1 手を足しても食い違うほど状態を決めている見え方（錨）**の間ごとに、その間の手順を漏れなく（7 手まで。16 手までは区間だけ
  この解き方で解き直す）探し、全部の読みと推測に頼らない読みの両方の点数で 8 ビット以内の別の手順と違う手を inferred にする。
  区間だけ解き直した所で確定にしてよいのは、式を外していない手と、前向き・後ろ向きがつながったときの `multi`・`extra` の手だけ
  （片方だけで終わりまで行った答えは見失った後の手に当たる）。確かめられない区間の手も inferred
- **タイムの端は手と分ける**（`edgeTiming`、`src/track/timing.ts`）: 端の手が inferred（どの手か決まらない）でも、その手の層が動き出して
  止まったのがフレームから分かれば、その端の時刻は確か。`RefineResult` の `startMoveInferred`・`endMoveInferred` が「手が分からない」、
  `startUncertain`・`endUncertain` が「時刻が分からない」。記録には時刻が分からずリアルタイムの値を使った端を `Solve.liveEdges` に残す
  （端の手の inferred は `moves` の印）。どちらの版の解き直しにも当てはまる（今の解き直しにも）
- **進み具合**: 解き直しの間・答えの確かめの区間ごとに `tick`（→ `refine-phase`。本体は 30 秒届かないと止まったとみなす: `STALL_MS`）
- **結果**（2026-11-21、`491d7ba`、28 本を 1 本ずつ別のプロセス。表は `docs/history.md`）: 表の AND は完成 24/28・正解と同じ 22/28
  （v1 25・24、今の解き直し 26・23）、確定で間違い 0（まとめた形の比べ。今の解き直しは 18）、推定 原画質 13・5Mbps 28（v1 68・41）、
  解き直しの最大 3.7 秒（つながらない `IMG_5048` の 1.5Mbps）・中央 1.2 秒。**まとめた形の比べは打ち消し合う確定の手を見ないので、
  状態で照らす数（`wrongByState`）も見ること**。`Refiner` を通すと正解と同じ 24/28。端の決まりで確定になった「一部推定」は 0 本。
  残っている課題（`IMG_5049` の 1.5Mbps の後退・中央 1.2 秒・`IMG_5048` の 1.5Mbps・今の解き直しの後ろ向きだけの答え）は `docs/history.md`
- **測り方**: `tests/debug/piecesBench.debug.test.ts`（`realVideo` の `REAL_RREADINGS`・`REAL_OBS` を書き出したもので、1 本数秒。`PB_METHOD=old,new,and`。
  new = 最初の版）。`PB_EPS=1` で ε と置き方の誤りを測り直す、`PB_SCORE=1` で正解の手順の点数と比べる（正解の方が安ければ探索の取りこぼし）、
  `PB_TRACK=1` で正解の状態が見え方ごとの仮説に残っているか、`PB_VERIFY=1` で確かめの区間、`PB_STEPS=1` で見え方ごと、`PB_CPU=1` で関数ごとの
  時間。「一部推定」は `realVideo` の `REAL_METHODS=old,v1,and REAL_METHODS_OUT=…`（同じ読みで方法ごとに `Refiner.result` を出す）。単体テストは
  `tests/piecesDecode.test.ts`（表の AND = 全部の手順を試した結果・センターの mod 4・読み違い・隠れた層・tick）

## スキャン（`src/scan`）

揃ったキューブなら「揃った状態から開始」ですぐスクランブルを出す。崩れたキューブだけ 6 面を見せる。
1 面の取り込み（`FaceCapture`）はマスごとに読めたフレームの色をためる。組み立て（`assembleScan`）は `mostLikelyState`（`src/cube/pattern.ts`）で
**物理的にありえるキューブのうち最も読みに合うもの**を選ぶ。読みと違う色にしたマスは `uncertain` で示す。

---

## 画面（`src/ui`）

- 下のバー（`App.tsx`）は浮いたすりガラスのカプセルで **プレイ・データ・設定**。幅 900px 以上・スマホの横向きは左に縦のアイコン。
  色は端末のダーク / ライトに合わせる（`styles.css` の変数）。プレイと解析は他の画面に移っても残す
- **プレイ**（`PlayScreen.tsx`）: 画面録画がそのまま縦動画になる形。カメラを画面いっぱいに映し（`--zoom`）、その上にタイム・記録・
  スクランブル（今の手を大きく黄色・次の手を小さく）・回した手・背景なしの 3D（右下）を重ねる。**タイマーの計測中は下のバー・切り替え・
  記録を隠す**（`useFocus`）。スクランブルを 1 手でも回したら best・ao5・ao12 をソルブが終わるまで隠す
  - **カメラの映像の上の読み取りの図**（`CameraView.tsx`）は `?debug` か設定の「読み取りを表示」（既定はオフ）のときだけ。描くのは面の格子・マス・
    面の札だけ（マーカーの四隅・処理時間の文字は `?debug` のときだけ。追跡の案内は描かない。ふだんの追跡の様子は上の点の色）。マスは
    マーカーの ID で: 直接読めた（そのマスにマーカーが写った: `DetectedFace.shift`）= その ID のステッカーの色、ID はあるが直接は読んでいない
    （引き継いだ・推測）= 薄い印、ID なし = 読めない印（`src/ui/readings.ts`）。色の分類では塗らない。1 マスも直接読めなかった面は描かない。
    面の札は「直接読めたマス / 9」。止めた後にライブが休んでいる間・結果が 400ms 届かないときは消す。図は撮影から 36〜67ms（90% 80〜105ms）
    遅れて描かれるが、先読みはしない（実機の記録で外枠のずれが減らなかった: `docs/history.md` の「読み取りの図」）
  - **撮り方の案内**（`src/app/captureAdvice.ts`・`captureGuide.ts`）: 近づける・明るく・真ん中に・低く・横から・離す を、上の点の下に短い文 1 行で
    （映像には描かない）。一度に 1 つ、直ったら消す、出しすぎない。インスペクション・ソルブ中は出さない。ソルブの後は、ソルブ中に面が組めなかった
    割合が多ければ「もう少し明るく（近づける）と…」。見え方の計算は 250ms に 1 回。しきい値は `docs/history.md` の「ライブ 2.5」、設定で消せる。
    確かめは `scripts/advice-e2e.mjs`（偽のカメラで場面ごと）
  - **止めた後の画面**（`StoppedScreen.tsx`。タイマーの done の間）: カメラの映像を隠し（カメラは止めない。ライブの 3D も外さずに隠す）、
    真ん中にキューブを出して精密解析の待ちを見せ場にする。「次のソルブ」で映像に戻す。段は 4 つ: (1) 録画を読む = 精密解析の Worker が
    処理したフレームで直接読めたマスを 2D の等角のキューブで（上・正面・右はそのまま、左と下は鏡に映して横と下に。マスの位置はカメラから
    見た面のまま。色はその ID の揃った状態の面の色、読めないマスは黒）・時間軸のどこまで読んだか・区間ごとの読めた量・いま読めたマス・
    読み終えたフレーム、(2) 解き直し = 探索の枝（前向き・後ろ向きが読みと合っている所まで・仮説の数・有力な枝・落とした数・つないだ所）、
    (3) 答えが出たら記録のリプレイ（`ReplayCube` の `bare`）で手順を実際の速さで再現（区切り・手順・区切りの帯と再生位置・スロー・もう一度・
    結果へ。推定の手は点線）、(4) 結果カード（タイム・自己ベスト・手数・TPS・推定の手・クロス / F2L 4 つ / OLL / PLL の秒数と PLL の名前
    `src/cube/pll.ts`・ライブが読んだマス `Solve.liveReads`・止めてから確定まで `Solve.settleMs`・次のソルブ・もう一度見る・詳しく・共有・
    +2・DNF・削除）。速報値（failed）は再現なしで結果カード、一部推定（partial）は端が不確かなことを出す。**途中の前向きだけの答えは出さない**
    （巻き戻しが起きる）。**知らせは精密解析がどのみち出しているものだけ**（`Refiner.onFrame`・`onSearch`。`offline.ts` は観測ごとに呼ぶだけ）を
    Worker の中でまとめて 1 秒 10 回まで（`src/vision/showFeed.ts`）、送り先は BroadcastChannel（`RefineInput.show`・`src/app/stopShow.ts`。
    本体の受け口 `visionClient.ts` を増やさない）。知らせを足しても精密解析の結果・時間は変わらない（`realVideo` の `REAL_SHOW=1`: `docs/history.md`）。
    描画は canvas で 1 回 2ms 以下（`src/ui/stopDraw.ts` の `drawStats`。E2E の `E2E_STOP_SHOTS`）。開発用の「書き出す」と要約（`DevExport`）は結果カードの下（ほかの段では板の下）に目立たない文字で
  - アクセントの黄色（`--stage-accent`）は次に回す手・最後の手・自己ベストだけ。形のあるボタンは主の「次のソルブ」だけ
  - スクランブルの表記はいつも白上・緑前。フリー（タイマーなし）と「スクランブルを出す」ボタンはない
  - 画面の高さは JS で測る（`src/ui/viewport.ts` の `--app-h`。iPhone で 100dvh が古いまま残る）
- **スクランブルの案内**（`src/app/scrambleGuide.ts`）: 案内は作り直さない。外れたら 3 手以内で道筋に戻る手を先頭に出す
- **データ**（`DataScreen.tsx`・`charts.tsx`）・**記録の詳しい画面**（`SolveDetail.tsx`。リプレイは実際と同じ速さ・見え方 3 通り・
  次の F2L を光らせる: `src/cube/f2l.ts`。X クロスの最短: `src/cube/xcross.ts`）
- **解析**（`AnalyzeScreen.tsx`）は下のバーから外した。開発用に `#aruco`・`aruco.html`・`store` の `screen: "analyze"` から開く
- **設定**（`SettingsPage.tsx`）はカメラ（使うカメラ・貼ったステッカーの配置）・表示・タイマーの好みだけ。性能に関わる値（鏡像・持ち方基準の向き・解像度・fps・精密解析・
  認識の調整）は選ばせず既定の値で動かす（`src/app/settings.ts` の `FIXED`）。鏡像と表記の向きはカメラの向きから自動（`facingOf`）

---

## 検証

**触ったら回すもの**

- テストは 2 つに分けてある（`vitest.config.ts` の `SLOW_TESTS`。合成画像を描いて認識から精密解析まで通す重い 10 ファイル）:
  - ふだん: `npm test`（重いもの以外）
  - 認識・追跡・精密解析（`src/aruco`・`src/vision`・`src/track`）を触ったら: さらに `npm run test:slow`（重いものだけ）
  - PR の前: `npm run test:all`（全部。CI もこれ）
  - 重いテストを足したら `SLOW_TESTS` に入れる。`npx vitest run tests/xxx.test.ts` はどちらに入っていても動く
- 認識・追跡: さらに `npm run build && npm run e2e`（タイマーは `E2E_MODE=timer`）
- ArUco: さらに `npx vitest run tests/quadDetect.test.ts tests/aruco.test.ts tests/arucoCube.test.ts tests/arucoLive.test.ts tests/arucoTurn.test.ts tests/turnHint.test.ts tests/gridRead.test.ts`、
  合成動画での E2E（`scripts/aruco-e2e.mjs`・`scripts/video-e2e.mjs`）
- 符号・色・PDF: `tests/debug/stickerPdf.debug.test.ts`
- 追跡を触ったら実物の動画を通す（下）

**実物の動画**（リポジトリに入れない。GitHub のリリースにある: `https://github.com/<owner>/cube/releases/download/<tag>/<file>`）

| 動画 | リリース | 中身 | 本体のタイマーと同じ条件 |
|---|---|---|---|
| `IMG_4970.MOV` | `test-videos-1` | 速い T-perm 2 回（28 手・3.2 秒） | `REAL_END=solved` |
| `IMG_4971.MOV` | `test-videos-1` | ゆっくりの T-perm 2 回 | `REAL_END=solved` |
| `IMG_4972.MOV` | `test-videos-1` | インスペクションの後のソルブ（約 80 手・14.5 秒） | `REAL_START=scan REAL_SOLVE_FROM=11.4 REAL_END=solved` |
| `IMG_5046`〜`5049.mov` | `Testvideo2` | 崩すところからのソルブ（30 秒前後・80〜90 手） | 崩す手のあと（手の番号 32・35・79・30 から）。下 |

- `tests/debug/realVideo.debug.test.ts`（`REAL_VIDEO=…`。ffmpeg で読み、本体のライブと精密解析に通す。オプションはファイルの先頭）。
  精密解析だけなら `REAL_NOLIVE=1 REAL_STILL=1`
- `Testvideo2` をソルブだけで通すとき: 元の画質で全体を解析した結果の、インスペクション（いちばん長い間）の後の状態を `REAL_START_FILE`
  （`{"startState":[…]}`）にし、`REAL_FROM`（崩し終わり + 0.3 秒）・`REAL_SOLVE_FROM`（回し始め − 0.5 秒）・`REAL_END=solved` を付ける。
  2026-11-20 の値（`REAL_FROM`・`REAL_SOLVE_FROM`）: 5046 は 10.10・12.88、5047 は 10.33・14.62、5048 は 14.35・21.04、5049 は 4.21・12.79 秒
- **本体の録画の画質でも確かめる**（`ffmpeg -vf scale=1280:-2 -r 60 -c:v libx264 -profile:v baseline -preset veryfast -tune zerolatency -b:v 5000k -maxrate 5000k -bufsize 2500k -g 60`）。
  元の画質だけでは実機で起きる問題が出ない
- **実機の録画で確かめる**（`docs/history.md` の「実機の録画を書き出して比べる道具」「1 つにまとめた書き出し」）: 実機でタイマーのソルブをしたら、
  止めた後の画面の開発用の「書き出す」（録画・ライブの記録・要約が 1 つ。上の「カメラなしで検証できる状態を保つ」）。設定画面の「録画を書き出す」
  （`src/ui/recordingExport.ts`）・「ライブの記録を書き出す」も残してある。録画の中身は精密解析に渡した録画そのもの（圧縮したままの H.264 を MP4 に:
  `src/vision/mp4Mux.ts`）と、録画の設定（コーデック・ハードウェア・ビットレート・大きさ）・間引いたフレーム・`Solve`（`edges` など）・
  精密解析の入力と結果（`RefineResult.decodeInfo` に復号の様子と、回し始め・止めた知らせが届いた所）。手元では
  `REAL_VIDEO=書き出したファイル` だけで realVideo が本体と同じ条件になる（YUV のまま読み・縮めない・本体の時間軸・始まりの状態・範囲・間引き・
  止めた時刻・設定は書き出しから。ライブは省く）。「アプリの結果と同じ」を出す（`REAL_EXPECT_SAME=1` で違えば失敗）。`REAL_RREADINGS`・`REAL_OBS`・
  `REAL_APP_TRUTH`（本体の結果を正解の形で）を付ければ `piecesBench` にも通せる。読める量は `REAL_STATS_OUT=rows.jsonl`（1 フレームに読めた
  マス・ピース、確かな読みのない区間、実際の fps・抜け）→ `RS_ROWS=rows.jsonl` で `recordingStats.debug.test.ts`。比べる相手は同じ物差しの
  x264 の 5・2.5Mbps（bench-2 の圧縮。表は `docs/history.md`）。書き出しのフォルダは `RS_FILES=フォルダ` でそのまま並べられる。
  ソルブごとの表（配置・要約・アプリの結果と同じか・ライブの通し直しと 3D の一致・読める量）は `node scripts/real-table.mjs フォルダ [--group stickers]`（GitHub のリリースに置いた
  実機の材料は毎回これで通す）。E2E: `E2E_MODE=timer E2E_BUNDLE=フォルダ E2E_EXPORT_CHECK=1`（まとめた書き出し → 手元で realVideo と liveLog）・
  `E2E_EXPORT=フォルダ`（録画だけ）
- ライブの良し悪しは「3D に出した状態が本当の状態（精密解析の手順と時刻）と同じだった時間の割合」（遅れ 300ms まで）。追跡だけ・解き直し
  だけを直すときは認識の結果を書き出して再生する: `REAL_READINGS=` → `liveReplay.debug.test.ts`、`REAL_OBS=` → `obsReplay.debug.test.ts`。
  3D の見せ方（回して見せた手のうち本当の手と結びつかないもの・本当の手を回した割合）は `liveReplay` の `LIVE_ANIM=1`、E2E は「3D:」の行
- **解き直しの方式を比べるときは同じ材料で**（`docs/history.md` の「ベンチの材料 bench-2」・`scripts/bench/README.md`。材料は作り直して sha256 で
  確かめる）。x264 は既定だと同じコマンドでも毎回違う動画になり、低い画質の 1 本は圧縮のゆらぎだけで「完成」と「届かない」が入れ替わる
  （`-threads 1` なら毎回同じ）
- fps は `REAL_FPS=6・10・15・20` と全フレームで比べる。**1 本・1 つの fps だけで設定を選ばない**（1 本ごとに ±10〜20 ポイント動く）。
  処理時間で捨てる `REAL_K` は走らせるたびにぶれる
- **精密解析の追跡の設定は本体と同じにすること**（`controller.engineOptions` の `ARUCO_OBSERVER`）
- 処理時間を測るベンチ（`seqBench` の `@k` など）は**他の重い処理と同時に走らせない**
- 主な計測の道具: `seqBench`（合成の手順とタイムの誤差）・`refineProfile`（1 フレームの時間、`PROFILE=1` で関数ごと）・`decodeBench`
  （書き出した観測で解き直しを比べる。正解づくりの `buildTruth` と確認役 `tests/debug/lib/exact.ts`）・`betweenMoves`（手と手の間の状態が
  読めたか）・`liveLog`（実機のライブの記録）・`piecesBench`（ステッカーの動きの方程式と今の解き直しを、書き出した読みと観測で比べる。`PB_TIMELINE` で見え方ごとの経過時間）・
  `refinerCompare`（本体の流れ `Refiner.result` を方法ごとに: `realVideo` の `REAL_METHODS`・`REAL_METHODS_STOP` の行から、記録の状態・端の時刻まで）・`islandBound`（島に分けて解く案の上限。`docs/history.md`）・`idFunnel`（直接読めた ID が認識・観測器・ライブの推定の各段でいくつ残り、捨てた中の
  何割が正しかったか）

---

## 技術スタック

```
TypeScript + Vite + vite-plugin-pwa
UI: Preact（hooks + 小さなストア src/app/store.ts）
3D: three.js（src/ui/cubeScene.ts）。記法・ソルバー・スクランブル: cubing.js
CV: 専用の検出（src/aruco/quadDetect.ts。二値化は WASM SIMD）。OpenCV.js 4.10 は ArUco の画面のテストモード・比較用（自分でビルドした
    SIMD 版、src/vendor/opencv/・scripts/opencv/build.sh。テストは tests/cv.ts で同じものを読む）
テスト: Vitest（単体・結合）、playwright-core（E2E）
```

依存を増やすときは、既製品で置き換えられる部分か、検証が遅くならないかを考えること。

## 実機テスト

スマホで検証するときは `npm run dev:lan`（LAN 公開 + 自己署名 HTTPS。`getUserMedia` は HTTPS か localhost が必須）。
カメラは `frameRate: { ideal: 60 }` を要求し、実際の fps は画面上部に表示している。デモ（合成カメラ）は `?demo`、デバッグ表示は `?debug`。
