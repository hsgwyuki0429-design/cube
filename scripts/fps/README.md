# 高い fps で何が変わるかを測る

ネイティブアプリにするとカメラの fps を大きく上げられる（ブラウザは 60fps まで）。その前に、fps を上げると認識・ライブ・精密解析が
どう変わるかを手元で測る道具。経緯と結果は `docs/history.md` の「高い fps で何が変わるか」。

## 3 つの測り方

| 測り方 | 何が分かる | 材料 |
|---|---|---|
| **実機の書き出しの fps を落とす**（逆向き） | 60 → 30・20・15fps でどれだけ悪くなるか。悪くなり方が急なら、上げたときも効きそう | `real-2026-12` の `-std` 8 本（`scripts/real/fetch.sh`） |
| **合成の映像を 30〜240fps で描く**（上向き） | 正解がある。回している層のぶれは露光（1/fps）に比例して小さくなる | `tests/debug/seqBench.debug.test.ts`（`FPS=`） |
| **スロー撮影（120・240fps）の実物**（上向き） | 本物の上向き。iPhone の標準のカメラで撮れる（ネイティブアプリは要らない） | 撮る（下） |

```sh
# 実機の書き出し: 間引かない（all）と 30・20・15fps。1 本 1 条件ずつ別プロセスで順に。正解の代わりは本体の答え（書き出しの中）
node scripts/fps/sweep.mjs real /home/user/real/real-2026-12 --fps all,30,20,15 --out /home/user/fps/real.jsonl

# 合成: 速い回し方（約 6 手/秒）× 30・60・120・240fps × 6 本。描くのが重い（1 枚 0.6 秒）ので先に描いておくとよい:
#   SEEDS=1-1 SPEED=fast FPS=240 LIVE= REFINE= CACHE=/home/user/fps/cache npx vitest run -c vitest.debug.config.ts tests/debug/seqBench.debug.test.ts
#   （描くのは並べてよい。測るのは sweep.mjs が 1 本ずつ）
node scripts/fps/sweep.mjs synth --fps 30,60,120,240 --seeds 1-6 --out /home/user/fps/synth.jsonl --cache /home/user/fps/cache

# スロー撮影の動画: 撮ったままの 240fps（時刻が実際の時間）なら --capture なし。30fps のスロー再生に書き出したものは --capture 240
node scripts/fps/sweep.mjs real IMG_xxxx.MOV --fps all,120,60,30 --env REAL_START=scan,REAL_SCAN_TO=3,REAL_END=solved

# 表
node scripts/fps/table.mjs /home/user/fps/real.jsonl /home/user/fps/synth.jsonl
```

`realVideo` の足したオプション: `REAL_REFINE_FPS=30`（精密解析に実際の時間で 1 秒 N 枚までだけ渡す）・`REAL_CAPTURE_FPS=240`（スロー再生の
動画の時刻を実際の時間に。本体の「動画を解析」の撮影した fps と同じ）。`REAL_OUT` の行は、ふつうの動画でも出る（`movesList`）。

## スロー撮影の撮り方（iPhone）

- 設定 → カメラ → ビデオ撮影 → スロー撮影 を 1080p/240fps（明るい所で。暗いと実際は 180fps ほどに落ちる）
- 揃ったキューブ → スクランブルを回す → インスペクション → ソルブ → 揃ったまま 1 秒、を 1 本に。真ん中のスローの区間はどこでもよい
  （ファイルの時刻は実際の時間のまま）
- 取り出しは**元のファイル**のまま（AirDrop の「オプション → すべての写真データ」、Mac の写真 App の「未編集のオリジナルを書き出す」）。
  ふつうに共有すると 30fps のスロー再生に作り直される → そのときは `--capture 240`
- 始まりの状態: 揃ったところから撮って `REAL_START` を省き、全体を解く（崩す手も手順に入る）か、`REAL_START=scan`（インスペクションで回して見せる）
