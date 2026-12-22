# CLAUDE.md — CubeVision

カメラ1つで、各ステッカーに色付き ArUco マーカーを貼った 3x3 ルービックキューブの回転を追跡し、3D キューブで再現する PWA。
このファイルは**今の決まり**だけを書く（数字の根拠・経緯は書かない）。実装前に必ず参照すること。

- 使い方・しくみの概要: `README.md`
- **経緯・計測の数字・試してやめたこと: `docs/history.md`**（全部は読まず、先頭の目次から節名で検索する。設定を変える・新しい方式を試す前に検索して、同じことを試していないか確かめる。
  分かったことはそこに足す。本文で「→ 節名」と書いたものは history の節）
- **これからの計画・作業の順番: `docs/roadmap.md`**（作業を始める前に読み、済んだら状態を書き換える）
- 部品の一覧と外して測った効き目: `docs/parts.md`。初期の調査と企画は `docs/archive/`（ふだんは読まない）

---

## 全体像

スキャン → 追跡 → 3D 再現 → タイマー → 履歴 まで動く。経路は 2 つ:

- **ライブ**（リアルタイムの追跡と 3D）: **見えているキューブに従う**。3D は見えているキューブと同じ色の組み合わせ・同じ傾きを最優先にし、
  手順を追えたときだけ回して見せる。追えなければ見えている色に作り変える（`src/track/snap.ts`）。手順の知識は使わず、精密解析の結果で書き換えない
- **精密解析**（録画を解析してタイム・手順を確定）: インスペクションから裏で進め、止めたら残りを解析して確定する。正確さはここで出す。
  覚えた手順（PLL・OLL・F2L・自分のソルブ）は見分けにくい区間の手を選ぶのに使う

品質の基準は、合成カメラ（デモ）での E2E と、実物の動画（下の「検証」）。

**認識は ArUco マーカー専用。** マーカーの ID から色（センターの面）が決まるので、揃ったキューブならスキャンなしで始められる。
普通の色のステッカー・ステッカーレス・手の検出（MediaPipe）は削除した。

- **ステッカーは 1 枚に 1 個の配置だけ**（`STICKERS`・`src/aruco/design.ts`）: 自作 3×3 の
  54 種類 `unique54`（ID = facelet 番号で向きも決めて貼る。1 枚の ID と向きから面の真ん中が分かる `centerOffset`）を 1 枚に大きく 1 個（`standard`）。
  印刷用 PDF は `docs/stickers/cubevision_unique54_designs.pdf` の 2 ページ目 16mm（`node scripts/aruco-stickers.mjs designs`）。1 個はぶれ・遠さ・圧縮に
  強く、指がかかるとそのマスは読めない。デモ・E2E の合成キューブもこれを描く
- **4 個の配置（`quad-half`）は消した**（2026-12-11 →「4 個の配置を消した」）。設定・`?stickers=` もない。知らない配置の名前は `designOf` が止める。
  4 個で撮った材料（bench-2・`test-videos-1`・`Testvideo2`・実機の `-quad` の書き出し・cam2 の正解）は**消す前の版 `c0d7c79` の worktree で測る**
- 認識の部品（`src/aruco/`）はほかの符号（`aruco12`・`aruco`）と 1 個の大きさ違い（`half`・`third`）も扱える（`PipelineConfig.stickers`・`arucoDesign`・`stickerPipelineOf`。テスト・比較用）
- **検出は専用の検出器**（`src/aruco/quadDetect.ts`。二値化は WASM SIMD `src/aruco/threshWasm.ts`、同じ結果の JS もある）。認識の Worker は
  OpenCV を読み込まない。OpenCV.js は ArUco の画面のテストモード・ほかの符号と配置・比較用（`arucoQuad: false`）だけ
- **3D キューブ**は three.js で直接描く（`src/ui/cubeScene.ts` 1 つ: ライブ `LiveCube3D.tsx`・リザルト画面 `SolveCube.tsx`・動画の解析
  `src/aruco/timedCube.tsx`）。cubing.js の TwistyPlayer は使わない。状態は facelet の色で持ち、手は層を回して見せ（1 手 190ms・半回転 270ms、溜まれば
  速める: `src/ui/turnTiming.ts`）、回し終えたら塗り替える
  - **ライブで層を回して見せるのは、その手の層が動いたのをフレームで見た手だけ**（`MoveTiming.moved`。見せ方は `src/ui/liveShow.ts`、追跡の状態は
    変えない）。見ていない手・推定した手・カメラを向いた面の手・隠れた層の手は順番が来たら回さずに塗り替える。ソルブ中も同じ。候補がそろうまで
    待つ見せ方（`agreeWait`・`TrackUpdate.agreed`・`AGREE_WAIT_MS`）は残してあるが既定では使わない。作り変えはソルバーを通さずその場で塗る
  - 試すときだけ（既定はオフ）: `?livefix=1` は 3D が直接読めた ID（`FrameMessage.sight`）と食い違い続けたら 1〜2 手で読みに合う状態に塗り替える
    （表示だけ。回している手があるときは 400ms 続いてから: `src/ui/liveFix.ts`）
  - **向きはカメラの映像と全く同じ**（キューブ固定 → カメラ = 傾き R · 持ち方。鏡像のプレビューなら 3D も CSS で鏡像）。揺れだけならす（`src/ui/gyro.ts`）。
    定点の表示は少し上・右から見下ろす（`setEye(false)`）。縦長の枠ではどう傾いてもキューブが横に収まるだけ画角を広げる（`FIT_R`）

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
（`src/track/decoder.ts` のビームサーチ）。回転途中の形で見えた層の回転も、合わない手の並びのコストを上げる手がかりとしてだけ使う（手を**安くはしない**）。

### 3. 認識できないときは正直に出す

矛盾が続いたら `uncertain` → `lost` に落とし、UI に明示する。推定した手（直接見えなかった手）は `inferred` として区別する。
**無理に推測して誤った手順・タイムを「確定」として記録するのが最悪。** 一方で、解析は必ず何かの結果を出す（下の「タイマーと精密解析」）。

### 4. メインスレッドを塞がない

- 画像認識と追跡エンジンは `src/vision/vision.worker.ts`。ソルバーは `src/cube/solver.worker.ts`
- 精密解析は同じ Worker スクリプトの**別インスタンス**（`RefineClient`）。動画ファイルの解析もさらに別のインスタンス
- ライブの認識はコアが 4 つ以上なら Worker 2 つで交互に処理する（補助は認識だけ。追跡は主の Worker が通し番号の順に。録画の圧縮が詰まっている間・
  止めた後の精密解析の間は補助を休ませる: `FrameRecorder.congested`）
- フレーム取得は `requestVideoFrameCallback`。結果の来ていないフレームは 3 枚まで（`MAX_INFLIGHT`）、Worker は空いたら待っている中で**動きのいちばん
  小さいもの**を処理する（`pickFrame`）。時刻は撮影時刻（`captureTime`）で、タイム・手の時刻はすべてこの時間軸
- ライブの認識はフレームを長辺 `workWidth`（既定 1280。1280 未満にしない）に縮める
- 精密解析の検出を別の Worker に分ける `DetectPool`（`src/vision/detectPool.ts`）は動画ファイルの解析だけ既定で使う（タイマーの解析は `?refinepool=1`）
- **cubing.js のソルバーはブラウザでは必ず `solver.worker.ts` 経由**（`src/cube/solver.ts`）。メインのバンドルから使うと、cubing.js の Worker が
  アプリ本体のチャンクを読み込んで落ちる
- **`solver.worker.ts` の受け口は、名前（`cubevision-solver`）で自分の Worker の中だけ、自分の形のメッセージ（数字の id と決まった種類）だけを受けること。**
  cubing.js の探索の Worker も同じまとまりを読み込むので、そうしないと Worker が際限なく増える（iPhone でタブごと落ちた）。Worker の数とメモリは偽のカメラ
  （Chromium の `--use-file-for-fake-video-capture`）で測る
- **ソルブ中の重さ**（→「ライブ 2.5」）:
  - **カメラのフレームは `VideoFrame` のままライブの Worker と録画に渡す**（`vframe`。画像にする・縮める・描くのはメインスレッドでしない）。今までの
    やり方に戻すのは、VideoFrame がない・Worker で描けない・映像が届いているのに 30 回続けて作れない・渡せない（`MAX_FAILS`）ときだけ
    （`src/vision/frameGate.ts`。ライブと録画で同じ）。映像のフレームがまだない（`readyState` < `HAVE_CURRENT_DATA`・InvalidStateError）ときはその
    フレームだけ渡さずに次を待つ（1 回の失敗で戻さない）。`?solveload=default` で今までのやり方（`pause`・`duty50`・`helperoff`・`lazy` は比べる用:
    `src/app/solveLoad.ts`）
  - **VideoFrame は端末の向きの回転が落ちて描かれることがある**（iPhone）ので、本体が 400ms ごとと映像の大きさが変わったときに video 要素を 24×24 に
    縮めた絵を添え、ライブの Worker が自分で描いた絵と 4 通りの回転で比べて回して描く（`src/vision/frameTurn.ts`。2 回続いたら切り替え）。回して描いている
    間の録画は canvas に描く（`Recorder.turned`）
  - **止めた後は精密解析が終わるまでライブの認識を止める**（`src/app/liveRest.ts`。時間では切らない・間引かない）。ただし**「次のソルブ」でタイマーの
    場面が done から離れたら休みを解く**（精密解析はそのまま続ける）
  - 書き出しに入れるもの: 1 秒ごとの処理の様子（`src/app/perfLog.ts`。休んで送らなかったフレームは `rest`）・フレームの渡し方（`framePath`: 戻した理由・
    一時的に渡さなかった回数 `liveWaits`・`recorderWaits`・`liveTurn`・`liveTurnChanges`・`recorderTurned`）・休みの区間と終わった理由（`rests`）

### 5. カメラなしで検証できる状態を保つ

- `tests/arucoCube.ts`（ソフトウェアレンダラ: 崩した状態・向き・視点・回転途中の層・指・ぶれ・マーカーの配置）で合成画像を作り、認識・追跡・精密解析を
  Node で試験する。場面の集まりは `tests/arucoScenes.ts`
- `src/synthetic/`（three.js の合成カメラ）でアプリ全体をヘッドレス Chromium で動かす（`npm run e2e`）
- 重い計測は `tests/debug/*.debug.test.ts`（`npx vitest run -c vitest.debug.config.ts …`）。使い方は各ファイルの先頭
- **実機の書き出しは 1 つのファイル**（`src/ui/bundleExport.ts`）: `?debug` か設定の「開発用の書き出し」がオンなら、止めた後の画面に「書き出す」と最後の
  ソルブの要約（`src/app/solveSummary.ts`・`src/ui/DevExport.tsx`）を出す。押せるのは精密解析が終わってから。ファイルは今の録画の MP4
  （`cubevision-日時-タイム-std.mp4`）に、そのソルブを通し直せる分のライブの記録（`LiveLog.toJSON(from)`。gzip した JSON を uuid ボックス
  `LIVE_LOG_UUID`）と、メタデータに要約（`summary`）・組の印（`pair`）を入れたもの。材料は解析が終わったときに作る（押したらすぐ共有シート）。
  手元の道具はこの 1 つをそのまま読む: `REAL_VIDEO=`・`LIVE_LOG=`（`LIVE_LOG_REC` を省ける）・`FPS_REC=`・`RS_FILES=`。まとめて表にするのは
  `node scripts/real-table.mjs フォルダ [--group stickers]`（`tests/debug/lib/layoutTable.ts`）。E2E は `E2E_MODE=timer E2E_BUNDLE=フォルダ E2E_EXPORT_CHECK=1`
- **ネイティブ版（iOS）の背面カメラはネイティブが持つ**（`src/native/nativeCamera.ts`。`?nativecam=0` で WebView のカメラ。背面かの判断と、動いていないときの知らせは `src/app/cameraPick.ts`）: 240fps で撮り、JS へは 60fps まで
  `cvframe://` で渡して canvas の映像を今のカメラにつなぐ。タイマーの録画はネイティブでも撮ったままの fps で書き、「書き出す」は 2 つ目のファイル
  `…-native240.mov`（手元は `REAL_NATIVE=`）。しくみは `docs/native.md`
- **全部 Swift の 240fps で読む**（ネイティブのカメラのタイマーの既定。設定の「精密解析を Swift で全部読む」か `?nativeread=0` で録画を読む形に。止めた後の要約に読めた枚数）: 精密解析は録画を読まず、Swift が全フレームを検出して
  キューブ当てはめに通した読み（`NativeReader.swift` → `cvframe://localhost/reads` → `src/native/nativeReads.ts` → Worker の `stream-native` →
  `Refiner.fromNative`。書き方は `src/track/shape/latticeWire.ts`）だけで解く。JS の録画はやり直し・早送りの画面・書き出しのため。読みを始められない・録画はあるのに読みが 0.5 秒より長く途切れた（`src/vision/readGaps.ts`）なら
  録画で解き直す。書き出しに読みが入り、手元は `REAL_NATIVE_READS=1`。JS の録画を撮らずに比べるのは設定の「JS の録画を止める」か `?jsrec=0`
  （既定は撮る。早送りは 2D のキューブ・書き出しは映像のない入れ物・途切れても解き直せない）
  Swift の読みの代わりを Node で作るのは `realVideo` の `REAL_NATIVE_SIM=焦点距離`
- **ライブも Swift の読みで回す**（設定の「ライブも Swift で読む」か `?nativelive=1`。既定はオフ・ネイティブのカメラの間ずっと）: カメラのフレームはライブの Worker に渡さず、
  Swift の読みを 15ms 以上あけて間引いて（`?nativelivegap=`。当てはめが層の回転を見ているフレームは使わない: `NativeLive.skipTurn`）当てはめた面をライブの読みにする（`controller.startLiveReads` → `VisionClient.submitNative` →
  Worker の `native-live` → `src/track/shape/nativeLive.ts`）。精密解析も Swift で読むなら同じ読みを分けて使う（`ReadsCollector`。Swift が読むのは 1 回）。
  手元は `realVideo` の `REAL_LIVE_NATIVE=焦点距離 REAL_LIVE_NATIVE_GAP=15`
- **Swift のマーカーの検出とキューブ当てはめ**（`native/detect`）は `src/aruco/quadDetect.ts`・
  `src/track/shape/lattice.ts` と**同じ結果**にすること（変えたら両方。当てはめは 1 ビットまで同じ: 式の順番は JS のまま、`sin`・`cos`・`acos` は
  V8 と同じ `FdLibm.swift`、`hypot`・`round`・`max` は `JSMath`）。`tests/debug/nativeDetect.debug.test.ts`・`nativeLattice.debug.test.ts` → `swift test`、
  CI は `.github/workflows/detect.yml`。実機の時間は設定の「Swift の検出を測る」
- 実機のライブの記録（設定画面の「ライブの記録を書き出す」・`src/track/liveLog.ts`）→ `LIVE_LOG=ファイル` で `tests/debug/liveLog.debug.test.ts` に通し直す
  （追跡は読みだけで決まる）。古い読みを捨てるときは区切りの始まりを追跡が落ち着いていた時点（`TrackerEngine.checkpoint`）に進める（版 2。版 1 は
  `LIVE_LOG_FROM=inspect`）。正解は `LIVE_LOG_REC=同じソルブの録画の書き出し` か書き出しの `analysis`（記録の `Solve.moves` の時刻は精密解析の回し始め
  からで、`timer.startT` からではない）。`LIVE_LOG_PIECES`（`off`・`'{}'`）で推定のあり・なし。直前のソルブの解析がなければ
  `liveLogTruth.debug.test.ts` で正解の代わりを作り `LIVE_LOG_TRUTH` に。E2E は `E2E_LIVELOG=フォルダ`
- 実機の録画（設定画面の「録画を書き出す」）→ `REAL_VIDEO=ファイル` で精密解析し直す（下の「検証」）
- 重さ（fps）を E2E で見るときは、デモの合成カメラ（メインスレッドで描くので 15〜20fps しか出ない）ではなく、偽のカメラに 60fps の合成動画を流す
  （`tests/debug/fakeCamVideo.debug.test.ts` → `E2E_FAKECAM`・`E2E_SCRAMBLE`・`E2E_VIEWPORT=393x852`・`E2E_PERF` → `scripts/perf-table.mjs`）。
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

1 フレームは `processFrame`（`src/vision/pipeline.ts`）→ `processAruco`: 検出 → 面の組み立て → 格子で読む → 色で補う → ID なし追跡 → 回転途中の形。
**精密解析の既定は検出だけ**で、面はキューブ当てはめが作る（下の「タイマーと精密解析」の `lattice`）。
面の各セルを代表色（`ARUCO_REFS`）の Lab にして `FrameResult` で返すので、観測器・デコーダ・スキャン・精密解析は色の読みと同じ形で動く。
`memory`（フレームの間で引き継ぐもの）は映像ごとに 1 つ。

- **検出**: 明るさは max(R, G, B)。直前のフレームのマーカーの周りだけで検出する（`arucoRegion`）。二値化の窓は 3 通り（減らすと崩れる）
- **面の組み立て**（`reconstructFaces`、`src/aruco/cube.ts`）: マーカーの ID と向きから面の真ん中を決め、3×3 の格子を当てる。1 列・1 枚の面も使う（`partial`）。
  正面は、いちばんカメラを向いた面でも 62° より傾いていれば作らない（`FRONT_MIN_Z`）
- **回している途中の層は別の格子**（`splitLayer`・`applyTurnLayers`）。同じステッカーは 1 か所だけ（`dedupeStickers`）
- **格子で読む**（`src/aruco/gridRead.ts`、`arucoGrid`）: 面の格子からマーカーの位置を決めて明暗を直接読む
- **色で補う**（`src/aruco/colorFill.ts`）: マーカーの黒い枠のすぐ外側だけで色を測る。**ライブでは使わない**
- **ID なし追跡**（`src/aruco/idTrack.ts`）・**回転途中の形**（`src/aruco/turn.ts`。**精密解析だけ**: `arucoTurn`）
- **面の割り当ての入れ替わり**（`slotJump`。ライブは Worker 2 つの結果を撮った順に主の Worker の追跡で見る: `arucoSlotJump: "ordered"`・`orderedSlotJump`。`?livejump=1` で前の通り認識の中で）・**スロットがありえないフレーム**（`src/track/slotCheck.ts`。センターの ID と面の接し方から決まる置き方に
  合わないフレームは、ライブの追跡に「何も見えなかった」として渡す。見え方は `src/track/sight.ts`。精密解析は反対の面が同時に見えたことになる
  フレームだけを捨てる: `RefineInput.slotCheck`・`?slotcheck=0` で外す）。それらの面をスロットなしの見え方
  （`FrameResult.unslotted`・`arucoUnslotted`）としてソルブ中の推定に渡すのは `?unslotted=1` のときだけ
- 読めた ID が各段でどれだけ残ったかは `tests/debug/idFunnel.debug.test.ts`（調査用の `idFunnel`・`setFaceTrace` は本体では使わない）
- 読み直し（`src/aruco/reread.ts`、`arucoReread`）はライブ・精密解析とも使わない

**配置**: `stickerPipeline()`（専用の検出: `arucoQuad: true`。`arucoQuad` を省いたときは OpenCV なので、配置だけ指定したテストは OpenCV）→
`controller.pipelineConfig` を通るので、ライブ・精密解析・スキャン・開始と停止・動画ファイルの解析・デモの合成キューブが同じ配置。記録の `Solve.stickers`・
書き出しの `stickers` に残し、`realVideo` は書き出しの配置に従う（`exportLayout`。ふつうの動画は `REAL_DESIGN=`。どちらも 4 個なら止まる）
- **1 個の配置の決まり**: 格子で読むときの明るい所はマーカーの外の色の縁（ステッカーの 0.42〜0.5）の真ん中を回る点。明るさの基準は符号の明るいマス
  （上から 1/4）と比べて明るい方、色は符号の明るいマス（`Marker.rgb` と同じ）。ライブで読めたとみなす数は 4 枚（`GRID_MIN`）。
  枠の欠けたマーカー（`weak`）は捨てる。指で隠れたマーカーはそのマスごと読めない。`cellShifts`・`ringGeometry` は配置の `at` から決まる

**ライブの認識は毎フレーム検出して格子で読む**（`liveMarkers`・`arucoGridTrack: false`）: 直前のマーカーの範囲で検出し、組み立てた面の読めなかったマスを
格子で読む。前の形（最近見えていた面の格子の各マスを読んで検出を省き、面の割り当てが変わった・面が 250ms 戻らない `MISSING_MS`・正面が 500ms たって
3 枚以上 `GRID_REDETECT_*` のときだけ検出する）は `?livegrid=1`。省くと新しく見えた面と回し終えた層のマスを読み落とした →「ライブの認識を毎フレーム検出に」

### ライブと精密解析の設定の違い（ここを崩さないこと）

| | ライブ（`controller.liveConfig`・`liveEngineOptions`） | 精密解析（`REFINE_PIPELINE`・`engineOptions`・`DEFAULT_OFFLINE`） |
|---|---|---|
| 検出 | 毎フレーム（直前の範囲）。大きく映れば縮める（`SHRINK_SIDE`） | 毎フレーム・縮めない |
| 回転途中の形・色で補う | 使わない | 使わない（面を組まずキューブ当てはめで読む。`?lattice=one` なら使う） |
| 観測器 | `LIVE_OBSERVER`（ID の矛盾 2 倍・1 フレームで観測） | `ARUCO_OBSERVER`（1 枚だけ見えた状態も観測: `transient`） |
| デコーダ | 手順の知識なし（`priorWeight: 0`）・`confirmMargin` 1.0・`bridgeDepth` 5・作り変え・`recover` | 手順の知識 + 自分のソルブ・候補 128・1 観測 4 手（深くは上位 16。読みが薄い観測だけ 512・64: `THIN_LIGHT`） |
| 向きを別に追う | 使う（`orient`・`trackedOrient: LIVE_TRACKED_ORIENT`） | 使わない |
| 状態の推定（表の AND） | タイマーの計測中だけ（`pieces`: `controller.setLivePieces`） | 使わない |
| 手の時刻 | 側面のずれだけ | 側面 + カメラを向いた面の回り方（`REFINE_TIMING`） |

ライブは処理できる枚数がそのまま正確さになる（1 フレームを軽くすることが正確さ）。精密解析は間引かない。

---

## 追跡（`src/track`）

- **観測器**（`observer.ts`）: 同じ読みが `stableMs` 続き、前回と違うときだけ観測を出す。ライブは最良でも合わない読みが続けば 250ms ごとに 2 回まで出し直す（`repeatMs`）
- **デコーダ**（`decoder.ts`）: 仮説 = (状態, 姿勢)。中心の色・読んだ ID から姿勢候補を絞り（`idOrientations`）、0〜`maxMovesPerStep` 手 + 持ち替えで展開。
  コスト = 手数 + 持ち替え × `rotationCost` + 色の矛盾 + ID の矛盾 + 回転途中の形との矛盾。読んだ ID で子の評価を枝刈りする（結果は同じ: `tests/idPrune.test.ts`）。
  ライブは 3 手で説明できなければ、読んだステッカーが全部合う手順を 5 手まで探す（`bridgeDepth`）
- **手順の知識**（`prior.ts`・`src/cube/algorithms.ts`）は**精密解析だけ**。知らない並びにコストを上乗せするだけで、手を安くはしない
- **確定表示**は「最良からコスト差 `confirmMargin` 以内の仮説が全て一致する手」まで。ライブの「回した手」は確定した手だけ
- **向きを手とは別に追う**（`orient.ts`。**ライブだけ**: `EngineOptions.orient`・`DecoderOptions.trackedOrient`）: 前後のフレームで同じ面（センターの ID →
  同じステッカーの ID → 外枠の近さ。スロットのラベルには頼らない）を突き合わせ、外枠の 4 隅の移り先で格子のマスを対応させ、同じマスに残ったステッカーを
  「回していない層にいる」とする（`Observation.orient`。`push` に `sight` を渡したときだけ）。デコーダは 3 枚以上なら持ち替えを 0.2 にし、120ms 以内の
  突き合わせで動いていないと分かったステッカーを動かす層の手に +1.5（禁じない）。向きそのもの（回転）は決めない。離れた（400ms）突き合わせにコストを足さない
- **ソルブ中のライブの状態の推定**（`liveState.ts`・`EngineOptions.pieces`。**ライブのタイマーの計測中だけ**。スクランブル中・インスペクション・開始の判定は
  今までの追跡）:
  - 開始と決めた時点の一番合う状態と手順から、ピース 20 個（取り得る位置のビット）とセンターの向きを推定する。面の置き方はセンターの ID と面の接し方だけ
    （センター 1 つの面は仮説のセンターの向きで、その面だけが見えるときは画像の上の向きの続きを既定に。続きの基準はほかの面と接して置き方が決まった
    フレームからだけ取る）
  - 仮説ごとに 0〜2 手を表の行き先で全部照らし、合わなければ 3〜6 手、続けば錨から 8 手までを表の AND（`solveExact`）で探す。仮説は上位で切らない
    （14 ビットより悪いものを落とす）。見えていないピースは推測で埋めない（食い違い続けたら読めたピースをその位置にし、そこにいたはずのピースは「分からない」）
  - **1 つのピースだけが同じ位置に 3 回続けて読めて仮説と食い違うときも置き直す**（`fixRun`。置き方の決まった面か、センター 1 つの面でほかの読みが 3 つ以上
    合い食い違いがそれだけのとき: `fixChain`）。置き直した直後だけ、決まらないピースが 3 つまでなら物理的にありえる置き方が 1 つしかないピースを決める
    （`deduce`。ふだんの仮説では使わない）
  - 止めたら状態と手順をデコーダに戻す（`MoveDecoder.adopt`）
  - 比べる用の切り替え（既定はオフ）: 今までのライブ（`liveReplay` の `LIVE_OLD=1`・`timerEdges` の `TE_OLD=1`・`?livepieces=0`）・推定の中の作り変え
    （`resyncN`・`?liveresync=1`）・今までの追跡を裏で並べる（`piecesMix`・`?livemix=1`）・1 面だけの間、センターのマーカーの回り方と合わない持ち替えに
    コストを足す `rotBits`（既定 8。`?liverot=0` で外す）。外れの内訳は `tests/debug/liveMiss.debug.test.ts`
- **ライブの作り変え**（`snap.ts`・`snapToView`）: 一番合う仮説でも観測と合わなければ、見えている色に合う物理的にありえる状態を作り（`mostLikelyState`）、
  仮説に足して一番にする（元の仮説も残す）。**タイマーのスクランブル中は作り変えない**（`setLiveSnap`）
- **見失いからの復帰**（`recover.ts`。ライブだけ）: 最後によく合っていた仮説（錨。作り変えた仮説は全ステッカーを見直してから）から、読めたステッカーが
  全部合う 8 手までの手順を前後から探してつなぐ
- **手の時刻**（`timing.ts`）: 回した層の**側面**のマーカーの位置のずれ（`cellShifts`）で動き出し・止まりを決める。読めないセル（指）は使わない。タイムの
  両端は `src/vision/fineTiming.ts` で画素レベルに詰める。**精密解析だけ**、カメラを向いた面を回す手は面そのものの回り方でも決める（`faceTurnTiming`・
  `REFINE_TIMING` = `faceTurn`・`faceTurnLater` → `EngineOptions.timing`）: 面のマーカーが 5 枚以上読めて格子の向き（`FaceReading.spin`）が止まった
  フレームと、ぶれ・向きが変わったフレームの境で、1 手の長さ以内。側面から決まらなかった端と、側面の回し始めより面の回し始めが後のときに使う →「タイムの端」。
  高い fps では、キューブ当てはめがその手の層の回転を見た所（見えた通りの 3D の層の進み・測り直す前の材料）の終わりを回し終わりに、カメラを向いた面
  （法線のカメラ向きの成分 0.5 より大）の手は始めも回し始めにする（`RefineInput.curveTiming`・`Refiner.timeByCurves`・`MotionOptions.facing`。最初と最後の
  手は変えない。`?curvetiming=0` で外す →「カメラを向いた面の手の時刻」）
- **回転途中の形の手がかり**（`Observation.turns`・`turnHint`）: 量が合わなければ `turnCost`、軸がなければ `turnAxisCost` を足すだけ
- 結果を整える `simplifyMoves`（`merge.ts`）: 同じ面の手をまとめ、打ち消し合えば除く。ただし層が止まったのをフレームで見た無駄な動きは残す
  （`separateMotions`）。精密解析は、同じ面の 2 手の間の状態を 2 面以上見えた観測がはっきり見ていれば、まとめずに残す（`seenApart`・
  `RefineInput.seenApart`。L を 0.5 秒あけて 2 回回したのを L2 にしない。`?seenapart=0` で前の通り）。**`RefineResult.raw` もまとめた後**なので、
  正解として使うときは途中の状態が読みと合わないことに注意

---

## タイマーと精密解析（`src/app/timer.ts`・`src/vision/refine.ts`・`src/track/offline.ts`）

**2 つの経路を分ける。** タイム（止めた瞬間はリアルタイムの速報値 → 解析で確定）と、手順の再構成（正確に。1 分程度まで）。

- **開始と停止はフレームの見え方を ID で直接見る**（`src/track/homeView.ts`。追跡の仮説・スロットには頼らない。Worker が `FrameMessage.sight` を送る）。
  早く始める・早く止めるより、少し遅れる方がよい（タイムは精密解析が決める）
- **開始**（`src/app/startDetect.ts`）: 見え方がスクランブルの状態から ID で確かに変わった（面ごとにいちばん合う置き方で 1 面 2 枚以上合わないフレームが
  2 枚続く: `changedFrom`）**かつ**追跡の手の層が動いたのをフレームで見た（`MoveTiming.moved`）とき。持ち替え・作り変え・1 フレームの読み違いでは始めない
- **停止**（`src/app/stopDetect.ts`）: 読めたステッカーが全部「揃ったときの自分の場所」にいる（`solvedView`）見え方が 10 枚以上で 0.2 秒続いたら。追跡が
  揃ったときは、見え方が揃いと食い違わない（5 枚以上・1 面でもよい）ときだけ。PLL の途中は止めない。**1 面しか見えないと ID の停止は効かない**（追跡の
  揃いだけが頼り: README・使い方に書いた）。始めた・止めた理由は `Solve.edges` に残す。追跡の揃いの見え方が 1 面だけなら 400ms 待つ
  （`oneFaceMs`。`?stopone=0` で外す）。止めたときのタイムの終わりは揃いが落ち着いて見え始めたフレーム（`StopDetector.settledAt`。止める判定・精密解析の
  入力は変えない。`?stopsettle=0` で外す）。
  アプリが処理したフレームで停止を通し直すのは `scripts/real/app-readings.mjs` → timerEdges
- **GAN タイマー**（`src/app/ganTimer.ts`、Web Bluetooth）をつないでいれば、タイムはタイマーのもの（実機ではまだ試していない）
- **録画**（`src/vision/recorder.ts`）: 精密解析を始めたときから WebCodecs で圧縮して保持。H.264 Baseline（ハードウェア優先）・**5Mbps**（`BITRATES`）。
  詰まったら間引き、間引きが 3% を超えたら次から 1 段下げる。映像は保存も送信もしない（利用者が開発用の書き出しを押したときだけ）。直近のソルブの録画は
  次の録画を始めるまで持つ（`controller.lastRecording`。上限 `MAX_BYTES`）
- **インスペクションから進める**（`controller.startAnalysis`）: 録画を 250ms ごとに解析の Worker へ渡す（`stream-feed`）。回し始めの知らせ（`stream-solving`）
  までは 60ms に 1 枚だけ処理し（`INSPECT_EVERY_MS`。その間は録画を 3 秒遅らせて復号）、**ソルブ中は間引かない**。止まったフレームは飛ばす
  （`StillSkipper`・`Refiner.gate`）。途中結果はライブに反映しない。試すときだけ（既定はオフ）: `?livefeed=1` は回し始めの 1.5 秒後から録画を読まず、
  ライブの Worker が読んだ面（本体が `stream-live` で渡す）を追跡に入れる（`RefineInput.liveFeed`。止めた後の読み残しがなくなる。キューブ当てはめは使わない。
  `?livefeed=2` は遅れが 1.5 秒までなら録画も読み、同じ時刻のライブの読みで空いたマスを足す: `mergeLiveFaces` →
  「ソルブ中は精密解析がライブの読みを使う・当てはめが見た層の回転」。`?livefeed=3` はキューブ当てはめを残し、ライブが読んだフレームは録画を認識せず
  ライブの読みとマーカー（`LiveRead`）を通す: `Refiner.fromLive`。`lattice: "only"` ならライブのマーカーで当てはめた面を読みにする →「当てはめだけで読む」）
- **解き直し**（`decodeOffline`）:
  - スクランブル後から前向き（観測ごとに進めておく `OfflineForward`）、完成から後ろ向きにビームサーチして、同じ観測で同じ状態・姿勢になる所でつなぐ（meet）。
    だめなら隠れた区間を橋渡し（bridge、10 秒まで）。後ろ向きは見失ったら打ち切り（`STOP_MARGIN`）、30 秒まで（`BACKWARD_MS`）
  - つながらなければ 2 回目に深く解き直す（`DEEP_DECODER`）。1 回目の橋渡し・前向きを補う所は 2 回目の後に回し、2 回目が推定なしでつながれば省く（`defer`）。
    2 回目の後ろ向きは 60 秒か評価した候補 150 万の先に来た方まで（`DEEP_BACK_EVALS`）。2 回目の時間の上限（`DEEP_MS`・`searchDeadline`）は既定でなし
    （`?deepms=30` で試せる）。**読みが薄い観測（ID 3 以下か前から 300ms 以上）だけ前向きの候補を 512・深く 64 に広げる**（`RefineInput.thin` の既定 `THIN_LIGHT`。
    `?thin=0` で広げない・`?thin=1` はその後 300ms も広げる `THIN_OFFLINE`）。1 回目で 2 手で説明できても上位の仮説は
    3〜4 手まで探す `RefineInput.firstDeepAlways`（`?deepalways=16`。→「正しい道が切られるわけ」）は試すときだけ。**読みの多い観測だけ 1 回目の後ろ向きの
    候補を絞る**（`RefineInput.rich` の既定 `RICH`。つながらなければ絞らずにやり直す。`?rich=0` で絞らない →「止めた後の待ちと二重の探索」）
  - 前向きは `OfflineForward` だけがソルブ中に解く。`TrackerEngine` のデコーダは観測をためるだけで、答えが要るとき（完成に届かなかったときの控えなど）に
    `catchUp` で追いつかせる（`EngineOptions.deferDecoder`。`lattice: "only"` のときだけ）
  - それでも届かなければ見えなかった手を足してつなぐ（`finishDeep`。足した手は inferred）
  - **2 回目に入る前にタイムを先に出す**（`?quicktime=1` のときだけ。既定はオフ。`Refiner.result` の `onQuick`・Worker の `refine-quick`）: 1 回目の答え（前向きの最初の手・後ろ向きに終わりから
    追えた最後の手）で両端がフレームから決まっていれば、タイムだけ書き換える（`Solve.quickTime`。止めた後の画面に「タイム確定」。GAN タイマーは除く）。
    手順は 2 回目の後でいつも上書きし、完成に届かなければ速報値に戻す。止めた後の解き直しを時間で打ち切ると完成を失うので切らない →「止めた後の解き直し全体を時間で打ち切る・タイムを先に出す」
- **後ろ向きだけの答え**（`backward`: 渡された始まりの状態と違う状態に着いた = スクランブルを間違えて回した）は、回し始める前（その答えの最初の手より前、
  インスペクションの終わりが分かればそこまで）に確かに読めたステッカーと照らす（`src/track/startCheck.ts`。確かな読みの決め方は `buildTruth` と同じ）。
  後ろ向きの状態と食い違うフレームが 5% までで、案内の状態と食い違うフレームがはっきりある（3 枚以上・2 割以上）ときだけ認める。認めなければ橋渡し・
  前向きを補う・届かないへ進む（**完成にしない**）
- **1 回目の meet 以外の答え（1 回目の bridge・2 回目の答え）の確定の手は全部推定にする**（`RefineInput.confirmCheck` = `all`。手順・時刻・端の確かさは変えない。`?confirmcheck=0` で確かめない）
- **1 回目の meet の答えも、つないだ所より後ろで後ろ向きの最良が観測と合わなかった観測の前後 1 秒にかかる確定の手は推定にする**（`RefineInput.meetLost` = `MEET_LOST`。
  手順・時刻・端の確かさは変えない。`?meetlost=0` でしない）
- **キューブ当てはめ（格子の追跡）**（`src/track/shape`。アプリの既定は `RefineInput.lattice = "only"`: 面を組まず（`arucoDetectOnly`）、検出したマーカーを
  当てはめた面だけを読みにする。焦点距離は 30 フレームに 1 回だけ面を組んで決める。`?lattice=one` は今の認識の読みに足す（前の既定）・`?lattice=0` で使わない・
  `?lattice=1` は画像全体を別に検出。`RefineInput` を直接作る所・ふつうの動画の realVideo は指定したときだけ: `REAL_LATTICE`）: 状態を持たない格子の当てはめの読みを解き直しに使い、
  見えた通りの 3D の材料（`RefineResult.motion` → `Solve.motion`。リザルト画面の 3D が向きと 2 層回しに使う）を出す。検出は今の認識と同じもの
  （`markersOf`）。層の回転を見つけられなかった答えの手は、その手の層に絞って角度を測り直す（`fillCurve`。時間がかかるので、タイマーでは手順とタイムを先に返し、測り直した材料は
  `refine-motion` で後から届けて記録に差し替える: `Refiner.deferMotion`・`fullMotion`）。見えている層だけが 250ms 以内に 90° 回ったのを当てはめが「キューブ全体が回った」と見た区間は、前後のフレームで「その層を回した」に決め直す（`layerRedo.ts`・`RefineInput.layerRedo`。`?layerredo=0` で前の通り → 「当てはめの層の取り違え」）。ID の読めない四角も渡した当てはめをもう 1 つ回して見えた通りの 3D だけに使う（`RefineInput.latticeQuads`・`LatticeReader.stepMotion`。読みと手順は変えない。案B は当てはめが層を回しているフレームも区間に入れる `turnFrames`）。**Swift の読みでは既定**（Swift が 2 つ目の当てはめを回して送る: `readStart` の `quads`・`LatFrame.motion`。`?latquads=0` で送らない）、録画を JS で読むときは `?latquads=1` だけ →「ID の読めない四角を当てはめに」）。マスを写すのは回っていない層を使い回す
  （`SlotProj`。軽くしても結果は全く同じにすること: `latticeBench` の `LB_REF`）。2 層回し・中層回しは当てはめが見た動きと答えの向きで 1 手の組にし
  （`src/cube/wideMoves.ts`・`MotionTrack.wide` → `Solve.motion.wide`。表示・手数・TPS は組で、状態と手の列はそのまま）、3D は中層回しの 2 手を一緒に回して
  その間の向きをセンターと一緒に回す →「追跡の作り直し」「追跡の作り直し 2」「追跡の作り直し 3」
- **必ず結果を出す**: 30 秒（`STALL_MS`）進みが届かなければ Worker を作り直して録画全体をやり直す（設定は軽くしない）。解析中に落ちたら段階を端末に残す
  （`src/app/crashGuard.ts`）が、次からも同じ設定で解析する。端が決まらなければその端だけリアルタイムの時刻で「確定（一部推定）」（`Solve.analysis = "partial"`）。
  「速報値」（failed）は完成に届かなかったときだけ
- **タイム = 最初の手の回し始め 〜 最後の手の回し終わり**。層が見えず時刻をフレームから決められない・まとめる前の端の手が 100ms より外にありそう
  （`RAW_SLACK_MS`）なら、その端は不確か。**誤ったタイムを「確定」にしない**ことを優先する
  - 「どの手か」と「いつか」は分ける: 端の手が inferred でも、その層が動き出して止まったのがフレームから分かれば時刻は確か（`edgeTiming`。
    `RefineResult` の `startMoveInferred`・`endMoveInferred` が手、`startUncertain`・`endUncertain` が時刻。リアルタイムの値を使った端は `Solve.liveEdges`）
  - インスペクション中（`inspectUntil` より前）に回し終わり、その後 600ms（`EARLY_GAP_MS`）より長く次の手がない最初の手はタイムの端にしない（`isolatedLead`:
    手順には残すが inferred にし、時刻を回し始めに寄せる）。開始の時刻をフレームから決められなかった最初の手の開始は、インスペクションの終わりより前にしない（`clampEarlyStart`）
- **止めた後の手は数えない**（`src/track/stopCut.ts`・`RefineInput.stop`。WCA と同じ）: ライブが揃ったと判断して止めたら（見え方: 揃いが見え始めたフレーム〜
  止めると決めたフレーム。追跡: その観測の時刻）、精密解析の答えに止めた時刻より後に回し終わる手があるとき、(1) 止めた時点の前後（前 1.5 秒・後 250ms）に
  揃いがあればそこで切る、(2) なければ止めると決めたフレームまでの観測だけで完成を終わりとして解き直し（止めた時刻の 3 秒前から）、前後がつながり推定の手が
  増えず最後の手が止めた時点の近くで回し終わるときだけ使う。どちらもだめなら今のまま。外した手は手順・手数・TPS・CFOP の区切りに入らない
  （`Solve.edges.stop.cut`・`cutBy`）。打ち切った最後の手の回し終わりが層から決まらなければ、回し始めと止めた時刻の間（150ms 以内）の真ん中（確定のまま。
  `Solve.edges.stop.endApprox`・`approxMs`）。手動・GAN タイマー・速報値は今のまま
- **メモリ**: 復号したフレームは `VideoFrame.copyTo` で YUV のまま取り出す（canvas の getImageData を繰り返すと iPhone で落ちた。BT.709・全範囲は
  整数の表で RGBA にする `yuvFast`: 浮動小数の式と同じ画素）。橋渡しの表は直近の
  観測分だけ持つ。解析が終わったら解析の Worker を閉じる
- **動画ファイルの解析**（`src/ui/VideoAnalysis.tsx`・`controller.analyzeVideo`）: スロー撮影（120・240fps）の動画を同じ `Refiner` に通す。120fps を超える分は
  間引く。誤ったタイムは記録に足さない

### ステッカーの動きの方程式による解き直し（`src/track/pieces`。**お蔵入り・再開しない**）

精密解析の解き直しを「ステッカーの動きの方程式」（ピース 20 個 + センターの向きを表の AND で解く）として作り直したもの。**本体の既定は `decodeOffline` のまま**。
既定への切り替えは見送り（本体の流れで確定の間違いが減らず、実機で待ちが延びる → history の「精密解析 4」）、2026-12-04 にお蔵入りにした。
`RefineInput.pieces`（`?pieces=1`・`REAL_PIECES=1`・`E2E_QUERY='&pieces=1'`）で試せ、完成までつながらなければ今の解き直しに戻す（`Refiner.decodeByPieces`。
記録の `refineMethod` は `pieces`）。最初の版（`decode.ts` の `decodePieces`）は `pieces: "v1"` で残す。式・点数・表・つなぎ方・確かめ・結果の仕様は
history の「ステッカーの動きの方程式による解き直し」「表の AND 版」。測り方は `tests/debug/piecesBench.debug.test.ts`（`PB_*`）、単体テストは `tests/piecesDecode.test.ts`。
ライブの状態の推定（`liveState.ts`）は同じ表（`tables.ts`・`solveExact`）を使っている。

## スキャン（`src/scan`）

揃ったキューブなら「揃った状態から開始」ですぐスクランブルを出す。崩れたキューブだけ 6 面を見せる。1 面の取り込み（`FaceCapture`）はマスごとに読めた
フレームの色をためる。組み立て（`assembleScan`）は `mostLikelyState`（`src/cube/pattern.ts`）で**物理的にありえるキューブのうち最も読みに合うもの**を選ぶ。
読みと違う色にしたマスは `uncertain` で示す。

---

## 画面（`src/ui`）

- 下のバー（`App.tsx`）は **プレイ・データ・設定**。プレイの上では文字だけ（縦持ちは 3D の下・横持ちはカメラの左の列。インスペクション・ソルブ中は隠す:
  `useNavHidden`）、データ・設定・記録の画面では下の紙の帯に文字だけ（向きによらず下）。
  データ・設定の画面もプレイと同じ見た目（`src/split.css` で色の変数を紙とインクに差し替え、角を落として線で区切る。文字は小さめに詰め、履歴は 1 行に 1 回）。プレイと解析は他の画面に移っても残す
- **プレイ**（`PlayScreen.tsx`・`src/split.css`。2026-12 のデザインの一新。見た目はブルータリズムだけ: 白い地・黒い太い線・数字は Archivo Black。ターミナル風・雑誌は 2026-12-22 に消した）: 画面録画がそのまま縦動画になる形。
  上に薄い帯（タイム・右に今の手・下に 1 行。高さはどの場面でも同じ）、その下を**縦持ちは上下・横持ちは左右の 2 つに分ける**: 片方はカメラからキューブの所だけを
  切り抜いた正方形の映像（`CameraView` の `crop`・`src/ui/cubeCrop.ts` の `panFor`: 拡大はしない。映像を正方形の枠いっぱいに広げ、はみ出した向き
  （横長の映像なら左右）だけ面の外枠を囲む四角が真ん中に来るようにずらす。なめらかに追い、2.5 秒見えなければ真ん中に戻る。読み取りの図も同じだけずらす。
  スキャン中は切り抜かない）、もう片方は同じ向きのライブの 3D。
  帯の右はスクランブルなら 1 つ前・今の手（黄色）・続く 2 手、インスペクションは始め方、ソルブ中は回した手の最後の 4 つ。帯の下の 1 行は回す前は
  best・ao5・ao12・前回（押すとリザルト画面）、スクランブルを回し始めたら残りの手、ずれたら戻し方。始め方・スキャンの板は 3D の上に
  - **カメラの映像の上の読み取りの図**（`CameraView.tsx`）は `?debug` か設定の「読み取りを表示」（既定はオフ）のときだけ。描くのは面の格子・マス・
    面の札だけ（マーカーの四隅・処理時間の文字は `?debug` のときだけ。追跡の案内は描かない。ふだんの追跡の様子は上の点の色）。マスは
    マーカーの ID で: 直接読めた（そのマスにマーカーが写った: `DetectedFace.shift`）= その ID のステッカーの色、ID はあるが直接は読んでいない
    （引き継いだ・推測）= 薄い印、ID なし = 読めない印（`src/ui/readings.ts`）。色の分類では塗らない。1 マスも直接読めなかった面は描かない。
    面の札は「直接読めたマス / 9」。止めた後にライブが休んでいる間・結果が 400ms 届かないときは消す。先読みはしない（→「読み取りの図」）
  - **撮り方の案内**（`src/app/captureAdvice.ts`・`captureGuide.ts`）: 近づける・明るく・真ん中に・低く・横から・離す を、上の点の下に短い文 1 行で
    （映像には描かない）。一度に 1 つ、直ったら消す、出しすぎない。インスペクション・ソルブ中は出さない。ソルブの後は、ソルブ中に面が組めなかった
    割合が多ければ「もう少し明るく（近づける）と…」。直近 3 回のソルブで 1 面だけの面の傾きが偏っていれば、次のソルブの前に「カメラをもう少し低く・上から」
    （`adviceFromSolves`）。見え方の計算は 250ms に 1 回。しきい値は `docs/history.md` の「ライブ 2.5」、設定で消せる。
    確かめは `scripts/advice-e2e.mjs`（偽のカメラで場面ごと）
  - **止めた後の画面**（`StoppedScreen.tsx`。タイマーの done の間）: カメラの映像を隠し（カメラは止めない。ライブの 3D も外さずに隠す）、
    真ん中で精密解析の待ちを見せ場にする（プレイと同じ見た目: 上に速報のタイムの帯・下にカウンター）。「次のソルブ」で映像に戻す。段は 3 つ:
    (1) 録画を読む = 直近の録画（`controller.lastRecording`）を MP4 にして video で開き、精密解析が読んだ時刻に送る早送り（キューブの所を切り抜く:
    `cubeCrop`）。直接読めたマーカーに枠（`ReadShow.marks`: 録画の画素の四隅）。読めたマスの合計のカウンター・読み終えた枚数（Swift で読んだか録画を読んだか・実際の fps も: `ReadShow.source`。早送りの映像はどちらも 60fps の録画で、時刻で合わせる）・時間ごとの読めた量の帯。録画の絵が
    出るまで・2.5 秒待っても出なければ 2D のキューブ（真っ黒な枠を見せない）。
    録画が 48MB を超える・ないときは 2D の等角のキューブ（上・正面・右はそのまま、左と下は鏡に映して）、
    (2) 解き直し = 「太い道」（`src/ui/searchRoad.ts`: 崩した状態と揃った状態から、一番よい仮説の手の箱（`DirShow.path`）の道が伸びる。先の場所は追えた時刻。
    ほかの上位の仮説は分かれた所から折れた枝（`DirShow.rivals`）で、消えたら灰色に × で切る。枝は重ねない。つないだらアクセントの色の 1 本の道と
    「つながった」を 0.7 秒見せる: `MET_MS`）と「○○通り調べた」（`DirShow.seen` = 観測ごとの仮説の数の合計）、
    (3) 答えが出たら**リザルト画面**（下）。**途中の前向きだけの答えは出さない**（巻き戻しが起きる）。**知らせは精密解析がどのみち出しているものだけ**
    （`Refiner.onFrame`・`onSearch`。`offline.ts` は観測ごとに呼ぶだけ）を Worker の中でまとめて 1 秒 10 回まで（`src/vision/showFeed.ts`）、送り先は
    BroadcastChannel（`RefineInput.show`・`src/app/stopShow.ts`。本体の受け口 `visionClient.ts` を増やさない）。知らせを足しても精密解析の結果・時間は
    変わらない（`realVideo` の `REAL_SHOW=1`: `docs/history.md`）。描画は canvas で 1 回 2ms 以下（`src/ui/stopDraw.ts` の `drawStats`。E2E の
    `E2E_STOP_SHOTS`）。開発用の「書き出す」と要約（`DevExport`）は板・ボタンの下に目立たない文字で
  - **リザルト画面**（`ResultScreen.tsx`・`resultDraw.ts`。精密解析の答えが出たら）: プレイと同じ見た目（`src/split.css`）。上にプレイと同じ帯（確定の札・
    タイム・自己ベスト・下の 1 行に手数・TPS・ao5・ao12）、その下に 3D を真ん中に、再生の操作（再生・速さ・F2L ペア・向き）は 3D の左上・秒数は右上に文字だけ。答えが出た時点で 1 回、最初から実際の速さで再生する（`SolveCube.tsx`。`ReplayApi`: 時刻から再生・止める・
    その時刻の絵に）。3D と再生位置は同じ時計（`Pace`: 再生の時間 ⇔ ソルブの時刻）で進む。絵は時刻だけから決まる（手の列を溜めない: `CubeScene.showTurn`）。向きは 2 つ（端末に覚える。「実際の向き」は 2026-12-22 に消した）:
    **手順の向き**（既定。組み立ては `src/cube/solveShow.ts`・佑樹さん 2026-12-22）= 手順のまとまり（覚えた手順の表 `algNames.ts`・見えた向き・持ち替えの少なさから決める）の間は
    正面（手の名前の基準）を固定し、持ち替えは 1 つの動き、時刻は順番を変えず重ならないように並べ直す（計測の時刻にいちばん近く・遅れを溜めない）。**見せる向きは映像から読んだ向きのとおり**（`bodyOf`・`SolveShow.body`。正面は手の名前と、
    読みの直しの手がかりにだけ使う）: 傾き・持ち替えの途中もそのまま、**撮ったカメラと同じ角度から**見せる（`SolveShow.tilt`。自分の方を向いたカメラと、向きの読みがない記録は、いつもの見下ろす角度から）。層の回転を全体の回転と読んだ所（速すぎる）と、90° ずれた読みは直す（正解との比べは `tests/debug/bodyTruth.debug.test.ts`）。手順はいまのまとまりを並べ、今の手だけ強く（`SolveLine`）。確かめは `tests/debug/solveShow.debug.test.ts`。
    **見やすい向き**（`src/cube/easyView.ts`・佑樹さん 2026-12-22）= スローで、いまそろえているピース（クロスのエッジ・F2L のペア）をずっと追う。持ち方と手の名前は手順の向きのままで、見る場所（左右 ±60°・上下 20〜44°）だけを、ピースの色がよく見えて動きが少ないように
    動的計画法で選び、なめらかにする。持ち替えは見る場所の側で打ち消す。手は選んだ速さ（はじめから ¼）で・1 つ 0.65 秒まで、止まっている間は実際の速さ（`easyPace`）。クロスの間はクロスのエッジを目立たせる。確かめは `tests/debug/easyView.debug.test.ts`。
    速さは 1×・½・¼（向きごとに持つ）。**F2L のペアを目立たせる**（既定オン・端末に覚える。F2L の間だけ。`f2lLook` → `CubeScene.setMask`:
    いま入れているペアはふつうの色と黒い本体のまま、ほかは白っぽく・本体も灰色に。クロスと入れたペアは少し濃く。入れ終える手が止まったら次のペアへ）。**段階の区切りと、どの区間でどのペアを入れたかは `src/cube/stages.ts` だけで決める**
    （手順の境でまとまった・消えた手を補う。途中で出して入れ直したペアはその区間のペアにしない。確かめは `tests/debug/stages.debug.test.ts`）。ブロックと TPS の時刻は 3D と同じもの（`shownTimes`）。タイムライン = ブロックの帯（`solveStats` の `timelineBlocks` の `"next"`: クロス・F2L 1…・OLL・PLL。
    フェーズの間に手を回していなかった時間は次のフェーズに入れる。時刻どおりの位置と長さで、色はフェーズごと・今いるブロックは濃く太い枠。狭いブロックは短い名前（F2L は番号だけ）。押すとその始めへ）・
    TPS の曲線（`tpsCurve`: 手の真ん中にガウス σ 350ms）・再生位置の線と丸。なぞると再生位置が動く。再生・一時停止と秒数。下に今いるブロックの名前と一言（クロス: 8 手以内か・
    持ち替えなし・X クロス、F2L: 入ったスロットがカメラから見てどちら側か `slotSide`、OLL・PLL: 回した手順の名前（`algNames.ts`）、なければ形の名前 `src/cube/pll.ts` の `ollName`（名前の
    付いた 7 つだけ）・`pllName`、間: どのフェーズの間か）・時間・手数・TPS・止まり（フェーズの中の手と手の間の合計。間は時間だけ）、クロスのときだけ
    おすすめの X クロス（`optimalXCross`）。止まり具合の赤のヒートマップはやめた（`idleSeries` は残してある）。打ち消し・無駄な回転・手順の行は
    出さない。次のソルブ・共有・+2・DNF・削除（`PenaltyRow` そのまま。文字だけ・44px）・ライブが読んだマスと確定までの秒数（小さく）。
    幅 900px 以上・スマホの横持ちは左にキューブとタイム、右の列にタイムライン・ブロック・ボタン（右の列だけ縦に流れる）。速報値（failed）はタイムと
    速報値の印だけ、一部推定（partial）は端が不確かなことを出す。**再生している間はライブの認識を休ませる**（`LiveRest.replay`。止めたら・次のソルブで解く）
  - アクセントの色（`--stage-accent`。既定は黄色、設定の「アクセントの色」で選べる: `src/ui/accent.ts`）は次に回す手・最後の手・自己ベストだけ。形のあるボタンは主の「次のソルブ」だけ
  - スクランブルの表記はいつも白上・緑前。フリー（タイマーなし）と「スクランブルを出す」ボタンはない
  - **メニューは映像・3D・文字に重ねない**: 縦持ちは下の `--nav-h`、横持ちは左の列 `--nav-col`（Dynamic Island もここ）を空ける（`src/split.css` の先頭）。
    「次のソルブ」はいつも画面の中（`.rs-bar` は sticky）。安全領域は E2E の `E2E_SAFE=上,右,下,左`（縦 `59,0,34,0`・横 `0,59,21,59`）と `E2E_VIEWPORT` で見る
  - 画面の高さは JS で測る（`src/ui/viewport.ts` の `--app-h`。iPhone で 100dvh が古いまま残る）
- **スクランブルの案内**（`src/app/scrambleGuide.ts`）: 案内は作り直さない。外れたら 3 手以内で道筋に戻る手を先頭に出す
- **データ**（`DataScreen.tsx`・`charts.tsx`）。履歴（とプレイの直近のタイム）を押すと、ソルブの後と同じ**リザルト画面**（`SolveScreen.tsx`。
  上の戻る（縦持ちは左・横持ちは右）と下の「戻る」。次のソルブ・開発用の書き出しは出さず、ライブの認識は休ませない）。記録の詳しい画面（`SolveDetail.tsx`）はやめた（2026-12-04）
- **解析**（`AnalyzeScreen.tsx`）は下のバーから外した。開発用に `#aruco`・`aruco.html`・`store` の `screen: "analyze"` から開く
- **設定**（`SettingsPage.tsx`・部品は `settingsParts.tsx`）の最初の画面は、ふだん使う好み（カメラ・タイマー・表示）だけ。使い方（`HelpPage.tsx`）と
  「開発・試し用」（`DevSettings.tsx`: 書き出し・読み取りの表示・スマートキューブ・ネイティブ版の試し・送り先・測る）は 1 段奥。試しの設定を足すときは奥に。性能に関わる値（鏡像・持ち方基準の向き・解像度・fps・精密解析・
  認識の調整）は選ばせず既定の値で動かす（`src/app/settings.ts` の `FIXED`）。鏡像と表記の向きはカメラの向きから自動（`facingOf`）
  いちばん下に動いている版（`src/app/version.ts`・`VersionLine.tsx`。ネイティブ版は最新かも。番号は ipa のファイル名・リリースと同じで、書き出しの `app` にも入る: `docs/native.md`）

---

## 検証

**触ったら回すもの**

- テストは 2 つに分けてある（`vitest.config.ts` の `SLOW_TESTS`: 合成画像を描いて認識から精密解析まで通す重い 10 ファイル）。ふだんは `npm test`、
  認識・追跡・精密解析（`src/aruco`・`src/vision`・`src/track`）を触ったらさらに `npm run test:slow`、PR の前は `npm run test:all`（CI もこれ）。
  重いテストを足したら `SLOW_TESTS` に入れる。`npx vitest run tests/xxx.test.ts` はどちらに入っていても動く
- 認識・追跡: さらに `npm run build && npm run e2e`（タイマーは `E2E_MODE=timer`）
- ArUco: さらに `npx vitest run tests/quadDetect.test.ts tests/aruco.test.ts tests/arucoCube.test.ts tests/arucoLive.test.ts tests/arucoTurn.test.ts tests/turnHint.test.ts tests/gridRead.test.ts`、
  合成動画での E2E（`scripts/aruco-e2e.mjs`・`scripts/video-e2e.mjs`）
- 符号・色・PDF: `tests/debug/stickerPdf.debug.test.ts`
- 追跡を触ったら実物の動画を通す（下）

**良し悪しはネイティブの 240fps の材料（スロー撮影など）で決める。** Web 版 60fps の書き出しは参考で、悪くなっても止める理由にしない（影響は伝える）。

**実物の動画**（リポジトリに入れない。GitHub のリリース: `https://github.com/<owner>/cube/releases/download/<tag>/<file>`）

下の `test-videos-1`・`Testvideo2`・`-quad` の書き出しは **4 個の配置で撮った**ので、消す前の版 `c0d7c79` でだけ通る。1 個の材料は `-std` の 8 本だけ
（新しいベンチ bench-3 を 1 個で撮る計画: roadmap）。

| 動画 | リリース | 中身 | 本体のタイマーと同じ条件 |
|---|---|---|---|
| `IMG_4970.MOV` | `test-videos-1` | 速い T-perm 2 回（28 手・3.2 秒） | `REAL_END=solved` |
| `IMG_4971.MOV` | `test-videos-1` | ゆっくりの T-perm 2 回 | `REAL_END=solved` |
| `IMG_4972.MOV` | `test-videos-1` | インスペクションの後のソルブ（約 80 手・14.5 秒） | `REAL_START=scan REAL_SOLVE_FROM=11.4 REAL_END=solved` |
| `IMG_5046`〜`5049.mov` | `Testvideo2` | 崩すところからのソルブ（30 秒前後・80〜90 手） | 崩す手のあと（手の番号 32・35・79・30 から）。下 |
| `cubevision-…-quad.mp4`（8 本）・`…-std.mp4`（8 本）・`cam2-.IMG_1014.MOV` | `real-2026-12` | 実機（iPhone）の書き出し（4 個・1 個の配置）と、同じソルブを 2 台目（iPad・1080p 60fps）で横から撮った 7.5 分（6 ソルブ） | 書き出しは `REAL_VIDEO=` だけ。cam2 は `scripts/real/cam2-truth.mjs` |

- `tests/debug/realVideo.debug.test.ts`（`REAL_VIDEO=…`。ffmpeg で読み、本体のライブと精密解析に通す。オプションはファイルの先頭）。精密解析だけなら `REAL_NOLIVE=1 REAL_STILL=1`
- `Testvideo2` をソルブだけで通すとき: 元の画質で全体を解析した結果の、インスペクション（いちばん長い間）の後の状態を `REAL_START_FILE`（`{"startState":[…]}`）にし、
  `REAL_FROM`（崩し終わり + 0.3 秒）・`REAL_SOLVE_FROM`（回し始め − 0.5 秒）・`REAL_END=solved`。値: 5046 は 10.10・12.88、5047 は 10.33・14.62、5048 は 14.35・21.04、5049 は 4.21・12.79 秒
- **実機の材料**（`scripts/real/README.md`・→「実機の材料 real-2026-12 と 2 台目のカメラの正解」）: `scripts/real/fetch.sh [タグ]`（全部取って `SHA256SUMS`）→
  `node scripts/real-table.mjs /home/user/real/real-2026-12 --group stickers`（ソルブごとの表）→ `node scripts/real/cam2-truth.mjs`（cam2 で正解
  `truth/<書き出し>.ref.json` を作る。cam2 が完成し、両方のカメラの確かな読みでアプリの答え以上に合うときだけ。**cam2 の答えは本当の手順とは限らない**）
- **精密解析を通らない正解**: 手順が決まったテスト動画（`scripts/real/plans/README.md`。手順のセットどおりに回して撮り、`node scripts/real/plan-truth.mjs フォルダ` で
  手の順番はそのまま・時刻だけ読みに合わせた正解と、アプリの答えとの比べ）
- **スマートキューブの正解**（MoYu。`src/smartcube`・設定の「スマートキューブ（開発用）」・docs/native.md の「スマートキューブ」）: つないだまま計測した書き出しに記録が入る →
  `node scripts/real/smartcube-truth.mjs フォルダ`（手の順番はキューブ、時刻は映像の読みの範囲）。つないでも読み取り・追跡・タイマーは変わらない。実機は未確認
- **本体の録画の画質でも確かめる**（`ffmpeg -vf scale=1280:-2 -r 60 -c:v libx264 -profile:v baseline -preset veryfast -tune zerolatency -b:v 5000k -maxrate 5000k -bufsize 2500k -g 60`）。
  元の画質だけでは実機で起きる問題が出ない
- **実機の録画で確かめる**: 実機でソルブしたら止めた後の画面の「書き出す」（設定画面の「録画を書き出す」「ライブの記録を書き出す」も残してある）。録画の中身は
  精密解析に渡した H.264 を MP4 にしたもの（`src/vision/mp4Mux.ts`）と、録画の設定・間引き・`Solve`・精密解析の入力と結果（`RefineResult.decodeInfo`）。
  手元では `REAL_VIDEO=書き出したファイル` だけで realVideo が本体と同じ条件になる（YUV のまま・縮めない・本体の時間軸・始まりの状態・範囲・間引き・止めた時刻・
  設定は書き出しから。ライブは省く）。`REAL_EXPECT_SAME=1` でアプリの結果と違えば失敗。`REAL_RREADINGS`・`REAL_OBS`・`REAL_APP_TRUTH` で `piecesBench` にも。
  読める量は `REAL_STATS_OUT=rows.jsonl` → `RS_ROWS=` で `recordingStats.debug.test.ts`（比べる相手は bench-2 の x264 の 5・2.5Mbps）。E2E:
  `E2E_MODE=timer E2E_BUNDLE=フォルダ E2E_EXPORT_CHECK=1`・`E2E_EXPORT=フォルダ`（録画だけ）
- **ライブの良し悪し**は「3D に出した状態が本当の状態（精密解析の手順と時刻）と同じだった時間の割合」（遅れ 300ms まで）。追跡だけ・解き直しだけを直すときは
  認識の結果を書き出して再生する: `REAL_READINGS=` → `liveReplay.debug.test.ts`、`REAL_OBS=` → `obsReplay.debug.test.ts`。3D の見せ方は `liveReplay` の `LIVE_ANIM=1`、E2E は「3D:」の行
- **解き直しの方式を比べるときは同じ材料で**（→「ベンチの材料 bench-2」・`scripts/bench/README.md`。材料は作り直して sha256 で確かめる。bench-2 は 4 個なので `c0d7c79` で）。x264 は既定だと
  毎回違う動画になる（`-threads 1` なら同じ）
- fps は `REAL_FPS=6・10・15・20` と全フレームで比べる。**1 本・1 つの fps だけで設定を選ばない**（1 本ごとに ±10〜20 ポイント動く）。処理時間で捨てる `REAL_K` はぶれる
- **精密解析の追跡の設定は本体と同じにすること**（`controller.engineOptions` の `ARUCO_OBSERVER`）
- 処理時間を測るベンチは**他の重い処理と同時に走らせない**
- 主な計測の道具（使い方は各ファイルの先頭、経緯は history）: `seqBench`（合成の手順とタイムの誤差）・`refineProfile`（1 フレームの時間、`PROFILE=1`）・
  `decodeBench`（書き出した観測で解き直しを比べる。正解づくりの `buildTruth`・確認役 `tests/debug/lib/exact.ts`）・`betweenMoves`（手と手の間の状態が読めたか）・
  `liveLog`・`piecesBench`（`PB_TIMELINE`）・`refinerCompare`（`REAL_METHODS`・`REAL_METHODS_STOP`）・`islandBound`・`idFunnel`（`REAL_FUNNEL`・`LIVE_FUNNEL`。
  正解は `buildTruth`）・`markerFirst`・`markerFirst2`・`oracleBound`（`tests/debug/lib/oracleTap.ts`・`scripts/real/oracle-bound.mjs`）・`edgeTable`
  （`REAL_EDGES_OUT`・`REAL_EDGE_VARIANTS` → `scripts/bench/edgesum.py`・`edges-real.sh`・`edges-bench.sh`）・`liveMiss`・fps 別の比べ（`scripts/fps/`: `REAL_REFINE_FPS`・`REAL_CAPTURE_FPS`・`seqBench` の `FPS`）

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
