# Worker・フレーム・録画（`src/vision`）

マーカーの読み方は `src/aruco/CLAUDE.md`、解き直しは `src/track/CLAUDE.md`。

## ライブと精密解析の設定の違い（ここを崩さない）

| | ライブ（`controller.liveConfig`・`liveEngineOptions`） | 精密解析（`REFINE_PIPELINE`・`engineOptions`・`DEFAULT_OFFLINE`） |
|---|---|---|
| 検出 | 毎フレーム（直前の範囲）。大きく映れば縮める（`SHRINK_SIDE`） | 毎フレーム・縮めない |
| 回転途中の形・色で補う | 使わない | 使わない（面を組まずキューブ当てはめで読む。`?lattice=one` なら使う） |
| 観測器 | `LIVE_OBSERVER`（ID の矛盾 2 倍・1 フレームで観測） | `ARUCO_OBSERVER`（1 枚だけ見えた状態も観測: `transient`） |
| デコーダ | 手順の知識なし（`priorWeight: 0`）・`confirmMargin` 1.0・`bridgeDepth` 5・作り変え・`recover` | 手順の知識・候補 128・1 観測 4 手（深くは上位 16。読みが薄い観測だけ 512・64: `THIN_LIGHT`） |
| 向きを別に追う | 使う（`orient`・`trackedOrient: LIVE_TRACKED_ORIENT`） | 使わない |
| 状態の推定（表の AND） | タイマーの計測中だけ（`pieces`: `controller.setLivePieces`） | 使わない |
| 手の時刻 | 側面のずれだけ | 側面 + カメラを向いた面の回り方（`REFINE_TIMING`） |

ライブは処理できる枚数がそのまま正確さになる（1 フレームを軽くすることが正確さ）。精密解析は間引かない。

## Worker とフレーム

- 精密解析は `vision.worker.ts` の別インスタンス（`RefineClient`）。動画ファイルの解析もさらに別のインスタンス。検出を別の Worker に分ける `DetectPool`（`detectPool.ts`）は動画ファイルの解析だけ
- ライブの認識はコアが 4 つ以上なら Worker 2 つで交互に処理する（補助は認識だけ。追跡は主の Worker が通し番号の順に）。録画の圧縮が詰まっている間・止めた後の精密解析の間は補助を休ませる
  （`FrameRecorder.congested`）
- フレーム取得は `requestVideoFrameCallback`。結果の来ていないフレームは 3 枚まで（`MAX_INFLIGHT`）、Worker は空いたら待っている中で動きのいちばん小さいものを処理する（`pickFrame`）
- 時刻は撮影時刻（`captureTime`）。タイム・手の時刻はすべてこの時間軸
- ライブの認識はフレームを長辺 `workWidth`（既定 1280。1280 未満にしない）に縮める
- カメラには `frameRate: { ideal: 60 }` を要求する

## ソルブ中の重さ（→「ライブ 2.5」）

- カメラのフレームは `VideoFrame` のままライブの Worker と録画に渡す（`vframe`。画像にする・縮める・描くのはメインスレッドでしない）。前のやり方に戻すのは、VideoFrame がない・Worker で
  描けない・映像が届いているのに 30 回続けて作れない・渡せない（`MAX_FAILS`）ときだけ（`frameGate.ts`。ライブと録画で同じ）。映像のフレームがまだない（`readyState` < `HAVE_CURRENT_DATA`・
  InvalidStateError）ときはそのフレームだけ渡さずに次を待つ（1 回の失敗で戻さない）
- iPhone では VideoFrame の端末の向きの回転が落ちて描かれることがある。本体が 400ms ごとと映像の大きさが変わったときに video 要素を 24×24 に縮めた絵を添え、ライブの Worker が自分で描いた絵と
  4 通りの回転で比べて回して描く（`frameTurn.ts`。2 回続いたら切り替え）。回して描いている間の録画のフレームは別の Worker で回す（`turnClient.ts`。使えなければメインスレッドの canvas。`?turnrec=0`）
- 止めた後は精密解析が終わるまでライブの認識を止める（`src/app/liveRest.ts`。時間では切らない・間引かない）。「次のソルブ」でタイマーの場面が done から離れたら休みを解く（精密解析は続ける）
- 書き出しに入れるもの: 1 秒ごとの処理の様子（`src/app/perfLog.ts`）・フレームの渡し方（`framePath`）・休みの区間と終わった理由（`rests`）

## 録画（`recorder.ts`）

精密解析を始めたときから WebCodecs で圧縮して保持する。H.264 Baseline（ハードウェア優先）・5Mbps の 1 段だけ（`BITRATES`）。詰まったら間引く。
直近のソルブの録画は次の録画を始めるまで持つ（`controller.lastRecording`。上限 `MAX_BYTES`）。

## 精密解析の進め方（`refine.ts`・`controller.startAnalysis`）

- インスペクションから進める: 録画を 250ms ごとに解析の Worker へ渡す（`stream-feed`）。回し始めの知らせ（`stream-solving`）までは 60ms に 1 枚だけ処理し（`INSPECT_EVERY_MS`。
  その間は録画を 3 秒遅らせて復号）、ソルブ中は間引かない。止まったフレームは飛ばす（`StillSkipper`・`Refiner.gate`）。途中の答えは、計測中の 3D に見せるだけ（ネイティブ版。`stream-forward` → `src/ui/liveBlend.ts`）。ライブの追跡・タイマーには入れない
- 必ず結果を出す: 30 秒（`STALL_MS`）進みが届かなければ Worker を作り直して録画全体をやり直す（設定は軽くしない）。解析中に落ちたら段階を端末に残す（`src/app/crashGuard.ts`）が、
  次からも同じ設定で解析する。端が決まらなければその端だけリアルタイムの時刻で「確定（一部推定）」（`Solve.analysis = "partial"`）。「速報値」（failed）は完成に届かなかったときだけ
- 止めた後の解き直しを時間で打ち切らない（完成を失う →「止めた後の解き直し全体を時間で打ち切る・タイムを先に出す」）
- 3D の材料（`answerMotion`）は PC でも 1 本 0.5 秒かかるので、タイマーでは手順とタイムを先に返し、`refine-motion` で後から届けて記録に差し替える（`Refiner.deferMotion`・`fullMotion`）
- メモリ: 復号したフレームは `VideoFrame.copyTo` で YUV のまま取り出す（canvas の getImageData を繰り返すと iPhone で落ちた）。BT.709・全範囲は整数で RGBA にする（WASM SIMD の `yuvSimd`、
  なければ `yuvFast`。どちらも浮動小数の式と同じ画素）。橋渡しの表は直近の観測分だけ持つ。解析が終わったら解析の Worker を閉じる
- 動画ファイルの解析（`src/ui/VideoAnalysis.tsx`・`controller.analyzeVideo`）: スロー撮影（120・240fps）の動画を同じ `Refiner` に通す。120fps を超える分は間引く。誤ったタイムは記録に足さない
- 止めた後の画面への知らせ（`showFeed.ts`）: 精密解析がどのみち出しているもの（`Refiner.onFrame`・`onSearch`）だけを Worker の中でまとめて 1 秒 10 回まで、BroadcastChannel
  （`RefineInput.show`・`src/app/stopShow.ts`）で送る。`visionClient.ts` の受け口は増やさない。知らせを足しても精密解析の結果・時間は変えない（`realVideo` の `REAL_SHOW=1`）
- 録画に重ねる線の知らせ（`fitFeed.ts`）: 処理したフレームごとの当てはめたキューブ（`Refiner.fitNow`）だけを 0.25 秒ごとにまとめて、BroadcastChannel（`RefineInput.fitsTo`・
  `src/app/fitTapes.ts`）で送る。`visionClient.ts` の受け口は増やさない。知らせを足しても精密解析の結果・時間は変えない（`realVideo` の `REAL_SHOW=1`）
