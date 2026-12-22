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

// マスを画像に写したもの（54 マス × 真ん中と四隅の 5 点）。回っていない層のマスは層の角度によらないので、角度だけ変えて何度も
// 合わせるとき（scanTurn）は 1 回だけ写して使い回す（数の計算は 1 マスずつ写すのと全く同じ）
export class SlotProj {
  ok = new Uint8Array(54); // 0 = 見えない・1 = 見える
  free = new Uint8Array(54);
  p = new Float64Array(54 * 10); // 真ん中 u,v・四隅 u,v（ステッカーの左上から）
}
const BASE_PTS: Vec3[][] = SLOTS.map((sl) => sl.corners[0]);
// which: 0 = 全部・1 = 回っている層のマスだけ・2 = 回っていない層のマスだけ
export function projectSlots(cam: Camera, pose: Pose, turn: LatticeTurn | null, P: SlotProj, which = 0): void {
  const R = pose.R;
  const t = pose.t;
  const cs = turn ? Math.cos(turn.angle) : 1;
  const sn = turn ? Math.sin(turn.angle) : 0;
  const rot = (v: Vec3): Vec3 => {
    // rotateAxis と同じ計算
    if (turn!.axis === 0) return [v[0], cs * v[1] - sn * v[2], sn * v[1] + cs * v[2]];
    if (turn!.axis === 1) return [cs * v[0] + sn * v[2], v[1], -sn * v[0] + cs * v[2]];
    return [cs * v[0] - sn * v[1], sn * v[0] + cs * v[1], v[2]];
  };
  const out = P.p;
  for (let s = 0; s < 54; s++) {
    const sl = SLOTS[s];
    const free = !!turn && sl.pos[turn.axis] === turn.layer;
    if ((which === 1 && !free) || (which === 2 && free)) continue;
    P.free[s] = free ? 1 : 0;
    const c = free ? rot(sl.c) : sl.c;
    const n = free ? rot(sl.n) : sl.n;
    // facingCos と同じ計算
    const p0 = R[0] * c[0] + R[1] * c[1] + R[2] * c[2] + t[0];
    const p1 = R[3] * c[0] + R[4] * c[1] + R[5] * c[2] + t[1];
    const p2 = R[6] * c[0] + R[7] * c[1] + R[8] * c[2] + t[2];
    const n0 = R[0] * n[0] + R[1] * n[1] + R[2] * n[2];
    const n1 = R[3] * n[0] + R[4] * n[1] + R[5] * n[2];
    const n2 = R[6] * n[0] + R[7] * n[1] + R[8] * n[2];
    P.ok[s] = 0;
    if (-(n0 * p0 + n1 * p1 + n2 * p2) / Math.hypot(p0, p1, p2) < 0.05) continue;
    const o = s * 10;
    // projectPt と同じ計算
    if (!proj1(cam, R, t, c, out, o)) continue;
    const bp = BASE_PTS[s];
    let ok = true;
    for (let k = 0; k < 4 && ok; k++) ok = proj1(cam, R, t, free ? rot(bp[k]) : bp[k], out, o + 2 + 2 * k);
    if (ok) P.ok[s] = 1;
  }
}
function proj1(cam: Camera, R: number[], t: Vec3, X: readonly number[], out: Float64Array, o: number): boolean {
  const c0 = R[0] * X[0] + R[1] * X[1] + R[2] * X[2];
  const c1 = R[3] * X[0] + R[4] * X[1] + R[5] * X[2];
  const c2 = R[6] * X[0] + R[7] * X[1] + R[8] * X[2];
  const z = c2 + t[2];
  if (z < 0.5) return false;
  out[o] = cam.cx + (cam.f * (c0 + t[0])) / z;
  out[o + 1] = cam.cy + (cam.f * (c1 + t[1])) / z;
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

// 姿勢と回っている層から、観測をマスに当てる（同じマスには 1 つだけ。ずれの小さい順に決める）。P を渡せばそれを写したものとして使う
export function matchLattice(cam: Camera, pose: Pose, turn: LatticeTurn | null, markers: MarkerObs[], quads: QuadObs[], o: FitOptions = DEFAULT_FIT, wide = 1, P?: SlotProj): LatticeMatch[] {
  if (!P) {
    P = new SlotProj();
    projectSlots(cam, pose, turn, P);
  }
  const pp = P.p;
  const cand: LatticeMatch[] = [];
  markers.forEach((m, i) => {
    const kind = markerKind(m.id);
    const tol = Math.max(o.tolMin, o.tol * m.side) * wide;
    const mx = (m.corners[0] + m.corners[4]) / 2;
    const my = (m.corners[1] + m.corners[5]) / 2;
    const lim = (m.side * 1.5 + tol) ** 2;
    const mc = m.corners;
    for (let s = 0; s < 54; s++) {
      if (!P!.ok[s] || SLOTS[s].kind !== kind) continue;
      const b = s * 10;
      if ((pp[b] - mx) ** 2 + (pp[b + 1] - my) ** 2 > lim) continue;
      let bd = Infinity;
      let br = 0;
      for (let r = 0; r < 4; r++) {
        let d = 0;
        for (let k = 0; k < 4; k++) {
          const j = b + 2 + 2 * ((k + r) % 4);
          d += (pp[j] - mc[2 * k]) ** 2 + (pp[j + 1] - mc[2 * k + 1]) ** 2;
        }
        if (d < bd) {
          bd = d;
          br = r;
        }
      }
      bd /= 4;
      if (bd < tol * tol) cand.push({ obs: i, slot: s, rot: br, d2: bd, tol, free: !!P!.free[s] });
    }
  });
  quads.forEach((q, i) => {
    const tol = Math.max(o.tolMin, o.tol * q.side) * wide;
    const qx = (q.corners[0] + q.corners[2] + q.corners[4] + q.corners[6]) / 4;
    const qy = (q.corners[1] + q.corners[3] + q.corners[5] + q.corners[7]) / 4;
    for (let s = 0; s < 54; s++) {
      if (!P!.ok[s]) continue;
      const d = (pp[s * 10] - qx) ** 2 + (pp[s * 10 + 1] - qy) ** 2;
      if (d < tol * tol) cand.push({ obs: markers.length + i, slot: s, rot: 0, d2: d, tol, free: !!P!.free[s] });
    }
  });
  cand.sort((a, b) => a.d2 / (a.tol * a.tol) - b.d2 / (b.tol * b.tol));
  const usedObs = new Set<number>();
  const usedSlot = new Set<number>();
  const out: LatticeMatch[] = [];
  for (const c of cand) {
    if (usedObs.has(c.obs) || usedSlot.has(c.slot)) continue;
    usedObs.add(c.obs);
    usedSlot.add(c.slot);
    out.push(c);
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
export function latticeCost(cam: Camera, pose: Pose, turn: LatticeTurn | null, markers: MarkerObs[], quads: QuadObs[], o: FitOptions = DEFAULT_FIT, P?: SlotProj): LatticeCost {
  const matches = matchLattice(cam, pose, turn, markers, quads, o, 1, P);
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
    // 正規方程式（A は対称なので上半分を足して写す。掛け算の順番は入れ替えても同じ値）
    const Af = new Float64Array(np * np);
    const b = new Array(np).fill(0);
    const R = pose.R;
    const t = pose.t;
    const cs = turn ? Math.cos(turn.angle) : 1;
    const sn = turn ? Math.sin(turn.angle) : 0;
    const ju = new Float64Array(7);
    const jv = new Float64Array(7);
    const addPoint = (X0: Vec3, free: boolean, u: number, v: number, w: number) => {
      let x0 = X0[0];
      let x1 = X0[1];
      let x2 = X0[2];
      if (free && turn) {
        // rotateAxis と同じ計算
        if (turn.axis === 0) [x1, x2] = [cs * X0[1] - sn * X0[2], sn * X0[1] + cs * X0[2]];
        else if (turn.axis === 1) [x0, x2] = [cs * X0[0] + sn * X0[2], -sn * X0[0] + cs * X0[2]];
        else [x0, x1] = [cs * X0[0] - sn * X0[1], sn * X0[0] + cs * X0[1]];
      }
      const a0 = R[0] * x0 + R[1] * x1 + R[2] * x2;
      const a1 = R[3] * x0 + R[4] * x1 + R[5] * x2;
      const a2 = R[6] * x0 + R[7] * x1 + R[8] * x2;
      const pc0 = a0 + t[0];
      const pc1 = a1 + t[1];
      const z = a2 + t[2];
      if (z < 0.5) return;
      const pu = cam.cx + (cam.f * pc0) / z;
      const pv = cam.cy + (cam.f * pc1) / z;
      const du0 = cam.f / z;
      const du1 = 0;
      const du2 = (-cam.f * pc0) / (z * z);
      const dv0 = 0;
      const dv1 = cam.f / z;
      const dv2 = (-cam.f * pc1) / (z * z);
      const col = (i: number, c0: number, c1: number, c2: number) => {
        ju[i] = du0 * c0 + du1 * c1 + du2 * c2;
        jv[i] = dv0 * c0 + dv1 * c1 + dv2 * c2;
      };
      col(0, 0, -a2, a1);
      col(1, a2, 0, -a0);
      col(2, -a1, a0, 0);
      col(3, 1, 0, 0);
      col(4, 0, 1, 0);
      col(5, 0, 0, 1);
      if (turn) {
        if (free) {
          // mulRV(pose.R, cross(e, X))
          const e0 = turn.axis === 0 ? 1 : 0;
          const e1 = turn.axis === 1 ? 1 : 0;
          const e2 = turn.axis === 2 ? 1 : 0;
          const k0 = e1 * x2 - e2 * x1;
          const k1 = e2 * x0 - e0 * x2;
          const k2 = e0 * x1 - e1 * x0;
          col(6, R[0] * k0 + R[1] * k1 + R[2] * k2, R[3] * k0 + R[4] * k1 + R[5] * k2, R[6] * k0 + R[7] * k1 + R[8] * k2);
        } else col(6, 0, 0, 0);
      }
      const ru = u - pu;
      const rv = v - pv;
      for (let i = 0; i < np; i++) {
        b[i] += w * (ju[i] * ru + jv[i] * rv);
        for (let j = i; j < np; j++) Af[i * np + j] += w * (ju[i] * ju[j] + jv[i] * jv[j]);
      }
    };
    for (const m of matches) {
      const sl = SLOTS[m.slot];
      if (m.obs < markers.length) {
        const mk = markers[m.obs];
        for (let k = 0; k < 4; k++) addPoint(sl.corners[m.rot][k], m.free, mk.corners[2 * k], mk.corners[2 * k + 1], 1);
      } else {
        const q = quads[m.obs - markers.length];
        addPoint(sl.c, m.free, (q.corners[0] + q.corners[2] + q.corners[4] + q.corners[6]) / 4, (q.corners[1] + q.corners[3] + q.corners[5] + q.corners[7]) / 4, 4 * o.quadWeight);
      }
    }
    const A = Array.from({ length: np }, (_, i) => Array.from({ length: np }, (_, j) => (i <= j ? Af[i * np + j] : Af[j * np + i])));
    for (let i = 0; i < np; i++) A[i][i] = A[i][i] * 1.0001 + 1e-6;
    const d = solveLin(A, b);
    if (!d) break;
    pose = { R: orthonormal(mulRR(expRot([d[0], d[1], d[2]]), pose.R)), t: [pose.t[0] + d[3], pose.t[1] + d[4], pose.t[2] + d[5]] };
    if (turn) turn.angle += d[6];
    if (Math.hypot(...d) < 1e-4 && wide === 1) break;
  }
  return { pose, turn };
}

function solveLin(A: number[][], b: number[]): number[] | null {
  const n = b.length;
  const M = A.map((r, i) => [...r, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    if (Math.abs(M[p][c]) < 1e-12) return null;
    [M[c], M[p]] = [M[p], M[c]];
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const k = M[r][c] / M[c][c];
      for (let j = c; j <= n; j++) M[r][j] -= k * M[c][j];
    }
  }
  return M.map((r, i) => r[n] / r[i]);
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

// 層の角度を粗く探す（姿勢は止めたまま）
function scanTurn(cam: Camera, pose: Pose, axis: number, layer: number, around: number, span: number, step: number, markers: MarkerObs[], quads: QuadObs[], o: FitOptions): number {
  let best = around;
  let bc = Infinity;
  // 回っていない層のマスは角度によらないので 1 回だけ写す
  const P = new SlotProj();
  projectSlots(cam, pose, { axis, layer, angle: 0 }, P, 2);
  for (let a = around - span; a <= around + span + 1e-9; a += step) {
    const turn = { axis, layer, angle: a };
    projectSlots(cam, pose, turn, P, 1);
    const c = latticeCost(cam, pose, turn, markers, quads, o, P).cost;
    if (c < bc - 1e-9 || (Math.abs(c - bc) < 1e-9 && Math.abs(a - around) < Math.abs(best - around))) {
      bc = c;
      best = a;
    }
  }
  return best;
}

// 姿勢 → カメラから見たマス（デコーダのカメラフレームの facelet 番号: +x 右・+y 上・+z カメラ側）。格子をいちばん近い 24 通りの向きにそろえる
export function cameraSlots(pose: Pose): Uint8Array {
  // 画像処理の向き（y 下・z 奥）→ デコーダのカメラフレーム（y 上・z 手前）
  const M = [pose.R[0], pose.R[1], pose.R[2], -pose.R[3], -pose.R[4], -pose.R[5], -pose.R[6], -pose.R[7], -pose.R[8]];
  let best = 0;
  let bt = -Infinity;
  ORIENTATIONS.forEach((Q, i) => {
    let tr = 0;
    for (let k = 0; k < 9; k++) tr += Q[k] * M[k];
    if (tr > bt) {
      bt = tr;
      best = i;
    }
  });
  const Q = ORIENTATIONS[best];
  return Uint8Array.from(SLOTS, (sl) => faceletAt(apply(Q, sl.pos), apply(Q, sl.n)));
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
};

// Swift の当てはめ（native/detect の Lattice.swift の LatticeOptions の既定）が JS の既定と違う所。読み取りの改善は Swift だけに入れるので
// （CLAUDE.md）、Swift の代わりを JS で作るとき（Refiner.simNative・NativeLive の当てはめ直し）と、Swift と同じ答えかを照らす材料
// （tests/debug/nativeLattice.debug.test.ts）はこれを渡す。3D 用の 2 つ目の当てはめ（四角あり）には入れない
export const SWIFT_LATTICE: Partial<LatticeOptions> = { holdBody: 0.6 };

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
const QUARTER = Math.PI / 2;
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
    for (const m of cost.matches) {
      if (m.obs >= markers.length) continue;
      if (m.free && !near) continue;
      // 回っている層の角度が 1/4 回転の倍数に近いときは、いちばん近いマス（当てたマスは回した後の位置なので、角度 0 のマスに当たっていれば
      // それが今の位置）
      sight[cam[m.slot]] = markers[m.obs].id;
    }
    out.sight = sight;
    return out;
  }

  private acquire(markers: MarkerObs[], quads: QuadObs[]): { pose: Pose; cost: LatticeCost } | null {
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
