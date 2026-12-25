// キューブ当てはめの入力と答えの書き方（src/track/shape/latticeWire.ts。Swift の読みと同じ形）を書いて読むと元に戻るか
import { describe, expect, it } from "vitest";
import type { LatticeOut } from "../src/track/shape/lattice";
import { decodeLat, encodeLat, turnLat } from "../src/track/shape/latticeWire";

const sight = Int16Array.from({ length: 54 }, (_, k) => (k % 5 === 0 ? -1 : k));
const outs: LatticeOut[] = [
  { t: 10, status: "lost", pose: null, turn: null, turnStart: Number.NaN, inliers: 0, outliers: 0, quadHits: 0, freeHits: 0, sight: null },
  {
    t: 14.2,
    status: "track",
    pose: { R: [1, 0, 0, 0, 0.6, -0.8, 0, 0.8, 0.6], t: [0.01, -0.02, 0.3] },
    turn: { axis: 1, layer: -1, angle: 0.7 },
    turnStart: 12.5,
    inliers: 9,
    outliers: 1,
    quadHits: 2,
    freeHits: 3,
    sight,
    ended: { axis: 2, layer: 1, quarters: -1, start: 8, end: 14, cameraAxis: 0 },
  },
  { t: 18.4, status: "coast", pose: { R: [0, 1, 0, -1, 0, 0, 0, 0, 1], t: [0, 0, 0.25] }, turn: null, turnStart: Number.NaN, inliers: 3, outliers: 0, quadHits: 0, freeHits: 0, sight },
];
const frames = [
  { t: 10, cam: { f: 1000, cx: 360, cy: 640 }, markers: [], quads: [] },
  {
    t: 14.2,
    cam: { f: 1000.5, cx: 360, cy: 640 },
    markers: [
      { id: 4, side: 30.5, corners: [1, 2, 3, 4, 5, 6, 7, 8] },
      { id: 53, side: 12.25, corners: [8, 7, 6, 5, 4, 3, 2, 1] },
    ],
    quads: [{ side: 20, corners: [0.5, 1.5, 2.5, 3.5, 4.5, 5.5, 6.5, 7.5] }],
  },
  { t: 18.4, cam: { f: 1001, cx: 360, cy: 640 }, markers: [{ id: 0, side: 1, corners: [0, 0, 1, 0, 1, 1, 0, 1] }], quads: [] },
];

describe("latticeWire", () => {
  it("書いて読むと同じ", () => {
    const back = decodeLat(encodeLat(frames, outs));
    expect(back.length).toBe(3);
    back.forEach((b, i) => {
      expect(b.t).toBe(frames[i].t);
      expect(b.cam).toEqual(frames[i].cam);
      expect(b.markers).toEqual(frames[i].markers);
      expect(b.quads).toEqual(frames[i].quads);
      expect(b.out).toEqual(outs[i]);
    });
  });
  it("2 つ目の当てはめ（四角あり）の答えは、前のフレームの motion になる", () => {
    const back = decodeLat(encodeLat(frames, outs, [null, outs[2], outs[0]]));
    expect(back.length).toBe(3);
    expect(back[0].motion).toBeUndefined();
    expect(back[1].motion).toEqual({ ...outs[2], t: 14.2 });
    expect(back[1].out).toEqual(outs[1]);
    expect(back[2].motion).toEqual({ ...outs[0], t: 18.4 });
  });
  it("層の回しの読みは、回し終わりの欄で届く", () => {
    const pairs = [undefined, { t: 9, axis: 2, a: [0.25, -1.5] as [number, number], fresh: true, faces: [5, 2] as [number, number] }, { t: 10, axis: 0, a: [0, 3] as [number, number], fresh: false, faces: [-1, 1] as [number, number] }];
    const back = decodeLat(turnLat(encodeLat(frames, outs, undefined, pairs), 1), 1000);
    expect(back.map((b) => b.pair)).toEqual(pairs.map((p) => p && { ...p, t: p.t + 1000 }));
    expect(back[1].out.ended).toBeUndefined();
    expect(decodeLat(encodeLat(frames, outs))[1].pair).toBeUndefined();
  });
  it("時刻をずらす", () => {
    const back = decodeLat(encodeLat(frames, outs), 1000);
    expect(back[1].t).toBe(1014.2);
    expect(back[1].out.t).toBe(1014.2);
    expect(back[1].out.turnStart).toBe(1012.5);
    expect(back[1].out.ended).toEqual({ axis: 2, layer: 1, quarters: -1, start: 1008, end: 1014, cameraAxis: 0 });
    expect(back[0].out.turnStart).toBeNaN();
  });
  it("途中で切れていたら止める", () => {
    const d = encodeLat(frames, outs);
    expect(() => decodeLat(d.subarray(0, d.length - 3))).toThrow();
  });
});
