// 格子の追跡（佑樹さんの設計メモの追跡そのもの）: 追跡はキューブ全体の傾き・場所と、回っている軸・その層の角度**だけ**を持つ。
// どのステッカーがどこにいるか（キューブの状態）は持たない。毎フレーム、3×3×3 の格子（54 マス）を画像に写し、読めたマーカーを
// 「同じ種類のマス（角・辺・センター。ID で決まる）のうちいちばん近いもの」に、ID の読めない四角を「いちばん近いマス」に当て、
// 全部がいちばんよく合う傾き・場所・層の角度を探す（打ち切った二乗の和）。格子は 1/4 回転で元と同じ形なので、層の角度は
// フレームのつながりで数える（240fps なら 1 フレームの動きは小さい）。
// 出すもの: 姿勢・回っている層と回し始めからの角度・そのフレームでどの ID がカメラから見てどのマスにいたか（読み）。
// 手順はこの読みと層の動きから探索で決める（読めない区間の探索）。DOM もカメラも知らない
import { type Vec3, COLDIR, NORMAL, ORIENTATIONS, ROWDIR, apply, faceletAt, faceletGeometry } from "../../cube/model";
import { type Camera, DEFAULT_FIT, type FitOptions, type MarkerObs, type Pose, type QuadObs, expRot, mulRR, orthonormal } from "./fit";
import { MARKER_SIDE } from "./model";

// マス（格子の facelet 番号）の真ん中・法線・マーカーの四隅（向き r: 左上がどの角か）・種類（0 角・1 辺・2 センター）
interface Slot {
  c: Vec3;
  n: Vec3;
  corners: Vec3[][];
  kind: number;
  pos: Vec3; // キュービーの位置（整数）
}
const kindOfCell = (cell: number) => (cell === 4 ? 2 : cell % 2 ? 1 : 0);
export const SLOTS: Slot[] = Array.from({ length: 54 }, (_, f) => {
  const g = faceletGeometry(f);
  const face = Math.floor(f / 9);
  const n = NORMAL[face];
  const c: Vec3 = [g.pos[0] + 0.5 * n[0], g.pos[1] + 0.5 * n[1], g.pos[2] + 0.5 * n[2]];
  const col = COLDIR[face];
  const row = ROWDIR[face];
  const h = MARKER_SIDE / 2;
  const at = (a: number, b: number): Vec3 => [c[0] + h * (a * col[0] + b * row[0]), c[1] + h * (a * col[1] + b * row[1]), c[2] + h * (a * col[2] + b * row[2])];
  const base = [at(-1, -1), at(1, -1), at(1, 1), at(-1, 1)];
  return { c, n, corners: [0, 1, 2, 3].map((r) => [0, 1, 2, 3].map((k) => base[(k + r) % 4])), kind: kindOfCell(f % 9), pos: g.pos };
});
export const markerKind = (id: number) => kindOfCell(id % 9);

// 回っている層: 軸（格子の座標）・回っている層（−1・0・1。残りの 2 層が姿勢に付く）・角度（ラジアン、軸の正の向きのまわりに右手）
export interface LatticeTurn {
  axis: number;
  layer: number;
  angle: number;
}

// マスの形を平たい表に（値は SLOTS と同じ。毎回の配列の取り出しをなくす）
const GEO_C = Float64Array.from(SLOTS.flatMap((sl) => sl.c));
const GEO_N = Float64Array.from(SLOTS.flatMap((sl) => sl.n));
const GEO_Q = Float64Array.from(SLOTS.flatMap((sl) => sl.corners.flat(2))); // ((s * 4 + r) * 4 + k) * 3 + i
const GEO_POS = Int8Array.from(SLOTS.flatMap((sl) => sl.pos));
const GEO_KIND = Uint8Array.from(SLOTS, (sl) => sl.kind);

// マスを画像に写したもの（54 マス × 真ん中と四隅の 5 点）。回っていない層のマスは層の角度によらないので、角度だけ変えて何度も
// 合わせるとき（scanTurn）は 1 回だけ写して使い回す（数の計算は 1 マスずつ写すのと全く同じ）
export class SlotProj {
  ok = new Uint8Array(54); // 0 = 見えない・1 = 見える・2 = 見えるが四隅はまだ（lazy のとき。使うときに slotCorners で写す）
  free = new Uint8Array(54);
  p = new Float64Array(54 * 10); // 真ん中 u,v・四隅 u,v（ステッカーの左上から）
  // 四隅を後で写すための、最後に写したときの姿勢と層
  R: number[] = [];
  t: Vec3 = [0, 0, 0];
  f = 0;
  cx = 0;
  cy = 0;
  axis = -1;
  cs = 1;
  sn = 0;
}
// which: 0 = 全部・1 = 回っている層のマスだけ・2 = 回っていない層のマスだけ（ほかのマスの ok は変えない）。
// lazy: 四隅は使うときまで写さない（ほとんどのマスは、合うマーカーが近くにないので使わない）
export function projectSlots(cam: Camera, pose: Pose, turn: LatticeTurn | null, P: SlotProj, which = 0, lazy = false): void {
  const R = pose.R;
  const t = pose.t;
  const cs = turn ? Math.cos(turn.angle) : 1;
  const sn = turn ? Math.sin(turn.angle) : 0;
  const axis = turn ? turn.axis : -1;
  const layer = turn ? turn.layer : 0;
  P.R = R;
  P.t = t;
  P.f = cam.f;
  P.cx = cam.cx;
  P.cy = cam.cy;
  P.axis = axis;
  P.cs = cs;
  P.sn = sn;
  const r0 = R[0], r1 = R[1], r2 = R[2], r3 = R[3], r4 = R[4], r5 = R[5], r6 = R[6], r7 = R[7], r8 = R[8];
  const t0 = t[0], t1 = t[1], t2 = t[2];
  const f = cam.f, cx = cam.cx, cy = cam.cy;
  const ok = P.ok;
  const out = P.p;
  // どのマスの点も格子の真ん中から 2.44 より近い。奥行きがそれより十分あれば、カメラに近すぎる（z < 0.5）点はないので後で写してよい
  const later = lazy && t2 > 3.2;
  for (let s = 0; s < 54; s++) {
    const i = s * 3;
    const free = axis >= 0 && GEO_POS[i + axis] === layer;
    if ((which === 1 && !free) || (which === 2 && free)) continue;
    P.free[s] = free ? 1 : 0;
    ok[s] = 0;
    let c0 = GEO_C[i], c1 = GEO_C[i + 1], c2 = GEO_C[i + 2];
    let m0 = GEO_N[i], m1 = GEO_N[i + 1], m2 = GEO_N[i + 2];
    if (free) {
      // rotateAxis と同じ計算
      let a: number;
      if (axis === 0) {
        a = cs * c1 - sn * c2; c2 = sn * c1 + cs * c2; c1 = a;
        a = cs * m1 - sn * m2; m2 = sn * m1 + cs * m2; m1 = a;
      } else if (axis === 1) {
        a = cs * c0 + sn * c2; c2 = -sn * c0 + cs * c2; c0 = a;
        a = cs * m0 + sn * m2; m2 = -sn * m0 + cs * m2; m0 = a;
      } else {
        a = cs * c0 - sn * c1; c1 = sn * c0 + cs * c1; c0 = a;
        a = cs * m0 - sn * m1; m1 = sn * m0 + cs * m1; m0 = a;
      }
    }
    // facingCos と同じ計算
    const p0 = r0 * c0 + r1 * c1 + r2 * c2 + t0;
    const p1 = r3 * c0 + r4 * c1 + r5 * c2 + t1;
    const p2 = r6 * c0 + r7 * c1 + r8 * c2 + t2;
    const dot = (r0 * m0 + r1 * m1 + r2 * m2) * p0 + (r3 * m0 + r4 * m1 + r5 * m2) * p1 + (r6 * m0 + r7 * m1 + r8 * m2) * p2;
    // 向き −dot / |p| が 0.05 より小さいマスは見えない。平方根は重いので、2 乗どうしで比べて際どいときだけ元の式で決める
    if (dot > 0) continue;
    const d2 = dot * dot;
    const lim = 0.0025 * (p0 * p0 + p1 * p1 + p2 * p2);
    if (d2 < lim * (1 - 1e-9)) continue;
    if (!(d2 > lim * (1 + 1e-9)) && -dot / Math.hypot(p0, p1, p2) < 0.05) continue;
    // projectPt と同じ計算
    if (p2 < 0.5) continue;
    out[s * 10] = cx + (f * p0) / p2;
    out[s * 10 + 1] = cy + (f * p1) / p2;
    if (later) ok[s] = 2;
    else if (slotCorners(P, s)) ok[s] = 1;
  }
}
// マスの四隅を写す（どれかがカメラに近すぎれば false）
function slotCorners(P: SlotProj, s: number): boolean {
  const { R, t, f, cx, cy, axis, cs, sn } = P;
  const out = P.p;
  const free = P.free[s] === 1;
  for (let k = 0; k < 4; k++) {
    const q = s * 48 + k * 3;
    let x0 = GEO_Q[q], x1 = GEO_Q[q + 1], x2 = GEO_Q[q + 2];
    if (free) {
      let a: number;
      if (axis === 0) {
        a = cs * x1 - sn * x2; x2 = sn * x1 + cs * x2; x1 = a;
      } else if (axis === 1) {
        a = cs * x0 + sn * x2; x2 = -sn * x0 + cs * x2; x0 = a;
      } else {
        a = cs * x0 - sn * x1; x1 = sn * x0 + cs * x1; x0 = a;
      }
    }
    const z = R[6] * x0 + R[7] * x1 + R[8] * x2 + t[2];
    if (z < 0.5) return false;
    const o = s * 10 + 2 + 2 * k;
    out[o] = cx + (f * (R[0] * x0 + R[1] * x1 + R[2] * x2 + t[0])) / z;
    out[o + 1] = cy + (f * (R[3] * x0 + R[4] * x1 + R[5] * x2 + t[1])) / z;
  }
  return true;
}

export interface LatticeMatch {
  obs: number; // 観測の番号（マーカーは 0..、四角は markers.length + 番号）
  slot: number;
  rot: number;
  d2: number; // 四隅のずれの二乗平均（四角は真ん中のずれの二乗）
  tol: number;
  free: boolean;
}

// 当てた候補の並び（使い回す）。ずれの小さい順（同じなら観測・マスの番号の順）に入れておく
class MatchList {
  n = 0;
  key = new Float64Array(256); // ずれ² / 許すずれ²
  d2 = new Float64Array(256);
  tol = new Float64Array(256);
  at = new Int32Array(256); // 観測 × 256 + マス × 4 + 向き（並びの 2 番目の順でもある）
  add(key: number, d2: number, tol: number, at: number): void {
    if (this.n === this.key.length) this.grow();
    const K = this.key, D = this.d2, T = this.tol, A = this.at;
    let j = this.n++;
    // 数十個なので挿入で並べる
    while (j > 0 && (key < K[j - 1] || (key === K[j - 1] && at < A[j - 1]))) {
      K[j] = K[j - 1];
      D[j] = D[j - 1];
      T[j] = T[j - 1];
      A[j] = A[j - 1];
      j--;
    }
    K[j] = key;
    D[j] = d2;
    T[j] = tol;
    A[j] = at;
  }
  private grow(): void {
    const g = (a: Float64Array) => {
      const b = new Float64Array(a.length * 2);
      b.set(a);
      return b;
    };
    this.key = g(this.key);
    this.d2 = g(this.d2);
    this.tol = g(this.tol);
    const at = new Int32Array(this.at.length * 2);
    at.set(this.at);
    this.at = at;
  }
}
const sq = (x: number) => x * x;

// マスの番号の一覧（小さい順）: 0 = 全部・1 + 軸 * 3 + (層 + 1) = その層のマス
const SLOT_SETS: Uint8Array[] = Array.from({ length: 10 }, (_, n) => Uint8Array.from(SLOTS.map((_, s) => s).filter((s) => !n || SLOTS[s].pos[Math.floor((n - 1) / 3)] === ((n - 1) % 3) - 1)));
// 写したマスに合いそうな観測を out に並べる（set: SLOT_SETS の番号）
function collect(P: SlotProj, markers: MarkerObs[], quads: QuadObs[], o: FitOptions, wide: number, out: MatchList, set = 0): void {
  const pp = P.p;
  const ok = P.ok;
  const list = SLOT_SETS[set];
  out.n = 0;
  for (let i = 0; i < markers.length; i++) {
    const m = markers[i];
    const kind = markerKind(m.id);
    const tol = Math.max(o.tolMin, o.tol * m.side) * wide;
    const tol2 = tol * tol;
    const mc = m.corners;
    const mx = (mc[0] + mc[4]) / 2;
    const my = (mc[1] + mc[5]) / 2;
    const lim = sq(m.side * 1.5 + tol);
    for (let n = 0; n < list.length; n++) {
      const s = list[n];
      if (!ok[s] || GEO_KIND[s] !== kind) continue;
      const b = s * 10;
      if (sq(pp[b] - mx) + sq(pp[b + 1] - my) > lim) continue;
      if (ok[s] === 2) {
        slotCorners(P, s);
        ok[s] = 1;
      }
      // 四隅のずれ² の合計がいちばん小さい向き。許すずれ（4 tol²）か今までの最小に届いた向きは途中でやめる
      let bd = tol2 * 4;
      let br = -1;
      for (let r = 0; r < 4; r++) {
        let d = 0;
        for (let k = 0; k < 4 && d < bd; k++) {
          const j = b + 2 + 2 * ((k + r) & 3);
          d += sq(pp[j] - mc[2 * k]) + sq(pp[j + 1] - mc[2 * k + 1]);
        }
        if (d < bd) {
          bd = d;
          br = r;
        }
      }
      if (br >= 0) out.add(bd / 4 / tol2, bd / 4, tol, i * 256 + s * 4 + br);
    }
  }
  for (let i = 0; i < quads.length; i++) {
    const q = quads[i];
    const tol = Math.max(o.tolMin, o.tol * q.side) * wide;
    const tol2 = tol * tol;
    const qx = (q.corners[0] + q.corners[2] + q.corners[4] + q.corners[6]) / 4;
    const qy = (q.corners[1] + q.corners[3] + q.corners[5] + q.corners[7]) / 4;
    for (let n = 0; n < list.length; n++) {
      const s = list[n];
      if (!ok[s]) continue;
      const d = sq(pp[s * 10] - qx) + sq(pp[s * 10 + 1] - qy);
      if (d < tol2) out.add(d / tol2, d, tol, (markers.length + i) * 256 + s * 4);
    }
  }
}

// 作業場（フレームごと・候補ごとに作り直さない）
const PROJ = new SlotProj();
const CAND = new MatchList();
let usedObs = new Int32Array(64); // 使った回の番号 stamp と同じなら使った
const usedSlot = new Int32Array(54);
let stamp = 0;
function nextStamp(observations: number): void {
  if (usedObs.length < observations) usedObs = new Int32Array(observations * 2);
  if (++stamp > 2e9) {
    usedObs.fill(0);
    usedSlot.fill(0);
    stamp = 1;
  }
}
// 同じマス・同じ観測は 1 回だけ使う
function take(at: number): boolean {
  const obs = at >> 8;
  const slot = (at >> 2) & 63;
  if (usedObs[obs] === stamp || usedSlot[slot] === stamp) return false;
  usedObs[obs] = stamp;
  usedSlot[slot] = stamp;
  return true;
}

// 姿勢と回っている層から、観測をマスに当てる（同じマスには 1 つだけ。ずれの小さい順に決める）
export function matchLattice(cam: Camera, pose: Pose, turn: LatticeTurn | null, markers: MarkerObs[], quads: QuadObs[], o: FitOptions = DEFAULT_FIT, wide = 1): LatticeMatch[] {
  projectSlots(cam, pose, turn, PROJ, 0, true);
  collect(PROJ, markers, quads, o, wide, CAND);
  nextStamp(markers.length + quads.length);
  const out: LatticeMatch[] = [];
  for (let i = 0; i < CAND.n; i++) {
    const at = CAND.at[i];
    if (!take(at)) continue;
    const slot = (at >> 2) & 63;
    out.push({ obs: at >> 8, slot, rot: at & 3, d2: CAND.d2[i], tol: CAND.tol[i], free: PROJ.free[slot] === 1 });
  }
  return out;
}

export interface LatticeCost {
  cost: number; // 打ち切ったずれの和（合わなかったマーカーは 1、四角は重み quadWeight で「合った分を引く」）
  matches: LatticeMatch[];
  inliers: number; // 合ったマーカー
  quadHits: number;
  freeHits: number; // 回っている層で合ったマーカー・四角
  bodyHits: number;
}
export function latticeCost(cam: Camera, pose: Pose, turn: LatticeTurn | null, markers: MarkerObs[], quads: QuadObs[], o: FitOptions = DEFAULT_FIT): LatticeCost {
  const matches = matchLattice(cam, pose, turn, markers, quads, o);
  let cost = markers.length;
  let inliers = 0;
  let quadHits = 0;
  let freeHits = 0;
  for (const m of matches) {
    const r = m.d2 / (m.tol * m.tol);
    if (m.obs < markers.length) {
      cost += r - 1;
      inliers++;
    } else {
      cost -= o.quadWeight * (1 - r);
      quadHits++;
    }
    if (m.free) freeHits++;
  }
  return { cost, matches, inliers, quadHits, freeHits, bodyHits: matches.length - freeHits };
}

const WIDEN = [3, 2, 1.5];
const mulRV = (R: number[], v: readonly number[]): Vec3 => [R[0] * v[0] + R[1] * v[1] + R[2] * v[2], R[3] * v[0] + R[4] * v[1] + R[5] * v[2], R[6] * v[0] + R[7] * v[1] + R[8] * v[2]];
const cross = (a: readonly number[], b: readonly number[]): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

// 姿勢と層の角度を合わせる（当てるマスを毎回決め直すガウス・ニュートン）
export function refineLattice(cam: Camera, pose0: Pose, turn0: LatticeTurn | null, markers: MarkerObs[], quads: QuadObs[], o: FitOptions = DEFAULT_FIT): { pose: Pose; turn: LatticeTurn | null } {
  let pose = { R: [...pose0.R], t: [...pose0.t] as Vec3 };
  const turn = turn0 ? { ...turn0 } : null;
  const np = 6 + (turn ? 1 : 0);
  for (let it = 0; it < o.iterations; it++) {
    const wide = WIDEN[it] ?? 1;
    const matches = matchLattice(cam, pose, turn, markers, quads, o, wide);
    if (!matches.length) break;
    // 正規方程式（上の三角だけ）。点の左右・上下のずれ ru・rv の、傾き 3・場所 3・層の角度 1 についての傾き u・v のうち、
    // いつも 0 の所（u4・v3）は掛けずに飛ばす
    const R = pose.R;
    const t = pose.t;
    const r0 = R[0], r1 = R[1], r2 = R[2], r3 = R[3], r4 = R[4], r5 = R[5], r6 = R[6], r7 = R[7], r8 = R[8];
    const cs = turn ? Math.cos(turn.angle) : 1;
    const sn = turn ? Math.sin(turn.angle) : 0;
    const axis = turn ? turn.axis : -1;
    const e0 = axis === 0 ? 1 : 0;
    const e1 = axis === 1 ? 1 : 0;
    const e2 = axis === 2 ? 1 : 0;
    let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
    let a00 = 0, a01 = 0, a02 = 0, a03 = 0, a04 = 0, a05 = 0, a06 = 0;
    let a11 = 0, a12 = 0, a13 = 0, a14 = 0, a15 = 0, a16 = 0, a22 = 0, a23 = 0, a24 = 0, a25 = 0, a26 = 0;
    let a33 = 0, a35 = 0, a36 = 0, a44 = 0, a45 = 0, a46 = 0, a55 = 0, a56 = 0, a66 = 0;
    for (const m of matches) {
      const isMarker = m.obs < markers.length;
      const uv = isMarker ? markers[m.obs].corners : quads[m.obs - markers.length].corners;
      const X = isMarker ? GEO_Q : GEO_C;
      const x = isMarker ? (m.slot * 4 + m.rot) * 12 : m.slot * 3;
      const w = isMarker ? 1 : 4 * o.quadWeight;
      const points = isMarker ? 4 : 1;
      for (let k = 0; k < points; k++) {
        let x0 = X[x + k * 3], x1 = X[x + k * 3 + 1], x2 = X[x + k * 3 + 2];
        if (m.free) {
          // rotateAxis と同じ計算
          let a: number;
          if (axis === 0) {
            a = cs * x1 - sn * x2; x2 = sn * x1 + cs * x2; x1 = a;
          } else if (axis === 1) {
            a = cs * x0 + sn * x2; x2 = -sn * x0 + cs * x2; x0 = a;
          } else {
            a = cs * x0 - sn * x1; x1 = sn * x0 + cs * x1; x0 = a;
          }
        }
        const p0 = r0 * x0 + r1 * x1 + r2 * x2;
        const p1 = r3 * x0 + r4 * x1 + r5 * x2;
        const p2 = r6 * x0 + r7 * x1 + r8 * x2;
        const pc0 = p0 + t[0];
        const pc1 = p1 + t[1];
        const z = p2 + t[2];
        if (z < 0.5) continue;
        const u = isMarker ? uv[2 * k] : (uv[0] + uv[2] + uv[4] + uv[6]) / 4;
        const v = isMarker ? uv[2 * k + 1] : (uv[1] + uv[3] + uv[5] + uv[7]) / 4;
        const ru = u - (cam.cx + (cam.f * pc0) / z);
        const rv = v - (cam.cy + (cam.f * pc1) / z);
        const s = cam.f / z;
        const u5 = (-cam.f * pc0) / (z * z);
        const v5 = (-cam.f * pc1) / (z * z);
        const u0 = u5 * p1, v0 = v5 * p1 - s * p2;
        const u1 = s * p2 - u5 * p0, v1 = -(v5 * p0);
        const u2 = -(s * p1), v2 = s * p0;
        b0 += w * (u0 * ru + v0 * rv);
        b1 += w * (u1 * ru + v1 * rv);
        b2 += w * (u2 * ru + v2 * rv);
        b3 += w * (s * ru);
        b4 += w * (s * rv);
        b5 += w * (u5 * ru + v5 * rv);
        a00 += w * (u0 * u0 + v0 * v0);
        a01 += w * (u0 * u1 + v0 * v1);
        a02 += w * (u0 * u2 + v0 * v2);
        a03 += w * (u0 * s);
        a04 += w * (v0 * s);
        a05 += w * (u0 * u5 + v0 * v5);
        a11 += w * (u1 * u1 + v1 * v1);
        a12 += w * (u1 * u2 + v1 * v2);
        a13 += w * (u1 * s);
        a14 += w * (v1 * s);
        a15 += w * (u1 * u5 + v1 * v5);
        a22 += w * (u2 * u2 + v2 * v2);
        a23 += w * (u2 * s);
        a24 += w * (v2 * s);
        a25 += w * (u2 * u5 + v2 * v5);
        a33 += w * (s * s);
        a35 += w * (s * u5);
        a44 += w * (s * s);
        a45 += w * (s * v5);
        a55 += w * (u5 * u5 + v5 * v5);
        if (m.free) {
          // mulRV(pose.R, cross(e, X))
          const k0 = e1 * x2 - e2 * x1;
          const k1 = e2 * x0 - e0 * x2;
          const k2 = e0 * x1 - e1 * x0;
          const c0 = r0 * k0 + r1 * k1 + r2 * k2;
          const c1 = r3 * k0 + r4 * k1 + r5 * k2;
          const c2 = r6 * k0 + r7 * k1 + r8 * k2;
          const u6 = s * c0 + u5 * c2, v6 = s * c1 + v5 * c2;
          b6 += w * (u6 * ru + v6 * rv);
          a06 += w * (u0 * u6 + v0 * v6);
          a16 += w * (u1 * u6 + v1 * v6);
          a26 += w * (u2 * u6 + v2 * v6);
          a36 += w * (s * u6);
          a46 += w * (s * v6);
          a56 += w * (u5 * u6 + v5 * v6);
          a66 += w * (u6 * u6 + v6 * v6);
        }
      }
    }
    const A = [
      [a00, a01, a02, a03, a04, a05, a06],
      [a01, a11, a12, a13, a14, a15, a16],
      [a02, a12, a22, a23, a24, a25, a26],
      [a03, a13, a23, a33, 0, a35, a36],
      [a04, a14, a24, 0, a44, a45, a46],
      [a05, a15, a25, a35, a45, a55, a56],
      [a06, a16, a26, a36, a46, a56, a66],
    ];
    const rhs = [b0, b1, b2, b3, b4, b5, b6];
    for (let i = 0; i < np; i++) {
      A[i][i] = A[i][i] * 1.0001 + 1e-6;
      A[i][np] = rhs[i];
    }
    const d = solveRows(A, np);
    if (!d) break;
    pose = { R: orthonormal(mulRR(expRot([d[0], d[1], d[2]]), pose.R)), t: [pose.t[0] + d[3], pose.t[1] + d[4], pose.t[2] + d[5]] };
    if (turn) turn.angle += d[6];
    if (Math.hypot(...d) < 1e-4 && wide === 1) break;
  }
  return { pose, turn };
}

function solveLin(A: number[][], b: number[]): number[] | null {
  return solveRows(A.map((r, i) => [...r, b[i]]), b.length);
}
// 連立方程式（行ごとに n 個の係数と右辺。書きつぶす）
function solveRows(M: number[][], n: number): number[] | null {
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    const P = M[p];
    if (Math.abs(P[c]) < 1e-12) return null;
    M[p] = M[c];
    M[c] = P;
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const Q = M[r];
      const k = Q[c] / P[c];
      for (let j = c + 1; j <= n; j++) Q[j] -= k * P[j]; // 消した列（c まで）はもう読まない
    }
  }
  const out: number[] = [];
  for (let i = 0; i < n; i++) out.push(M[i][n] / M[i][i]);
  return out;
}

// 1 枚のマーカーを、その種類のマスの 1 つ（格子は 24 通りに回しても同じなので、種類ごとに 1 マスで足りる）に 4 通りの向きで置いた姿勢
const ANCHOR = [18, 19, 22]; // 正面の左上（角）・上の辺・センター
export function posesFromMarker(cam: Camera, m: MarkerObs): Pose[] {
  const out: Pose[] = [];
  const sl = SLOTS[ANCHOR[markerKind(m.id)]];
  for (let r = 0; r < 4; r++) {
    const p = planePose(cam, sl.corners[r], m.corners);
    if (p) out.push(p);
  }
  return out;
}

// 平面の 4 点（キューブの座標）とその画像の 4 点から姿勢（射影変換を分解）
function planePose(cam: Camera, X: Vec3[], uv: number[]): Pose | null {
  const c: Vec3 = [(X[0][0] + X[2][0]) / 2, (X[0][1] + X[2][1]) / 2, (X[0][2] + X[2][2]) / 2];
  const ux = [X[1][0] - X[0][0], X[1][1] - X[0][1], X[1][2] - X[0][2]];
  const vx = [X[3][0] - X[0][0], X[3][1] - X[0][1], X[3][2] - X[0][2]];
  const h = Math.hypot(ux[0], ux[1], ux[2]);
  const U = ux.map((v) => v / h);
  const V = vx.map((v) => v / h);
  const src = [
    [-h / 2, -h / 2],
    [h / 2, -h / 2],
    [h / 2, h / 2],
    [-h / 2, h / 2],
  ];
  const dst = [0, 1, 2, 3].map((k) => [(uv[2 * k] - cam.cx) / cam.f, (uv[2 * k + 1] - cam.cy) / cam.f]);
  const Am: number[][] = [];
  const bm: number[] = [];
  for (let k = 0; k < 4; k++) {
    const [x, y] = src[k];
    const [u, v] = dst[k];
    Am.push([x, y, 1, 0, 0, 0, -u * x, -u * y]);
    bm.push(u);
    Am.push([0, 0, 0, x, y, 1, -v * x, -v * y]);
    bm.push(v);
  }
  const hh = solveLin(Am, bm);
  if (!hh) return null;
  const H = [...hh, 1];
  const h1 = [H[0], H[3], H[6]];
  const h2 = [H[1], H[4], H[7]];
  const h3 = [H[2], H[5], H[8]];
  let lam = 2 / (Math.hypot(h1[0], h1[1], h1[2]) + Math.hypot(h2[0], h2[1], h2[2]));
  if (h3[2] * lam < 0) lam = -lam;
  const r1 = h1.map((v) => v * lam);
  const r2 = h2.map((v) => v * lam);
  const Rp = orthonormal([r1[0], r2[0], 0, r1[1], r2[1], 0, r1[2], r2[2], 0]);
  const tp: Vec3 = [h3[0] * lam, h3[1] * lam, h3[2] * lam];
  const W = cross(U, V);
  const Bt = [U[0], U[1], U[2], V[0], V[1], V[2], W[0], W[1], W[2]];
  const R = mulRR(Rp, Bt);
  const Rc = mulRV(R, c);
  return { R, t: [tp[0] - Rc[0], tp[1] - Rc[1], tp[2] - Rc[2]] };
}

// 層の角度を粗く探す（姿勢は止めたまま）。回っていないマスの候補はどの層のどの角度でも同じなので、姿勢ごとに 1 回だけ作る（prepareScan）
const SCAN = new SlotProj();
const BASE_CAND = new MatchList(); // 探し始めの姿勢で、どの層も回っていないときの候補
const STILL = new Int32Array(54 * 64); // BASE_CAND のうち、回っている層でないマスのもの（番号）
function prepareScan(cam: Camera, pose: Pose, markers: MarkerObs[], quads: QuadObs[], o: FitOptions): void {
  projectSlots(cam, pose, null, SCAN, 0, true);
  collect(SCAN, markers, quads, o, 1, BASE_CAND);
}
function scanTurn(cam: Camera, pose: Pose, axis: number, layer: number, around: number, span: number, step: number, markers: MarkerObs[], quads: QuadObs[], o: FitOptions): number {
  let best = around;
  let bc = Infinity;
  let ns = 0;
  const still = BASE_CAND.n > STILL.length ? new Int32Array(BASE_CAND.n) : STILL;
  for (let i = 0; i < BASE_CAND.n; i++) if (GEO_POS[((BASE_CAND.at[i] >> 2) & 63) * 3 + axis] !== layer) still[ns++] = i;
  const nm = markers.length;
  for (let a = around - span; a <= around + span + 1e-9; a += step) {
    projectSlots(cam, pose, { axis, layer, angle: a }, SCAN, 1, true);
    collect(SCAN, markers, quads, o, 1, CAND, 2 + axis * 3 + layer);
    // 2 つの並びを合わせながら決める（1 つに並べて順に決めるのと同じ）
    nextStamp(nm + quads.length);
    const SK = BASE_CAND.key, SA = BASE_CAND.at, FK = CAND.key, FA = CAND.at;
    const nf = CAND.n;
    let c = nm;
    let i = 0;
    let j = 0;
    while (i < ns || j < nf) {
      const si = still[i];
      const useStill = j >= nf || (i < ns && (SK[si] < FK[j] || (SK[si] === FK[j] && SA[si] < FA[j])));
      const key = useStill ? SK[si] : FK[j];
      const at = useStill ? SA[si] : FA[j];
      if (useStill) i++;
      else j++;
      if (!take(at)) continue;
      if (at >> 8 < nm) c += key - 1;
      else c -= o.quadWeight * (1 - key);
    }
    if (c < bc - 1e-9 || (Math.abs(c - bc) < 1e-9 && Math.abs(a - around) < Math.abs(best - around))) {
      bc = c;
      best = a;
    }
  }
  return best;
}

const QUARTER = Math.PI / 2;
// 軸のまわりに 90° を n 回まわしたときに、マスが行く先
const TURNED: Uint8Array[][] = [0, 1, 2].map((a) =>
  [0, 1, 2, 3].map((n) => {
    const R = expRot([0, 1, 2].map((i) => (i === a ? n * QUARTER : 0)) as Vec3).map(Math.round);
    return Uint8Array.from(SLOTS, (sl) => faceletAt(apply(R, sl.pos), apply(R, sl.n)));
  }),
);

// 姿勢 → カメラから見たマス（デコーダのカメラフレームの facelet 番号: +x 右・+y 上・+z カメラ側）。格子をいちばん近い 24 通りの向きにそろえる
// 返す表は向きごとに使い回す（書き換えない）
const SLOTS_AT = ORIENTATIONS.map((Q) => Uint8Array.from(SLOTS, (sl) => faceletAt(apply(Q, sl.pos), apply(Q, sl.n))));
export function cameraSlots(pose: Pose): Uint8Array {
  // 画像処理の向き（y 下・z 奥）→ デコーダのカメラフレーム（y 上・z 手前）
  const M = [pose.R[0], pose.R[1], pose.R[2], -pose.R[3], -pose.R[4], -pose.R[5], -pose.R[6], -pose.R[7], -pose.R[8]];
  let best = 0;
  let bt = -Infinity;
  for (let i = 0; i < ORIENTATIONS.length; i++) {
    const Q = ORIENTATIONS[i];
    let tr = 0;
    for (let k = 0; k < 9; k++) tr += Q[k] * M[k];
    if (tr > bt) {
      bt = tr;
      best = i;
    }
  }
  return SLOTS_AT[best];
}

export interface LatticeOptions {
  fit: FitOptions;
  freePenalty: number; // 回っている層があるとしたときに足す
  startPenalty: number; // 回っていない → 回し始めたとしたときに足す
  scanStep: number;
  minHits: number; // 姿勢を更新するのに要る合ったもの
  lostMs: number;
  endAngle: number; // 1/4 回転の倍数からこれ以内で、層が止まって見えたら回し終わり
  stopRate: number; // 層が止まったとみなす角度の変わり（ラジアン/ms）
  // 試し（0 = しない）: 見えているマーカーが全部 1 つの層にあるとき、体がこれ（度/ms）より速く回ったことになるなら、体は前のフレームの
  // 向きのまま、その層が回ったとする候補も比べる（カメラを向いた面を回すと、ほかの層のマーカーが写らず「キューブごと回った」と見るため）
  holdBody: number;
  holdPenalty: number; // そのとき、体が速く回ったとする候補に足す
  holdMin: number; // 合ったマーカーがこれより少なければ比べない（2〜3 枚だと層の向きが決まらず、ありえない回転を作る）
  // 回っている層の角度が 90° の倍数に近いとき、読めた ID を回した先のマスに入れる（false: 90° 近くまで回っても、回す前のマスに入れる）
  turnedSight: boolean;
}
export const DEFAULT_LATTICE: LatticeOptions = {
  fit: DEFAULT_FIT,
  freePenalty: 0.3,
  startPenalty: 0.5,
  scanStep: Math.PI / 36,
  minHits: 2,
  lostMs: 400,
  endAngle: (12 * Math.PI) / 180,
  stopRate: 0.004,
  holdBody: 0,
  holdPenalty: 1,
  holdMin: 4,
  turnedSight: false,
};

// Swift の当てはめ（native/detect の Lattice.swift の LatticeOptions の既定）が JS の既定と違う所。読み取りの改善は Swift だけに入れるので
// （CLAUDE.md）、Swift の代わりを JS で作るとき（Refiner.simNative・NativeLive の当てはめ直し）と、Swift と同じ答えかを照らす材料
// （tests/debug/nativeLattice.debug.test.ts）はこれを渡す。3D 用の 2 つ目の当てはめ（四角あり）には入れない
export const SWIFT_LATTICE: Partial<LatticeOptions> = { holdBody: 0.6, turnedSight: true };

// 1 フレームの結果
export interface LatticeOut {
  t: number;
  status: "track" | "coast" | "lost";
  pose: Pose | null;
  turn: LatticeTurn | null; // 角度は回し始めからの合計（1/4 回転をまたいで数える）
  turnStart: number; // 回し始めの時刻（回していなければ NaN）
  inliers: number;
  outliers: number;
  quadHits: number;
  freeHits: number;
  // カメラから見たマス（デコーダのカメラフレームの facelet 番号）ごとの、そのフレームで読めた ID（-1 = 読めない）。回っている層は、
  // 角度が 1/4 回転の倍数に近いときだけ（その位置のマスに）入れる
  sight: Int16Array | null;
  ended?: { axis: number; layer: number; quarters: number; start: number; end: number; cameraAxis: number }; // このフレームで回し終えた層
}

const HYPS: { axis: number; layer: number }[] = [0, 1, 2].flatMap((axis) => [-1, 0, 1].map((layer) => ({ axis, layer })));
// 格子は 1/4 回転で同じ形: 角度を −45°〜45° に
const wrapQ = (a: number) => a - QUARTER * Math.round(a / QUARTER);

export class LatticeTracker {
  pose: Pose | null = null;
  private turn: { axis: number; layer: number; base: number; angle: number; start: number } | null = null; // base: 1/4 回転を数えた分
  private lastSeen = -Infinity;
  private prev: { t: number; pose: Pose; angle: number } | null = null;
  private lastT = Number.NaN;
  private calm: { t: number; pose: Pose } | null = null; // holdBody: 体がゆっくりだった最後のフレームの姿勢（速く回り始める前）
  readonly options: LatticeOptions;
  constructor(readonly cam: Camera, options: Partial<LatticeOptions> = {}) {
    this.options = { ...DEFAULT_LATTICE, ...options };
  }

  step(t: number, markers: MarkerObs[], quads: QuadObs[]): LatticeOut {
    const o = this.options;
    const out: LatticeOut = { t, status: "lost", pose: null, turn: null, turnStart: Number.NaN, inliers: 0, outliers: 0, quadHits: 0, freeHits: 0, sight: null };
    const prevT = this.lastT;
    this.lastT = t;
    if (!this.pose || t - this.lastSeen > o.lostMs) {
      this.turn = null;
      this.prev = null;
      const c = this.acquire(markers, quads);
      if (!c) return out;
      this.pose = c.pose;
      this.lastSeen = t;
      return this.emit(out, c.pose, null, c.cost, markers);
    }
    // 予測（前の 2 フレームの動きを続ける）
    let pose0 = this.pose;
    if (this.prev && prevT - this.prev.t > 0 && prevT - this.prev.t < 100) {
      const k = (t - prevT) / (prevT - this.prev.t);
      const dR = mulRR(this.pose.R, transpose(this.prev.pose.R));
      const w = logRot(dR).map((x) => x * k);
      pose0 = { R: orthonormal(mulRR(expRot(w), this.pose.R)), t: this.pose.t.map((x, i) => x + (x - this.prev!.pose.t[i]) * k) as Vec3 };
    }
    type C = { pose: Pose; turn: LatticeTurn | null; cost: LatticeCost; score: number; fresh: boolean };
    const cands: C[] = [];
    const add = (turn: LatticeTurn | null, span: number, fresh: boolean) => {
      let t0 = turn;
      if (turn && span > 0) t0 = { ...turn, angle: scanTurn(this.cam, pose0, turn.axis, turn.layer, turn.angle, span, o.scanStep, markers, quads, o.fit) };
      const r = refineLattice(this.cam, pose0, t0, markers, quads, o.fit);
      const cost = latticeCost(this.cam, r.pose, r.turn, markers, quads, o.fit);
      // 回っている層には、回っている層にも残りにも合ったものが要る（片方だけなら姿勢が層に付いただけ）
      if (r.turn && (!cost.freeHits || !cost.bodyHits)) return;
      const score = cost.cost + (r.turn ? o.freePenalty + (fresh ? o.startPenalty : 0) : 0);
      cands.push({ pose: r.pose, turn: r.turn, cost, score, fresh });
    };
    prepareScan(this.cam, pose0, markers, quads, o.fit);
    add(null, 0, false);
    if (this.turn) add({ axis: this.turn.axis, layer: this.turn.layer, angle: this.turn.angle }, QUARTER / 2, false);
    for (const h of HYPS) {
      if (this.turn && h.axis === this.turn.axis && h.layer === this.turn.layer) continue;
      add({ ...h, angle: 0 }, QUARTER / 2, true);
    }
    if (o.holdBody > 0 && t > prevT) this.addHold(cands, t, t - prevT, markers, quads);
    let best = cands.reduce<C | null>((a, c) => (!a || c.score < a.score ? c : a), null);
    // 合うものが少ない: 1 枚ずつのマーカーから姿勢を出し直す
    if (!best || best.cost.inliers < Math.max(o.minHits, markers.length - best.cost.inliers)) {
      const c = this.acquire(markers, quads);
      if (c && (!best || c.cost.cost + o.startPenalty < best.score)) best = { pose: c.pose, turn: null, cost: c.cost, score: c.cost.cost, fresh: false };
    }
    if (!best || best.cost.inliers + o.fit.quadWeight * best.cost.quadHits < o.minHits) {
      out.status = "coast";
      out.pose = this.pose;
      return out;
    }
    // 層の角度をつなぐ（格子は 1/4 回転で同じ形なので、前の角度からの変わりを −45°〜45° にして足す）
    let ended: LatticeOut["ended"];
    const prevTurn = this.turn;
    if (best.turn && prevTurn && best.turn.axis === prevTurn.axis && best.turn.layer === prevTurn.layer) {
      const total = prevTurn.base + prevTurn.angle + wrapQ(best.turn.angle - prevTurn.angle);
      this.turn = { ...prevTurn, base: total - best.turn.angle, angle: best.turn.angle };
    } else {
      if (prevTurn) ended = this.endOf(prevTurn, prevT);
      this.turn = best.turn ? { axis: best.turn.axis, layer: best.turn.layer, base: 0, angle: best.turn.angle, start: t } : null;
    }
    // 回っている層が 1/4 回転の倍数で止まった: 回し終わり（次のフレームからは回していないとして探す）
    if (this.turn && this.prev && Math.abs(wrapQ(this.turn.angle)) < o.endAngle) {
      const total = this.turn.base + this.turn.angle;
      const rate = Math.abs(wrapQ(best.turn!.angle - this.prev.angle)) / Math.max(1, t - prevT);
      if (Math.abs(total) > QUARTER / 2 && rate < o.stopRate) {
        ended = this.endOf(this.turn, t);
        this.turn = null;
      }
    }
    if (o.holdBody > 0 && t > prevT && rotDeg(this.pose.R, best.pose.R) / (t - prevT) <= o.holdBody / 3) this.calm = { t, pose: best.pose };
    this.prev = { t, pose: best.pose, angle: best.turn ? best.turn.angle : 0 };
    this.pose = best.pose;
    this.lastSeen = t;
    out.ended = ended;
    return this.emit(out, best.pose, this.turn ? { axis: this.turn.axis, layer: this.turn.layer, angle: this.turn.base + this.turn.angle } : null, best.cost, markers, best.turn);
  }

  // holdBody: 回っていないとした候補（cands[0]）の合ったマーカーが 1 つの層にあり（外れ 1 枚まで）、体が速く回ったことになるなら、体の向きの
  // その層の軸のまわりの回りを層の回転に移した候補を足し、体が速く回ったことになる候補にはペナルティを足す
  private addHold(cands: { pose: Pose; turn: LatticeTurn | null; cost: LatticeCost; score: number; fresh: boolean }[], t: number, dt: number, markers: MarkerObs[], quads: QuadObs[]): void {
    const o = this.options;
    const c0 = cands[0];
    if (!c0 || c0.turn || !this.pose) return;
    if (rotDeg(this.pose.R, c0.pose.R) / dt <= o.holdBody) return;
    // 回し始めた層なら、体は速く回り始める前（ゆっくりだった最後のフレーム。150ms 以内）の向きのまま
    const fresh0 = !this.turn;
    const base = fresh0 && this.calm && t - this.calm.t < 150 ? this.calm.pose : this.pose;
    const D = mulRR(transpose(base.R), c0.pose.R);
    const hit = c0.cost.matches.filter((m) => m.obs < markers.length);
    if (hit.length < o.holdMin) return;
    for (let a = 0; a < 3; a++) {
      // 層を回している間は、その層のほかは比べない（別の軸に乗り換えると、回している途中の層の向きが飛ぶ）
      if (this.turn && this.turn.axis !== a) continue;
      // 合ったマーカーのうち層の外は 1 枚まで（案B と同じ）
      let layer = 0;
      for (const l of [-1, 1]) if (hit.filter((m) => SLOTS[m.slot].pos[a] === l).length >= hit.length - 1) layer = l;
      if (!layer || hit.filter((m) => SLOTS[m.slot].pos[a] === layer).length < o.holdMin - 1) continue;
      if (this.turn && this.turn.layer !== layer) continue;
      // 軸 a のまわりの回り φ を層へ: 体 = c0 · Rot_a(−φ)（cos・sin の成分から。Swift と 1 ビットまで同じにするため atan2 は使わない）
      const c = a === 0 ? D[4] : D[0];
      const s = a === 0 ? D[7] : a === 1 ? D[2] : D[3];
      const h = Math.hypot(c, s);
      if (!(h > 1e-9)) continue;
      const phi = s < 0 ? -Math.acos(c / h) : Math.acos(c / h);
      const cs = c / h;
      const sn = -s / h;
      const Ra = a === 0 ? [1, 0, 0, 0, cs, -sn, 0, sn, cs] : a === 1 ? [cs, 0, sn, 0, 1, 0, -sn, 0, cs] : [cs, -sn, 0, sn, cs, 0, 0, 0, 1];
      const pose: Pose = { R: orthonormal(mulRR(c0.pose.R, Ra)), t: c0.pose.t };
      const same = !!this.turn && this.turn.axis === a && this.turn.layer === layer;
      // 続けて回している層なら、体は回し始めの前の向きのままなので φ はその層の角度（1/4 回転のつなぎは step が数える）
      const turn: LatticeTurn = { axis: a, layer, angle: phi };
      const cost = latticeCost(this.cam, pose, turn, markers, quads, o.fit);
      if (!cost.freeHits) continue;
      // 体が速く回ったことになる候補（回っていないとしたものも、ほかの層が少し回ったとしたものも）にペナルティ
      for (const x of cands) if (rotDeg(this.pose.R, x.pose.R) / dt > o.holdBody) x.score += o.holdPenalty;
      cands.push({ pose, turn, cost, score: cost.cost + o.freePenalty + (same ? 0 : o.startPenalty), fresh: !same });
      return;
    }
  }

  private endOf(tr: { axis: number; layer: number; base: number; angle: number; start: number }, t: number): LatticeOut["ended"] {
    const quarters = Math.round((tr.base + tr.angle) / QUARTER);
    if (!quarters) return undefined;
    // 軸をカメラの向きで（デコーダのカメラフレームの軸 0 x 右・1 y 上・2 z 手前、符号つき 1..3 / −1..−3）
    const M = [this.pose!.R[0], this.pose!.R[1], this.pose!.R[2], -this.pose!.R[3], -this.pose!.R[4], -this.pose!.R[5], -this.pose!.R[6], -this.pose!.R[7], -this.pose!.R[8]];
    const a = [M[tr.axis], M[3 + tr.axis], M[6 + tr.axis]];
    let k = 0;
    for (let i = 1; i < 3; i++) if (Math.abs(a[i]) > Math.abs(a[k])) k = i;
    return { axis: tr.axis, layer: tr.layer, quarters, start: tr.start, end: t, cameraAxis: (k + 1) * Math.sign(a[k]) };
  }

  private emit(out: LatticeOut, pose: Pose, turn: LatticeTurn | null, cost: LatticeCost, markers: MarkerObs[], fitTurn: LatticeTurn | null = null): LatticeOut {
    out.status = "track";
    out.pose = pose;
    out.turn = turn;
    out.turnStart = this.turn ? this.turn.start : Number.NaN;
    out.inliers = cost.inliers;
    out.outliers = markers.length - cost.inliers;
    out.quadHits = cost.quadHits;
    out.freeHits = cost.freeHits;
    const cam = cameraSlots(pose);
    const sight = new Int16Array(54).fill(-1);
    const near = !fitTurn || Math.abs(wrapQ(fitTurn.angle)) < this.options.endAngle;
    const to = fitTurn && this.options.turnedSight ? TURNED[fitTurn.axis][Math.round(fitTurn.angle / QUARTER) & 3] : null;
    for (const m of cost.matches) {
      if (m.obs >= markers.length) continue;
      if (m.free && !near) continue;
      sight[cam[m.free && to ? to[m.slot] : m.slot]] = markers[m.obs].id;
    }
    out.sight = sight;
    return out;
  }

  /** 1 枚ずつのマーカーから姿勢を出し直す（前の姿勢を使わない。どの層も回っていないとする） */
  acquire(markers: MarkerObs[], quads: QuadObs[]): { pose: Pose; cost: LatticeCost } | null {
    const o = this.options;
    let best: { pose: Pose; cost: LatticeCost } | null = null;
    for (const m of markers) {
      for (const p0 of posesFromMarker(this.cam, m)) {
        const r = refineLattice(this.cam, p0, null, markers, quads, o.fit);
        const cost = latticeCost(this.cam, r.pose, null, markers, quads, o.fit);
        if (!best || cost.cost < best.cost.cost) best = { pose: r.pose, cost };
      }
      if (best && best.cost.inliers === markers.length) break;
    }
    if (!best || best.cost.inliers < o.minHits) return null;
    return best;
  }
}

function rotDeg(A: number[], B: number[]): number {
  let tr = 0;
  for (let k = 0; k < 9; k++) tr += A[k] * B[k];
  return (Math.acos(Math.max(-1, Math.min(1, (tr - 1) / 2))) * 180) / Math.PI;
}
function transpose(R: number[]): number[] {
  return [R[0], R[3], R[6], R[1], R[4], R[7], R[2], R[5], R[8]];
}
function logRot(R: number[]): number[] {
  const cos = Math.min(1, Math.max(-1, (R[0] + R[4] + R[8] - 1) / 2));
  const th = Math.acos(cos);
  if (th < 1e-9) return [0, 0, 0];
  const k = th / (2 * Math.sin(th));
  return [(R[7] - R[5]) * k, (R[2] - R[6]) * k, (R[3] - R[1]) * k];
}
export { mulRV as latticeMulRV };
