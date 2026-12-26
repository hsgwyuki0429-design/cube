// シールの貼った位置を覚える（src/track/shape/placement.ts）: 貼り方のずれ・傾きを付けたキューブを描いた四隅から、ずれが戻ること
import { describe, expect, it } from "vitest";
import type { LearnFrame } from "../src/track/shape/placement";
import { LEARN_NEED, PlacementCollector, learnPlacement, noPlacement, straighten, straightenAll } from "../src/track/shape/placement";
import { LatticeTracker } from "../src/track/shape/lattice";
import { MARKER_SIDE, solvedShape, stickerCorners, turnSlice } from "../src/track/shape/model";
import type { Vec3 } from "../src/cube/model";
import type { Pose } from "../src/track/shape/fit";

const rng = (s: number) => () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
const cam = { f: 1000, cx: 360, cy: 640 };
const H = MARKER_SIDE / 2;

// 崩したキューブの、まっすぐ貼ったシールの四隅（キューブの座標）
function scrambled(seed: number): Vec3[][] {
  const r = rng(seed);
  let shape = solvedShape();
  for (let k = 0; k < 40; k++) shape = turnSlice(shape, Math.floor(r() * 3), r() < 0.5 ? -1 : 1, 1 + Math.floor(r() * 3));
  return Array.from({ length: 54 }, (_, id) => stickerCorners(shape, id));
}
// カメラから見たキューブの姿勢
const viewOf = (yaw: number, pitch: number): Pose => {
  const [cy, sy, cp, sp] = [Math.cos(yaw), Math.sin(yaw), Math.cos(pitch), Math.sin(pitch)];
  return { R: [cy, 0, sy, sp * sy, cp, -sp * cy, -cp * sy, sp, cp * cy], t: [0.2, -0.3, 9] };
};
// ずれた貼り方で写る四隅（見えているものだけ）
function shoot(cube: Vec3[][], off: ArrayLike<number>, yaw: number, pitch: number, noise: () => number) {
  const { R, t } = viewOf(yaw, pitch);
  const turn = (v: Vec3): Vec3 => [0, 3, 6].map((k) => R[k] * v[0] + R[k + 1] * v[1] + R[k + 2] * v[2]) as Vec3;
  return cube.flatMap((q, id) => {
    const at = (w: number[]) => [0, 1, 2].map((k) => w.reduce((v, x, i) => v + x * q[i][k], 0)) as Vec3;
    const mid = at([0.25, 0.25, 0.25, 0.25]);
    const right = at([-1, 1, 0, 0]).map((v) => v / MARKER_SIDE);
    const down = at([-1, 0, 0, 1]).map((v) => v / MARKER_SIDE);
    // 面の外の向き = マスの真ん中のいちばん大きい成分
    const n = turn(mid.map((v) => (Math.abs(v) > 1.4 ? Math.sign(v) : 0)) as Vec3);
    const c = turn(mid).map((v, k) => v + t[k]);
    if (-(n[0] * c[0] + n[1] * c[1] + n[2] * c[2]) / Math.hypot(...c) < 0.35) return [];
    const [dx, dy, th] = [off[id * 3], off[id * 3 + 1], off[id * 3 + 2]];
    const corners = [[-H, -H], [H, -H], [H, H], [-H, H]].flatMap(([a, b]) => {
      const u = dx + Math.cos(th) * a - Math.sin(th) * b;
      const v = dy + Math.sin(th) * a + Math.cos(th) * b;
      const p = turn([0, 1, 2].map((k) => mid[k] + u * right[k] + v * down[k]) as Vec3).map((x, k) => x + t[k]);
      return [cam.cx + (cam.f * p[0]) / p[2] + noise(), cam.cy + (cam.f * p[1]) / p[2] + noise()];
    });
    return [{ id, corners, side: Math.hypot(corners[2] - corners[0], corners[3] - corners[1]) }];
  });
}
function offsets(seed: number, sd: number, turn: number): Float64Array {
  const r = rng(seed);
  return Float64Array.from({ length: 162 }, (_, i) => (r() * 2 - 1) * (i % 3 === 2 ? turn : sd));
}
// 横に 1 周 + 上と下から
function show(cube: Vec3[][], off: ArrayLike<number>): LearnFrame[] {
  const r = rng(9);
  const noise = () => (r() - 0.5) * 0.6;
  return Array.from({ length: 240 }, (_, i) => ({ t: i * 100, cam, markers: shoot(cube, off, (i / 240) * Math.PI * 6, 0.75 * Math.sin((i / 240) * Math.PI * 2 + 0.3), noise) }));
}
const learn = (frames: LearnFrame[]) => {
  const g = learnPlacement(frames, 5);
  let s = g.next();
  while (!s.done) s = g.next();
  return s.value;
};

describe("シールの貼った位置", () => {
  it("まっすぐ貼ってあれば直さない（同じ配列のまま）", () => {
    const ms = [{ id: 3, corners: [0, 0, 10, 0, 10, 10, 0, 10] }];
    expect(straightenAll(ms, null)).toBe(ms);
    expect(straightenAll(ms, noPlacement())[0]).toBe(ms[0]);
  });

  // 同じ数を native/detect の PlacementTests でも確かめる（Swift と JS が同じ直し方をすること）
  it("四隅の直し方", () => {
    const c = straighten([100, 100, 140, 104, 138, 146, 97, 141], 0.1, -0.2, 0.15);
    const want = [92.037, 114.843, 132.456, 113.091, 136.036, 154.797, 95.617, 156.549]; // 別の式（印の座標の行列）で計算した値;
    c.forEach((v, i) => expect(v).toBeCloseTo(want[i], 2));
  });

  const small = offsets(7, 0.16, 0.2); // 縦横に最大 3mm・傾き最大 11°
  small.set([0.27, 0.27, 0], 31 * 3); // 充電の穴を避けて、センターを端に寄せた
  const r = rng(11);
  const cases: [string, Float64Array][] = [
    ["少し傾けて", small],
    ["全部 45° に", small.map((v, i) => (i % 3 === 2 ? v + Math.PI / 4 : v))],
    ["90° ずつ回して", small.map((v, i) => (i % 3 === 2 ? v + (Math.floor(r() * 4) * Math.PI) / 2 : v))],
    ["ばらばらの角度で", small.map((v, i) => (i % 3 === 2 ? r() * 2 * Math.PI : v))],
  ];
  for (const [name, off] of cases)
    it(`${name}貼って崩したキューブから、ずれと角度を覚えて、当てはめが全部のシールに合う`, () => {
      const cube = scrambled(4);
      const frames = show(cube, off);
      const got = new PlacementCollector();
      for (const f of frames) got.add(f);
      expect(got.ready).toBe(54);
      const l = learn(got.frames);
      expect(l.used).toBeGreaterThan(0.9);
      const err: number[] = [];
      for (let id = 0; id < 54; id++) {
        expect(l.seen[id]).toBeGreaterThanOrEqual(3);
        let [x, y, th] = l.placement.slice(id * 3, id * 3 + 3);
        let q = Math.round((th - off[id * 3 + 2]) / (Math.PI / 2));
        // センターだけは、どの 90° を正しい向きとしたかは決まらない。ほかは一周の違いだけ
        if (id % 9 !== 4) expect(((q % 4) + 4) % 4).toBe(0);
        for (th -= (q * Math.PI) / 2, q = ((q % 4) + 4) % 4; q > 0; q--) [x, y] = [y, -x];
        err.push(Math.hypot(x - off[id * 3], y - off[id * 3 + 1]));
        expect(Math.abs(th - off[id * 3 + 2])).toBeLessThan(0.06);
      }
      // 面ごとの平均のずれは姿勢に少し吸われるので、0 にはならない（1.5mm までは、直さなくても手順が崩れない大きさ）
      err.sort((p, q) => p - q);
      expect(err[27]).toBeLessThan(0.05);
      expect(err[53]).toBeLessThan(0.08);
      // 直した四隅は、向きも含めて、まっすぐ貼ったキューブが写る四隅とほぼ同じ（ライブは向きも使う。センターの向きは使わない）
      const straight = show(cube, noPlacement());
      const tracker = new LatticeTracker({ ...cam });
      frames.slice(0, 40).forEach((f, i) => {
        const ms = straightenAll(f.markers, l.placement);
        const out = tracker.step(f.t, ms, []);
        expect(out.outliers).toBe(0);
        expect(out.inliers).toBe(ms.length);
        for (const m of ms) {
          expect(out.sight).toContain(m.id);
          const w = straight[i].markers.find((x) => x.id === m.id);
          if (w && m.id % 9 !== 4) expect(Math.hypot(m.corners[0] - w.corners[0], m.corners[1] - w.corners[1])).toBeLessThan(0.3 * w.side);
        }
      });
    });

  it("揃ったキューブの本体の形から決めた姿勢があれば、面のシールがそろってずれていても、ずれが戻る", () => {
    const off = offsets(3, 0.04, 3);
    for (let id = 0; id < 54; id++) {
      const a = 1 + 2 * Math.floor(id / 9);
      off[id * 3] += 0.11 * Math.cos(a);
      off[id * 3 + 1] += 0.11 * Math.sin(a);
    }
    const cube = Array.from({ length: 54 }, (_, id) => stickerCorners(solvedShape(), id));
    const frames = show(cube, off);
    const worst = (fs: LearnFrame[]) => {
      const p = learn(fs).placement;
      return Math.max(...Array.from({ length: 54 }, (_, id) => (id % 9 === 4 ? 0 : Math.hypot(p[id * 3] - off[id * 3], p[id * 3 + 1] - off[id * 3 + 1]))));
    };
    expect(worst(frames)).toBeGreaterThan(0.08);
    expect(worst(frames.map((f, i) => ({ ...f, body: viewOf((i / 240) * Math.PI * 6, 0.75 * Math.sin((i / 240) * Math.PI * 2 + 0.3)) })))).toBeLessThan(0.03);
  });

  it("止まったまま・足りている ID ばかりのフレームは集めない", () => {
    const frames = show(scrambled(2), noPlacement());
    const got = new PlacementCollector();
    expect(got.add(frames[0])).toBe(true);
    for (let k = 1; k < 20; k++) expect(got.add({ ...frames[0], t: k * 200 })).toBe(false);
    for (const f of frames) got.add(f);
    expect(Math.min(...got.counts)).toBeGreaterThanOrEqual(LEARN_NEED);
    const n = got.frames.length;
    for (const f of frames) got.add({ ...f, t: f.t + 1e6 });
    expect(got.frames.length).toBe(n);
  });
});
