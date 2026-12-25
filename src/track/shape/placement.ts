// シールの貼り方のずれ: 小さいシールはマスの真ん中にまっすぐ貼れているとは限らない。ID ごとの、マスの真ん中からのずれと傾きを覚え、当てはめに
// 渡す前に、読めたマーカーの四隅を「真ん中にまっすぐ貼ってあったら写る所」へ直す（大きさを直す standardSize と同じ考え）。当てはめから後は
// ずれを知らない。DOM もカメラも知らない
import { COLDIR, NORMAL, ROWDIR } from "../../cube/model";
import type { Camera, MarkerObs, Pose } from "./fit";
import { LatticeTracker, SLOTS, SWIFT_LATTICE, markerKind } from "./lattice";
import { MARKER_SIDE } from "./model";

// 覚えるのは src/ui/PlaceLearn.tsx、端末に残すのは src/aruco/placed.ts、使うのは Swift（LiveDetector.placement。検出のすぐ後）と refine.ts（録画を JS で読むとき）
// ID ごとに 3 つ: 右へのずれ・下へのずれ（印刷の向き。マスの間隔 = 1）・時計回りの傾き（ラジアン）
export type Placement = Float64Array;
export const noPlacement = (): Placement => new Float64Array(54 * 3);

const H = MARKER_SIDE / 2;
const CORNERS = [[-H, -H], [H, -H], [H, H], [-H, H]];

// 読めた四隅 c（今のシールの大きさ）→ 真ん中にまっすぐ貼ってあったときの四隅
export function straighten(c: readonly number[], dx: number, dy: number, turn: number): number[] {
  const x = (c[0] + c[2] + c[4] + c[6]) / 4;
  const y = (c[1] + c[3] + c[5] + c[7]) / 4;
  // マスの間隔 1 つ分の、印刷の右・下の向き
  const k = 1 / (2 * MARKER_SIDE);
  const rx = (c[2] - c[0] + c[4] - c[6]) * k;
  const ry = (c[3] - c[1] + c[5] - c[7]) * k;
  const bx = (c[6] - c[0] + c[4] - c[2]) * k;
  const by = (c[7] - c[1] + c[5] - c[3]) * k;
  const cs = Math.cos(turn);
  const sn = Math.sin(turn);
  return CORNERS.flatMap(([px, py]) => {
    const u = cs * (px - dx) + sn * (py - dy);
    const v = -sn * (px - dx) + cs * (py - dy);
    return [x + rx * u + bx * v, y + ry * u + by * v];
  });
}
export function straightenAll<T extends { id: number; corners: number[] }>(ms: T[], p: ArrayLike<number> | null | undefined): T[] {
  if (!p) return ms;
  return ms.map((m) => {
    const o = m.id * 3;
    return p[o] || p[o + 1] || p[o + 2] ? { ...m, corners: straighten(m.corners, p[o], p[o + 1], p[o + 2]) } : m;
  });
}

// 姿勢 pose から見た、マーカー 1 枚のずれ [右, 下, 傾き]（いちばん近い、同じ種類のマスの真ん中から）。真横に近い面・遠すぎるものは null
export function offsetOf(cam: Camera, pose: Pose, m: MarkerObs, maxOff = 0.5): [number, number, number] | null {
  const R = pose.R;
  const t = pose.t;
  const kind = markerKind(m.id);
  let best: [number, number, number] | null = null;
  let bd = maxOff;
  for (let s = 0; s < 54; s++) {
    if (SLOTS[s].kind !== kind) continue;
    const face = Math.floor(s / 9);
    const c = SLOTS[s].c;
    const n = NORMAL[face];
    const w = [0, 1, 2].map((r) => R[r * 3] * n[0] + R[r * 3 + 1] * n[1] + R[r * 3 + 2] * n[2]); // カメラから見た法線
    const p = [0, 1, 2].map((r) => R[r * 3] * c[0] + R[r * 3 + 1] * c[1] + R[r * 3 + 2] * c[2] + t[r]);
    const d = w[0] * p[0] + w[1] * p[1] + w[2] * p[2];
    if (-d / Math.hypot(p[0], p[1], p[2]) < 0.4) continue;
    // 四隅を面の上に戻し、マスの列・行の向きの座標にする
    const ab: number[][] = [];
    for (let k = 0; k < 4; k++) {
      const v = [(m.corners[2 * k] - cam.cx) / cam.f, (m.corners[2 * k + 1] - cam.cy) / cam.f, 1];
      const l = d / (w[0] * v[0] + w[1] * v[1] + w[2] * v[2]);
      const q = [l * v[0] - p[0], l * v[1] - p[1], l * v[2] - p[2]];
      const X = [0, 1, 2].map((r) => R[r] * q[0] + R[3 + r] * q[1] + R[6 + r] * q[2]);
      ab.push([COLDIR[face], ROWDIR[face]].map((e) => X[0] * e[0] + X[1] * e[1] + X[2] * e[2]));
    }
    const a = (ab[0][0] + ab[1][0] + ab[2][0] + ab[3][0]) / 4;
    const b = (ab[0][1] + ab[1][1] + ab[2][1] + ab[3][1]) / 4;
    const off = Math.hypot(a, b);
    if (off >= bd) continue;
    bd = off;
    // 印刷の右の向き = 90° の何倍か + 傾き
    const phi = Math.atan2(ab[1][1] - ab[0][1] + ab[2][1] - ab[3][1], ab[1][0] - ab[0][0] + ab[2][0] - ab[3][0]);
    const q = Math.round(phi / (Math.PI / 2));
    const cs = [1, 0, -1, 0][q & 3];
    const sn = [0, 1, 0, -1][q & 3];
    best = [cs * a + sn * b, -sn * a + cs * b, phi - (q * Math.PI) / 2];
  }
  return best;
}

// 覚えるのに使うフレームを選ぶ: まだ足りない ID が写っていて、前に選んだときから間があき、キューブが動いたもの（同じ見え方ばかりにしない）
export const LEARN_NEED = 12; // ID ごとに集める枚数
const LEARN_GAP_MS = 100;
const LEARN_MIN_MARKERS = 5;
const LEARN_MOVE = 0.15; // シールの辺に対する、動いたとみなす長さ
export class PlacementCollector {
  readonly frames: LearnFrame[] = [];
  readonly counts = new Int32Array(54);
  private last: LearnFrame | null = null;
  /** 集め終わった枚数（ID ごとに LEARN_NEED 枚） */
  get ready(): number {
    return this.counts.reduce((n, c) => n + (c >= LEARN_NEED ? 1 : 0), 0);
  }
  add(f: LearnFrame): boolean {
    if (f.markers.length < LEARN_MIN_MARKERS || !f.markers.some((m) => this.counts[m.id] < LEARN_NEED)) return false;
    if (this.last && (f.t - this.last.t < LEARN_GAP_MS || !moved(this.last, f))) return false;
    this.last = f;
    this.frames.push(f);
    for (const m of f.markers) this.counts[m.id]++;
    return true;
  }
}
const moved = (a: LearnFrame, b: LearnFrame): boolean => {
  const was = new Map(a.markers.map((m) => [m.id, m]));
  return b.markers.some((m) => {
    const w = was.get(m.id);
    return !w || Math.hypot(m.corners[0] - w.corners[0], m.corners[1] - w.corners[1]) > LEARN_MOVE * m.side;
  });
};

export interface LearnFrame {
  t: number;
  cam: Camera;
  markers: MarkerObs[]; // 直していない四隅
}
export interface Learned {
  placement: Placement;
  seen: Int32Array; // ID ごとの、使えたフレームの数
  used: number; // 最後の回に、キューブがうまく当てはまったフレームの割合
}
const medianOf = (a: number[]): number => {
  a.sort((x, y) => x - y);
  return a.length & 1 ? a[a.length >> 1] : (a[a.length / 2 - 1] + a[a.length / 2]) / 2;
};

// 集めたフレームから、姿勢とずれを交互に決める（1 回ごとに yield する: 画面を塞がないように分けて進められる）。
// 層が回っている・読めたマーカーが少ないフレームは使わない
export function* learnPlacement(frames: LearnFrame[], rounds = 6, start: Placement | null = null): Generator<number, Learned> {
  const placement: Placement = start ? start.slice() : noPlacement();
  const seen = new Int32Array(54);
  let used = 0;
  for (let k = 0; k < rounds; k++) {
    const got: [number, number, number][][] = Array.from({ length: 54 }, () => []);
    // まだ直していない最初の 2 回は、ずれの大きいシールも姿勢に入るように広く合わせる
    const wide = k < 2 ? 0.45 : k < 4 ? 0.3 : 0.2;
    let tr: LatticeTracker | null = null;
    let i = 0;
    used = 0;
    for (const f of frames) {
      if (++i % 5 === 0) yield (k + i / frames.length) / rounds;
      tr ??= new LatticeTracker({ ...f.cam }, { ...SWIFT_LATTICE, fit: { tol: wide, tolMin: 3, quadWeight: 0.5, iterations: 8 } });
      Object.assign(tr.cam, f.cam);
      const ms = straightenAll(f.markers, placement);
      const out = tr.step(f.t, ms, []);
      if (out.status !== "track" || !out.pose || out.turn || out.inliers < 5 || out.outliers > 0.3 * ms.length) continue;
      used++;
      for (const m of ms) {
        const o = offsetOf(f.cam, out.pose, m);
        if (o) got[m.id].push(o);
      }
    }
    seen.fill(0);
    for (let id = 0; id < 54; id++) {
      const g = got[id];
      seen[id] = g.length;
      if (g.length < 3) continue;
      const [a, b, th] = [0, 1, 2].map((j) => medianOf(g.map((x) => x[j])));
      // 直した後に残ったずれ（直した向きから見たもの）を足す
      placement[id * 3] += a;
      placement[id * 3 + 1] += b;
      placement[id * 3 + 2] += th;
    }
  }
  return { placement, seen, used: used / Math.max(1, frames.length) };
}
