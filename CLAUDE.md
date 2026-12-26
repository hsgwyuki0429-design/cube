# CLAUDE.md — CubeVision

カメラ1つで、各ステッカーに色付き ArUco マーカーを貼った 3x3 ルービックキューブの回転を追跡し、3D キューブで再現する PWA（iOS のネイティブ版もある）。
このファイルと、下の表のフォルダごとの CLAUDE.md には今の決まりだけを書く。経緯・数字・試してやめたことは `docs/history.md` に書く。

## どこに何があるか

フォルダごとの CLAUDE.md は、そのフォルダのファイルを開くと読まれる。別のフォルダから部品を使うときや設計を考えるときは、先に自分で開く。

| 触るもの | 読むもの |
|---|---|
| マーカーの検出・面の組み立て | `src/aruco/CLAUDE.md` |
| Worker・フレームの受け渡し・録画・ライブと精密解析の設定 | `src/vision/CLAUDE.md` |
| 追跡・キューブ当てはめ・解き直し・タイムの端 | `src/track/CLAUDE.md` |
| タイマー・開始と停止・スクランブルの案内・撮り方の案内 | `src/app/CLAUDE.md` |
| 画面・3D | `src/ui/CLAUDE.md` |
| 計測の道具（`*.debug.test.ts`） | `tests/debug/CLAUDE.md` |
| ネイティブ版（iOS）・240fps・スマートキューブ | `docs/native.md` |
| 試しの切り替え（URL の `?…`・端末の設定） | `docs/switches.md` |
| 実機の書き出し・正解の作り方 | `scripts/real/README.md` |
| 前のベンチの材料（4 個の配置） | `scripts/bench/README.md` |

- `docs/history.md`: 経緯・計測の数字・試してやめたこと。全部は読まず、先頭の目次から節名で検索する。設定を変える・新しい方式を試す前に検索し、分かったことはそこに足す
  （節を足したら目次にも 1 行）。本文の「→ 節名」は history の節
- `docs/roadmap.md`: 作業ごとの状態。済んだら書き換える。何を先にやるかの順番はここには書かない（計画メモが正。場所はプロジェクトの指示にある）
- `docs/parts.md`: 部品を外して測った効き目。`docs/archive/`: 初期の調査（ふだんは読まない）
- `README.md`: 使い方としくみの概要

## 全体像

スキャン → 追跡 → 3D 再現 → タイマー → 履歴 まで動く。経路は 2 つ:

- ライブ（リアルタイムの追跡と 3D）: 見えているキューブに従う。3D は見えているキューブと同じ色の組み合わせ・同じ傾きを最優先にし、手順を追えたときだけ回して見せる。
  追えなければ見えている色に作り変える。ネイティブ版は、裏で進む精密解析の前向きの途中（手順の知識を使う）を 0.3 秒遅れで出し、見失ったら自分の追跡（8 本の多数決。
  手順の知識は使わない）に切り替える（`src/ui/liveBlend.ts`）。Web 版は自分の追跡だけ。どちらも、精密解析の最後の答えでさかのぼって書き換えない
- 精密解析（録画を解析してタイムと手順を確定）: インスペクションから裏で進め、止めたら残りを解析して確定する。正確さはここで出す。覚えた手順（PLL・OLL・F2L。解いている人の
  クセは使わない）は見分けにくい区間の手を選ぶのに使う

認識は ArUco マーカー専用。マーカーの ID から色（センターの面）が決まるので、揃ったキューブならスキャンなしで始められる。ステッカーは自作 3×3 の 54 種類 `unique54`
（ID = facelet 番号で、向きも決めて貼る）を 1 枚に大きく 1 個（`standard`・`src/aruco/design.ts`）だけ。印刷用は `docs/stickers/cubevision_unique54_designs.pdf` の 2 ページ目
（`node scripts/aruco-stickers.mjs designs`）。小さいシール（12〜6.7mm）は試しで、設定で選ぶ（`src/aruco/CLAUDE.md`）。4 個の配置は消した。4 個で撮った材料は消す前の版 `c0d7c79` の worktree で測る。

読み取りは JS（60fps）と Swift（240fps。`native/detect`）の 2 つがある。読み取り（検出・キューブ当てはめ）の答えが変わる改善は Swift だけに入れる。JS の読み取りは、
Web 版と、Swift の読みが使えないときの予備で、答えを変えない高速化だけ入れてよい。2 つを同じ結果にそろえる必要はない（`docs/native.md` の「Swift で読む」）。
枠なしのシールだけは、Web 版も Swift の読みを WebAssembly にして動かす（`src/aruco/bareRead.ts`・`native/web`）。

ピース方式の解き直し（`src/track/pieces`）はお蔵入りで、再開しない（同じ表をライブの状態の推定が使うので、コードは残す）。
古い方式の部品を消すのは、スマートキューブの正解で比べてから。

## 守る決まり

1. 状態と観測を完全に分離する

   ```
   src/cube   CubeState（真実）   ← 純粋な状態機械。カメラも DOM も知らない
   src/track  TrackerEngine      ← 観測から「どの手が起きたか」を推定。カメラも DOM も知らない
   src/vision Vision             ← 映像 → マーカー → 見えている面・各セルの Lab・ステッカーの ID（src/aruco の部品を使う）
   ```

   `src/cube` と `src/track` は Node（Vitest）でそのまま動くこと。DOM やカメラの依存を混ぜたら設計ミス。

2. カメラは観測でしかない。映像から直接手順を組み立てない。仮説（キューブ状態 + 24 通りの姿勢）に候補手を適用し、予測される見え方と照合して選ぶ（`src/track/decoder.ts` の
   ビームサーチ）。回転途中の形で見えた層の回転は、合わない手の並びのコストを上げる手がかりとしてだけ使う（手を安くはしない）。

3. 認識できないときは正直に出す。矛盾が続いたら `uncertain` → `lost` に落とし、UI に明示する。推定した手（直接見えなかった手）は `inferred` として区別する。
   誤った手順・タイムを「確定」として記録するのが最悪。一方で、解析は必ず何かの結果を出す（端が決まらなければ「確定（一部推定）」、完成に届かなければ「速報値」）。

4. 早く始める・早く止めるより、少し遅れる方がよい（タイムは精密解析が決める）。止めた後の手は数えない。

5. メインスレッドを塞がない。画像認識と追跡は `src/vision/vision.worker.ts`、精密解析は同じスクリプトの別インスタンス、ソルバーは `src/cube/solver.worker.ts`。
   - cubing.js のソルバーはブラウザでは必ず `solver.worker.ts` 経由（`src/cube/solver.ts`）。メインのバンドルから使うと、cubing.js の Worker がアプリ本体のチャンクを読み込んで落ちる
   - `solver.worker.ts` の受け口は、名前（`cubevision-solver`）で自分の Worker の中だけ、自分の形のメッセージ（数字の id と決まった種類）だけを受ける。cubing.js の探索の Worker も
     同じまとまりを読み込むので、そうしないと Worker が際限なく増える（iPhone でタブごと落ちた）
   - iPhone では、復号したフレームを canvas の `getImageData` で取り出し続けると落ちる。`VideoFrame` は端末の向きの回転が落ちて描かれることがある（`src/vision/CLAUDE.md`）

6. カメラなしで検証できる状態を保つ。`tests/arucoCube.ts`（ソフトウェアレンダラ）の合成画像で認識・追跡・精密解析を Node で、`src/synthetic/`（three.js の合成カメラ）でアプリ全体を
   ヘッドレス Chromium で試験する。

7. 映像は送信しない（送るのは、利用者が開発用の書き出し・「送る」を押したときと、鍵を入れた端末の「自動で送る」だけ。自動は非公開のリポジトリにだけ）。端末には「動画と比べる」のために直近 10 本のソルブだけ残す（`src/app/clips.ts`）。

## キューブの状態モデル

`src/cube/model.ts` に実装済みで、変えない。facelet の直接置換テーブルを手書きすると必ず間違えるので、3D 座標モデルで持つ。座標・回転・facelet の並びの表は model.ts の先頭にある。

- 状態は 54 枚のステッカー色（`Uint8Array`）。センターは動かない（フェイスターンのみ）ので、色 = そのセンターの面番号。facelet 番号は `face * 9 + row * 3 + col`（U R F D L B の順）
- 中層回しは、センター基準では両側の面を回したのと同じになる
- `ORIENTATIONS[o]` はキューブ固定フレーム → カメラフレーム（+x = 画像の右、+y = 上、+z = カメラ側）。「自分視点」での表示・表記は、カメラフレームを y2 回したもの
- `tests/model.test.ts` と `tests/pattern.test.ts`（cubing.js の KPuzzle と同じ状態になること）が 1 つでも落ちたらモデルが壊れている

## 検証

- ふだんは `npm test`。認識・追跡・精密解析（`src/aruco`・`src/vision`・`src/track`）を触ったら `npm run test:slow` も。PR の前は `npm run test:all`（CI も同じ）。
  合成画像を描いて認識から通す重いテストを足したら `vitest.config.ts` の `SLOW_TESTS` に入れる
- 認識・追跡・タイマー・画面: `npm run build && npm run e2e`（タイマーは `E2E_MODE=timer`）。ArUco の合成動画は `scripts/aruco-e2e.mjs`・`scripts/video-e2e.mjs`。
  符号・色・PDF は `tests/debug/stickerPdf.debug.test.ts`
- 追跡・読み取りを触ったら、実物の動画を通す（下）

良し悪しの決め方:

- ネイティブの 240fps の材料で決める。Web 版 60fps の書き出しは参考で、悪くなっても止める理由にしない（影響は伝える）
- 中心はスロー撮影の 2 本（リリース `slowmo-1` の `IMG_5667`・`IMG_5669`）と、全部の手を目で読んだ正解（プロジェクトのファイル `truth-eye/` の `IMG_….solve.ref.json`）。
  精密解析の答えは手の時刻が約 4 割ありえないので、正解に使わない。スマートキューブの記録つきの書き出しはその記録を正解にする（`scripts/real/smartcube-truth.mjs` → `cubeBench`。2026-12-25 の 10 本から）
- 完成の本数・タイムの両端・確定の間違いは悪くしない。推定の手は、開発中は増えてよい
- 1 本・1 つの fps だけで設定を選ばない（1 本ごとに ±10〜20 ポイント動く）。方式は同じ材料で比べる
- 処理時間は 1 本ずつ別のプロセスで、ほかの重い処理と同時に走らせずに測る
- 動画はリポジトリに入れず、GitHub のリリースから取る（`https://github.com/<owner>/cube/releases/download/<tag>/<file>`・`scripts/real/fetch.sh <タグ>`）

## 技術スタック

```
TypeScript + Vite + vite-plugin-pwa。UI は Preact（hooks + 小さなストア src/app/store.ts）
3D: three.js（src/ui/cubeScene.ts）。記法・ソルバー・スクランブル: cubing.js
CV: 専用の検出（src/aruco/quadDetect.ts。二値化は WASM SIMD）。OpenCV.js 4.10 は ArUco の画面のテストモード・比較用
    （自分でビルドした SIMD 版。src/vendor/opencv/・scripts/opencv/build.sh。テストは tests/cv.ts で同じものを読む）
ネイティブ: Capacitor 8 + Swift（native/highfps・native/detect・ios）
テスト: Vitest（単体・結合）、playwright-core（E2E）
```

スマホの実機で見るときは `npm run dev:lan`（LAN 公開 + 自己署名 HTTPS。`getUserMedia` は HTTPS か localhost が必須）。デモ（合成カメラ）は `?demo`、デバッグ表示は `?debug`。
