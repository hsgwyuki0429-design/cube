// 精密解析の並列化（src/vision/detectPool.ts の ParallelFeeder）: 検出を別の Worker に頼んで終わる順がばらばらでも、時刻順に処理して、
// 手順と手の時刻は 1 か所で処理したときと同じ。ここでは Worker の代わりに、同じ検出を遅れて返す関数を使う
import { beforeAll, describe, expect, it } from "vitest";
import { designOf } from "../src/aruco/design";
import { ARUCO_REFS } from "../src/aruco/palette";
import { MOVE_NAMES, type Vec3, applyMoves, parseMoves, solvedState } from "../src/cube/model";
import { type DetectHint, detectWithHint, detectorFor } from "../src/vision/arucoFrame";
import { ParallelFeeder } from "../src/vision/detectPool";
import type { CV, PixelSource } from "../src/vision/image";
import { Refiner } from "../src/vision/refine";
import { decode } from "../src/aruco/codes";
import type { Marker } from "../src/aruco/detect";
import type { FrameResult } from "../src/vision/pipeline";
import { applyMoveStickers, renderArucoCube, solvedStickers } from "./arucoCube";
import { loadTestOpenCv } from "./cv";

let cv: CV;
beforeAll(async () => {
  cv = await loadTestOpenCv();
}, 120000);

describe("精密解析の並列化", () => {
  it("検出が順不同に返っても、手順と手の時刻は同じ", async () => {
    const alg = "R U' F2 L";
    const truth = parseMoves(alg);
    const design = designOf("quad-half");
    const make = () => new Refiner(cv, { state: Array.from(solvedState()), refs: ARUCO_REFS, from: 0, to: Infinity, startHint: 300, pipeline: { stickers: "unique54", arucoDesign: "quad-half" } });
    const seq = make();
    const par = make();
    // 別の Worker の代わり: 検出の Worker と同じ設定（精密解析の二値化の窓: src/vision/vision.worker.ts の parallelFeeder と同じ）で検出し、
    // ばらばらの遅れで返す
    let n = 0;
    const cfg = par.pipelineConfig;
    const fine = cfg.arucoFineWindows ?? !!cfg.arucoThorough;
    const detect = (img: PixelSource, hint: DetectHint | null) => {
      const copy = { data: new Uint8ClampedArray(img.data), width: img.width, height: img.height };
      const delay = [5, 0, 12, 3][n++ % 4];
      return new Promise<ReturnType<typeof detectWithHint>>((resolve) => setTimeout(() => resolve(detectWithHint(detectorFor(cv, "unique54", fine, "quad-half"), copy, hint)), delay));
    };
    const feeder = new ParallelFeeder(par, detect, 4);
    const eye: Vec3 = [2.4, 2.4, 5.5];
    let st = solvedStickers();
    let done = 0;
    const lead = 300;
    const period = 500;
    const turnMs = 170;
    for (let t = 0; t <= lead + truth.length * period + 300; t += 1000 / 60) {
      while (done < truth.length && t >= lead + done * period + turnMs) st = applyMoveStickers(st, truth[done++]);
      const start = lead + done * period;
      const turning = done < truth.length && t >= start;
      const img = renderArucoCube(cv, { width: 960, height: 720, stickers: st, orient: 0, eye: [eye[0] + 0.03 * Math.sin(t / 400), eye[1], eye[2]], turn: turning ? { move: truth[done], fraction: (t - start) / turnMs, spread: 0.1 } : undefined, noise: 2, seed: Math.round(t), scheme: "unique54", design });
      seq.push(img, t);
      await feeder.push(img, t);
    }
    await feeder.flush();
    const target = applyMoves(solvedState(), truth);
    const a = seq.result(target);
    const b = par.result(target);
    expect(a.moves.map((m) => MOVE_NAMES[m.move]).join(" ")).toBe(alg);
    expect(b.moves.map((m) => MOVE_NAMES[m.move]).join(" ")).toBe(alg);
    b.moves.forEach((m, i) => {
      expect(Math.abs(m.start - a.moves[i].start)).toBeLessThanOrEqual(17);
      expect(Math.abs(m.end - a.moves[i].end)).toBeLessThanOrEqual(17);
    });
  }, 300000);

  // マーカーを先に読む（RefineInput.markerFirst）: 前の姿勢は解析の Worker が時刻順に引き継ぐ（gate → full）。検出が順不同に返っても、
  // 面 0 のフレームの弱い読みと観測は 1 か所で処理したときと同じ。軽い検査（gate）は切る: 並列にすると検査の基準のフレームが遅れて、
  // 精密に処理するフレームの組が変わる（前からそう。手順と時刻が同じことは上で確かめている）
  it.each([250])("面 0 のフレームの弱い読みも同じ（つなぐ %i ms。v0 の前の姿勢も通る）", async (chain) => {
    const alg = "R U' F2";
    const truth = parseMoves(alg);
    const design = designOf("quad-half");
    const make = () => new Refiner(cv, { state: Array.from(solvedState()), refs: ARUCO_REFS, from: 0, to: Infinity, startHint: 300, gate: false, markerFirst: { chain }, pipeline: { stickers: "unique54", arucoDesign: "quad-half" } });
    const ref = make();
    const par = make();
    const cfg = par.pipelineConfig;
    const fine = cfg.arucoFineWindows ?? !!cfg.arucoThorough;
    // 手の回し始めの 30ms 前から回し始め + 250ms まで（回し終わりの後 80ms）は、ステッカーごとにマーカーを 1 個だけ残す（4 個の配置でステッカーの中の
    // 位置が決まらず、面が組めない）。手の間は面が組めて観測になる。弱い読みは前の姿勢の面のフレームが前の観測と同じ置き方のときだけ観測になるので、
    // 回す前の面から部品の姿勢をつないで（c250）、回し終わった後の弱い読みが観測になる
    const frameNo = new Map<number, number>();
    const thin = (ms: Marker[]): Marker[] => {
      const seen = new Set<number>();
      return ms.filter((m) => {
        const s = decode("unique54", m.id)?.sticker ?? -1;
        if (s < 0 || seen.has(s)) return false;
        seen.add(s);
        return true;
      });
    };
    const detectFor = (delays: number[]) => {
      let n = 0;
      return (img: PixelSource, hint: DetectHint | null) => {
        const k = frameNo.get(img.data.length + img.data[1000] * 7 + img.data[5000]) ?? 0;
        const copy = { data: new Uint8ClampedArray(img.data), width: img.width, height: img.height };
        const delay = delays[n++ % delays.length];
        return new Promise<Marker[]>((resolve) =>
          setTimeout(() => {
            const ms = detectWithHint(detectorFor(cv, "unique54", fine, "quad-half"), copy, hint);
            resolve((((k * 1000) / 60 - 270) % 500 + 500) % 500 < 280 ? thin(ms) : ms);
          }, delay),
        );
      };
    };
    const seen = (r: Refiner) => {
      const out: string[] = [];
      r.onFrame = (t: number, x: FrameResult) => {
        if (x.weak) out.push(`${t.toFixed(1)} ${x.weak.why} ${x.weak.prior} ${x.weak.stickers.map((s) => `${s.slot}:${s.cell}:${s.id}`).join(",")}`);
      };
      return out;
    };
    const wRef = seen(ref);
    const wPar = seen(par);
    const fRef = new ParallelFeeder(ref, detectFor([0]), 1);
    const fPar = new ParallelFeeder(par, detectFor([5, 0, 12, 3]), 4);
    const eye: Vec3 = [2.4, 2.4, 5.5];
    let st = solvedStickers();
    let done = 0;
    let k = 0;
    for (let t = 0; t <= 300 + truth.length * 500 + 300; t += 1000 / 60, k++) {
      while (done < truth.length && t >= 300 + done * 500 + 170) st = applyMoveStickers(st, truth[done++]);
      const start = 300 + done * 500;
      const turning = done < truth.length && t >= start;
      const img = renderArucoCube(cv, { width: 960, height: 720, stickers: st, orient: 0, eye: [eye[0] + 0.03 * Math.sin(t / 400), eye[1], eye[2]], turn: turning ? { move: truth[done], fraction: (t - start) / 170, spread: 0.1 } : undefined, noise: 2, seed: Math.round(t), scheme: "unique54", design });
      frameNo.set(img.data.length + img.data[1000] * 7 + img.data[5000], k);
      await fRef.push(img, t);
      await fPar.push(img, t);
    }
    await fRef.flush();
    await fPar.flush();
    expect(wRef.length).toBeGreaterThan(5);
    expect(wRef.filter((x) => / true \d/.test(x)).length).toBeGreaterThan(3); // 前の姿勢があって当てた
    expect(wPar).toEqual(wRef);
    const obs = (r: Refiner) => r.engine.observationLog.map((o) => `${o.t.toFixed(1)}${o.weak ? "w" : ""}`).join(" ");
    expect(obs(par)).toBe(obs(ref));
    expect(ref.engine.observer.weakEmitted).toBeGreaterThan(0);
    const target = applyMoves(solvedState(), truth);
    expect(par.result(target).moves.map((m) => MOVE_NAMES[m.move]).join(" ")).toBe(ref.result(target).moves.map((m) => MOVE_NAMES[m.move]).join(" "));
  }, 300000);
});
