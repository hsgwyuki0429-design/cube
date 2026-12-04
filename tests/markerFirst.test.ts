// マーカーを先に読む（src/aruco/markerFirst.ts）: 前の姿勢から、読めたマーカーをマス（4 個の配置はステッカーの中の位置まで）に当て、
// 姿勢を出し直し、見えているはずのマスを読む。合成のキューブで、面の組み立てと同じマス・同じ ID になること
import { beforeAll, describe, expect, it } from "vitest";
import { designOf, stickerPipeline, stickersOf } from "../src/aruco/design";
import type { Marker } from "../src/aruco/detect";
import type { VisibleFace } from "../src/aruco/cube";
import { type CamPose, camPoseOf, markerFirst, project, latticeImg } from "../src/aruco/markerFirst";
import { type Vec3, parseMoves } from "../src/cube/model";
import { idFunnel } from "../src/vision/arucoFrame";
import type { CV } from "../src/vision/image";
import { processFrame } from "../src/vision/pipeline";
import { estimatePose } from "../src/vision/pose";
import { applyMoveStickers, renderArucoCube, solvedStickers } from "./arucoCube";
import { loadTestOpenCv } from "./cv";

let cv: CV;
beforeAll(async () => {
  cv = await loadTestOpenCv();
}, 120000);

const SIZE = { width: 1280, height: 960 };
const FOCAL = 1100;

describe.each(["quad-half", "standard"])("配置 %s", (layout) => {
  const STICKERS = stickerPipeline(stickersOf(layout));
  const design = designOf(STICKERS.arucoDesign);
  let st = solvedStickers();
  for (const m of parseMoves("R U F' L2 D B' R2 U'")) st = applyMoveStickers(st, m);
  // 1 フレーム: 組み立てる前のマーカーと面・面から出した姿勢
  const frame = (eye: Vec3, turn?: { move: number; fraction: number }) => {
    const img = renderArucoCube(cv, { ...SIZE, stickers: st, orient: 0, eye, noise: 2, seed: 5, scheme: "unique54", design, focal: FOCAL, ...(turn ? { turn } : {}) });
    let det: Marker[] = [];
    let faces: VisibleFace[] = [];
    Object.assign(idFunnel, { on: true, frames: [], tap: (x: { det: Marker[]; faces: VisibleFace[] }) => ((det = x.det), (faces = x.faces)) });
    try {
      processFrame(cv, img, 0, { ...STICKERS, arucoThorough: true, arucoReread: 0, arucoColorFill: false, arucoIdTrack: false, arucoTurn: false }, {});
    } finally {
      Object.assign(idFunnel, { on: false, frames: [], tap: null });
    }
    const full = faces.filter((f) => !f.partial);
    const p = estimatePose(
      full.map((f) => ({ slot: f.slot, H: f.H, rot: 0 })),
      SIZE.width,
      SIZE.height,
      FOCAL,
    );
    return { img, det, faces: full, pose: p ? camPoseOf(p, SIZE.width, SIZE.height) : null };
  };
  const S = 0.9;

  it("動いたフレームで、前の姿勢からマスに当てて姿勢を出し直す（面の組み立てと同じマス・姿勢）", () => {
    const a = frame([2.4, 2.4, 5.5]);
    const b = frame([2.0, 2.7, 5.6]);
    expect(a.pose && b.pose).toBeTruthy();
    const r = markerFirst(b.img, b.det, a.pose!, "unique54", design, S, new Map());
    expect(r.pose).toBeTruthy();
    // 当てたマス = 面の組み立て（同じ格子: どちらも正面・上・右が見えている）
    const idAt = new Map(b.faces.flatMap((f) => f.ids.map((id, cell) => [f.slot * 9 + cell, id] as const)));
    const kept = r.placed.filter((p) => !p.why);
    expect(kept.length).toBeGreaterThan(design.at.length * 12);
    const same = kept.filter((p) => idAt.get(p.slot * 9 + p.cell) === p.id).length;
    expect(same / kept.length).toBeGreaterThan(0.97);
    // 姿勢: マスの中心の画像の上のずれ
    let worst = 0;
    for (const f of b.faces)
      for (let cell = 0; cell < 9; cell++) {
        const P = latticeImg(f.slot, (cell % 3) + 0.5, Math.floor(cell / 3) + 0.5);
        const p1 = project(r.pose as CamPose, P)!;
        const p2 = project(b.pose!, P)!;
        worst = Math.max(worst, Math.hypot(p1[0] - p2[0], p1[1] - p2[1]));
      }
    expect(worst).toBeLessThan(4);
  }, 120000);

  it("読めなかったことにしたマスを読みに行くと、面の組み立てと同じ ID", () => {
    const a = frame([2.4, 2.4, 5.5]);
    const b = frame([2.2, 2.5, 5.5]);
    // 正面のステッカーのマーカーを外す（ID のないマスにする）
    const front = new Set(b.faces.find((f) => f.slot === 2)!.ids.filter((x) => x >= 0));
    const det = b.det.filter((m) => !front.has(m.id));
    const r = markerFirst(b.img, det, a.pose!, "unique54", design, S, new Map());
    const reads = r.reads.filter((x) => !x.why && x.slot === 2);
    expect(reads.length).toBeGreaterThan(5);
    const ids = b.faces.find((f) => f.slot === 2)!.ids;
    for (const x of reads) expect(x.id).toBe(ids[x.cell]);
  }, 120000);

  it("回している途中の層のマーカーは外し、姿勢を狂わせない", () => {
    const a = frame([2.4, 2.4, 5.5]);
    // R を 20° ほど回している途中（R の層のマーカーは格子からずれる）
    const b = frame([2.3, 2.45, 5.5], { move: parseMoves("R")[0], fraction: 0.22 });
    const r = markerFirst(b.img, b.det, a.pose!, "unique54", design, S, new Map());
    expect(r.pose).toBeTruthy();
    // 残ったマーカーの位置: R の層（カメラの x > 0.5 の列）にあるものは当てていない（外した）か、当てたなら正しいマス
    const kept = r.placed.filter((p) => !p.why);
    const dropped = r.placed.filter((p) => p.why);
    expect(dropped.length).toBeGreaterThan(0);
    // 正面の左 2 列（回していない）のマスの中心のずれ
    const ref = frame([2.3, 2.45, 5.5]);
    let worst = 0;
    for (const cell of [0, 1, 3, 4, 6, 7]) {
      const P = latticeImg(2, (cell % 3) + 0.5, Math.floor(cell / 3) + 0.5);
      const p1 = project(r.pose as CamPose, P)!;
      const p2 = project(ref.pose!, P)!;
      worst = Math.max(worst, Math.hypot(p1[0] - p2[0], p1[1] - p2[1]));
    }
    expect(worst).toBeLessThan(4);
    const idAt = new Map(ref.faces.flatMap((f) => f.ids.map((id, cell) => [f.slot * 9 + cell, id] as const)));
    const same = kept.filter((p) => idAt.get(p.slot * 9 + p.cell) === p.id).length;
    expect(same / kept.length).toBeGreaterThan(0.97);
  }, 120000);
});
