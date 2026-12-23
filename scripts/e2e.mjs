// 端から端までのテスト: ビルド済みアプリをヘッドレス Chromium で開き、デモモード（合成カメラ）で
// 「6面スキャン → 指定手数を回す」を実行して、追跡した手順を正解と比較する。
//
//   npm run build && npm run e2e            # 既定: 2面が見える位置・2TPS・30手
//   E2E_VIEW=corner E2E_TPS=3 npm run e2e
//   E2E_NOHELPER=1（認識の補助の Worker を使わない）
//   E2E_QUERY='&refinepool=0'（URL に足す。&refinepool=0 はタイマーの精密解析で検出を別の Worker に分けない）
//   E2E_MODE=timer E2E_EXPORT=フォルダ E2E_EXPORT_CHECK=1（「録画を書き出す」を押して保存し、手元の realVideo で解析し直してアプリの結果と比べる。
//   E2E_EXPORT_STATS=rows.jsonl で読める量の物差しも足す）
//   E2E_MODE=timer E2E_FAKECAM=動画.y4m E2E_SCRAMBLE='R2 B2 …'（デモの合成カメラの代わりに、偽のカメラ（Chromium の
//   --use-file-for-fake-video-capture）で 60fps の合成動画を流す: tests/debug/fakeCamVideo.debug.test.ts。E2E_CORES=4 で Chromium を CPU 4 つに絞る。
//   E2E_PERF=rows.jsonl で 1 秒ごとの処理の様子を足す。ソルブ中の重さの配り方は E2E_QUERY='&solveload=pause' など）
//   E2E_MODE=timer E2E_STOP_SHOTS=フォルダ（止めた後の画面を段ごとに撮り、リザルト画面の再生中のメインスレッドの時間を出す。続けて見やすい向きの画面と、
//   データの画面から開いた記録がリザルト画面になるか）・E2E_PENALTY=1（リザルト画面の
//   +2・DNF・削除が今と同じに動くか）
//   E2E_MODE=timer E2E_NEXT=1（止めた後、精密解析の間にライブが休み始めたら「次のソルブ」を押し、合成キューブで案内どおりに崩す。
//   休みが「次のソルブ」で解け、案内が最後まで進んでインスペクションになれば OK: src/app/liveRest.ts。デモの合成カメラのときだけ）
//   E2E_MODE=timer E2E_LIVELOG=フォルダ（「ライブの記録を書き出す」を押して保存する。手元の tests/debug/liveLog.debug.test.ts で通し直す）
//   E2E_MODE=timer E2E_BUNDLE=フォルダ（設定の「開発用の書き出し」をオンにして始め、止めた後の画面の「書き出す」で録画・ライブの記録・要約を
//   1 つにしたファイルを保存する: src/ui/bundleExport.ts。中身と組の印を確かめ、止めた後の画面の画像も残す。E2E_EXPORT_CHECK=1 なら、そのファイル
//   だけで realVideo（アプリの結果と同じか）と liveLog（実機と同じか・3D の一致）を通す）
//   E2E_MODE=timer E2E_VFRAME_FAIL=5（カメラの映像からの new VideoFrame を最初の 5 回 InvalidStateError で失敗させる: 実機の iPhone で、映像が
//   届く前の 1 回の失敗でずっと bitmap に戻っていた件。src/vision/frameGate.ts）。タイマーでは、VideoFrame を頼んだのにフレームの渡し方が
//   vframe でなければ NG（書き出しを保存したときは、書き出しの framePath も見る）
import { spawn } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { chromium } from "playwright-core";

import { createServer } from "node:net";

// 空いているポートを使う（前回のサーバーがポートを離すまでの待ちを避ける）
const PORT = Number(process.env.E2E_PORT) || (await new Promise((resolve) => {
  const srv = createServer();
  srv.listen(0, () => {
    const { port } = srv.address();
    srv.close(() => resolve(port));
  });
}));
const VIEW = process.env.E2E_VIEW ?? "top";
const TPS = Number(process.env.E2E_TPS ?? 2);
const MOVES = Number(process.env.E2E_MOVES ?? 30);
const SEEDS = (process.env.E2E_SEEDS ?? "11").split(",").map(Number);
const OUT = process.env.E2E_OUT ?? "e2e-output";
const MODE = process.env.E2E_MODE ?? "track"; // track | timer
const CHROME = process.env.CHROME_PATH ?? (existsSync("/opt/pw-browsers/chromium") ? "/opt/pw-browsers/chromium" : undefined);

if (!existsSync("dist/index.html")) {
  console.error("dist/ がありません。先に npm run build を実行してください。");
  process.exit(1);
}
mkdirSync(OUT, { recursive: true });

const server = spawn("npx", ["vite", "preview", "--port", String(PORT), "--strictPort"], { stdio: "pipe" });
await new Promise((resolve, reject) => {
  server.stdout.on("data", (d) => String(d).includes(String(PORT)) && resolve());
  server.on("exit", (c) => reject(new Error(`preview exited ${c}`)));
  setTimeout(resolve, 8000);
});

const FACE = ["U", "R", "F", "D", "L", "B"];
const name = (m) => FACE[Math.floor(m / 3)] + ["", "2", "'"][m % 3];
const OPP = [3, 4, 5, 0, 1, 2];
function canonical(moves) {
  const out = [];
  for (const m of moves) {
    const last = out[out.length - 1];
    if (last !== undefined && Math.floor(last / 3) === Math.floor(m / 3)) {
      const amt = ((last % 3) + 1 + (m % 3) + 1) % 4;
      out.pop();
      if (amt) out.push(Math.floor(m / 3) * 3 + amt - 1);
      continue;
    }
    out.push(m);
  }
  for (let p = 0; p < out.length; p++)
    for (let i = 0; i + 1 < out.length; i++) {
      const a = Math.floor(out[i] / 3);
      const b = Math.floor(out[i + 1] / 3);
      if (OPP[a] === b && a > b) [out[i], out[i + 1]] = [out[i + 1], out[i]];
    }
  return out;
}
function editDistance(a, b) {
  const dp = Array.from({ length: a.length + 1 }, (_, i) => [i, ...new Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) dp[0][j] = j;
  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++) dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return dp[a.length][b.length];
}

// ライブの 3D が回して見せた手（LiveCube3D の window.__cubevisionTurns）を、合成キューブの本当の手（同じ面で、回し始め 300ms 前〜回し終わり
// 1 秒後）に結びつける。結びつかない手 = 回していないのに回して見せた手（持ち替え・傾けを手で説明したもの）
async function turnStats(page) {
  const { turns, truth, solveFrom } = await page.evaluate(() => ({ turns: window.__cubevisionTurns ?? [], truth: (window.__cubevision.synthetic?.truth ?? []).map((x) => ({ ...x })), solveFrom: window.__cubevision.synthetic?.solveFrom ?? -1 }));
  const used = new Set();
  const fake = [];
  const shown = turns.filter((x) => !x.instant);
  for (const a of shown) {
    const j = truth.findIndex((m, k) => !used.has(k) && Math.floor(m.move / 3) === Math.floor(a.move / 3) && a.t >= m.start - 300 && a.t <= m.t + 1000);
    if (j >= 0) used.add(j);
    else fake.push(a);
  }
  const t0 = truth[0]?.start ?? 0;
  // タイマー: インスペクション（崩し終わりの 1 秒後〜解き始め。手を回していない: &look なら持ち替えて見回すだけ）に回して見せた手
  const inspect = solveFrom > 0 ? shown.filter((x) => x.t > truth[solveFrom - 1].t + 1000 && x.t < truth[solveFrom].start).length : 0;
  return `3D: 回した ${shown.length}・結びつかない ${fake.length}${solveFrom > 0 ? `（うちインスペクション中 ${inspect}）` : ""}${fake.length ? `（${fake.map((x) => `${name(x.move)}@${((x.t - t0) / 1000).toFixed(1)}s`).join(" ")}）` : ""}・塗り替え ${turns.length - shown.length}・本当の手を回した ${used.size}/${truth.length}`;
}

const FAKECAM = process.env.E2E_FAKECAM;
// E2E_CORES=4: Chromium（とその子のプロセス）を CPU 4 つに絞る（taskset）。実機の iPhone（4 コア）に近づける
const CORES = process.env.E2E_CORES;
let launchPath = CHROME;
if (CORES) {
  const { writeFileSync, chmodSync } = await import("node:fs");
  const wrap = `${OUT}/chromium-${CORES}cores.sh`;
  writeFileSync(wrap, `#!/bin/sh\nexec taskset -c 0-${Number(CORES) - 1} ${CHROME ?? "chromium"} "$@"\n`);
  chmodSync(wrap, 0o755);
  launchPath = wrap;
}
const browser = await chromium.launch({
  executablePath: launchPath,
  args: [
    "--use-gl=angle",
    "--use-angle=swiftshader",
    "--enable-unsafe-swiftshader",
    "--autoplay-policy=no-user-gesture-required",
    "--ignore-gpu-blocklist",
    ...(FAKECAM ? ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", `--use-file-for-fake-video-capture=${FAKECAM}`] : []),
  ],
});
let failures = 0;
const results = [];
try {
  for (const seed of SEEDS) {
    // E2E_VIEWPORT=393x852: 画面の大きさ（偽のカメラで重さを比べるときは iPhone の大きさにする。ヘッドレスの Chromium は描画も CPU なので、大きい画面の描画が fps を下げる）
    const [vw, vh] = (process.env.E2E_VIEWPORT ?? "1400x900").split("x").map(Number);
    const page = await browser.newPage({ viewport: { width: vw, height: vh } });
    // E2E_SAFE=上,右,下,左: iPhone の安全領域（画素）を真似る（例: 縦持ち 59,0,34,0・横持ち 0,59,21,59）
    if (process.env.E2E_SAFE) {
      const [top, right, bottom, left] = process.env.E2E_SAFE.split(",").map(Number);
      const cdp = await page.context().newCDPSession(page);
      await cdp.send("Emulation.setSafeAreaInsetsOverride", { insets: { top, right, bottom, left } });
    }
    const logs = [];
    page.on("console", (m) => logs.push(`[${m.type()}] ${m.text()}`));
    page.on("pageerror", (e) => logs.push(`[pageerror] ${e.message}`));
    const t0 = Date.now();
    // E2E_NOHELPER=1: 認識の補助の Worker を使わない（コアが少ない端末のように）
    if (process.env.E2E_NOHELPER) await page.addInitScript(() => Object.defineProperty(navigator, "hardwareConcurrency", { get: () => 2 }));
    // E2E_VFRAME_FAIL=N: カメラの映像（<video>）からの new VideoFrame を最初の N 回、映像のフレームがまだないときと同じ InvalidStateError で失敗させる
    if (process.env.E2E_VFRAME_FAIL)
      await page.addInitScript((n) => {
        const Orig = window.VideoFrame;
        if (!Orig) return;
        let left = n;
        window.__vframeFailed = 0;
        window.VideoFrame = new Proxy(Orig, {
          construct(target, args) {
            if (left > 0 && args[0] instanceof HTMLVideoElement) {
              left--;
              window.__vframeFailed++;
              throw new DOMException("Failed to construct 'VideoFrame': Video element has no video frame", "InvalidStateError");
            }
            return Reflect.construct(target, args);
          },
        });
      }, Number(process.env.E2E_VFRAME_FAIL));
    // E2E_SETTINGS='{"paper":"navy","ink":"white"}': 設定を変えて始める
    // E2E_READINGS=1: 設定の「読み取りを表示」をオンにして始める（src/ui/CameraView.tsx）。E2E_BUNDLE: 「開発用の書き出し」をオンに。
    if (process.env.E2E_READINGS || process.env.E2E_BUNDLE || process.env.E2E_SETTINGS)
      await page.addInitScript((on) => {
        const k = "cubevision.settings.v1";
        let cur = {};
        try {
          cur = JSON.parse(localStorage.getItem(k) ?? "{}");
        } catch {}
        localStorage.setItem(k, JSON.stringify({ ...cur, ...on }));
      }, { ...(process.env.E2E_READINGS ? { showReadings: true } : {}), ...(process.env.E2E_BUNDLE ? { devExport: true } : {}), ...JSON.parse(process.env.E2E_SETTINGS ?? "{}") });
    // E2E_PB=1: 遅い記録を 1 つ入れて始める（今回のソルブが自己ベストになる: リザルト画面の札と演出を撮るため）
    if (process.env.E2E_PB)
      await page.addInitScript(() => {
        localStorage.setItem("cubevision.solves.v1", JSON.stringify([{ id: "1", date: Date.now() - 86400000, scramble: "R U", timeMs: 59990, penalty: "", moves: [], tps: 0, tracked: true }]));
      });
    if (FAKECAM) {
      // 偽のカメラ: カメラを開始し（動画は開いたときから流れる。最初の 6 秒は揃った状態）、揃った状態から始めて、動画と同じスクランブルを出す
      await page.context().grantPermissions(["camera"]);
      await page.goto(`http://localhost:${PORT}/?scramble=${encodeURIComponent(process.env.E2E_SCRAMBLE ?? "")}${process.env.E2E_QUERY ?? ""}`);
      await page.waitForFunction(() => window.__cubevision?.vision?.isReady, null, { timeout: 60000 });
      // カメラを許可してあるので、アプリが自分で開始する（来なければ開始する）
      await page.waitForFunction(() => window.__cubevision.store.get().camera !== "off", null, { timeout: 3000 }).catch(() => page.evaluate(() => window.__cubevision.startCamera()));
      await page.waitForFunction(() => window.__cubevision.store.get().camera === "on", null, { timeout: 30000 });
      await page.evaluate(() => window.__cubevision.startFromSolved());
      await page.waitForFunction(() => !!window.__cubevision.store.get().cube, null, { timeout: 30000 });
      await page.evaluate(() => window.__cubevisionNewScramble());
    } else await page.goto(`http://localhost:${PORT}/?demo=e2e&seed=${seed}&moves=${MOVES}&tps=${TPS}&view=${VIEW}${MODE === "timer" ? "&timer=1" : ""}${process.env.E2E_PAD ? "&pad=1" : ""}${process.env.E2E_QUERY ?? ""}`);
    if (MODE === "timer") {
      // 撮り方の案内（src/app/captureGuide.ts）が出た場面を 100ms ごとに残す（インスペクション・ソルブ中に出たら NG）
      await page.evaluate(() => {
        window.__adviceLog = [];
        setInterval(() => {
          const k = window.__cubevisionAdvice?.get().key;
          if (k) window.__adviceLog.push([window.__cubevisionTimer.get().phase, k]);
        }, 100);
      });
      // 上の帯と、映像・3D の枠の高さ（どの画面でも同じはず: src/split.css）。画面の名前 → [帯, 枠…]
      const frames = {};
      const measure = async (name) => {
        frames[name] = await page.evaluate(() => {
          const h = (e) => Math.round(e.getBoundingClientRect().height);
          const shown = (e) => e.checkVisibility({ visibilityProperty: true }) && e.getBoundingClientRect().height > 0;
          return [".pl-band", ".pl-cam, .pl-3d, .st-count, .rs-cube, .rs-video-view"].map((q) => [...document.querySelectorAll(q)].filter(shown).map(h));
        });
      };
      try {
        // E2E_SHOTS=フォルダ: スクランブル中（3 手目から）・インスペクション（1 秒後）・ソルブ中（2 秒後）の画面を撮る
        if (process.env.E2E_SHOTS) {
          mkdirSync(process.env.E2E_SHOTS, { recursive: true });
          const shot = { scrambling: false, inspection: false, solving: false };
          const since = {};
          const t0s = Date.now();
          while (Date.now() - t0s < 240000) {
            const ph = await page.evaluate(() => ({ phase: window.__cubevisionTimer.get().phase, done: window.__cubevisionTimer.get().guideDone }));
            if (ph.phase === "done") break;
            since[ph.phase] ??= Date.now();
            const wait = { scrambling: 0, inspection: 1000, solving: 2000 }[ph.phase];
            if (wait !== undefined && !shot[ph.phase] && Date.now() - since[ph.phase] >= wait && (ph.phase !== "scrambling" || ph.done >= 3)) {
              shot[ph.phase] = true;
              await page.screenshot({ path: `${process.env.E2E_SHOTS}/seed${seed}-${ph.phase}.png` });
              await measure(ph.phase);
              console.log(`  画面: ${process.env.E2E_SHOTS}/seed${seed}-${ph.phase}.png`);
            }
            await page.waitForTimeout(100);
          }
        }
        await page.waitForFunction(() => window.__cubevisionTimer?.get().phase === "done", null, { timeout: 240000, polling: 500 });
      } catch (e) {
        const st = await page.evaluate(() => {
          const t = window.__cubevisionTimer.get();
          const tr = window.__cubevision.store.get();
          return { phase: t.phase, guide: t.guide.length, guideDone: t.guideDone, recomputing: t.recomputing, status: tr.track?.status, moves: tr.track?.moves.length, truth: window.__cubevision.synthetic?.truth.length, stats: tr.stats, scan: !!tr.scan };
        });
        console.log(`seed ${seed} timer: TIMEOUT ${JSON.stringify(st)}`);
        await page.screenshot({ path: `${OUT}/seed${seed}-timer-timeout.png` });
        console.log(logs.slice(-20).join("\n"));
        failures++;
        results.push({ seed, acc: 0, finalOk: false, scanSec: 0 });
        await page.close();
        continue;
      }
      await page.screenshot({ path: `${OUT}/seed${seed}-timer-done.png` });
      const live = await page.evaluate(() => window.__cubevisionTimer.get().result);
      // E2E_STOP_SHOTS=フォルダ: 止めた後の画面（src/ui/StoppedScreen.tsx・ResultScreen.tsx）を段ごとに撮る（止めた直後・録画を読む段の途中・枝・
      // リザルト画面の自動再生の途中・フェーズの帯を押した後）。描画の時間（1 回の最大・平均）・知らせの数と、リザルト画面の再生中と止まっている間の
      // メインスレッドの時間（CDP の Performance.getMetrics の TaskDuration。1 秒あたり）・再生中にライブが休んでいたかも出す
      if (process.env.E2E_STOP_SHOTS) {
        const dir = process.env.E2E_STOP_SHOTS;
        mkdirSync(dir, { recursive: true });
        await page.screenshot({ path: `${dir}/seed${seed}-0-stopped.png` });
        const cdp = await page.context().newCDPSession(page);
        await cdp.send("Performance.enable");
        const metric = async () => {
          const { metrics } = await cdp.send("Performance.getMetrics");
          const g = (n) => metrics.find((m) => m.name === n)?.value ?? 0;
          return { task: g("TaskDuration") * 1000, script: g("ScriptDuration") * 1000, t: Date.now() };
        };
        const perSec = (a, b) => `メイン ${((b.task - a.task) / ((b.t - a.t) / 1000)).toFixed(0)}ms/秒（うちスクリプト ${((b.script - a.script) / ((b.t - a.t) / 1000)).toFixed(0)}）・${((b.t - a.t) / 1000).toFixed(1)} 秒`;
        const seen = {};
        const t0s = Date.now();
        let readShots = 0;
        let playA = null;
        let restDuring = { yes: 0, no: 0 };
        let mainLine = "";
        while (Date.now() - t0s < 240000) {
          const st = await page.evaluate(() => ({ stage: window.__cubevisionStopStage, cells: window.__cubevisionShow?.get().read?.cells ?? -1, playing: !!window.__cubevisionResultPlaying, resting: window.__cubevision.liveRest.resting }));
          if (!st.stage) break;
          const first = seen[st.stage] === undefined;
          seen[st.stage] ??= Date.now();
          const since = Date.now() - seen[st.stage];
          if (st.stage === "result") {
            if (first) playA = await metric();
            if (st.playing) restDuring[st.resting ? "yes" : "no"]++;
            if (!seen.crossShot && since >= 500) {
              seen.crossShot = true;
              await page.screenshot({ path: `${dir}/seed${seed}-3a-start.png` });
              console.log(`  止めた後の画面: ${dir}/seed${seed}-3a-start.png`);
            }
            if (!seen.resultShot && since >= 2500) {
              seen.resultShot = true;
              await page.screenshot({ path: `${dir}/seed${seed}-3-result.png` });
              await measure("result");
              console.log(`  止めた後の画面: ${dir}/seed${seed}-3-result.png`);
            }
            // 自動の再生が終わった: 再生中のメインスレッド、続けて 3 秒止まっている間
            if (seen.resultShot && !st.playing && !mainLine) {
              const playB = await metric();
              await page.waitForTimeout(3000);
              const idleB = await metric();
              mainLine = `再生中 ${perSec(playA, playB)}・止まっている間 ${perSec(playB, idleB)}・再生中にライブが休んでいた ${restDuring.yes}/${restDuring.yes + restDuring.no} 回・止めた後に休んでいる ${await page.evaluate(() => window.__cubevision.liveRest.resting)}`;
              // ブロックの帯を押す（OLL があればそこへ）
              const seg = page.locator(".rs-block", { hasText: "OLL" });
              if (await seg.count()) await seg.first().click();
              else await page.locator(".rs-block").first().click();
              await page.waitForTimeout(1500);
              await page.screenshot({ path: `${dir}/seed${seed}-4-phase.png` });
              console.log(`  止めた後の画面: ${dir}/seed${seed}-4-phase.png`);
              // 見やすい向き（はじめから ¼）で F2L の 2 つ目から（ペアが光る）
              await page.locator(".rs-easy").click();
              const f2 = page.locator(".rs-block", { hasText: "F2L 2" });
              if (await f2.count()) await f2.first().click();
              else await page.locator(".rs-block").last().click();
              await page.waitForTimeout(900);
              await page.screenshot({ path: `${dir}/seed${seed}-5-easy.png` });
              console.log(`  止めた後の画面: ${dir}/seed${seed}-5-easy.png`);
              await page.locator(".rs-easy").click();
              // 1 画面に収まる: 「次のソルブ」の行が、流さなくても下のバー（横持ちは画面の下）より上に終わる
              const spill = await page.evaluate(() => {
                const box = document.querySelector(".sp-is-result");
                return Math.round(document.querySelector(".rs").getBoundingClientRect().height - box.clientHeight);
              });
              if (spill > 1) failures++;
              console.log(`  リザルトが 1 画面に収まる: ${spill > 1 ? `NG（${spill}px はみ出す）` : "OK"}`);
              // X クロス: 押すと上の 3D の場所で回して見せ、もう一度押すと戻る
              const xc = page.locator(".rs-xc:not([disabled])");
              if (await xc.count()) {
                await xc.click();
                await page.waitForTimeout(1500);
                await page.screenshot({ path: `${dir}/seed${seed}-5b-xcross.png` });
                const on = await page.locator(".rs-x").count();
                await xc.click();
                const off = await page.locator(".rs-x").count();
                if (on !== 1 || off !== 0) failures++;
                console.log(`  X クロスの再生: ${on === 1 && off === 0 ? "OK" : "NG"}`);
              }
              await page.locator(".rs-speeds button", { hasText: "1×" }).click();
              // 動画と比べる: 2 分割の画面が開き、動画のフレームの時刻と 3D・タイムラインの時刻が合っているか。戻れるか
              const toCmp = page.locator(".rs-tocmp");
              if (await toCmp.count()) {
                await page.locator(".rs-block").first().click();
                await toCmp.click();
                await page.waitForTimeout(180);
                await page.screenshot({ path: `${dir}/seed${seed}-7a-compare-in.png` });
                await page.waitForSelector(".rs-video .rs-tag", { timeout: 15000 }).catch(() => undefined);
                await page.waitForTimeout(2600);
                await page.screenshot({ path: `${dir}/seed${seed}-7b-compare.png` });
                await measure("compare");
                // 再生中、出たフレームごとの 動画の時刻 − 画面の秒数: 初めと終わりの 10 枚の中央の差（たまっていくずれ）と、揺れの幅（機械の重さで変わるので見るだけ）
                const drift = await page.evaluate(
                  () =>
                    new Promise((ok) => {
                      const v = document.querySelector(".rs-video video");
                      const c = document.querySelector(".rs-cmp-band .pl-time span");
                      if (!v || !c) return ok(null);
                      const d = [];
                      const mid = (a) => [...a].sort((x, y) => x - y)[a.length >> 1];
                      const sum = (a) => ({ drift: Math.abs(mid(a.slice(-10)) - mid(a.slice(0, 10))), width: Math.max(...a) - Math.min(...a) });
                      const f = (_, m) => {
                        d.push(m.mediaTime - Number(c.textContent));
                        if (d.length < 40) v.requestVideoFrameCallback(f);
                        else ok(sum(d));
                      };
                      v.requestVideoFrameCallback(f);
                      setTimeout(() => ok(d.length >= 20 ? sum(d) : null), 8000);
                    }),
                );
                await page.locator(".rs-cmp-ctl .on").click();
                for (let i = 0; i < 3; i++) {
                  await page.locator(".rs-cmp-ctl button", { hasText: "1 手 ›" }).click();
                  await page.waitForTimeout(500);
                  await page.screenshot({ path: `${dir}/seed${seed}-7c-hop${i}.png` });
                }
                await page.locator(".rs-cmp-back:visible").click();
                await page.waitForTimeout(700);
                const back = (await page.locator(".rs-cmp").count()) === 0 && (await page.locator(".rs-phase").count()) === 1;
                const ok = drift !== null && drift.drift < 0.05 && back;
                if (!ok) failures++;
                console.log(`  動画と比べる: ${ok ? "OK" : "NG"}（動画と画面の秒数のずれ ${drift === null ? "動画なし" : `${(drift.drift * 1000).toFixed(0)}ms・揺れ ${(drift.width * 1000).toFixed(0)}ms`}・戻る ${back ? "OK" : "NG"}）`);
              } else {
                failures++;
                console.log("  動画と比べる: NG（ボタンが出ない）");
              }
              // データの画面から開いた記録も同じリザルト画面
              await page.locator('.appnav button[aria-label="データ"]').click();
              await page.waitForTimeout(500);
              await measure("data");
              await page.locator(".history-list button").first().click();
              await page.waitForTimeout(2500);
              const saved = await page.locator(".solve-view .rs-timeline").count();
              await page.screenshot({ path: `${dir}/seed${seed}-6-saved.png` });
              console.log(`  止めた後の画面: ${dir}/seed${seed}-6-saved.png（リザルト画面 ${saved ? "OK" : "なし"}）`);
              await page.locator(".solve-view .rs-next").click();
              await page.locator('.appnav button[aria-label="設定"]').click();
              await page.waitForTimeout(300);
              await measure("settings");
              await page.locator('.appnav button[aria-label="プレイ"]').click();
              break;
            }
          } else {
            const want = st.stage === "read" ? readShots === 0 && since >= 5000 && st.cells > 0 : st.stage === "search" ? first || (!seen.searchLate && since >= 300) : false;
            if (want) {
              const name = st.stage === "search" ? "2-search" : "1-read";
              await page.screenshot({ path: `${dir}/seed${seed}-${name}.png` });
              console.log(`  止めた後の画面: ${dir}/seed${seed}-${name}.png`);
              await measure(st.stage);
              if (st.stage === "read") readShots++;
              if (st.stage === "search" && since >= 300) seen.searchLate = true;
            }
          }
          await page.waitForTimeout(40);
        }
        const ds = await page.evaluate(() => ({ draw: { ...window.__cubevisionShowDraw }, received: window.__cubevisionShow?.get().received }));
        console.log(`  止めた後の画面: 段 ${Object.keys(seen).filter((k) => !["resultShot", "searchLate", "crossShot"].includes(k)).join("→")}・知らせ ${ds.received}・描画 ${ds.draw.n} 回 平均 ${(ds.draw.total / Math.max(1, ds.draw.n)).toFixed(2)}ms 最大 ${ds.draw.max.toFixed(2)}ms・2ms を超えた ${ds.draw.over2} 回（canvas の大きさを決めた描画 ${ds.draw.sized} 回・最大 ${ds.draw.sizedMax.toFixed(2)}ms、それ以外の最大 ${ds.draw.steadyMax.toFixed(2)}ms）`);
        const sizes = Object.values(frames);
        const same = new Set(sizes.flatMap((f) => f[0])).size === 1 && new Set(sizes.flatMap((f) => f[1])).size === 1;
        if (!same) failures++;
        console.log(`  帯と枠の高さ: ${same ? "OK" : "NG"}（${Object.entries(frames).map(([k, f]) => `${k} ${f[0]}/${f[1].join("・") || "-"}`).join("、")}）`);
        if (mainLine) console.log(`  リザルト画面: ${mainLine}`);
      }
      // E2E_PENALTY=1: リザルト画面で +2・DNF を付けて外す・インスペクションで自動で付いた +2 が出て外せる・削除（確かめてから）。今の動きと同じか
      if (process.env.E2E_PENALTY) {
        await page.waitForFunction(() => window.__cubevisionStopStage === "result", null, { timeout: 240000, polling: 200 });
        const pen = () => page.evaluate(() => ({ p: window.__cubevisionTimer.get().result?.penalty, saved: window.__cubevisionTimer.get().solves[0]?.penalty, time: document.querySelector(".rs-time")?.textContent }));
        const btn = (name) => page.locator(".rs-links .penalty-row button", { hasText: name });
        const checks = [];
        const step = async (label, f, want) => {
          await f();
          await page.waitForTimeout(150);
          const v = await pen();
          const ok = v.p === want.p && v.saved === want.p && (!want.time || want.time(v.time));
          checks.push(`${label} ${ok ? "OK" : `NG(${JSON.stringify(v)})`}`);
          if (!ok) failures++;
        };
        const size = await btn("+2").boundingBox();
        checks.push(`大きさ ${size ? `${Math.round(size.width)}×${Math.round(size.height)}` : "-"}${size && size.height >= 44 ? "" : " NG"}`);
        if (!size || size.height < 44) failures++;
        await step("+2 を付ける", () => btn("+2").click(), { p: "+2", time: (t) => t.includes("+2") });
        await page.screenshot({ path: `${OUT}/seed${seed}-penalty-plus2.png` });
        console.log(`  画面: ${OUT}/seed${seed}-penalty-plus2.png`);
        await step("+2 を外す", () => btn("+2").click(), { p: "" });
        await step("DNF を付ける", () => btn("DNF").click(), { p: "DNF", time: (t) => t.startsWith("DNF") });
        await step("DNF を外す", () => btn("DNF").click(), { p: "" });
        // インスペクションで自動で付いた +2（記録に +2 が入った状態）: 札が押された見た目で出て、押すと外れる
        await page.evaluate(() => {
          const t = window.__cubevisionTimer;
          const r = t.get().result;
          t.set({ result: { ...r, penalty: "+2" }, solves: t.get().solves.map((x) => (x.id === r.id ? { ...x, penalty: "+2" } : x)) });
        });
        const pressed = await btn("+2").getAttribute("aria-pressed");
        checks.push(`自動の +2 が出る ${pressed === "true" ? "OK" : "NG"}`);
        if (pressed !== "true") failures++;
        await step("自動の +2 を外す", () => btn("+2").click(), { p: "" });
        // 削除: 確かめて（いいえ）残る → 確かめて（はい）消える
        const id = await page.evaluate(() => window.__cubevisionTimer.get().result?.id);
        page.once("dialog", (d) => d.dismiss());
        await btn("削除").click();
        await page.waitForTimeout(200);
        const kept = await page.evaluate((x) => window.__cubevisionTimer.get().solves.some((s) => s.id === x), id);
        page.once("dialog", (d) => d.accept());
        await btn("削除").click();
        await page.waitForTimeout(200);
        const gone = await page.evaluate((x) => !window.__cubevisionTimer.get().solves.some((s) => s.id === x) && window.__cubevisionTimer.get().result === null, id);
        checks.push(`削除（いいえ で残る ${kept ? "OK" : "NG"}・はい で消える ${gone ? "OK" : "NG"}）`);
        if (!kept || !gone) failures++;
        console.log(`  ペナルティ: ${checks.join("・")}`);
        results.push({ seed, acc: 1, finalOk: true, scanSec: 0 });
        await page.close();
        continue;
      }
      // E2E_NEXT=1: 休み中に「次のソルブ」を押して崩す（解析の結果は待たない）
      if (process.env.E2E_NEXT && !FAKECAM) {
        const rested = await page.waitForFunction(() => window.__cubevision.liveRest.resting, null, { timeout: 15000, polling: 50 }).then(() => true).catch(() => false);
        const pendingAtNext = await page.evaluate(() => window.__cubevisionTimer.get().result?.analysis === "pending");
        await page.evaluate(() => window.__cubevisionNewScramble());
        const t1 = Date.now();
        let turns = 0;
        while (Date.now() - t1 < 90000) {
          const st = await page.evaluate(() => window.__cubevisionTimer.get().phase);
          if (st === "inspection") break;
          const m = await page.evaluate(() => (window.__cubevisionTimer.get().recomputing ? null : window.__cubevisionNextGuideMove()));
          if (m === null || m === undefined) {
            await page.waitForTimeout(200);
            continue;
          }
          const before = await page.evaluate(() => { const t = window.__cubevisionTimer.get(); return `${t.guideDone}:${t.guideHalf}:${t.guideFix?.join(",")}`; });
          await page.evaluate((mv) => window.__cubevision.synthetic.move(mv, 250), m);
          turns++;
          await page.waitForFunction((b) => { const t = window.__cubevisionTimer.get(); return t.phase !== "scrambling" || `${t.guideDone}:${t.guideHalf}:${t.guideFix?.join(",")}` !== b; }, before, { timeout: 3000, polling: 50 }).catch(() => undefined);
          await page.waitForTimeout(250);
        }
        const nx = await page.evaluate(() => ({ phase: window.__cubevisionTimer.get().phase, guide: window.__cubevisionTimer.get().guide.length, done: window.__cubevisionTimer.get().guideDone, rests: window.__cubevision.perf.rests.map((r) => ({ ...r })) }));
        const last = nx.rests[nx.rests.length - 1];
        const okNext = rested && last?.why === "next" && nx.phase === "inspection";
        console.log(`  次のソルブ（休み中）: ${okNext ? "OK" : "NG"} 休み ${rested ? "あり" : "なし"}・押したとき解析 ${pendingAtNext ? "中" : "済み"}・休みの終わり ${last ? `${last.why}（${((last.t1 - last.t0) / 1000).toFixed(1)} 秒）` : "-"}・案内 ${nx.done}/${nx.guide}・${turns} 手回して ${nx.phase}`);
        if (!okNext) failures++;
        await page.waitForFunction((id) => window.__cubevisionTimer.get().solves.find((x) => x.id === id)?.analysis !== "pending", live?.id, { timeout: 240000, polling: 500 }).catch(() => undefined);
        console.log(`  前のソルブの解析: ${await page.evaluate((id) => window.__cubevisionTimer.get().solves.find((x) => x.id === id)?.analysis, live?.id)}（live ${(live?.timeMs / 1000).toFixed(3)}s）`);
        await page.close();
        continue;
      }
      // E2E_BUNDLE: 解析中の止めた後の画面（「書き出す」は押せず「解析中」）
      if (process.env.E2E_BUNDLE) {
        await page.waitForSelector(".dev-export button", { timeout: 10000 }).catch(() => undefined);
        const label = await page.locator(".dev-export button").textContent().catch(() => null);
        const disabled = await page.evaluate(() => document.querySelector(".dev-export button")?.disabled ?? null);
        await page.screenshot({ path: `${OUT}/seed${seed}-done-analyzing.png` });
        const pendingNow = await page.evaluate(() => window.__cubevisionTimer.get().result?.analysis === "pending");
        const ok = !pendingNow || (disabled === true && label === "解析中");
        console.log(`  解析中の書き出しのボタン: ${ok ? "OK" : "NG"}（${label ?? "なし"}・${disabled ? "押せない" : "押せる"}・解析 ${pendingNow ? "中" : "済み"}）`);
        if (!ok) failures++;
      }
      // 録画の精密解析が終わるまで待つ（止めてから確定するまでの時間も出す）
      const waitFrom = Date.now();
      await page.waitForFunction(() => window.__cubevisionTimer.get().result?.analysis !== "pending", null, { timeout: 240000, polling: 500 }).catch(() => undefined);
      await page.screenshot({ path: `${OUT}/seed${seed}-timer-analyzed.png` });
      const r = await page.evaluate(() => {
        const t = window.__cubevisionTimer.get();
        const syn = window.__cubevision.synthetic;
        return { startT: t.startT, inspectionStart: t.inspectionStart, truthStart: syn && syn.solveFrom >= 0 ? syn.truth[syn.solveFrom]?.start : NaN, truthEnd: syn?.truth[syn.truth.length - 1]?.t, helper: window.__cubevision.vision?.helperFrames, appWait: window.__cubevision.lastRecording?.waitMs, processed: window.__cubevision.vision?.processed, rec: window.__cubevisionAnalysis?.recording, result: t.result, solves: t.solves.length, solved: window.__cubevision.store.get().track?.solved, truth: syn ? syn.truth.slice(syn.solveFrom).map((x) => ({ ...x })) : [] };
      });
      // 正解: 解き始め（インスペクション後の最初の手）から最後の手まで
      const n = r.result?.moves.length ?? 0;
      const sol = r.truth;
      const truthMs = sol.length ? sol[sol.length - 1].t - sol[0].start : NaN;
      const ok = r.result && r.result.tracked && r.solved && r.result.timeMs > 0 && n > 5;
      const analysisOk = r.result?.analysis === "done" || process.env.E2E_ALLOW_NO_ANALYSIS;
      console.log(
        `seed ${seed} timer: ${ok ? "OK" : "NG"} live ${(live?.timeMs / 1000).toFixed(3)}s → ${r.result?.analysis}${r.result?.refineMethod ? `(${r.result.refineMethod})` : ""} ${(r.result?.timeMs / 1000).toFixed(3)}s (truth ≈ ${(truthMs / 1000).toFixed(3)}s, ${sol.length} moves) moves ${n}${r.result?.moves.some((m) => m.inferred) ? ` 推定 ${r.result.moves.map((m, i) => (m.inferred ? i : -1)).filter((i) => i >= 0).join(",")}` : ""} tps ${r.result?.tps.toFixed(2)} ${r.result?.pad ? `pad ${JSON.stringify(r.result.pad)} ` : ""}splits ${JSON.stringify(r.result?.splits?.map((x) => [x.name, x.moves]))} 認識 ${r.processed} 枚（うち補助 ${r.helper}） rec ${r.rec ? `${r.rec.bitrate / 1e6}Mbps ${r.rec.frames} 枚・間引き ${r.rec.dropped}` : "-"} analysis-wait ${((Date.now() - waitFrom) / 1000).toFixed(1)}s（止めた後の待ち waitMs ${r.appWait ?? "-"}） ${logs.filter((l) => l.includes("[analysis]")).map((l) => l.replace(/^.*\[analysis\] /, "")).join(" / ")}`,
      );
      // 1 秒ごとの処理の様子（src/app/perfLog.ts）を場面ごとに（ライブ 2.5: ソルブ中の fps の低下）
      const perf = await page.evaluate(() => {
        const c = window.__cubevision;
        const t = window.__cubevisionTimer.get();
        const end = t.startT + (t.result?.provisionalMs ?? t.result?.timeMs ?? 0);
        const now = performance.now();
        return { inspect: c.perfSummary(t.inspectionStart, t.startT), solve: c.perfSummary(t.startT, end), after: c.perfSummary(end, now), rows: c.perf.rows.filter((r) => r.t >= t.inspectionStart - 2000), rests: c.perf.rests.map((r) => ({ ...r })), framePath: c.framePath() };
      });
      console.log(`  perf インスペクション: ${perf.inspect}\n  perf ソルブ: ${perf.solve}\n  perf 止めた後〜解析: ${perf.after}\n  フレームの渡し方 ${JSON.stringify(perf.framePath)}・ライブの休み ${perf.rests.map((r) => `${r.t1 !== undefined ? ((r.t1 - r.t0) / 1000).toFixed(1) : "?"} 秒（${r.why ?? "続いている"}）`).join("・") || "なし"}`);
      // VideoFrame を頼んだのに今までのやり方に戻っていたら NG（一時的な失敗では戻さない: src/vision/frameGate.ts）
      const vframeFailed = await page.evaluate(() => window.__vframeFailed ?? 0);
      if (vframeFailed) console.log(`  VideoFrame をわざと失敗させた回数 ${vframeFailed}`);
      const pathNg = (fp) => fp?.requested && (fp.live !== "vframe" || fp.recorder !== "vframe");
      if (pathNg(perf.framePath)) {
        console.log(`  フレームの渡し方: NG（VideoFrame を頼んだのに戻っている）`);
        failures++;
      } else if (perf.framePath?.requested) console.log(`  フレームの渡し方: OK（live ${perf.framePath.live}・一時的に送らなかった ${perf.framePath.liveWaits} 回）`);
      if (process.env.E2E_PERF) {
        const { appendFileSync } = await import("node:fs");
        appendFileSync(process.env.E2E_PERF, `${JSON.stringify({ seed, query: process.env.E2E_QUERY ?? "", waitMs: Date.now() - waitFrom, analysis: r.result?.analysis, method: r.result?.refineMethod, inferred: r.result?.moves.filter((m) => m.inferred).length, moves: n, processed: r.processed, rec: r.rec, rows: perf.rows, rests: perf.rests, framePath: perf.framePath, startT: r.startT, inspectionStart: r.inspectionStart, live: live?.timeMs })}\n`);
      }
      const advice = await page.evaluate(() => window.__adviceLog ?? []);
      const byPhase = {};
      for (const [ph, k] of advice) byPhase[`${ph}:${k}`] = (byPhase[`${ph}:${k}`] ?? 0) + 1;
      const quietBad = advice.filter(([ph]) => ph === "inspection" || ph === "solving").length;
      console.log(`  撮り方の案内: ${Object.entries(byPhase).map(([k, n]) => `${k} ${n}`).join("・") || "なし"}${quietBad ? "（NG: インスペクション・ソルブ中に出た）" : ""}`);
      if (quietBad) failures++;
      // 開始・停止のずれ（リアルタイムの速報値。+ = 遅い）と、インスペクションの長さ
      console.log(`  why: ${JSON.stringify(r.result?.edges ?? null)}`);
      console.log(`  ${await turnStats(page)}`);
      console.log(`  edges: start ${((r.startT - r.truthStart) / 1000).toFixed(3)}s stop ${((r.startT + (live?.timeMs ?? 0) - r.truthEnd) / 1000).toFixed(3)}s inspection ${((r.truthStart - r.inspectionStart) / 1000).toFixed(2)}s analysis ${r.result?.analysis}`);
      for (const l of logs.filter((l) => l.includes("[start]") || l.includes("[stop]"))) console.log(`  ${l}`);
      // E2E_EXPORT=フォルダ: 設定画面の「録画を書き出す」を押して、書き出した録画を保存する。E2E_EXPORT_CHECK=1 なら手元の
      // realVideo（tests/debug/realVideo.debug.test.ts）で精密解析し直し、アプリの結果と同じかを確かめる（違えば NG）
      // E2E_BUNDLE=フォルダ: 止めた後の画面の開発用の「書き出す」（録画・ライブの記録・要約を 1 つに）
      if (process.env.E2E_BUNDLE) {
        const dir = process.env.E2E_BUNDLE;
        mkdirSync(dir, { recursive: true });
        const btn = page.locator(".dev-export button");
        const before = await btn.textContent().catch(() => null);
        await page.waitForFunction(() => document.querySelector(".dev-export button")?.disabled === false, null, { timeout: 60000, polling: 200 }).catch(() => undefined);
        await page.screenshot({ path: `${OUT}/seed${seed}-done-export.png` });
        const summaryText = await page.locator(".dev-summary").textContent().catch(() => null);
        console.log(`  書き出しのボタン: 解析の後 ${before ?? "-"} → ${await btn.textContent().catch(() => "-")}\n  要約（画面）:\n    ${(summaryText ?? "（なし）").split("\n").join("\n    ")}`);
        const [dl] = await Promise.all([page.waitForEvent("download", { timeout: 30000 }), btn.click()]);
        const file = `${dir}/seed${seed}-${dl.suggestedFilename()}`;
        await dl.saveAs(file);
        const { readFileSync } = await import("node:fs");
        const { gunzipSync } = await import("node:zlib");
        const { LIVE_LOG_UUID, readRecordingMeta, readUuidBox } = await import("../src/vision/mp4Mux.ts");
        const buf = new Uint8Array(readFileSync(file));
        const meta = readRecordingMeta(buf);
        const box = readUuidBox(buf, LIVE_LOG_UUID);
        const live = box ? JSON.parse((box[0] === 0x1f ? gunzipSync(box) : Buffer.from(box)).toString("utf8")) : null;
        const frames = live?.log?.segments?.reduce((n, s) => n + s.readings.length, 0) ?? 0;
        const sameSolve = !!meta?.pair?.solveId && meta.pair.solveId === live?.pair?.solveId && meta.pair.solveId === meta.analysis?.live?.solveId && meta.solve?.id === meta.pair.solveId;
        // 配置（1 枚に 1 個だけ）: 記録・要約・ファイル名が standard か
        const wantLayout = "standard";
        const nameOk = new RegExp(`^cubevision-\\d{8}-\\d{6}-(\\d+\\.\\d{2}s|DNF)-std(-partial|-failed)?\\.mp4$`).test(dl.suggestedFilename());
        const layoutOk = meta?.summary?.stickers === wantLayout && meta?.solve?.stickers === wantLayout && meta?.stickers === wantLayout;
        const bOk = !!meta?.summary && !!meta?.analysis?.result && frames > 0 && sameSolve && nameOk && layoutOk && !pathNg(meta.framePath);
        console.log(`  bundle: ${file}（${(buf.byteLength / 1e6).toFixed(1)}MB）${bOk ? "OK" : "NG"}・要約 ${meta?.summary ? "あり" : "なし"}・解析の結果 ${meta?.analysis?.result ? "あり" : "なし"}・ライブの記録 ${frames} 枚（区切り ${live?.log?.segments?.length ?? 0}・${live?.log?.from !== undefined ? `${(live.log.from / 1000).toFixed(1)}s から` : "-"}）・同じソルブの組 ${sameSolve ? "はい" : "いいえ"}・名前 ${nameOk ? "OK" : "NG"}・配置 ${meta?.summary?.stickers ?? "-"}（${layoutOk ? "OK" : `NG: ${wantLayout} のはず`}）`);
        if (!bOk) failures++;
        if (process.env.E2E_EXPORT_CHECK) {
          const run = (test, env, pick) =>
            new Promise((resolve) => {
              const p = spawn("npx", ["vitest", "run", "-c", "vitest.debug.config.ts", test, "--silent=false"], { env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"] });
              let text = "";
              p.stdout.on("data", (d) => (text += d));
              p.stderr.on("data", (d) => (text += d));
              p.on("close", (c) => {
                for (const l of text.split("\n").filter((l) => pick.test(l))) console.log(`  ${l.trim()}`);
                resolve(c);
              });
            });
          const c1 = await run("tests/debug/realVideo.debug.test.ts", { REAL_VIDEO: file, REAL_EXPECT_SAME: "1" }, /書き出した録画|アプリの結果|^  (手順|stopCut|start|end|method|solved|inferred|手の時刻)/);
          console.log(`  bundle check realVideo: ${c1 === 0 ? "OK" : `NG（終了コード ${c1}）`}`);
          const outFile = `${dir}/seed${seed}-livelog.jsonl`;
          const { rmSync } = await import("node:fs");
          rmSync(outFile, { force: true });
          const c2 = await run("tests/debug/liveLog.debug.test.ts", { LIVE_LOG: file, LIVE_LOG_OUT: outFile }, /まとめたファイル|正解|再生: |3D が精密解析と同じ|区切り \d/);
          const segs = readFileSync(outFile, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
          const same = segs.reduce((n, s) => n + s.same, 0);
          const differ = segs.reduce((n, s) => n + s.differ, 0);
          const m3 = segs.find((s) => s.match3d !== null)?.match3d;
          const lOk = c2 === 0 && same > 0 && differ === 0 && m3 !== undefined;
          console.log(`  bundle check liveLog: ${lOk ? "OK" : "NG"}（実機と同じ ${same}・違う ${differ}・3D の一致 ${m3 ?? "-"}%）`);
          if (c1 !== 0 || !lOk) failures++;
        }
      }
      if (process.env.E2E_LIVELOG) {
        const dir = process.env.E2E_LIVELOG;
        mkdirSync(dir, { recursive: true });
        await page.evaluate(() => window.__cubevision.store.set({ screen: "settings" }));
        await page.getByRole("button", { name: "開発・試し用" }).click();
        const [dl] = await Promise.all([page.waitForEvent("download", { timeout: 30000 }), page.getByRole("button", { name: "ライブの記録を書き出す" }).click()]);
        const file = `${dir}/seed${seed}-${dl.suggestedFilename()}`;
        await dl.saveAs(file);
        console.log(`  live log: ${file}`);
        await page.evaluate(() => window.__cubevision.store.set({ screen: "play" }));
      }
      if (process.env.E2E_EXPORT) {
        const dir = process.env.E2E_EXPORT;
        mkdirSync(dir, { recursive: true });
        await page.evaluate(() => window.__cubevision.store.set({ screen: "settings" }));
        await page.getByRole("button", { name: "開発・試し用" }).click();
        const [dl] = await Promise.all([page.waitForEvent("download", { timeout: 30000 }), page.getByRole("button", { name: "録画を書き出す" }).click()]);
        const file = `${dir}/seed${seed}-${dl.suggestedFilename()}`;
        await dl.saveAs(file);
        console.log(`  export: ${file}`);
        {
          const { readFileSync } = await import("node:fs");
          const { readRecordingMeta } = await import("../src/vision/mp4Mux.ts");
          const fp = readRecordingMeta(new Uint8Array(readFileSync(file)))?.framePath;
          console.log(`  書き出しの framePath: ${JSON.stringify(fp)}`);
          if (!fp || pathNg(fp)) {
            console.log("  書き出しの framePath: NG");
            failures++;
          }
        }
        if (process.env.E2E_EXPORT_CHECK) {
          const env = { ...process.env, REAL_VIDEO: file, REAL_EXPECT_SAME: "1", ...(process.env.E2E_EXPORT_STATS ? { REAL_STATS_OUT: process.env.E2E_EXPORT_STATS, REAL_STATS_LABEL: "合成（E2E）", REAL_NAME: `seed${seed}` } : {}) };
          const code = await new Promise((resolve) => {
            const p = spawn("npx", ["vitest", "run", "-c", "vitest.debug.config.ts", "tests/debug/realVideo.debug.test.ts", "--silent=false"], { env, stdio: ["ignore", "pipe", "pipe"] });
            let text = "";
            p.stdout.on("data", (d) => (text += d));
            p.stderr.on("data", (d) => (text += d));
            p.on("close", (c) => {
              for (const l of text.split("\n").filter((l) => /書き出した録画|時刻は録画|本体の復号|アプリの結果|読める量|^  (手順|stopCut|start|end|method|solved|inferred|手の時刻)/.test(l))) console.log(`  ${l.trim()}`);
              resolve(c);
            });
          });
          if (code !== 0) {
            console.log(`  export check: NG（終了コード ${code}）`);
            failures++;
          } else console.log("  export check: OK");
        }
      }
      if (!ok || process.env.E2E_TRACK) {
        // NG のとき: 終わった後のライブの追跡の様子（揃っていると見ているか・作り変えたか）
        const tr = await page.evaluate(() => {
          const t = window.__cubevision.store.get().track;
          return t && { status: t.status, solved: t.solved, obsCost: t.obsCost, moves: t.moves.length, base: t.base && { n: t.base.n, at: t.base.at }, faces: t.observation.faces.map((f) => f.labels.join("")) };
        });
        console.log(`  track after: ${JSON.stringify(tr)}`);
        console.log(logs.filter((l) => l.includes("[snap]")).slice(-12).join("\n"));
      }
      if (process.env.E2E_LOGS) console.log(logs.filter((l) => new RegExp(process.env.E2E_LOGS).test(l)).slice(-20).join("\n"));
      if (process.env.E2E_VERBOSE) {
        const t0 = sol[0]?.start ?? 0;
        console.log(`  truth : ${sol.map((x) => `${name(x.move)}@${Math.round(x.start - t0)}-${Math.round(x.t - t0)}`).join(" ")}`);
        console.log(`  result: ${(r.result?.moves ?? []).map((x) => `${x.m}${x.inferred ? "?" : ""}@${x.s}-${x.t}`).join(" ")}`);
        console.log(`  live  : ${(live?.moves ?? []).map((x) => `${x.m}@${x.s}-${x.t}`).join(" ")}`);
        const dbg = await page.evaluate(() => window.__cubevisionAnalysis);
        const raw = dbg?.result;
        if (raw) {
          const b = raw.start;
          console.log(`  raw   : ${raw.raw.map((x) => `${name(x.move)}${x.inferred ? "?" : ""}[${Math.round(x.t0 - b)},${Math.round(x.t - b)}]@${Math.round(x.start - b)}-${Math.round(x.end - b)}`).join(" ")}`);
          console.log(`  frames ${raw.frames} status ${raw.status} forced ${raw.forced} recording ${JSON.stringify(dbg.recording)} stats ${JSON.stringify(await page.evaluate(() => window.__cubevision.store.get().stats))}`);
        }
      }
      results.push({ seed, acc: ok && analysisOk ? 1 : 0, finalOk: !!ok, scanSec: 0 });
      if (ok && !analysisOk) {
        failures++;
        console.log(logs.slice(-30).join("\n"));
      }
      if (!ok) {
        failures++;
        console.log(logs.slice(-30).join("\n"));
      }
      await page.close();
      continue;
    }
    // スキャン完了（追跡開始）まで
    await page.waitForFunction(() => !!window.__cubevision?.store.get().cube, null, { timeout: 180000, polling: 500 });
    const scanSec = (Date.now() - t0) / 1000;
    await page.screenshot({ path: `${OUT}/seed${seed}-tracking-start.png` });
    // 正解の手数に達して、少し落ち着くまで
    await page.waitForFunction((n) => (window.__cubevision?.synthetic?.truth.length ?? 0) >= n, MOVES, { timeout: 60000 + (MOVES / TPS) * 4000, polling: 500 });
    await page.waitForTimeout(3000);
    await page.screenshot({ path: `${OUT}/seed${seed}-end.png` });
    // 円環図（フリーの画面の下の方）
    const r = await page.evaluate(() => {
      const app = window.__cubevision;
      const t = app.store.get().track;
      return {
        truth: app.synthetic.truth.map((x) => x.move),
        decoded: (t?.moves ?? []).map((m) => m.move),
        inferred: (t?.moves ?? []).filter((m) => m.inferred).length,
        status: t?.status,
        synthState: Array.from(app.synthetic.state),
        trackState: t?.state ?? [],
        trackOrient: t?.orient,
        synthOrient: app.synthetic.orient,
        observations: t?.observations,
        recoveries: t?.recoveries,
        stats: app.store.get().stats,
        processed: app.vision?.processed,
        skipped: app.vision?.skipped,
      };
    });
    const a = canonical(r.decoded);
    const b = canonical(r.truth);
    const acc = 1 - editDistance(a, b) / Math.max(1, b.length);
    const finalOk = r.synthState.join() === r.trackState.join();
    const orientOk = r.trackOrient === r.synthOrient;
    results.push({ seed, acc, finalOk, scanSec });
    console.log(`seed ${seed}: scan ${scanSec.toFixed(1)}s  accuracy ${(acc * 100).toFixed(1)}%  final ${finalOk ? "OK" : "NG"}  orient ${orientOk ? "OK" : `NG(${r.trackOrient}/${r.synthOrient})`}  status ${r.status}  obs ${r.observations}  recov ${r.recoveries}  inferred ${r.inferred}  camFps ${r.stats.camFps} procFps ${r.stats.procFps} procMs ${r.stats.procMs.toFixed(1)}  処理 ${r.processed} 枚（選ばず ${r.skipped} 枚）`);
    console.log(`  ${await turnStats(page)}`);
    console.log(`  truth  : ${r.truth.map(name).join(" ")}`);
    console.log(`  decoded: ${r.decoded.map(name).join(" ")}`);
    if (!finalOk || !orientOk || acc < 0.9) {
      failures++;
      console.log(logs.slice(-30).join("\n"));
    }
    await page.close();
  }
} finally {
  await browser.close();
  server.kill();
}
const mean = results.reduce((s, r) => s + r.acc, 0) / results.length;
console.log(`\nview=${VIEW} tps=${TPS} moves=${MOVES}: mean accuracy ${(mean * 100).toFixed(1)}%, final state OK ${results.filter((r) => r.finalOk).length}/${results.length}`);
process.exit(failures ? 1 : 0);
