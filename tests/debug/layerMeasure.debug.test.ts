// 層の角度がどれだけ測れるか（240fps 前提の新しい設計の最初の計測。docs/history.md の「層の動きを直接測る」）。
// 合成のソルブ（tests/debug/lib/synthSolve.ts）を高い fps で描き、1 フレームずつ回転途中の形（src/aruco/turn.ts の recognizeTurn。
// FrameResult.shape）を出して、本当に回している層・角度と比べる。続けて、見えた角度をつないだだけの簡単な追跡で、手（層・向き・量）が
// 当たるかも数える（層の動きの追跡の上限の目安）。
//   npx vitest run -c vitest.debug.config.ts tests/debug/layerMeasure.debug.test.ts --silent=false
//   FPS=240（既定）・SEEDS=1-14・SPEED=real|fast|normal（既定 real）・MOVES=12・VIEWS=near,front,…（既定は全部: synthSolve の SYNTH_VIEWS）・
//   ROT=1（持ち替え）・LM_MODE=refine|live（認識の設定: 精密解析の設定か、ライブの設定に回転途中の形を足したもの）・CACHE=フォルダ・OUT=JSON Lines・
//   FRAMES_OUT=フォルダ（場面ごとのフレームの読み MotionFrame と本当の手・時刻を JSON で: motionBench.debug.test.ts の材料）
// 1 行 = 1 手: { seed, view, i, move, vis, faces, frames, det, ok, wrong, measurable, okIn, firstDeg, lastDeg, seg, segOk }
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { it } from "vitest";
import { stickerPipeline } from "../../src/aruco/design";
import { MOVE_NAMES, NORMAL, type Vec3, moveAmount, moveFace } from "../../src/cube/model";
import { DEFAULT_PIPELINE, type PipelineConfig, processFrame } from "../../src/vision/pipeline";
import { REFINE_PIPELINE } from "../../src/vision/refine";
import { segmentMotions } from "../../src/track/motion/segment";
import { type MotionFrame, motionFrame } from "../../src/track/motion/types";
import { loadTestOpenCv } from "../cv";
import { type FrameTruth, SYNTH_VIEWS, dotv, moveVisibility, synthFrames, synthScene, toCam, truthAngle, visibleFaces } from "./lib/synthSolve";

const DEG = 180 / Math.PI;
// (-45°, 45°] に
const wrap90 = (a: number) => {
  let x = a;
  while (x > Math.PI / 4) x -= Math.PI / 2;
  while (x <= -Math.PI / 4) x += Math.PI / 2;
  return x;
};

interface Rec {
  t: number;
  truth: FrameTruth;
  det: { n: Vec3; ang: number; markers: number; err: number } | null;
}

it("層の角度がどれだけ測れるか", async () => {
  const cv = await loadTestOpenCv();
  const fps = Number(process.env.FPS ?? 240);
  const [from, to] = (process.env.SEEDS ?? "1-14").split("-").map(Number);
  const views = process.env.VIEWS ? SYNTH_VIEWS.filter((v) => process.env.VIEWS!.split(",").includes(v.name)) : SYNTH_VIEWS;
  const mode = process.env.LM_MODE ?? "refine";
  const base: Partial<PipelineConfig> = { ...stickerPipeline(), arucoRegion: true, arucoTrack: true };
  const cfg: PipelineConfig =
    mode === "live"
      ? { ...DEFAULT_PIPELINE, ...base, arucoTurn: true, arucoGrid: true, arucoColorFill: false }
      : { ...DEFAULT_PIPELINE, ...REFINE_PIPELINE, ...base, arucoThorough: true, arucoRegion: true };
  const all: Record<string, number | string | boolean | null>[] = [];
  for (let seed = from; seed <= (to ?? from); seed++) {
    const sc = synthScene(seed, { speed: (process.env.SPEED as "real") ?? "real", moves: Number(process.env.MOVES ?? 12), views, rot: !!process.env.ROT });
    const memory = {};
    const recs: Rec[] = [];
    const mframes: MotionFrame[] = [];
    let ms = 0;
    for (const { img, truth } of synthFrames(cv as never, sc, fps, { cache: process.env.CACHE })) {
      const a = performance.now();
      const res = processFrame(cv as never, img, truth.t, cfg, memory);
      ms += performance.now() - a;
      const mf = motionFrame(truth.t, res);
      mframes.push(mf);
      const det: Rec["det"] = mf.turn ? { n: mf.turn.normal, ang: mf.turn.angle, markers: mf.turn.markers, err: mf.turn.err } : null;
      recs.push({ t: truth.t, truth, det });
    }
    // 層の動きを区切る（src/track/motion/segment.ts）
    const segs = segmentMotions(mframes, {}, 1000 / fps);
    type Seg = (typeof segs)[number];
    if (process.env.FRAMES_OUT) {
      mkdirSync(process.env.FRAMES_OUT, { recursive: true });
      writeFileSync(`${process.env.FRAMES_OUT}/synth-${sc.view.name}-${sc.speed}-${fps}-${seed}.json`, JSON.stringify({ seed, view: sc.view.name, speed: sc.speed, fps, alg: sc.alg, moves: sc.moves, timing: sc.timing, endT: sc.endT, scene: sc, frames: mframes, truth: recs.map((r) => (r.truth.turning ? [r.truth.turning.index, Math.round(r.truth.turning.fraction * 1000) / 1000] : null)) }));
    }
    const used = new Set<Seg>();
    sc.moves.forEach((move, i) => {
      const { start, dur } = sc.timing[i];
      const inTurn = recs.filter((r) => r.truth.turning?.index === i);
      const mid = inTurn[Math.floor(inTurn.length / 2)]?.truth ?? recs[0].truth;
      const f = moveFace(move);
      const tn = (tr: FrameTruth) => toCam(tr.cam, NORMAL[f] as Vec3);
      let det = 0;
      let ok = 0;
      let wrong = 0;
      let measurable = 0;
      let okIn = 0;
      let firstDeg: number | null = null;
      let lastDeg: number | null = null;
      const errs: number[] = [];
      for (const r of inTurn) {
        const truthAng = truthAngle(move, r.truth.turning!.fraction);
        const inRange = Math.abs(wrap90(truthAng)) * DEG >= 8;
        if (inRange) measurable++;
        if (!r.det) continue;
        det++;
        const n = tn(r.truth);
        // 法線が逆（反対の面）でも同じ層ではない
        if (dotv(n, r.det.n) < 0.8) {
          wrong++;
          continue;
        }
        const e = wrap90(r.det.ang - truthAng);
        if (Math.abs(e) * DEG <= 6) {
          ok++;
          if (inRange) okIn++;
          errs.push(Math.abs(e) * DEG);
          const deg = Math.abs(truthAng) * DEG;
          if (firstDeg === null) firstDeg = deg;
          lastDeg = deg;
        } else wrong++;
      }
      // つないだ角度: この手の間に重なり、同じ層のつながり
      const qTrue = [-1, 2, 1][moveAmount(move) - 1]; // 法線のまわりに +90° を 1（時計回りの 1/4 は −1）
      const over = segs.filter((s) => s.last >= start - 15 && s.first <= start + dur + 15 && dotv(s.normal, tn(mid)) > 0.8);
      over.forEach((s) => used.add(s));
      const best = over.sort((a, b) => b.frames - a.frames)[0];
      const q = best ? best.quarters : null;
      const segOk = q !== null && (((q - qTrue) % 4) + 4) % 4 === 0;
      const startErr = best ? Math.round(best.start - start) : null;
      const endErr = best ? Math.round(best.end - (start + dur)) : null;
      const row = {
        seed,
        view: sc.view.name,
        fps,
        mode,
        speed: sc.speed,
        i,
        move: MOVE_NAMES[move],
        dur: Math.round(dur),
        vis: moveVisibility(mid.cam, move),
        faces: visibleFaces(mid.cam),
        frames: inTurn.length,
        det,
        ok,
        wrong,
        measurable,
        okIn,
        cover: measurable ? +(okIn / measurable).toFixed(3) : null,
        firstDeg: firstDeg === null ? null : Math.round(firstDeg),
        lastDeg: lastDeg === null ? null : Math.round(lastDeg),
        errMed: errs.length ? +errs.sort((a, b) => a - b)[Math.floor(errs.length / 2)].toFixed(1) : null,
        seg: over.length,
        segQ: q,
        qTrue,
        segOk,
        sure: best ? best.sure : null,
        startErr,
        endErr,
      };
      all.push(row);
      process.stdout.write(`${JSON.stringify(row)}\n`);
      if (process.env.OUT) appendFileSync(process.env.OUT, `${JSON.stringify(row)}\n`);
    });
    // 手の間に出た余計なつながり（どの手にも重ならない、または別の層）
    const spurious = segs.filter((s) => !used.has(s));
    const spRow = { seed, view: sc.view.name, kind: "spurious", n: spurious.length, moves: spurious.filter((s) => s.quarters !== 0).length, frames: spurious.reduce((a, s) => a + s.frames, 0), ms: +(ms / recs.length).toFixed(1) };
    process.stdout.write(`${JSON.stringify(spRow)}\n`);
    if (process.env.OUT) appendFileSync(process.env.OUT, `${JSON.stringify(spRow)}\n`);
  }
  // まとめ: 見え方ごと
  const groups = new Map<string, typeof all>();
  for (const r of all) {
    for (const k of [`vis=${r.vis}`, `view=${r.view}`, "all"]) {
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k)!.push(r);
    }
  }
  process.stdout.write("\n| 区分 | 手 | 角度を測れたフレーム（測れる範囲の） | 層を取り違えたフレーム | つないで手が当たった |\n|---|---|---|---|---|\n");
  for (const [k, rs] of [...groups].sort()) {
    const meas = rs.reduce((a, r) => a + (r.measurable as number), 0);
    const okIn = rs.reduce((a, r) => a + (r.okIn as number), 0);
    const det = rs.reduce((a, r) => a + (r.det as number), 0);
    const wrong = rs.reduce((a, r) => a + (r.wrong as number), 0);
    const segOk = rs.filter((r) => r.segOk).length;
    process.stdout.write(`| ${k} | ${rs.length} | ${((100 * okIn) / Math.max(1, meas)).toFixed(0)}% | ${((100 * wrong) / Math.max(1, det)).toFixed(0)}% | ${segOk}/${rs.length} |\n`);
  }
}, 7200000);
