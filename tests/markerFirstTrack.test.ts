// マーカーを先に読む M3（src/aruco/markerFirstTrack.ts・src/track/observer.ts の options.weak）: 精密解析の認識で、面が 0 のフレームに読めた
// マーカーを前の姿勢で当てた弱い読み（FrameResult.weak）と、それを 1 枚で観測にする観測器。設定しなければ何も変わらないこと
import { beforeAll, describe, expect, it } from "vitest";
import { designOf, stickerPipeline, stickersOf } from "../src/aruco/design";
import type { Marker } from "../src/aruco/detect";
import { decode } from "../src/aruco/codes";
import { ARUCO_REFS } from "../src/aruco/palette";
import { type Vec3, parseMoves } from "../src/cube/model";
import { ColorModel } from "../src/track/colorModel";
import { ARUCO_OBSERVER, FaceObserver, WEAK_OBSERVER, type WeakReading, weakWeight } from "../src/track/observer";
import type { Lab } from "../src/vision/color";
import { idFunnel } from "../src/vision/arucoFrame";
import type { CV } from "../src/vision/image";
import { type PipelineConfig, frameReading, processFrame } from "../src/vision/pipeline";
import { REFINE_PIPELINE } from "../src/vision/refine";
import { applyMoveStickers, renderArucoCube, solvedStickers } from "./arucoCube";
import { loadTestOpenCv } from "./cv";

let cv: CV;
beforeAll(async () => {
  cv = await loadTestOpenCv();
}, 120000);

const SIZE = { width: 1280, height: 960 };
const FOCAL = 1100;

describe("面が 0 のフレームの弱い読み（processAruco の markerFirst）", () => {
  const STICKERS = stickerPipeline(stickersOf("quad-half"));
  const design = designOf(STICKERS.arucoDesign);
  let st = solvedStickers();
  for (const m of parseMoves("R U F' L2 D B' R2 U'")) st = applyMoveStickers(st, m);
  const cfg = (mf: boolean): PipelineConfig => ({ ...STICKERS, ...REFINE_PIPELINE, arucoThorough: true, arucoRegion: true, ...(mf ? { arucoMarkerFirst: { chain: 0 } } : {}) });
  const render = (eye: Vec3) => renderArucoCube(cv, { ...SIZE, stickers: st, orient: 0, eye, noise: 2, seed: 5, scheme: "unique54", design, focal: FOCAL });
  // 組み立ての前のマーカー（idFunnel の tap）
  const detOf = (img: ReturnType<typeof render>): Marker[] => {
    let det: Marker[] = [];
    Object.assign(idFunnel, { on: true, frames: [], tap: (x: { det: Marker[] }) => (det = x.det) });
    try {
      processFrame(cv, img, 0, cfg(false), {});
    } finally {
      Object.assign(idFunnel, { on: false, frames: [], tap: null });
    }
    return det;
  };
  // 4 個の配置で、ステッカーごとにマーカーを 1 個だけ残す（ステッカーの中の位置が決まらず、面が組めない: M1 のいちばん多い理由）
  const onePer = (det: Marker[]): Marker[] => {
    const seen = new Set<number>();
    return det.filter((m) => {
      const s = decode("unique54", m.id)?.sticker ?? -1;
      if (s < 0 || seen.has(s)) return false;
      seen.add(s);
      return true;
    });
  };

  it("前の姿勢（100ms 以内の面）で当てたステッカーは、面の組み立てと同じマス・ID。面のあるフレームの結果は変えない", () => {
    const a = render([2.4, 2.4, 5.5]);
    const b = render([2.2, 2.55, 5.5]);
    const memOn = {};
    const memOff = {};
    const ra = processFrame(cv, a, 0, cfg(true), memOn);
    const ra0 = processFrame(cv, a, 0, cfg(false), memOff);
    expect(ra.faces.length).toBeGreaterThan(1);
    expect(ra.weak).toBeUndefined();
    expect(ra.faces.map((f) => f.ids)).toEqual(ra0.faces.map((f) => f.ids));
    // 正解: b を面で読んだもの
    const rb = processFrame(cv, b, 33, cfg(false), {});
    const idAt = new Map(rb.faces.flatMap((f) => (f.ids ?? []).map((id, cell) => [f.slot * 9 + cell, id] as const)));
    const sub = onePer(detOf(b));
    const on = processFrame(cv, b, 33, cfg(true), memOn, sub);
    const off = processFrame(cv, b, 33, cfg(false), memOff, sub);
    expect(on.faces.length).toBe(0);
    expect(off.faces.length).toBe(0);
    expect(off.weak).toBeUndefined();
    expect(["none", "nofront"]).toContain(on.weak!.why); // 1 列・1 枚の面だけ組めて正面がないこともある
    expect(on.weak!.prior).toBe(true);
    expect(on.weak!.pose).toBe(true);
    expect(on.weak!.stickers.length).toBeGreaterThan(10);
    for (const s of on.weak!.stickers) expect(idAt.get(s.slot * 9 + s.cell)).toBe(s.id);
    // 観測器に渡す読み
    expect(frameReading(33, on).weak!.length).toBe(on.weak!.stickers.length);
    expect(frameReading(33, off).weak).toBeUndefined();
  }, 120000);

  it("前の姿勢が 100ms より古ければ当てない（v0）", () => {
    const a = render([2.4, 2.4, 5.5]);
    const b = render([2.3, 2.45, 5.5]);
    const mem = {};
    processFrame(cv, a, 0, cfg(true), mem);
    const r = processFrame(cv, b, 150, cfg(true), mem, onePer(detOf(b)));
    expect(r.faces.length).toBe(0);
    expect(r.weak!.prior).toBe(false);
    expect(r.weak!.stickers.length).toBe(0);
  }, 120000);
});

describe("弱い読みの観測（FaceObserver の options.weak）", () => {
  const lab = (c: number) => [...ARUCO_REFS[c]] as Lab;
  const front = { slot: 2, labs: [0, 1, 2, 3, 4, 5, 6, 7, 8].map(() => lab(2)), valid: new Array(9).fill(true), ids: [18, 19, 20, 21, 22, 23, 24, 25, 26] };
  const weak = (xs: [number, number, number][]): WeakReading[] => xs.map(([slot, cell, id]) => ({ slot, cell, id, lab: lab(Math.floor(id / 9)) }));
  const obs = (w: boolean) => new FaceObserver(new ColorModel(ARUCO_REFS), { ...ARUCO_OBSERVER, stableFrames: 1, ...(w ? { weak: WEAK_OBSERVER } : {}) });

  it("設定しなければ弱い読みは観測にならない", () => {
    const o = obs(false);
    expect(o.push({ t: 0, faces: [front] })).not.toBeNull();
    expect(o.push({ t: 16, faces: [], weakFaceT: 0, weak: weak([[2, 0, 20], [2, 2, 18]]) })).toBeNull();
  });

  it("前の観測と食い違う弱い読みを 1 枚で観測にする（重みは 1 枚だけの面より小さい）・同じ読みは出し直さない", () => {
    const o = obs(true);
    expect(o.push({ t: 0, faces: [front] })).not.toBeNull();
    // 1 枚だけ（ステッカー 2 枚より少ない）は出さない
    expect(o.push({ t: 16, faces: [], weakFaceT: 0, weak: weak([[2, 0, 20]]) })).toBeNull();
    const w = o.push({ t: 33, faces: [], weakFaceT: 0, weak: weak([[2, 0, 20], [2, 2, 18], [0, 4, 4]]) })!;
    expect(w.weak).toBe(true);
    expect(w.tPrevEnd).toBe(0);
    const f2 = w.faces.find((f) => f.slot === 2)!;
    expect(Array.from(f2.ids!)).toEqual([20, -1, 18, -1, -1, -1, -1, -1, -1]);
    const k = weakWeight(WEAK_OBSERVER, 0.6);
    expect(k).toBeGreaterThan(0.4);
    expect(k).toBeLessThan(0.6);
    expect(f2.idCost![0]).toBeCloseTo(k, 5);
    expect(f2.cost[0 * 6 + 0]).toBeCloseTo(1.5 * k, 3);
    expect(o.push({ t: 50, faces: [], weakFaceT: 0, weak: weak([[2, 0, 20], [2, 2, 18]]) })).toBeNull();
    // 弱い観測の後の面の観測: 前の観測（弱い観測）が最後に見えていた時刻から
    const f = o.push({ t: 67, faces: [front] })!;
    expect(f.weak).toBeUndefined();
    expect(f.tPrevEnd).toBe(50);
    expect(o.weakEmitted).toBe(1);
  });

  it("前の姿勢の面のフレームが、まだ観測になっていない置き方なら出さない", () => {
    const o = new FaceObserver(new ColorModel(ARUCO_REFS), { ...ARUCO_OBSERVER, stableFrames: 2, weak: WEAK_OBSERVER });
    o.push({ t: 0, faces: [front] });
    expect(o.push({ t: 16, faces: [front] })).not.toBeNull();
    // 面の割り当てが入れ替わった読み（正面に上の面）: 1 枚ではまだ観測にならない
    const top = { ...front, ids: [0, 1, 2, 3, 4, 5, 6, 7, 8], labs: front.labs.map(() => lab(0)) };
    expect(o.push({ t: 33, faces: [top] })).toBeNull();
    expect(o.push({ t: 50, faces: [], weakFaceT: 33, weak: weak([[2, 0, 20], [2, 2, 18], [0, 4, 4]]) })).toBeNull();
    // 前の観測と同じ置き方の面のフレームの続きなら出す
    expect(o.push({ t: 66, faces: [front] })).toBeNull();
    expect(o.push({ t: 83, faces: [], weakFaceT: 66, weak: weak([[2, 0, 20], [2, 2, 18], [0, 4, 4]]) })).not.toBeNull();
  });

  it("面の観測と同じマスで食い違わず、新しいマスが 2 つより少なければ出さない", () => {
    const o = obs(true);
    o.push({ t: 0, faces: [front] });
    expect(o.push({ t: 16, faces: [], weakFaceT: 0, weak: weak([[2, 0, 18], [2, 1, 19], [0, 4, 4]]) })).toBeNull();
    expect(o.push({ t: 33, faces: [], weakFaceT: 0, weak: weak([[2, 0, 18], [0, 1, 1], [0, 4, 4]]) })).not.toBeNull();
  });
});
