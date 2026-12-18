// 形の追跡の当てはめ（docs/roadmap.md の「追跡の作り直し」）: 1 フレームで読めたマーカー（ID つき）と ID の読めない四角から、キューブ全体の
// 傾き・場所（姿勢）と、回している層の角度を求める。キューブの模型（model.ts）の形を画像に写し、**読めたもの全部がいちばんよく合う形**を探す
// （佑樹さんの決め: 1 枚ずつ外すかを先に決めず、外れは結果として決まる）。合うかどうかは 1 枚ごとのずれを上限で打ち切った和で見る
// （打ち切った和がいちばん小さい形 = いちばん多くが合い、合うものはよりぴったりの形）。
// カメラの座標は画像処理の向き（x 右・y 下・z 奥）。姿勢はキューブの座標 → カメラ: Xc = R·X + t。DOM もカメラも知らない
import type { Vec3 } from "../../cube/model";
import { type ShapeState, type SliceAngles, rotateAxis, stickerCorners, stickerLayer, stickerNormal } from "./model";

export interface Camera {
  f: number; // 焦点距離（px）
  cx: number;
  cy: number;
}
export interface Pose {
  R: number[]; // 3×3 行優先
  t: Vec3;
}
export interface MarkerObs {
  id: number;
  corners: number[]; // x0,y0..x3,y3（印刷した左上・右上・右下・左下）
  side: number; // 辺の長さの平均（px）
}
export interface QuadObs {
  corners: number[]; // 向きの分からない四隅
  side: number;
}

// 回している層: 軸（キューブの座標の 0 = x・1 = y・2 = z）と、自由に回る層（−1・0・1）。残りの層は姿勢に付く（角度 0）
export interface TurnHyp {
  axis: number;
  free: number[];
}

export interface ShapeFit {
  pose: Pose;
  turn: SliceAngles | null; // 回している途中の層（自由な層の角度。自由でない層は 0）
  hyp: TurnHyp | null;
  cost: number; // 打ち切ったずれの和（マーカー 1 枚 = 1 まで）
  inliers: number[]; // 合ったマーカー（観測の番号）
  outliers: number[];
  quadHits: number; // 合った ID なしの四角
  err: number; // 合ったマーカーの四隅のずれの二乗平均（px）
}

export interface FitOptions {
  tol: number; // 合うとみなす四隅のずれ（マーカーの辺に対する割合）
  tolMin: number; // その下限（px）
  quadWeight: number; // ID なしの四角 1 つの重み（マーカー 1 枚 = 1）
  iterations: number;
}
export const DEFAULT_FIT: FitOptions = { tol: 0.2, tolMin: 3, quadWeight: 0.5, iterations: 8 };

const mulRV = (R: number[], v: readonly number[]): Vec3 => [R[0] * v[0] + R[1] * v[1] + R[2] * v[2], R[3] * v[0] + R[4] * v[1] + R[5] * v[2], R[6] * v[0] + R[7] * v[1] + R[8] * v[2]];
export const mulRR = (a: number[], b: number[]): number[] => {
  const o = new Array(9).fill(0);
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) o[r * 3 + c] = a[r * 3] * b[c] + a[r * 3 + 1] * b[3 + c] + a[r * 3 + 2] * b[6 + c];
  return o;
};
const cross = (a: readonly number[], b: readonly number[]): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export function expRot(w: readonly number[]): number[] {
  const th = Math.hypot(w[0], w[1], w[2]);
  if (th < 1e-12) return [1, -w[2], w[1], w[2], 1, -w[0], -w[1], w[0], 1];
  const [x, y, z] = [w[0] / th, w[1] / th, w[2] / th];
  const c = Math.cos(th);
  const s = Math.sin(th);
  const v = 1 - c;
  return [c + x * x * v, x * y * v - z * s, x * z * v + y * s, y * x * v + z * s, c + y * y * v, y * z * v - x * s, z * x * v - y * s, z * y * v + x * s, c + z * z * v];
}
// 回転の間の角度（ラジアン）
export function rotDiff(a: number[], b: number[]): number {
  let tr = 0;
  for (let k = 0; k < 3; k++) tr += a[k] * b[k] + a[3 + k] * b[3 + k] + a[6 + k] * b[6 + k];
  return Math.acos(Math.max(-1, Math.min(1, (tr - 1) / 2)));
}
// 直交化（数値の誤差を溜めない）
export function orthonormal(R: number[]): number[] {
  const a = [R[0], R[3], R[6]];
  const b = [R[1], R[4], R[7]];
  const na = Math.hypot(a[0], a[1], a[2]);
  const x = a.map((v) => v / na);
  const d = x[0] * b[0] + x[1] * b[1] + x[2] * b[2];
  const y0 = b.map((v, k) => v - d * x[k]);
  const ny = Math.hypot(y0[0], y0[1], y0[2]);
  const y = y0.map((v) => v / ny);
  const z = cross(x, y);
  return [x[0], y[0], z[0], x[1], y[1], z[1], x[2], y[2], z[2]];
}

export function projectPt(cam: Camera, pose: Pose, X: readonly number[]): [number, number] | null {
  const c = mulRV(pose.R, X);
  const z = c[2] + pose.t[2];
  if (z < 0.5) return null;
  return [cam.cx + (cam.f * (c[0] + pose.t[0])) / z, cam.cy + (cam.f * (c[1] + pose.t[1])) / z];
}

// ステッカーがカメラを向いているか（法線とカメラへの向きの cos）
export function facingCos(pose: Pose, X: Vec3, n: Vec3): number {
  const c = mulRV(pose.R, X);
  const p = [c[0] + pose.t[0], c[1] + pose.t[1], c[2] + pose.t[2]];
  const nn = mulRV(pose.R, n);
  return -(nn[0] * p[0] + nn[1] * p[1] + nn[2] * p[2]) / Math.hypot(p[0], p[1], p[2]);
}

const WIDEN = [3, 2, 1.5];
const tolOf = (o: FitOptions, side: number) => Math.max(o.tolMin, o.tol * side);

// 1 枚のマーカーの四隅のずれ（二乗の平均、px²）
function markerErr2(cam: Camera, pose: Pose, X: Vec3[], m: MarkerObs): number {
  let s = 0;
  for (let k = 0; k < 4; k++) {
    const p = projectPt(cam, pose, X[k]);
    if (!p) return Infinity;
    s += (p[0] - m.corners[2 * k]) ** 2 + (p[1] - m.corners[2 * k + 1]) ** 2;
  }
  return s / 4;
}

// マーカーに当てるステッカーの四隅。センターのキャップは実物では向きが決まらない（貼った向き・回り方が模型とずれる）ので、
// センターだけ 4 通りの向きのうちいちばん合うもの
function markerPts(cam: Camera, pose: Pose, s: ShapeState, turn: SliceAngles | null, m: MarkerObs): Vec3[] {
  const X = stickerCorners(s, m.id, turn);
  if (m.id % 9 !== 4) return X;
  let best = X;
  let bd = markerErr2(cam, pose, X, m);
  for (let r = 1; r < 4; r++) {
    const Y = [0, 1, 2, 3].map((k) => X[(k + r) % 4]);
    const d = markerErr2(cam, pose, Y, m);
    if (d < bd) {
      bd = d;
      best = Y;
    }
  }
  return best;
}

const turnOf = (hyp: TurnHyp | null, th: number[]): SliceAngles | null => {
  if (!hyp) return null;
  const angle: [number, number, number] = [0, 0, 0];
  hyp.free.forEach((l, k) => (angle[l + 1] = th[k]));
  return { axis: hyp.axis, angle };
};

// ID なしの四角を、写したステッカーの真ん中（カメラを向いていて、ID で合ったもののないもの）のいちばん近いものに当てる
function quadMatches(cam: Camera, pose: Pose, s: ShapeState, turn: SliceAngles | null, quads: QuadObs[], taken: Set<number>, o: FitOptions): { q: number; id: number; d2: number; tol: number }[] {
  if (!quads.length) return [];
  const pts: { id: number; p: [number, number] }[] = [];
  for (let id = 0; id < 54; id++) {
    if (taken.has(id)) continue;
    let n = stickerNormal(s, id);
    const R0 = stickerCorners(s, id, turn);
    const c: Vec3 = [(R0[0][0] + R0[2][0]) / 2, (R0[0][1] + R0[2][1]) / 2, (R0[0][2] + R0[2][2]) / 2];
    if (turn) {
      const th = turn.angle[stickerLayer(s, id, turn.axis) + 1];
      if (th) n = rotateAxis(turn.axis, th, n);
    }
    if (facingCos(pose, c, n) < 0.1) continue;
    const p = projectPt(cam, pose, c);
    if (p) pts.push({ id, p });
  }
  const out: { q: number; id: number; d2: number; tol: number }[] = [];
  quads.forEach((qd, q) => {
    const cx = (qd.corners[0] + qd.corners[2] + qd.corners[4] + qd.corners[6]) / 4;
    const cy = (qd.corners[1] + qd.corners[3] + qd.corners[5] + qd.corners[7]) / 4;
    let best = -1;
    let bd = Infinity;
    for (let k = 0; k < pts.length; k++) {
      const d = (pts[k].p[0] - cx) ** 2 + (pts[k].p[1] - cy) ** 2;
      if (d < bd) {
        bd = d;
        best = k;
      }
    }
    const tol = tolOf(o, qd.side) * 1.5;
    if (best >= 0 && bd < tol * tol) out.push({ q, id: pts[best].id, d2: bd, tol });
  });
  return out;
}

// 形（姿勢と自由な層の角度）の打ち切ったずれの和
export function shapeCost(cam: Camera, pose: Pose, s: ShapeState, turn: SliceAngles | null, markers: MarkerObs[], quads: QuadObs[], o: FitOptions = DEFAULT_FIT): { cost: number; inliers: number[]; outliers: number[]; quadHits: number; err: number } {
  let cost = 0;
  const inliers: number[] = [];
  const outliers: number[] = [];
  let e2 = 0;
  const taken = new Set<number>();
  markers.forEach((m, i) => {
    const tol = tolOf(o, m.side);
    const d2 = markerErr2(cam, pose, markerPts(cam, pose, s, turn, m), m);
    const r = Math.min(1, d2 / (tol * tol));
    cost += r;
    if (r < 1) {
      inliers.push(i);
      e2 += d2;
      taken.add(m.id);
    } else outliers.push(i);
  });
  // ID なしの四角は、合えばずれの分だけ、合わなければ重み分（ID のマーカーと同じ打ち切り）
  const qm = quadMatches(cam, pose, s, turn, quads, taken, o);
  cost += o.quadWeight * (quads.length - qm.length);
  for (const x of qm) cost += o.quadWeight * Math.min(1, x.d2 / (x.tol * x.tol));
  return { cost, inliers, outliers, quadHits: qm.length, err: inliers.length ? Math.sqrt(e2 / inliers.length) : 0 };
}

// 連立一次方程式（小さい密な対称行列）
function solve(A: number[][], b: number[]): number[] | null {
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

// 姿勢と自由な層の角度を、合うマーカー（打ち切りの内側）と当たった ID なしの四角で合わせ直す（ガウス・ニュートン、毎回合うものを選び直す）。
// fixPose: 姿勢を動かさず角度だけ（角度の探し始め）
export function refineShape(
  cam: Camera,
  pose0: Pose,
  s: ShapeState,
  hyp: TurnHyp | null,
  th0: number[],
  markers: MarkerObs[],
  quads: QuadObs[],
  o: FitOptions = DEFAULT_FIT,
  fixPose = false,
): { pose: Pose; th: number[] } {
  let pose = { R: [...pose0.R], t: [...pose0.t] as Vec3 };
  const th = [...th0];
  const nf = hyp ? hyp.free.length : 0;
  const np = (fixPose ? 0 : 6) + nf;
  if (!np) return { pose, th };
  const e = hyp ? ([0, 1, 2].map((k) => (k === hyp.axis ? 1 : 0)) as Vec3) : ([0, 0, 0] as Vec3);
  for (let it = 0; it < o.iterations; it++) {
    // 始めは合うとみなす範囲を広げ、だんだん狭める（始めの形のずれがマーカーの辺の 2 割を超えていても引き寄せる）
    const wide = WIDEN[it] ?? 1;
    const turn = turnOf(hyp, th);
    const A = Array.from({ length: np }, () => new Array(np).fill(0));
    const b = new Array(np).fill(0);
    let used = 0;
    const addPoint = (X: Vec3, freeK: number, u: number, v: number, w: number) => {
      const a = mulRV(pose.R, X);
      const pc = [a[0] + pose.t[0], a[1] + pose.t[1], a[2] + pose.t[2]];
      const z = pc[2];
      if (z < 0.5) return;
      const pu = cam.cx + (cam.f * pc[0]) / z;
      const pv = cam.cy + (cam.f * pc[1]) / z;
      const du = [cam.f / z, 0, (-cam.f * pc[0]) / (z * z)];
      const dv = [0, cam.f / z, (-cam.f * pc[1]) / (z * z)];
      // dXc/dw = −[a]×、dXc/dt = I、dXc/dθ = R (e × X)
      const cols: Vec3[] = [];
      if (!fixPose) {
        cols.push([0, -a[2], a[1]], [a[2], 0, -a[0]], [-a[1], a[0], 0], [1, 0, 0], [0, 1, 0], [0, 0, 1]);
      }
      for (let k = 0; k < nf; k++) cols.push(k === freeK ? mulRV(pose.R, cross(e, X)) : [0, 0, 0]);
      const ju = cols.map((c) => du[0] * c[0] + du[1] * c[1] + du[2] * c[2]);
      const jv = cols.map((c) => dv[0] * c[0] + dv[1] * c[1] + dv[2] * c[2]);
      const ru = u - pu;
      const rv = v - pv;
      for (let i = 0; i < np; i++) {
        b[i] += w * (ju[i] * ru + jv[i] * rv);
        for (let j = 0; j < np; j++) A[i][j] += w * (ju[i] * ju[j] + jv[i] * jv[j]);
      }
      used++;
    };
    const taken = new Set<number>();
    for (const m of markers) {
      const X = markerPts(cam, pose, s, turn, m);
      const tol = tolOf(o, m.side) * wide;
      if (markerErr2(cam, pose, X, m) > tol * tol) continue;
      taken.add(m.id);
      const freeK = hyp ? hyp.free.indexOf(stickerLayer(s, m.id, hyp.axis)) : -1;
      for (let k = 0; k < 4; k++) addPoint(X[k], freeK, m.corners[2 * k], m.corners[2 * k + 1], 1);
    }
    for (const x of quadMatches(cam, pose, s, turn, quads, taken, o)) {
      const X = stickerCorners(s, x.id, turn);
      const c: Vec3 = [(X[0][0] + X[2][0]) / 2, (X[0][1] + X[2][1]) / 2, (X[0][2] + X[2][2]) / 2];
      const qd = quads[x.q];
      const freeK = hyp ? hyp.free.indexOf(stickerLayer(s, x.id, hyp.axis)) : -1;
      // 真ん中だけ（四隅は向きが分からない）。重みは 4 隅分の o.quadWeight
      addPoint(c, freeK, (qd.corners[0] + qd.corners[2] + qd.corners[4] + qd.corners[6]) / 4, (qd.corners[1] + qd.corners[3] + qd.corners[5] + qd.corners[7]) / 4, 4 * o.quadWeight);
    }
    if (!used) break;
    for (let i = 0; i < np; i++) A[i][i] *= 1.0001;
    for (let i = 0; i < np; i++) A[i][i] += 1e-6;
    const d = solve(A, b);
    if (!d) break;
    if (!fixPose) {
      pose = { R: orthonormal(mulRR(expRot([d[0], d[1], d[2]]), pose.R)), t: [pose.t[0] + d[3], pose.t[1] + d[4], pose.t[2] + d[5]] };
    }
    for (let k = 0; k < nf; k++) th[k] += d[(fixPose ? 0 : 6) + k];
    const step = Math.hypot(...d);
    if (step < 1e-4 && wide === 1) break;
  }
  return { pose, th };
}

// 自由な層 1 つの角度を、姿勢を止めたまま粗く探す（その層のマーカー・四角だけの打ち切ったずれの和）。around を中心に ±span
export function scanAngle(cam: Camera, pose: Pose, s: ShapeState, hyp: TurnHyp, k: number, th: number[], markers: MarkerObs[], quads: QuadObs[], around: number, span: number, step: number, o: FitOptions = DEFAULT_FIT): number {
  const layer = hyp.free[k];
  const mk = markers.filter((m) => stickerLayer(s, m.id, hyp.axis) === layer);
  let best = around;
  let bc = Infinity;
  const tt = [...th];
  for (let a = around - span; a <= around + span + 1e-9; a += step) {
    tt[k] = a;
    const turn = turnOf(hyp, tt);
    let c = 0;
    for (const m of mk) {
      const tol = tolOf(o, m.side);
      c += Math.min(1, markerErr2(cam, pose, markerPts(cam, pose, s, turn, m), m) / (tol * tol));
    }
    if (quads.length) {
      // 四角はこの層のステッカーに当たったものだけ数える（ほかの層は角度で変わらない）
      const qm = quadMatches(cam, pose, s, turn, quads, new Set(mk.map((m) => m.id)), o).filter((x) => stickerLayer(s, x.id, hyp.axis) === layer);
      c -= o.quadWeight * qm.reduce((acc, x) => acc + (1 - Math.min(1, x.d2 / (x.tol * x.tol))), 0);
    }
    if (c < bc - 1e-9 || (Math.abs(c - bc) < 1e-9 && Math.abs(a - around) < Math.abs(best - around))) {
      bc = c;
      best = a;
    }
  }
  return best;
}

export const turnAngles = turnOf;

// 1 枚のマーカーの四隅から、そのマーカーが角度 0 の層にいるとしたときのキューブの姿勢（平面の射影変換を分解）。向きの分からない
// ずれ（平面を斜めから見たときの 2 通り）は片方だけ
export function poseFromMarker(cam: Camera, s: ShapeState, m: MarkerObs): Pose | null {
  const X = stickerCorners(s, m.id);
  // マーカーの平面の座標: 原点 = 真ん中、u = 左上 → 右上、v = 左上 → 左下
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
  const dst = [0, 1, 2, 3].map((k) => [(m.corners[2 * k] - cam.cx) / cam.f, (m.corners[2 * k + 1] - cam.cy) / cam.f]);
  const H = homography(src, dst);
  if (!H) return null;
  const h1 = [H[0], H[3], H[6]];
  const h2 = [H[1], H[4], H[7]];
  const h3 = [H[2], H[5], H[8]];
  let lam = 2 / (Math.hypot(h1[0], h1[1], h1[2]) + Math.hypot(h2[0], h2[1], h2[2]));
  if (h3[2] * lam < 0) lam = -lam;
  const r1 = h1.map((v) => v * lam);
  const r2 = h2.map((v) => v * lam);
  const Rp = orthonormal([r1[0], r2[0], 0, r1[1], r2[1], 0, r1[2], r2[2], 0]);
  const tp: Vec3 = [h3[0] * lam, h3[1] * lam, h3[2] * lam];
  // 平面の座標軸（u, v, u×v）→ キューブの座標の行列 B（列が U, V, U×V）: キューブ → カメラ = Rp · Bᵀ
  const W = cross(U, V);
  const Bt = [U[0], U[1], U[2], V[0], V[1], V[2], W[0], W[1], W[2]];
  const R = mulRR(Rp, Bt);
  const Rc = mulRV(R, c);
  return { R, t: [tp[0] - Rc[0], tp[1] - Rc[1], tp[2] - Rc[2]] };
}

// 4 点の射影変換（DLT、h33 = 1）
function homography(src: number[][], dst: number[][]): number[] | null {
  const A: number[][] = [];
  const b: number[] = [];
  for (let k = 0; k < 4; k++) {
    const [x, y] = src[k];
    const [u, v] = dst[k];
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]);
    b.push(u);
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y]);
    b.push(v);
  }
  const h = solve(A, b);
  return h ? [...h, 1] : null;
}
