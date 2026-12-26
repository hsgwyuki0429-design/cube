# ネイティブ版（iOS）

今の Web アプリを Capacitor で包んだ iOS アプリ。ブラウザのカメラは 60fps までなので、**高い fps（120・240）で撮る所だけ Swift**
（`native/highfps`。AVCaptureSession）と、マーカーの検出・キューブ当てはめ（`native/detect`）を Swift で持つ。最終形はこのネイティブ版。
高い fps で何が変わるかは `docs/history.md` の「高い fps で何が変わるか」。

## しくみ

| 部分 | 場所 |
|---|---|
| Capacitor の設定 | `capacitor.config.json`（`webDir: dist`） |
| iOS のプロジェクト | `ios/App`（`npx cap add ios` で作ったもの。カメラ・写真の許可の文は `ios/App/App/Info.plist`） |
| スマホの傾き | `native/highfps` の `TiltPlugin.swift`（CoreMotion の重力。許可はいらない。`src/app/phoneTilt.ts`） |
| 高い fps のカメラ | `native/highfps`（Swift の Capacitor プラグイン。SPM。`record({ fps })` で撮る画面を出し、止めたら写真に保存して `.mov` のパスを返す・`formats()`） |
| JS の入口 | `src/native/highFps.ts`（`isNative()`・`recordHighFps()`）→「動画を解析」の「240fps で撮る」「120fps で撮る」・設定の「撮って解析する」（ネイティブ版だけ出る） |
| .ipa を作る | `.github/workflows/ios.yml`（GitHub の macOS で署名なしで作る。main に入るとリリース `ios-latest` の `CubeVision-番号.ipa` を差し替える） |
| 版の番号 | ワークフローの実行番号。ファイル名・リリースの名前（変更点つき: `scripts/ios-release.mjs`）・アプリの設定のいちばん下（最新かも出す: `src/app/version.ts`）・iOS の版 `1.0.番号`・書き出しの `app` で同じ |

撮った動画は時刻が実際の時間のまま（スロー再生にしない）。手ぶれ補正は切る。幅 1280 以上で、指定の fps が出るいちばん小さい形式を選ぶ。

## 自分の iPhone に入れる（Mac なし・無料）

一度だけ:
1. Windows PC に iTunes と iCloud を **Apple のサイトから**入れる（Microsoft Store 版が入っていたら先に消す）
2. Sideloadly（https://sideloadly.io）を入れる
3. iPhone を USB でつなぎ、「このコンピュータを信頼」
4. iPhone の 設定 → プライバシーとセキュリティ → デベロッパモード をオン（再起動する）。項目が出ていなければ、5 で 1 回入れた後に出る

入れる・入れ直す:
5. リリース `ios-latest` から `CubeVision-番号.ipa` をダウンロードし、Sideloadly に落とす。Apple ID（無料でよい）を入れて Start。
   入っている版は、アプリの設定のいちばん下に出る（「最新です」か「新しい版 ○ があります」）
6. 初めてのときは iPhone の 設定 → 一般 → VPN とデバイス管理 で自分の Apple ID の開発元を「信頼」
7. **7 日で開かなくなる**。Sideloadly の自動更新（Auto-refresh）を入れておくと、PC と iPhone が同じ Wi‑Fi にいれば入れ直してくれる。
   無料の Apple ID では同時に 3 アプリまで

## 撮って比べる

1. アプリの 設定 →「開発・試し用」→「撮って解析する」→「240fps で撮る」。揃ったキューブを撮り始め、崩して解いて揃えたら「止める」
2. そのまま「解析する」でアプリの中の結果。動画は写真に保存される
3. 手元で fps ごとに比べるときは、写真から 共有 → オプション「すべての写真データ」→「"ファイル"に保存」→ GitHub のリリースに添付 →
   `node scripts/fps/sweep.mjs real 動画 --fps all,120,60,30`（`scripts/fps/README.md`）

## 測るモード（`src/app/bench.ts`・`src/ui/BenchPanel.tsx`）

端末の上で、同じ動画を URL の設定ごとに精密解析して、待ち時間と結果を並べる（今までの案を 240fps の土台で測り直すため）。`#bench` で開く（設定のボタンは 2026-12-23 に消した。ネイティブ版では開けない）。
動画は IndexedDB にためる（「動画を足す」・ネイティブ版は「240fps で撮って足す」）。設定は 1 行 1 つ（URL の `?` の後ろ。空の行 = 既定）で、
1 回ごとに `?bench=run&設定#bench` で読み直して切り替える（設定は読み込んだときに決まるものが多い）。順番と結果は localStorage なので、落ちても「続きから」。
`vmaxfps=240` は動画の解析で間引かない上限（既定 `VIDEO_MAX_FPS` = 120）。動画は揃った状態から撮り、最後に揃えたものとして解く。
結果は「結果を書き出す」で JSON（`kind: cubevision-bench`）。Web 版でも動く。

## Swift で読む（検出とキューブ当てはめ。`native/detect`）

方針: カメラの全フレームを Swift が 1 回だけ読み（検出 → キューブ当てはめ）、ライブも精密解析も同じ読みを使う。JS に残るのは探索（解き直し）・ライブの追跡・画面。
経緯と数字は history の「Swift で読む」「全部 Swift の 240fps で読む」。精密解析は既定でオン（実機の 1 本で確認）、ライブは既定でオフ。

- 枠なしのシールは、Web 版でも同じ Swift を使う（WebAssembly。`native/web/build.sh` → `src/aruco/bareRead.ts`）。`native/detect` では Foundation・Dispatch を直接使わない（`#if os(WASI)`）
- 答えが変わる改善は Swift だけに入れる（2026-12-22 に決定）。Swift は 240fps・JS は 60fps なので、同じ仕組みにそろえなくてよい。JS（`src/aruco/quadDetect.ts`・`src/track/shape/lattice.ts`）は、答えを変えない高速化だけ入れてよい（2026-12-23）。
  Web 版と、Swift の読みが使えないときの予備
- `NativeReader.swift` が 1 フレームごとに読み、`cvframe://localhost/reads` で渡す（受け側は `src/native/nativeReads.ts`、書き方は `src/track/shape/latticeWire.ts`）
- 層の回しの読み（`LayerPair.swift`）も、記録を取っている間だけ同じ所で進め、同じフレームの欄に入れて送る。JS の `src/track/shape/layerPair.ts` は同じ答えの見本（道具とテストが使う）で、変えるときは両方を
  そろえて `swift test --filter Lattice` で照らす
- 精密解析（ネイティブのカメラのタイマーの既定。外すのは `?nativeread=0`）: 録画は読まず、この読みだけで解く（Worker の `stream-native` → `Refiner.fromNative`）。読みを始められない・録画はあるのに
  JS の録画は、読みを始められたら撮らない（`?jsrec=1` で撮り、読みが 0.5 秒より長く途切れたら（`src/vision/readGaps.ts`）録画で解き直す）。解析の Worker が落ちたら、受け取った読みの写しで最初から解き直す
- ライブ（設定の「ライブも Swift で読む」）: カメラのフレームは Worker に渡さず、読みを 15ms 以上あけて使う（間引きは応急処置）。当てはめが層の回転を見ているフレームは使わない（`NativeLive.skipTurn`）。
  `controller.startLiveReads` → `VisionClient.submitNative` → Worker の `native-live` → `src/track/shape/nativeLive.ts`。精密解析も Swift で読むなら同じ読みを分けて使う（`ReadsCollector`）
- どちらで読んだかは、止めた後の画面と要約の先頭に出る。ネイティブのカメラが動いていなければ、設定がオンでも 60fps の録画を読む
- 良し悪しは目で読んだ正解との一致で決める。CI（`.github/workflows/detect.yml`）は JS と同じ結果かを照らす形（検出は `nativeDetect`、当てはめは `nativeLattice` の書き出し → `swift test`）。
  Swift の当てはめの既定が JS と違う所は、JS では既定オフの設定にして、`SWIFT_LATTICE`（`lattice.ts`）に Swift の既定を書く。照らす材料・`Refiner.simNative`・`NativeLive` の当てはめ直しはこれを渡す
  （今は、90° 近くまで回った層の札を回した先のマスに置く `turnedSight` と、`holdBody`: カメラを向いた面だけが写っていて体が速く回ったことになるなら、体はそのまま・その層を回したと見る。`holdBody` は 3D 用の 2 つ目の当てはめには入れない）
- 前の版で撮った書き出しを今の Swift の当てはめで読むのは `realVideo` の `REAL_NATIVE_READS=1 REAL_NATIVE_REFIT=1`（Swift が検出したマーカーを `SWIFT_LATTICE` の JS の当てはめに通す）
- 当てはめの試作は Swift で作り、実物の書き出しで比べる: `realVideo` の `REAL_NATIVE_READS=1 REAL_NATIVE_LAT_OUT=reads.lat` で読みを書き、
  `swift run -c release cubelattice-run reads.lat out.lat ['{"holdBody":0}']`（`native/detect`）で読み直し、`REAL_NATIVE_READS=1 REAL_NATIVE_SWIFT=out.lat` で精密解析に通す。
  よければ JS にも同じ設定を足す（CI が Swift と JS の答えが同じかを照らすため。JS では既定オフにして `SWIFT_LATTICE` に書く）
- 実機の 1 フレームの時間は、開発用の書き出しの要約（検出・当てはめの ms）に出る

使えるものと使えないもの: 映像は WebView に 240fps で渡せない（getUserMedia は 60fps まで、生のフレームは毎秒数百 MB）。Vision（四角の検出）・Core ML・Neural Engine は ArUco の読みに向かない（汎用で遅い・
学習した模型が要る）。使うのは Metal と Accelerate。

## つなぎ: ネイティブがカメラを持つ（2026-12-12。佑樹さんが選んだ。実機ではまだ確かめていない）

iOS では WebView の getUserMedia とネイティブの AVCaptureSession が同じカメラを同時に使えない。240fps で録画するにはネイティブがカメラを持つ。

- **ネイティブ版で背面カメラを選ぶと、既定でネイティブのカメラ**（`src/native/nativeCamera.ts`・`native/highfps` の `FrameServer.swift` の `NativeCamera`。
  `?nativecam=0` で今までの WebView のカメラ。インカメラはいつも WebView）。240fps（`?nativefps=`）で動かし、いちばん新しいフレーム（NV12）を
  `cvframe://localhost/latest?after=通し番号` で JS へ（`WKURLSchemeHandler`。App の `MainViewController.swift` が登録し、`SceneDelegate.swift` がそれを根にする（12/13 まで
  `CAPBridgeViewController` のままで登録されず、実機で Load failed → history の「ネイティブの受け渡しが Load failed」）。ホストは `localhost`）。予備は 127.0.0.1 だけで待つ HTTP（`LoopbackServer.swift`）。
  JS はカメラを持つ前に使える受け口を確かめ（`pickFrameBase`）、どれもだめなら WebView のカメラに戻る。JS は 60fps（`?nativepull=`）まで受け取り、
  端末の持ち方に合わせて 90° ずつ回して（`turnOf`: 縦持ちは時計回りに 1 回。横持ちは映像も横長になる）canvas に描き、`canvas.captureStream()` を今までのカメラ（`CameraSource.attach`）に渡す → ライブ・JS の録画・精密解析は今のまま
- **映像は iPhone が直接映す**（既定。`?nativeview=0` か設定で前の形）: プレイ画面で切り抜いて映す間、`CameraPreview.swift` が撮ったフレームを 60fps に間引き、撮ってから 90ms 後（`PREVIEW_DELAY_MS`。
  重ねる線が Swift の読みに間に合う長さ）に、ページの印 `.native-cam` の中に映す（`src/ui/nativeView.ts`。印に合わせて WebKit が作るスクロールの部品の中に入れるので、重なり・切り抜き・ずらしはページのまま）。
  JS の映像は下に敷いたままで、映せなければそれが見える。ライブも Swift の読みで回っていれば、JS に渡すのは 5fps（つながっているかの確かめだけ。JS の録画を撮っている間と、映せなかったときは減らさない）。重ねる線は、映っているフレームの撮影時刻を
  ホストの時計から出して合わせる。CI の `simulator` が偽のカメラ（`FakeCamera.swift`）で画面まで通す
- **働き方**（`CameraPace`・`camPace`）: 解析の待ち・リザルトの再生中は 30fps で撮って読まない、リザルトを止めて見ている間は 60fps、記録を取っていない間（スクランブル中など）は 120fps で、3D 再生の材料の当てはめ（四角あり）は休む。
  インスペクション〜止めた後の受け取りとスキャンは 240fps（`controller.syncPace`。熱を減らすため →「画面のラグ」「続けて解くと遅くなるのを軽くする」）
- **倍率**（設定の「カメラの倍率」。既定 1 倍。→ history の「カメラの倍率」）: 0.5 倍は超広角のレンズ、2 倍は広角のレンズの真ん中を切り出す（`videoZoomFactor`）。どれも幅 1280 以上で 240fps が
  出るいちばん小さい形式。Swift の当てはめの焦点距離は、ズームとゆがみの補正の後の画角から出し（`NativeCamera.fov`）、0.5・2 倍では iPhone が 1 枚ごとに付ける値を使う。JS の認識には `lensFocal` で渡す。レンズの詳しい値は書き出しの `camera.lens` に残る（`upscaleAt` = これを
  超える倍率は引き伸ばすだけ）。その倍率で開けなければ 1 倍に戻す。「使うカメラ」は背面・インカメラの 2 つだけにする（背面のどのレンズを選んでも広角で撮っていたため）
- **タイマーの録画をネイティブでも**: 解析を始めたとき（`controller.startAnalysis`）から止めたときまで、撮ったままの fps で HEVC（24Mbps）に書く。
  時刻は撮影時刻（ホストの時計）。描いた時刻（performance.now）との組（`clock`）を残し、書き出しのメタデータ `native` に `offsetMs`（描いた時刻 − 撮影時刻の
  いちばん小さい値）を入れる。フレームはセンサーの向きのまま書くので、回す回数を `turn` に残す
- **書き出し**: 開発用の「書き出す」が 2 つのファイルになる（今までの `….mp4` と、同じ名前に `-native240.mov`）。手元では
  `REAL_VIDEO=….mp4 REAL_NATIVE=…-native240.mov` で、精密解析とライブをネイティブの録画のフレームで、アプリの時間軸のまま通す（`realVideo`）
- 受け渡しの費用を測る「フレームの受け渡しを測る」は 2026-12-22 に設定から消した（撮れた fps は開発用の書き出しの要約に出る）。受け口は CI のシミュレーターでも確かめる（`ios.yml` の `simulator`: 起動の引数
  `-cvFrameSelfTest` でページの JS から fetch し、`Documents/frame-selftest.json` に書く）

## スマートキューブ（2026-12-18。実機で動いた（12/25）→ history の「スマートキューブの読み取り」「スマートキューブの正解での答え合わせ」）

MoYu のスマートキューブ（Super WeiLong V2 AI・WeiLong V10/V11 AI など、名前が `WCU_MY…`）を Bluetooth でつなぎ、回した手と時刻を記録して、
動画の「精密解析を通らない正解」にする。iOS の WebView には Web Bluetooth がないので、Bluetooth の出入りだけ Swift（`native/highfps` の
`SmartCubePlugin.swift`。JS では `SmartCube`）、暗号と読み方は JS（`src/smartcube`）。Web 版でも Bluetooth に対応したブラウザ（Chrome・Bluefy）なら同じものが動く。
つないでもアプリの読み取り・追跡・タイマーは変わらない。

**届いたらやること**（佑樹さん）:
1. キューブを充電し、WCU のアプリで一度つないで動くことを確かめたら、**WCU のアプリを閉じる**（ほかのアプリとつながっているとつなげない）
2. ネイティブ版を入れ直す（`ios-latest` の新しい .ipa）。初めてのとき Bluetooth の許可を聞かれるので「許可」
3. 設定 →「開発・試し用」→「開発用の書き出し」をオン →「スマートキューブ」の「キューブをつなぐ」。キューブを回して起こしておく。
   「（形 5・MAC CF:30:16:…）」と出ればつながった。だめなら出た文をそのまま送る（「記録を書き出す」のファイルもあると原因が分かる）
4. **揃えたキューブでつなぐ**（キューブは自分の状態を覚えていて、ずれていると手順はよくても始まりの状態が合わない）
5. つないだまま、いつもどおりタイマーでソルブ → 止めた後の「書き出す」。ファイル名はいつもどおりで、中にキューブの記録が入る（共有の文に「スマートキューブの記録つき」）
6. 書き出しをリリース（例 `smartcube-1`）に上げる。手元: `scripts/real/fetch.sh smartcube-1` → `node scripts/real/smartcube-truth.mjs /home/user/real/smartcube-1`
   （正解 `truth/*.ref.json` と、アプリの答えとの比べの表 `smartcube.md`）

しくみ:
- つなぐ: 名前の末尾 4 桁と広告から MAC の候補を作り、候補ごとに名前の問い合わせを送って、返事が読めた鍵に決める（`session.ts`）。状態を受けて通し番号を合わせる。
  落ちた知らせは履歴で取り寄せ、500ms で届かなければ状態から数え直す（その間の手は「取り戻せなかった抜け」として記録に残り、その書き出しは正解にしない）
- 記録（`record.ts` の `SmartCubeLog`）は暗号のままのパケット + JS が受けた時刻 t（performance.now = アプリの時間軸）+ ネイティブ版は Swift が受けた時刻 h
  （`CACurrentMediaTime`。ネイティブのカメラと同じ時計）。読み方を後で直しても同じ記録から読み直せる。書き出しには uuid ボックス `cubevision-cub01`（gzip した JSON）・
  メタデータの `smartcube`。設定の「記録を書き出す」は今つないでいる（切れた直後の）記録全体の .json
- 時刻合わせ: キューブの時計（手と手の間の ms）→ 受けた時刻のいちばん早いものに合わせてアプリの時間軸へ（`fitClock`）→ 正解を作るときに映像の読みの範囲で
  1 つのずらしを決める（`smartcubeTruth`。±40ms ほどは決まらないので、手の時刻の正解は映像の start・end の範囲）

## ワンタップで送る（2026-12-18。実機ではまだ確かめていない）

止めた後の画面の「送る」で、開発用の書き出し（録画の MP4 = ライブの記録・解析の結果・要約・スマートキューブの記録入り + ネイティブ版の 240fps の録画）を
GitHub のリリースにそのまま上げる（`src/native/upload.ts`・`native/highfps` の `UploadPlugin.swift`）。共有シート →「ファイルに保存」→ Safari で添付、の手間をなくす。
「送る」はネイティブ版で鍵を入れたときだけ出る（入れなければ今までどおり「書き出す」だけ）。

鍵の作り方（佑樹さん。一度だけ）:
1. GitHub → Settings → Developer settings → Personal access tokens → **Fine-grained tokens** → Generate new token
2. Repository access: **Only select repositories → cube-videos**（動画用の非公開のリポジトリ。README 入りで作る: 空だとリリースを作れない）。Permissions → Repository permissions → **Contents: Read and write**（ほかは触らない）。期限は 90 日など
3. アプリの 設定 →「開発・試し用」→「送り先」の「鍵（トークン）」に貼って「鍵を入れる」（端末のキーチェーンに入る）
4. 「リリースのタグ」は既定 `uploads`。撮る日ごとに変えると手元で `REPO=hsgwyuki0429-design/cube-videos scripts/real/fetch.sh <タグ>` で取りやすい（なければ作る。pre-release）

しくみ: リリースを探して（なければ作って）、ファイルを `uploads.github.com` にそのまま POST する。API も上げるのも Swift の URLSession（WebView の CORS を通らない）。
240fps の録画は一時ファイルのまま送り、MP4（JS の Blob）は 3MB ずつ一時ファイルに書いてから送る。同じ名前がもう上がっていれば送らない。

自動で送る（`src/ui/autoSend.ts`・`src/app/sendQueue.ts`。設定の「送り先」の「自動で送る」。既定は「おかしいソルブだけ」）:
- おかしい = 深い解き直しになった・止めてから 10 秒以上かかった・確定しなかった（一部推定・速報値・失敗・やり直し）
- 鍵があり、送り先が**非公開**のリポジトリのときだけ。手で押す「送る」は公開でも送れる
- 計測もスクランブルもしていないとき、Wi-Fi だけで、1 本ずつ。送れなければ端末に 5 本まで残し、後で送り直す

## カメラの撮り方と、その自動の比べ（2026-12-25。`src/app/camLook.ts`・`FrameServer.swift` の `NativeCamera.setLook`）

露出はいつも自動で、決め方だけを変える。設定の「カメラのシャッター」（自動（既定）・上限 1/500・1/1000・1/2000 秒（足りない分は iPhone が ISO を上げる）・暗め −1EV）と
「カメラのライト」（なし（既定）・0.3・0.6・1.0。インスペクションから止めるまで）を組み合わせる。ライトが実機で点くかはまだ確かめていない。

「撮り方を自動で比べる」をオンにすると、ソルブごとに自動・1/500・1/1000・1/1000＋ライト 0.6 を順番に替え、16 本（4 回り）の読みを端末に残して自動に戻る。結果は書き出しのメタデータ
`camTrial` に全部入るので、終わってから 1 本送ればよい。実際の値は `native.look`・`native.shutter`・`iso`（止めたとき）と、`native.looks`（録画の間 1 秒ごとの、秒・シャッター・ISO・
点いているライトの強さ・熱 0〜3）。手元では `tests/debug/camRead.debug.test.ts` で条件ごとに比べる

## Swift で読む（2026-12-19。試し。実機ではまだ確かめていない → history の「Swift で読む」）

240fps を全部読むには、読む所（検出）を Swift に移して 1 回だけ読み、ライブと精密解析で共有する（`?livefeed` の形）。1 フレーム 4ms 以下が目安。
- `native/detect`（Swift のパッケージ `CubeDetect`）: `src/aruco/quadDetect.ts` を移したもの（同じ手順・同じ値）。画像は RGBA・BGRA（`PackedImage`）と
  カメラの YUV 4:2:0（`YUVImage`。BT.709 のフルレンジ。max(R, G, B) は 2×2 画素ごとに色の足し分の最大を Y に足す）。ライブと同じ切り出し（直前のマーカーの
  周り・大きければ縦横半分: `LiveDetector`）
- JS と同じか: `NDET_OUT=フォルダ npx vitest run -c vitest.debug.config.ts tests/debug/nativeDetect.debug.test.ts`（合成の場面・`NDET_REAL=` で実機の書き出しの
  フレーム）→ `cd native/detect && CUBEDETECT_FIXTURES=フォルダ swift test`・`swift run -c release cubedetect-bench フォルダ`（1 枚の時間と段ごと）。速さを変えるときは
  実物の動画で前の版と時間・答えを比べる（`cubedetect-bench nv12`。使い方は `main.swift` の先頭）。CI は
  `.github/workflows/detect.yml`（Linux）。手元に Swift がなければ `docker run -v $PWD/native/detect:/src -w /src swift:6.0-noble swift test`。
  Linux で通っても、長い式は Mac で「型を決めるのが時間切れ」になる（PR の `simulator`・`ipa` が落ちる）。先に `swiftc -typecheck -Xfrontend -warn-long-expression-type-checking=300 Sources/CubeDetect/*.swift` で 1 秒を超える式を分ける
- 実機で測る: 開発用の書き出しの要約に、読めた枚数/秒・1 枚の時間・抜けた枚数・熱が出る。書き出しの `native.load` に、録画の間の検出と当てはめの平均（`readMs`）・アプリが使ったコアの数（`cores`。WebView は別のプロセスなので入らない）・充電中か（`battery`）が入る。設定の「Swift の検出を測る」は 2026-12-23 に消した（Swift の受け口 `DetectBench.swift` は残っている）
- **精密解析を Swift の読みだけで**（ネイティブのカメラのタイマーの既定で、外すのは `?nativeread=0`）: インスペクションの始まりから、Swift がカメラの全フレームを
  検出（`LiveDetector`。縮めない）→ 撮った順にキューブ当てはめ（`LatticeTracker`。JS と 1 ビットまで同じ）に通し（`NativeReader.swift`。検出は queue 2 本で並べ、
  途中のフレームが 6 枚を超えたら読まずに数える）、`cvframe://localhost/reads?after=通し番号` で出す（書き方は `src/track/shape/latticeWire.ts`）。JS は 50ms ごとに
  受け取り（`src/native/nativeReads.ts`）、精密解析の Worker が録画を読まずに `Refiner.fromNative` に入れる（`stream-native`。インスペクションの間は録画と同じく
  3 秒遅らせて 60ms に 1 枚）。時刻は撮影時刻 + 描いた時刻との差のいちばん小さい値。JS の録画は撮らない（読みを始められなかったときだけ撮る）。開発用の書き出しに
  読みが入り（uuid `cubevision-nrd01`）、手元では `REAL_VIDEO=書き出し REAL_NATIVE_READS=1` で同じ読みから解析し直せる。焦点距離は形式の画角から（決めたまま）
- **ライブも Swift の読みで**（設定の「ライブの読み方」か `?nativelive=team`・`blend`・`1`（1 は URL だけ）。既定は `blend`・0.3 秒遅れ）: ネイティブのカメラを始めたら、時刻の組が 0.5 秒分そろうのを待って Swift の読みを始め（カメラの間ずっと。
  読みからライブの結果が 1 秒出なければ、今まで通りカメラのフレームを読む）、
  ライブの Worker にはカメラのフレームを渡さず、Swift の読みを 15ms 以上あけて間引いて当てはめた面を読みにする（`src/track/shape/nativeLive.ts`。今の追跡が
  60 枚/秒前後に合わせてあるため。`?nativelivegap=`。当てはめが層の回転を見ているフレームは使わない）。精密解析も Swift で読むなら同じ読みを使う（Swift が読むのは 1 回）。画素を読まないので撮り方の案内の
  明るさは出ない。`team` は、始まるまでは同じで、計測中は間引いた残りのフレームも使い、8 本の追跡の多数決で 3D を決める（`src/track/liveTeam.ts`）。
  当てはめが層の回転と見ても、写っているのがほぼその層だけなら、ライブでは体が回ったと見直して読む（`nativeLive.ts` の `asBody`）。
  書き出しの `perf` の `nat`・`natMs`・`natMax`（ライブに届いた枚数・1 枚の時間）と `nativeReads.solve`（計測中の読みの枚数・抜け・届くまで）で、読み方ごとに比べる

- **ソルブの動画を残す**（リザルト画面の「動画と比べる」: `src/app/clips.ts`）: 240fps の録画を Application Support/clips にハードリンクで残し（`keepFile`・`keptFile`・`pruneKept`。バックアップには入れない）、
  `convertFileSrc` で video に直接開く。直近 10 本

## まだのこと

- 実機での確かめ（受け渡しの費用・プレビューの遅れ・タイムの端の時刻のずれ）。`REAL_NATIVE` も実物ではまだ通していない
- 上の 2〜4（精密解析はまだ JS の録画 = 60fps まで、ライブも 60fps まで）
