// シールの貼った位置を覚える（src/track/shape/placement.ts）: 貼り方のずれ・傾きを付けたキューブを描いた四隅から、ずれが戻ること
import { describe, expect, it } from "vitest";
import type { LearnFrame } from "../src/track/shape/placement";
import { LEARN_NEED, PlacementCollector, learnPlacement, noPlacement, straighten, straightenAll } from "../src/track/shape/placement";
import { LatticeTracker, SLOTS } from "../src/track/shape/lattice";
import { MARKER_SIDE } from "../src/track/shape/model";
import { COLDIR, NORMAL, ROWDIR, type Vec3 } from "../src/cube/model";

const rng = (s: number) => () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
const cam = { f: 1000, cx: 360, cy: 640 };
const H = MARKER_SIDE / 2;

// 崩した状態: 同じ種類（角・辺・センター）のマスの間で ID を入れ替え、貼る向きも 90° 単位でばらばらに
function scrambled(seed: number) {
  const r = rng(seed);
  const at = new Int32Array(54);
  for (const kind of [0, 1, 2]) {
    const slots = SLOTS.map((_, i) => i).filter((i) => SLOTS[i].kind === kind);
    const free = [...slots];
    for (const id of slots) at[id] = kind === 2 ? id : free.splice(Math.floor(r() * free.length), 1)[0];
  }
  return Array.from(at, (slot, id) => ({ id, slot, q: Math.floor(r() * 4) }));
}
// ずれた貼り方で写る四隅（見えているものだけ）
function shoot(cube: ReturnType<typeof scrambled>, off: Float64Array, yaw: number, pitch: number, noise: () => number) {
  const [cy, sy, cp, sp] = [Math.cos(yaw), Math.sin(yaw), Math.cos(pitch), Math.sin(pitch)];
  const turn = (v: Vec3): Vec3 => {
    const a = [cy * v[0] + sy * v[2], v[1], -sy * v[0] + cy * v[2]];
    return [a[0], cp * a[1] - sp * a[2], sp * a[1] + cp * a[2]];
  };
  const t = [0.2, -0.3, 9];
  return cube.flatMap(({ id, slot, q }) => {
    const s = SLOTS[slot];
    const face = Math.floor(slot / 9);
    const n = turn(NORMAL[face]);
    const c = turn(s.c).map((v, k) => v + t[k]);
    if (-(n[0] * c[0] + n[1] * c[1] + n[2] * c[2]) / Math.hypot(...c) < 0.35) return [];
    const [dx, dy, th] = [off[id * 3], off[id * 3 + 1], off[id * 3 + 2]];
    const corners = [[-H, -H], [H, -H], [H, H], [-H, H]].flatMap(([a, b]) => {
      let u = dx + Math.cos(th) * a - Math.sin(th) * b;
      let v = dy + Math.sin(th) * a + Math.cos(th) * b;
      for (let k = 0; k < q; k++) [u, v] = [-v, u];
      const p = turn([0, 1, 2].map((k) => s.c[k] + u * COLDIR[face][k] + v * ROWDIR[face][k]) as Vec3).map((x, k) => x + t[k]);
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
function show(cube: ReturnType<typeof scrambled>, off: Float64Array): LearnFrame[] {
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

  it("崩したキューブでも、ずれと傾きを覚えて、当てはめが全部のシールに合う", () => {
    const cube = scrambled(4);
    const off = offsets(7, 0.16, 0.2); // 縦横に最大 3mm・傾き最大 11°
    off.set([0.27, 0.27, 0], 31 * 3); // 充電の穴を避けて、センターを端に寄せた
    const frames = show(cube, off);
    const got = new PlacementCollector();
    for (const f of frames) got.add(f);
    expect(got.ready).toBe(54);
    const l = learn(got.frames);
    expect(l.used).toBeGreaterThan(0.9);
    const err: number[] = [];
    for (let id = 0; id < 54; id++) {
      expect(l.seen[id]).toBeGreaterThanOrEqual(3);
      err.push(Math.hypot(l.placement[id * 3] - off[id * 3], l.placement[id * 3 + 1] - off[id * 3 + 1]));
      expect(Math.abs(l.placement[id * 3 + 2] - off[id * 3 + 2])).toBeLessThan(0.06);
    }
    // 面ごとの平均のずれは姿勢に少し吸われるので、0 にはならない（1.5mm までは、直さなくても手順が崩れない大きさ）
    err.sort((a, b) => a - b);
    expect(err[27]).toBeLessThan(0.05);
    expect(err[53]).toBeLessThan(0.08);
    const tracker = new LatticeTracker({ ...cam });
    for (const f of frames.slice(0, 40)) {
      const out = tracker.step(f.t, straightenAll(f.markers, l.placement), []);
      expect(out.outliers).toBe(0);
      expect(out.inliers).toBe(f.markers.length);
      for (const m of f.markers) expect(out.sight).toContain(m.id);
    }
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
