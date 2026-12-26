// シールの貼り方のずれ: 小さいシールはマスの真ん中にまっすぐ貼れているとは限らない。ID ごとの、マスの真ん中からのずれと傾きを覚え、当てはめに
// 渡す前に、読めたマーカーの四隅を「真ん中にまっすぐ貼ってあったら写る所」へ直す（大きさを直す standardSize と同じ考え）。当てはめから後は
// ずれを知らない。DOM もカメラも知らない
import { COLDIR, NORMAL, ROWDIR, apply } from "../../cube/model";
import type { Camera, MarkerObs, Pose } from "./fit";
import { LatticeTracker, SLOTS, SWIFT_LATTICE, markerKind } from "./lattice";
import { MARKER_SIDE, ROT24 } from "./model";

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

// ID のシールが同じ種類のマス s にあるときの、印刷の右の向き（マスの列の向きから時計回りに 90° の何倍か）。位置と面が決まれば、ピースの
// 向きは 1 つに決まる。センターは何倍か分からない（−1）
const QUARTER = new Int8Array(54 * 54).fill(-1);
const dot3 = (a: readonly number[], b: readonly number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const same3 = (a: readonly number[], b: readonly number[]) => a[0] === b[0] && a[1] === b[1] && a[2] === b[2];
for (let id = 0; id < 54; id++) {
  if (markerKind(id) === 2) continue;
  const f = Math.floor(id / 9);
  for (const r of ROT24) {
    const pos = apply(r, SLOTS[id].pos);
    const n = apply(r, NORMAL[f]);
    const s = SLOTS.findIndex((x) => same3(x.pos, pos) && same3(x.n, n));
    const right = apply(r, COLDIR[f]);
    const g = Math.floor(s / 9);
    QUARTER[id * 54 + s] = Math.round(Math.atan2(dot3(right, ROWDIR[g]), dot3(right, COLDIR[g])) / (Math.PI / 2)) & 3;
  }
}
// ずれ [右, 下, 傾き] を、90° の q 倍だけ回した向きから見たものに
const COS = [1, 0, -1, 0];
const SIN = [0, 1, 0, -1];
type Offset = [number, number, number];
const requarter = ([a, b, th]: Offset, q: number): Offset => [COS[q & 3] * a + SIN[q & 3] * b, -SIN[q & 3] * a + COS[q & 3] * b, th - (q * Math.PI) / 2];
const wrap = (th: number): number => th - 2 * Math.PI * Math.round(th / (2 * Math.PI));

// 姿勢 pose から見た、マーカー 1 枚のずれ [右, 下, 傾き]（いちばん近い、同じ種類のマスの真ん中から）。真横に近い面・遠すぎるものは null。
// 傾きは、そのシールが揃ったときの正しい向きから −180〜180°。センターは正しい向きが分からないので −45〜45°
export function offsetOf(cam: Camera, pose: Pose, m: MarkerObs, maxOff = 0.5): Offset | null {
  const R = pose.R;
  const t = pose.t;
  const kind = markerKind(m.id);
  let best: Offset | null = null;
  let bd = maxOff;
  for (let s = 0; s < 54; s++) {
    if (SLOTS[s].kind !== kind) continue;
    const face = Math.floor(s / 9);
    const c = SLOTS[s].c;
    const n = NORMAL[face];
    const w = [0, 1, 2].map((r) => R[r * 3] * n[0] + R[r * 3 + 1] * n[1] + R[r * 3 + 2] * n[2]); // カメラから見た法線
    const p = [0, 1, 2].map((r) => R[r * 3] * c[0] + R[r * 3 + 1] * c[1] + R[r * 3 + 2] * c[2] + t[r]);
    const d = dot3(w, p);
    if (-d / Math.hypot(p[0], p[1], p[2]) < 0.4) continue;
    // 四隅を面の上に戻し、マスの列・行の向きの座標にする
    const ab: number[][] = [];
    for (let k = 0; k < 4; k++) {
      const v = [(m.corners[2 * k] - cam.cx) / cam.f, (m.corners[2 * k + 1] - cam.cy) / cam.f, 1];
      const l = d / dot3(w, v);
      const q = [l * v[0] - p[0], l * v[1] - p[1], l * v[2] - p[2]];
      const X = [0, 1, 2].map((r) => R[r] * q[0] + R[3 + r] * q[1] + R[6 + r] * q[2]);
      ab.push([dot3(X, COLDIR[face]), dot3(X, ROWDIR[face])]);
    }
    const a = (ab[0][0] + ab[1][0] + ab[2][0] + ab[3][0]) / 4;
    const b = (ab[0][1] + ab[1][1] + ab[2][1] + ab[3][1]) / 4;
    const off = Math.hypot(a, b);
    if (off >= bd) continue;
    bd = off;
    const phi = Math.atan2(ab[1][1] - ab[0][1] + ab[2][1] - ab[3][1], ab[1][0] - ab[0][0] + ab[2][0] - ab[3][0]);
    best = requarter([a, b, phi], kind === 2 ? Math.round(phi / (Math.PI / 2)) : QUARTER[m.id * 54 + s]);
    best[2] = wrap(best[2]);
  }
  return best;
}

// 姿勢が分からなくても決まる、傾きのあたり（90° の倍数は分からないので −45〜45°）: 同じ面のとなりのシールの真ん中は、マスの列・行の向き
// （斜めのとなりなら 45°）にあるので、マーカーから見たとなりの向きの多数決で決める。違う面のシールは向きがばらばらになるので多数決で負ける
export function guessTurns(frames: LearnFrame[]): Placement {
  const BINS = 30;
  const votes = Array.from({ length: 54 }, () => new Float64Array(BINS));
  const k = 1 / (2 * MARKER_SIDE);
  const mid = (c: readonly number[]) => [(c[0] + c[2] + c[4] + c[6]) / 4, (c[1] + c[3] + c[5] + c[7]) / 4];
  for (const f of frames)
    for (const m of f.markers) {
      const c = m.corners;
      const [x, y] = mid(c);
      const rx = (c[2] - c[0] + c[4] - c[6]) * k;
      const ry = (c[3] - c[1] + c[5] - c[7]) * k;
      const bx = (c[6] - c[0] + c[4] - c[2]) * k;
      const by = (c[7] - c[1] + c[5] - c[3]) * k;
      const det = rx * by - ry * bx;
      if (!det) continue;
      for (const o of f.markers) {
        if (o === m) continue;
        const [ox, oy] = mid(o.corners);
        const u = (by * (ox - x) - bx * (oy - y)) / det;
        const v = (rx * (oy - y) - ry * (ox - x)) / det;
        const far = Math.hypot(u, v);
        if (far < 0.6 || far > 2.15 || (far > 1.65 && far < 1.8)) continue;
        const slant = far > 1.21 && far <= 1.65;
        const q = (((slant ? Math.PI / 4 : 0) - Math.atan2(v, u)) / (Math.PI / 2)) % 1; // 90° を 1 として
        votes[m.id][Math.floor((q < 0 ? q + 1 : q) * BINS) % BINS]++;
      }
    }
  const out = noPlacement();
  votes.forEach((h, id) => {
    const near = (b: number, r: number) => Array.from({ length: 2 * r + 1 }, (_, i) => h[(b + i - r + BINS) % BINS]);
    let bb = 0;
    let bn = 0;
    for (let b = 0; b < BINS; b++) {
      const n = near(b, 2).reduce((p, q) => p + q, 0);
      if (n > bn) [bb, bn] = [b, n];
    }
    if (!bn) return;
    const q = (bb + 0.5 + near(bb, 2).reduce((p, n, i) => p + n * (i - 2), 0) / bn) / BINS;
    out[id * 3 + 2] = ((q >= 0.5 ? q - 1 : q) * Math.PI) / 2;
  });
  return out;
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
  body?: Pose; // 揃ったキューブの本体の形（面の外側の四角）から決めた姿勢（native/detect の BodyEdge.swift）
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

// ずれの表 placement で直してから当てはめ、残ったずれを ID ごとに集める。層が回っている・読めたマーカーが少ないフレームは使わない
function* measure(frames: LearnFrame[], placement: Placement, wide: number): Generator<number, { got: Offset[][]; used: number; hits: number }> {
  const got: Offset[][] = Array.from({ length: 54 }, () => []);
  let tr: LatticeTracker | null = null;
  let used = 0;
  let hits = 0;
  let i = 0;
  for (const f of frames) {
    if (++i % 5 === 0) yield i / frames.length;
    tr ??= new LatticeTracker({ ...f.cam }, { ...SWIFT_LATTICE, fit: { tol: wide, tolMin: 3, quadWeight: 0.5, iterations: 8 } });
    Object.assign(tr.cam, f.cam);
    const ms = straightenAll(f.markers, placement);
    const out = tr.step(f.t, ms, []);
    if (out.status !== "track" || !out.pose || out.turn || out.inliers < 5 || out.outliers > 0.3 * ms.length) continue;
    used++;
    hits += out.inliers;
    for (const m of ms) {
      const o = offsetOf(f.cam, out.pose, m);
      if (o) got[m.id].push(o);
    }
  }
  return { got, used, hits };
}

// シールの並びから決めた姿勢は、1 つの面のシールがそろって同じ向きにずれていると、その分だけ傾くので、面ごとの共通のずれと回りは決めきれない。
// 本体の形から決めた姿勢（揃ったキューブなので、シール id はマス id にある）で測ったずれとの差を、面ごとに 1 つの動きにして足す
const BODY_NEED = 3; // シールごとのフレームの数
const BODY_IDS = 5; // 面ごとの、使えるシールの数
function anchorToBody(frames: LearnFrame[], placement: Placement): void {
  const got: Offset[][] = Array.from({ length: 54 }, () => []);
  for (const f of frames)
    for (const m of f.body ? f.markers : []) {
      const o = offsetOf(f.cam, f.body!, m);
      if (o && markerKind(m.id) !== 2) got[m.id].push([o[0] - placement[m.id * 3], o[1] - placement[m.id * 3 + 1], wrap(o[2] - placement[m.id * 3 + 2])]);
    }
  for (let f = 0; f < 6; f++) {
    const ids = [0, 1, 2, 3, 5, 6, 7, 8].map((k) => f * 9 + k).filter((id) => got[id].length >= BODY_NEED);
    if (ids.length < BODY_IDS) continue;
    const d = ids.map((id) => [0, 1, 2].map((j) => medianOf(got[id].map((x) => x[j]))));
    const at = ids.map((id) => [(id % 3) - 1, Math.floor((id % 9) / 3) - 1]); // 面の真ん中から見たマス（右・下）
    // 右・下・回り（時計回り）: 動きを仮に決めて、残りの真ん中の値を足していく
    let [x, y, a] = [0, 0, 0];
    for (let k = 0; k < 20; k++) {
      a += medianOf(d.flatMap(([u, v, w], i) => [w - a, w - a, ...(at[i][0] ? [(v - y) / at[i][0] - a] : []), ...(at[i][1] ? [-(u - x) / at[i][1] - a] : [])]));
      x += medianOf(d.map(([u], i) => u - x + a * at[i][1]));
      y += medianOf(d.map(([, v], i) => v - y - a * at[i][0]));
    }
    for (let k = 0; k < 9; k++) {
      const o = (f * 9 + k) * 3;
      placement[o] += x - a * (Math.floor(k / 3) - 1);
      placement[o + 1] += y + a * ((k % 3) - 1);
      placement[o + 2] = wrap(placement[o + 2] + a);
    }
  }
}

// 集めたフレームから、姿勢とずれを交互に決める（画面を塞がないように、少しずつ yield する。値は進み 0〜1）。最初は、まっすぐ貼ってあるとしたときと、
// となりのシールの向きから傾きのあたりを付けたとき（guessTurns）の、よく合う方から始める
export function* learnPlacement(frames: LearnFrame[], rounds = 6): Generator<number, Learned> {
  let placement = noPlacement();
  const seen = new Int32Array(54);
  let used = 0;
  // 最初の 2 回は、ずれの大きいシールも姿勢に入るように広く合わせる
  const wide = (k: number) => (k < 2 ? 0.45 : k < 4 ? 0.3 : 0.2);
  const run = function* (p: Placement, k: number, step: number) {
    const g = measure(frames, p, wide(k));
    let r = g.next();
    while (!r.done) {
      yield (step + r.value) / (rounds + 1);
      r = g.next();
    }
    return r.value;
  };
  const guess = guessTurns(frames);
  let now = yield* run(placement, 0, 0);
  const other = yield* run(guess, 0, 1);
  if (other.hits > now.hits) [placement, now] = [guess, other];
  for (let k = 0; ; k++) {
    seen.fill(0);
    used = now.used;
    for (let id = 0; id < 54; id++) {
      const g = now.got[id];
      seen[id] = g.length;
      if (g.length < 3) continue;
      // 傾きは一周するので、平均の向きからの差で真ん中の値を取る。センターは 90° ごとに同じなので、平均に近い向きから見たものにそろえる
      const n = markerKind(id) === 2 ? 4 : 1;
      const mean = Math.atan2(g.reduce((s, x) => s + Math.sin(n * x[2]), 0), g.reduce((s, x) => s + Math.cos(n * x[2]), 0)) / n;
      const near = n === 1 ? g : g.map((x) => requarter(x, Math.round((x[2] - mean) / (Math.PI / 2))));
      const th = mean + medianOf(near.map((x) => wrap(x[2] - mean)));
      const [a, b] = [0, 1].map((j) => medianOf(near.map((x) => x[j])));
      // 直した後に残ったずれに、前のずれ（残った傾きだけ回したもの）を足す
      const [cs, sn] = [Math.cos(th), Math.sin(th)];
      const o = id * 3;
      const [dx, dy] = [placement[o], placement[o + 1]];
      placement[o] = a + cs * dx - sn * dy;
      placement[o + 1] = b + sn * dx + cs * dy;
      placement[o + 2] = wrap(placement[o + 2] + th);
    }
    anchorToBody(frames, placement);
    if (k === rounds - 1) return { placement, seen, used: used / Math.max(1, frames.length) };
    now = yield* run(placement, k + 1, k + 2);
  }
}
