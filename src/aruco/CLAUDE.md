# マーカーの認識（`src/aruco`・`src/vision/arucoFrame.ts`）

JS の読み取り。答えが変わる改善は Swift（`native/detect`）に入れ、ここは Web 版と予備で、答えを変えない高速化だけ入れる（`docs/native.md` の「Swift で読む」）。

1 フレームは `processFrame`（`src/vision/pipeline.ts`）→ `processAruco`: 検出 → 面の組み立て → 格子で読む → 色で補う → ID なし追跡 → 回転途中の形。
どの段を使うかはライブと精密解析で違う（`src/vision/CLAUDE.md` の表）。精密解析の既定は検出だけで、面はキューブ当てはめが作る（`src/track/CLAUDE.md`）。
面の各セルを代表色（`ARUCO_REFS`）の Lab にして `FrameResult` で返すので、観測器・デコーダ・スキャン・精密解析は色の読みと同じ形で動く。
`memory`（フレームの間で引き継ぐもの）は映像ごとに 1 つ。

- 検出: 専用の検出器（`quadDetect.ts`。二値化は WASM SIMD の `threshWasm.ts`、同じ結果の JS もある）。明るさは max(R, G, B)。直前のフレームのマーカーの周りだけで検出する
  （`arucoRegion`）。二値化の窓は 3 通り（減らすと崩れる）。認識の Worker は OpenCV を読み込まない
- 面の組み立て（`reconstructFaces`、`cube.ts`）: マーカーの ID と向きから面の真ん中を決め（`centerOffset`）、3×3 の格子を当てる。1 列・1 枚の面も使う（`partial`）。
  正面は、いちばんカメラを向いた面でも 62° より傾いていれば作らない（`FRONT_MIN_Z`）
- 回している途中の層は別の格子（`splitLayer`・`applyTurnLayers`）。同じステッカーは 1 か所だけ（`dedupeStickers`）
- 格子で読む（`gridRead.ts`、`arucoGrid`）: 面の格子からマーカーの位置を決めて明暗を直接読む
- 色で補う（`colorFill.ts`）: マーカーの黒い枠のすぐ外側だけで色を測る
- ID なし追跡（`idTrack.ts`）・回転途中の形（`turn.ts`。`arucoTurn`）
- 面の割り当ての入れ替わり（`slotJump`）: ライブは Worker 2 つの結果を、撮った順に主の Worker の追跡で見る（`arucoSlotJump: "ordered"`・`orderedSlotJump`）
- スロットがありえないフレーム（`src/track/slotCheck.ts`。センターの ID と面の接し方から決まる置き方に合わない）: ライブの追跡には「何も見えなかった」として渡す
  （見え方は `src/track/sight.ts`）。精密解析は、反対の面が同時に見えたことになるフレームだけを捨てる（`RefineInput.slotCheck`）
- 読み直し（`reread.ts`、`arucoReread`）はライブ・精密解析とも使わない
- ライブは毎フレーム検出して、組み立てた面の読めなかったマスを格子で読む（`liveMarkers`・`arucoGridTrack: false`）。検出を省くと、新しく見えた面と回し終えた層のマスを読み落とす

1 個の配置の決まり:

- 格子で読むときの明るい所は、マーカーの外の色の縁（ステッカーの 0.42〜0.5）の真ん中を回る点。明るさの基準は符号の明るいマス（上から 1/4）と比べて明るい方、色は符号の明るいマス（`Marker.rgb` と同じ）
- ライブで読めたとみなす数は 4 枚（`GRID_MIN`）。枠の欠けたマーカー（`weak`）は捨てる。指で隠れたマーカーはそのマスごと読めない
- `cellShifts`・`ringGeometry` は配置の `at` から決まる

配置の通り道: `stickerPipeline()`（`arucoQuad: true`。省くと OpenCV なので、配置だけ指定したテストは OpenCV）→ `controller.pipelineConfig` を通り、ライブ・精密解析・スキャン・開始と停止・
動画ファイルの解析・デモの合成キューブが同じ配置になる。記録の `Solve.stickers`・書き出しの `stickers` に残る。知らない配置の名前は `designOf` が止める。
小さいシール（試し。`SMALL_MM`・`?sticker=`・設定の「シールの大きさ」）: 大きさは `design.ts` の 1 か所で決める。キューブ当てはめから後は今のシール（13.4mm）の寸法だけで考えるので、当てはめに渡す前に
四隅を広げて今の大きさに直す（JS は `standardSize`、Swift は `LiveDetector.markerScale`。Swift から届くマーカーは直した後）。明るいマスが白や明るめの青でも刷れるので、写った色での確かめと色で補うのはしない（`anyLight`）。
小さいシールを選んでいるときだけ、Swift の検出の明るさに青みを足す（`LiveDetector.blueBody`）。本体の青は黒い枠と同じ暗さに写るので、足さないとふちのない青が読めない。13.4mm では青が減るので入れない →「ふちのない青を読む」
印刷は `node scripts/aruco-stickers.mjs small`（6.7mm を 6 色ともふちごと切る 1 ページは `small-rim`）→「小さいシールを試せるように」
枠なし（3×3 の模様だけ・6.7mm。`design.bare`）: `mm67c` はセンターだけ枠あり、`mm67n` は全部枠なし、`mm67a` は全部枠なしで 54 枚とも回しても違う形（向きは自由。貼った位置を覚えてから使う。`ALL54_CODES`・印刷は `small-all54` →「54 枚ともちがう模様」）。ほかの符号は `BARE54_CODES`（ID は同じ facelet 番号）。読むのは Swift の `PatternFollower` だけ。Web 版は同じ Swift を WebAssembly にして動かす（`bareRead.ts`・`native/web`。JS には写さない →「枠なしのシールを Web 版で読む」）。前のコマの姿勢から
予測した所（`PatternGuess`）だけを見て、読めないマスが 1 つの層に集まったら層の角度を読み直し、見える模様が少ないときは「体が動いた」と「層が回り始めた」の 2 つの予測を並べ、見失うか半分も読めない状態が続いたら `PatternFinder` が 1 コマから探す →「枠なしの読みを、見失いと思い込みに強くする」。
層が 90° 回り終わったマスは、比べる前に今の場所の番号に直す（`QuarterTurns.place`）。印刷は `node scripts/aruco-stickers.mjs small-bare` →「枠なしのシール」。貼った位置は、覚える間だけ `PatternLearner` が揃えたキューブを
角度を限らずに読む（`readStart` の `learn`）。ID は、もっともらしさ（−log(1 − 合い方)）を同じピースの写っているマスで足して決める。前のコマの番号と本体の色は、その点の足し引きにだけ使う（色で外さない。`PatternReader.resolve`）。
位置の基準は、覚える間だけ読む本体の外側の四角（`BodyEdge.swift` → `anchorToBody`） →「枠なしのシールの貼った位置を覚える」
貼った位置（設定の「貼った位置を覚える」・`src/ui/PlaceLearn.tsx`・`placed.ts`）: ID ごとの、マスの真ん中からのずれと、正しい向きからの角度（−180〜180°。センターは正しい向きが決まらないので 90° ごとの違いは見ない）。大きさの直しのすぐ後で、四隅を「真ん中にまっすぐ貼ってあったら写る所」に直す（決め方・覚え方は
`src/track/shape/placement.ts`、Swift は `LiveDetector.placement`）。当てはめから後はずれを知らない。覚えていなければ何も変えない。覚えるのは押したときだけ。別のマスに貼ったものは扱わない →「シールの貼った位置を覚える」
ほかの符号（`aruco12`・`aruco`）と 1 個の大きさ違い（`half`・`third`）はテスト・比較用（`PipelineConfig.stickers`・`arucoDesign`・`stickerPipelineOf`）。

読めた ID が各段でどれだけ残ったかは `tests/debug/idFunnel.debug.test.ts`（`idFunnel`・`setFaceTrace` は本体では使わない）。
