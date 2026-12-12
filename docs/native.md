# ネイティブ版（iOS）

今の Web アプリを Capacitor で包んだ iOS アプリ。ブラウザのカメラは 60fps までなので、**高い fps（120・240）で撮る所だけ Swift**
（`native/highfps`。AVCaptureSession）。それ以外は Web 版と同じ（ライブ・タイマーは WebView の getUserMedia のまま 60fps）。
最初の目的は、高い fps で撮った動画で認識・精密解析がどう変わるかを測ること（`docs/history.md` の「高い fps で何が変わるか」・`scripts/fps/`）。

## しくみ

| 部分 | 場所 |
|---|---|
| Capacitor の設定 | `capacitor.config.json`（`webDir: dist`） |
| iOS のプロジェクト | `ios/App`（`npx cap add ios` で作ったもの。カメラ・写真の許可の文は `ios/App/App/Info.plist`） |
| 高い fps のカメラ | `native/highfps`（Swift の Capacitor プラグイン。SPM。`record({ fps })` で撮る画面を出し、止めたら写真に保存して `.mov` のパスを返す・`formats()`） |
| JS の入口 | `src/native/highFps.ts`（`isNative()`・`recordHighFps()`）→「動画を解析」の「240fps で撮る」「120fps で撮る」・設定の「撮って解析する」（ネイティブ版だけ出る） |
| .ipa を作る | `.github/workflows/ios.yml`（GitHub の macOS で署名なしで作る。main に入るとリリース `ios-latest` の `CubeVision.ipa` を差し替える） |

撮った動画は時刻が実際の時間のまま（スロー再生にしない）。手ぶれ補正は切る。幅 1280 以上で、指定の fps が出るいちばん小さい形式を選ぶ。

## 自分の iPhone に入れる（Mac なし・無料）

一度だけ:
1. Windows PC に iTunes と iCloud を **Apple のサイトから**入れる（Microsoft Store 版が入っていたら先に消す）
2. Sideloadly（https://sideloadly.io）を入れる
3. iPhone を USB でつなぎ、「このコンピュータを信頼」
4. iPhone の 設定 → プライバシーとセキュリティ → デベロッパモード をオン（再起動する）。項目が出ていなければ、5 で 1 回入れた後に出る

入れる・入れ直す:
5. リリース `ios-latest` から `CubeVision.ipa` をダウンロードし、Sideloadly に落とす。Apple ID（無料でよい）を入れて Start
6. 初めてのときは iPhone の 設定 → 一般 → VPN とデバイス管理 で自分の Apple ID の開発元を「信頼」
7. **7 日で開かなくなる**。Sideloadly の自動更新（Auto-refresh）を入れておくと、PC と iPhone が同じ Wi‑Fi にいれば入れ直してくれる。
   無料の Apple ID では同時に 3 アプリまで

## 撮って比べる

1. アプリの 設定 →「撮って解析する」→「240fps で撮る」。揃ったキューブを撮り始め、崩して解いて揃えたら「止める」
2. そのまま「解析する」でアプリの中の結果。動画は写真に保存される
3. 手元で fps ごとに比べるときは、写真から 共有 → オプション「すべての写真データ」→「"ファイル"に保存」→ GitHub のリリースに添付 →
   `node scripts/fps/sweep.mjs real 動画 --fps all,120,60,30`（`scripts/fps/README.md`）

## まだのこと

- ライブ・タイマーを高い fps にすること（フレームを WebView に渡す費用が分からない。試作して最初に測る）
- ネイティブで撮った動画を、タイマーの精密解析（録画）に使うこと
