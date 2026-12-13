// 層の動きの追跡（RefineInput.motion。240fps 前提の新しい設計）と今の解き直しを、合成のソルブで並べて比べる（本当の手順と時刻がある）。
// 合成のソルブ（tests/debug/lib/synthSolve.ts）を高い fps で描き、本体と同じ精密解析（Refiner）に通して、同じ読みで解き直しの方法ごとに
// 結果を出す。描いた画像は CACHE に置ける（layerMeasure.debug.test.ts と同じ置き場所を使える）。
//   npx vitest run -c vitest.debug.config.ts tests/debug/motionCompare.debug.test.ts --silent=false
//   FPS=240（描く fps）・FEED_FPS=60（精密解析に渡す fps。省けば描いた全部）・SEEDS=1-14・SPEED=real・MOVES=12・VIEWS=…・ROT=1・CACHE=フォルダ・
//   OUT=JSON Lines（1 行 = 1 場面 × 1 方法）・METHODS=old,motion,motiontime（old = 今の解き直し・motiontime = 手順は今のまま時刻だけ層の動き）・MC_MOTION='{"decode":{…},"segment":{…}}'・
//   FRAMES_OUT=フォルダ（精密解析が処理したフレームの読みを motionBench の形で）
// 1 行: { seed, view, method, solved, dist, inferred, wrongSure, startErr, endErr, moveStartMed, moveEndMed, ms }
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { it } from "vitest";
import { stickerPipeline } from "../../src/aruco/design";
import { ARUCO_REFS } from "../../src/aruco/palette";
import { MOVE_NAMES, applyMoves, solvedState } from "../../src/cube/model";
import { type MotionFrame, motionFrame } from "../../src/track/motion/types";
import { ARUCO_OBSERVER } from "../../src/track/observer";
import { REFINE_TIMING } from "../../src/track/timing";
import { Refiner } from "../../src/vision/refine";
import { loadTestOpenCv } from "../cv";
import { alignWrong, canonicalMoves, editDistance } from "./lib/moveCompare";
import { SYNTH_VIEWS, synthFrames, synthScene } from "./lib/synthSolve";

const med = (v: number[]) => (v.length ? [...v].sort((a, b) => a - b)[Math.floor(v.length / 2)] : null);

it("層の動きの追跡と今の解き直しを合成で比べる", async () => {
  const cv = await loadTestOpenCv();
  const fps = Number(process.env.FPS ?? 240);
  const feedEvery = process.env.FEED_FPS ? 1000 / Number(process.env.FEED_FPS) : 0;
  const [from, to] = (process.env.SEEDS ?? "1-14").split("-").map(Number);
  const views = process.env.VIEWS ? SYNTH_VIEWS.filter((v) => process.env.VIEWS!.split(",").includes(v.name)) : SYNTH_VIEWS;
  const methods = (process.env.METHODS ?? "old,motion").split(",");
  const motionOpt = JSON.parse(process.env.MC_MOTION ?? "{}");
  for (let seed = from; seed <= (to ?? from); seed++) {
    const sc = synthScene(seed, { speed: (process.env.SPEED as "real") ?? "real", moves: Number(process.env.MOVES ?? 12), views, rot: !!process.env.ROT });
    const refiner = new Refiner(cv as never, {
      state: Array.from(solvedState()),
      refs: ARUCO_REFS,
      from: 0,
      to: Number.POSITIVE_INFINITY,
      startHint: 300,
      engine: { observer: ARUCO_OBSERVER, timing: { ...REFINE_TIMING }, decoder: { beamWidth: 32, maxMovesPerStep: 3, rotationCost: 1.5 } },
      pipeline: { ...stickerPipeline(), arucoRegion: true, arucoTrack: true },
      motion: Object.keys(motionOpt).length ? motionOpt : true,
    });
    const mframes: MotionFrame[] = [];
    refiner.onFrame = (t, r) => mframes.push(motionFrame(t, r));
    let lastFed = Number.NEGATIVE_INFINITY;
    const r0 = performance.now();
    for (const { img, truth } of synthFrames(cv as never, sc, fps, { cache: process.env.CACHE })) {
      if (feedEvery && truth.t - lastFed < feedEvery - 0.5) continue;
      lastFed = truth.t;
      refiner.push(img, truth.t);
    }
    const readMs = performance.now() - r0;
    if (process.env.FRAMES_OUT) {
      mkdirSync(process.env.FRAMES_OUT, { recursive: true });
      writeFileSync(`${process.env.FRAMES_OUT}/synth-${sc.view.name}-${sc.speed}-${fps}-${seed}.json`, JSON.stringify({ seed, view: sc.view.name, speed: sc.speed, fps, alg: sc.alg, moves: sc.moves, timing: sc.timing, endT: sc.endT, scene: sc, frames: mframes }));
    }
    const target = applyMoves(solvedState(), sc.moves);
    const truth = canonicalMoves(sc.moves.map((move) => ({ move })));
    const tStart = sc.timing[0].start;
    const tEnd = sc.timing[sc.timing.length - 1].start + sc.timing[sc.timing.length - 1].dur;
    const inp = (refiner as unknown as { input: { motion?: unknown } }).input;
    for (const method of methods) {
      // motiontime: 手順は今の解き直しのまま、時刻だけ層の動きに（RefineInput.motion = "timing"）
      inp.motion = method === "motion" ? (Object.keys(motionOpt).length ? motionOpt : true) : method === "motiontime" ? "timing" : false;
      const t0 = performance.now();
      const res = refiner.result(target);
      const ms = performance.now() - t0;
      const can = canonicalMoves(res.moves);
      const dist = editDistance(
        can.map((m) => m.move),
        truth.map((m) => m.move),
      );
      // 手ごとの時刻の誤差（まとめる前の手 raw を本当の手と順に対応させる: 手順が同じときだけ）
      const raw = res.raw ?? [];
      const startErrs: number[] = [];
      const endErrs: number[] = [];
      if (raw.length === sc.moves.length && raw.every((m, i) => m.move === sc.moves[i]))
        raw.forEach((m, i) => {
          if (m.inferred) return;
          startErrs.push(Math.abs(m.start - sc.timing[i].start));
          endErrs.push(Math.abs(m.end - (sc.timing[i].start + sc.timing[i].dur)));
        });
      const row = {
        seed,
        view: sc.view.name,
        fps,
        feedFps: process.env.FEED_FPS ? Number(process.env.FEED_FPS) : fps,
        method,
        used: res.method,
        solved: res.solved,
        dist,
        moves: res.moves.length,
        inferred: res.inferred,
        wrongSure: alignWrong(can, truth.map((m) => m.move)),
        startErr: res.start === null ? null : Math.round((res.start - tStart) * 10) / 10,
        endErr: res.end === null ? null : Math.round((res.end - tEnd) * 10) / 10,
        startUncertain: res.startUncertain,
        endUncertain: res.endUncertain,
        moveStartMed: med(startErrs),
        moveEndMed: med(endErrs),
        timedMoves: startErrs.length,
        ms: Math.round(ms),
        readMs: Math.round(readMs),
        frames: refiner.frames,
        motion: method.startsWith("motion") ? refiner.motionInfo : null,
        got: res.moves.map((m) => `${MOVE_NAMES[m.move]}${m.inferred ? "?" : ""}`).join(" "),
        truth: sc.moves.map((m) => MOVE_NAMES[m]).join(" "),
      };
      process.stdout.write(`${JSON.stringify(row)}\n`);
      // MC_RAW=1: まとめる前の手と本当の手の時刻
      if (process.env.MC_RAW) {
        for (const m of raw) {
          const tm = refiner.engine.timing({ move: m.move, t0: m.t0, t: m.t, orient: m.orient ?? 0 });
          process.stdout.write(`  ${MOVE_NAMES[m.move]}${m.inferred ? "?" : ""} ${m.start.toFixed(1)}〜${m.end.toFixed(1)}（t0 ${m.t0?.toFixed(1)}・t ${m.t.toFixed(1)}${tm ? `・層 ${tm.start.toFixed(1)}〜${tm.end.toFixed(1)} ${tm.moved ? "動" : ""}${tm.exact ? "始" : ""}${tm.endExact ? "終" : ""}` : ""}）\n`);
        }
        sc.moves.forEach((mv, i) => process.stdout.write(`  本当 ${MOVE_NAMES[mv]} ${sc.timing[i].start.toFixed(1)}〜${(sc.timing[i].start + sc.timing[i].dur).toFixed(1)}\n`));
      }
      if (process.env.OUT) appendFileSync(process.env.OUT, `${JSON.stringify(row)}\n`);
    }
  }
});
