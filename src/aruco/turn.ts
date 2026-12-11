// 回転途中の形状認識: 層を回している途中（キューブが立方体の形でない）フレームでも、読めたマーカーをすべて使い、
// 回していない 2 層（本体）の姿勢と、回している層・その角度を求める。各マーカーの 3D の位置・向き（キューブの座標）も出す。
//
// 1. 本体: 組み立てた面（回している途中の層は格子に合わないので外れる: reconstructFaces）から PnP で姿勢を求める（estimatePose）
// 2. 各マーカーを、本体のマスの位置（射影）と向きで照らす。合うものは本体
// 3. 合わないマーカーを、6 つの外側の層 × 回す角度 θ の仮説で照らす: 層のマスを軸のまわりに θ 回した位置・向きに、
//    マーカーの中心と法線が合うか。いちばん合う層と θ を選ぶ（粗く探してから細かく）
// 形だけからは 90° ごとの区別がつかない（θ は -45°〜45°）。フレームをまたいで θ をつなぐと（unwrapTurn）、回した向きと量が分かる。
// DOM もカメラも知らない
import { dot3 as dot } from "../lib/util";
import { NORMAL, type Vec3 } from "../cube/model";
import { type Mat3, type Pt, cornerCenter, cornerPoints, fitHomography } from "../vision/homography";
import { type Pose, defaultFocal, estimatePose, latticePoint } from "../vision/pose";
import type { VisibleFace } from "./cube";
import { STANDARD_DESIGN, type StickerDesign } from "./design";
import type { Marker } from "./detect";

export interface TurnShape {
  axis: number; // 回している軸（カメラフレームに揃ったキューブの x 右・y 上・z 手前 = 0, 1, 2）
  layer: number; // 軸の正の側の層なら 1、負の側なら -1
  slot: number; // その層の外側の面（カメラフレームの面: 0 上 / 1 右 / 2 正面 / 3 下 / 4 左 / 5 背面）
  angle: number; // 軸の正の向きのまわりに右手で回した角度（ラジアン、-π/4〜π/4。90° ごとの区別はつかない）
  markers: number; // 回している層に合ったマーカーの数
  err: number; // 合ったマーカーの中心のずれの平均（マスの間隔に対する割合）
}

export interface PlacedMarker {
  id: number;
  sticker: number; // 合ったマス（回す前の位置。カメラフレームの面 slot * 9 + cell）
  center: Vec3; // キューブの座標（カメラフレームに揃ったキューブ、マス = 1、面は ±1.5）
  normal: Vec3;
  layer: boolean; // 回している層のマーカー
  err: number; // 予測した位置との中心のずれ（マスの間隔に対する割合）
}

export interface TurnResult {
  pose: Pose | null;
  turn: TurnShape | null;
  placed: PlacedMarker[];
  unexplained: number; // 本体にも回している層にも合わなかったマーカー
}

type V = number[];
const rotate = (R: number[], v: V): Vec3 => [R[0] * v[0] + R[1] * v[1] + R[2] * v[2], R[3] * v[0] + R[4] * v[1] + R[5] * v[2], R[6] * v[0] + R[7] * v[1] + R[8] * v[2]];
const rotateT = (R: number[], v: V): Vec3 => [R[0] * v[0] + R[3] * v[1] + R[6] * v[2], R[1] * v[0] + R[4] * v[1] + R[7] * v[2], R[2] * v[0] + R[5] * v[1] + R[8] * v[2]];

// 軸 axis（0, 1, 2）のまわりに θ（右手）
function axisRot(axis: number, th: number, v: V): Vec3 {
  const c = Math.cos(th);
  const s = Math.sin(th);
  if (axis === 0) return [v[0], c * v[1] - s * v[2], s * v[1] + c * v[2]];
  if (axis === 1) return [c * v[0] + s * v[2], v[1], -s * v[0] + c * v[2]];
  return [c * v[0] - s * v[1], s * v[0] + c * v[1], v[2]];
}

// 54 マスの中心と法線（カメラフレームに揃ったキューブの座標。slot は U R F D L B の並びの面）
const STICKERS: { pos: Vec3; normal: Vec3 }[] = Array.from({ length: 54 }, (_, i) => {
  const slot = Math.floor(i / 9);
  const cell = i % 9;
  return { pos: latticePoint(slot, (cell % 3) + 0.5, Math.floor(cell / 3) + 0.5), normal: NORMAL[slot] };
});

// ステッカーの辺（マスの間隔 = 1）: 16mm のステッカーを 19mm 間隔で貼ったとき
const STICKER_SIDE = 0.84;
// 各マスの中のマーカーの中心（ステッカーの中のマーカーの配置ごと。1 枚に 1 個）
const markerPoints = new Map<string, Vec3[][]>();
function pointsOf(design: StickerDesign): Vec3[][] {
  let pts = markerPoints.get(design.key);
  if (!pts) {
    pts = Array.from({ length: 54 }, (_, i) => {
      const slot = Math.floor(i / 9);
      const cell = i % 9;
      return design.at.map(([x, y]) => latticePoint(slot, (cell % 3) + 0.5 + (x - 0.5) * STICKER_SIDE, Math.floor(cell / 3) + 0.5 + (y - 0.5) * STICKER_SIDE));
    });
    markerPoints.set(design.key, pts);
  }
  return pts;
}

// マーカーの 4 隅の射影変換を分解した、マーカーの平面の外向きの法線（カメラフレーム、x 右・y 上・z 手前）
export function markerNormal(m: Marker, size: { width: number; height: number }, focal = defaultFocal(size.width, size.height)): Vec3 | null {
  const pts = cornerPoints(m.corners);
  const G = fitHomography(
    [
      [-0.5, -0.5],
      [0.5, -0.5],
      [0.5, 0.5],
      [-0.5, 0.5],
    ],
    pts,
  );
  if (!G) return null;
  const cx = size.width / 2;
  const cy = size.height / 2;
  const col = (k: number) => [(G[k] - cx * G[6 + k]) / focal, (G[3 + k] - cy * G[6 + k]) / focal, G[6 + k]];
  const sign = col(2)[2] < 0 ? -1 : 1;
  const flip = (v: V): Vec3 => [v[0] * sign, -v[1] * sign, -v[2] * sign];
  const unit = (v: V): Vec3 => {
    const n = Math.hypot(v[0], v[1], v[2]) || 1;
    return [v[0] / n, v[1] / n, v[2] / n];
  };
  const r1 = unit(flip(col(0)));
  const r2 = unit(flip(col(1)));
  let n = unit([r2[1] * r1[2] - r2[2] * r1[1], r2[2] * r1[0] - r2[0] * r1[2], r2[0] * r1[1] - r2[1] * r1[0]]);
  if (n[2] < 0) n = [-n[0], -n[1], -n[2]];
  return n;
}

const centerOf = (m: Marker): Pt => cornerCenter(m.corners);

export interface TurnOptions {
  design: StickerDesign; // ステッカーの中のマーカーの配置
  bodyTol: number; // 本体のマスとみなす中心のずれ（マスの間隔に対する割合）
  matchTol: number; // 回している層のマスと合うとみなすずれ
  gain: number; // 回したマスの方が、回していないマスよりこれだけ合うときだけ「回っている」と数える（軸の上のマスは回しても動かない）
  normalTol: number; // 法線の向きの一致（内積の下限）
  minAngle: number; // これより小さい角度は回していない（本体）とみなす（ラジアン）
  minGain: number; // 回しているとしたときのずれの合計が、回していないとしたときよりこれだけ小さいこと
  anchorTol: number; // 本体の姿勢を選ぶとき、マスに合うとみなすずれ（正しい姿勢ではずれが小さいので、bodyTol より厳しく）
  pairTol: number; // 回している層に合ったマーカーが 2 枚だけのとき、ずれの平均がこれ以下であること
  step?: number; // 角度を粗く探す刻み（度。既定 3）。細かくは前後 1 刻みを 0.5° ごと（軽い版: PipelineConfig.arucoTurnStep）
}

export const DEFAULT_TURN: TurnOptions = { design: STANDARD_DESIGN, bodyTol: 0.25, matchTol: 0.35, gain: 0.1, normalTol: 0.75, minAngle: (6 * Math.PI) / 180, minGain: 0.3, anchorTol: 0.12, pairTol: 0.06 };

type Obs = { m: Marker; c: Pt; n: Vec3 | null };

// 仮説（軸 axis のまわりに th 回したマスのうち use に入るもの）ごとに、見えるマスの法線と、マーカーの中心の射影を先に求めておく
// （マーカーごとに求め直すと、仮説 360 通り × マーカー × 54 マスで三角関数と射影を繰り返して、ライブで 1 フレーム 30ms かかった）
interface Placed {
  i: number;
  n: Vec3; // マスの法線（キューブの座標）
  pts: Pt[]; // マーカーの中心の射影
}
function placeStickers(ctx: Ctx, use: (i: number) => boolean, axis: number, th: number, o: TurnOptions): Placed[] {
  const pts = pointsOf(o.design);
  const c = Math.cos(th);
  const s = Math.sin(th);
  const rot = (v: V): Vec3 => (!th ? (v as Vec3) : axis === 0 ? [v[0], c * v[1] - s * v[2], s * v[1] + c * v[2]] : axis === 1 ? [c * v[0] + s * v[2], v[1], -s * v[0] + c * v[2]] : [c * v[0] - s * v[1], s * v[0] + c * v[1], v[2]]);
  // ctx.project・ctx.facing と同じ計算を同じ順で（配列を作らない。回転途中の形の仮説ごとに 54 マス × 射影を繰り返すので）
  const R = ctx.pose.R;
  const t = ctx.pose.t;
  const { cx, cy, focal } = ctx;
  const out: Placed[] = [];
  for (let i = 0; i < 54; i++) {
    if (!use(i)) continue;
    const st = STICKERS[i];
    const n = rot(st.normal);
    const q = rot(st.pos);
    const p0 = R[0] * q[0] + R[1] * q[1] + R[2] * q[2] + t[0];
    const p1 = R[3] * q[0] + R[4] * q[1] + R[5] * q[2] + t[1];
    const p2 = R[6] * q[0] + R[7] * q[1] + R[8] * q[2] + t[2];
    const r0 = R[0] * n[0] + R[1] * n[1] + R[2] * n[2];
    const r1 = R[3] * n[0] + R[4] * n[1] + R[5] * n[2];
    const r2 = R[6] * n[0] + R[7] * n[1] + R[8] * n[2];
    if (-(r0 * p0 + r1 * p1 + r2 * p2) / (Math.hypot(p0, p1, p2) || 1) <= 0.02) continue;
    const ps: Pt[] = [];
    for (const pt of pts[i]) {
      const v = rot(pt);
      const z = R[6] * v[0] + R[7] * v[1] + R[8] * v[2] + t[2];
      if (z >= -0.1) continue;
      const x = R[0] * v[0] + R[1] * v[1] + R[2] * v[2] + t[0];
      const y = R[3] * v[0] + R[4] * v[1] + R[5] * v[2] + t[1];
      ps.push([cx + (focal * x) / -z, cy - (focal * y) / -z]);
    }
    if (ps.length) out.push({ i, n, pts: ps });
  }
  return out;
}

// マーカーの法線（キューブの座標。姿勢ごとに 1 回）
const cubeNormal = (ctx: Ctx, x: Obs): Vec3 | null => (x.n ? rotateT(ctx.pose.R, x.n) : null);

// 先に求めたマスのうち、マーカー x（法線 n はキューブの座標）に最も合うマスとずれ（マスの間隔に対する割合）
function nearestIn(ctx: Ctx, placed: Placed[], x: Obs, n: Vec3 | null, o: TurnOptions): { s: number; d: number } {
  // 2 乗のずれで比べ、いちばん近い点だけ Math.hypot で（比べる回数が多いので）
  let b2 = Infinity;
  let bs = -1;
  let bx = 0;
  let by = 0;
  const cx = x.c[0];
  const cy = x.c[1];
  for (const p of placed) {
    if (n && dot(n, p.n) < o.normalTol) continue;
    for (const q of p.pts) {
      const dx = q[0] - cx;
      const dy = q[1] - cy;
      const d2 = dx * dx + dy * dy;
      if (d2 < b2) {
        b2 = d2;
        bs = p.i;
        bx = dx;
        by = dy;
      }
    }
  }
  return { s: bs, d: bs < 0 ? Infinity : Math.hypot(bx, by) / ctx.pitch };
}

// マーカー x と 54 マスそれぞれ（回していない位置）のずれ（向きが合わない・見えないマスは Infinity）
function distances(ctx: Ctx, placed: Placed[], x: Obs, n: Vec3 | null, o: TurnOptions): number[] {
  const out = new Array<number>(54).fill(Infinity);
  for (const p of placed) {
    if (n && dot(n, p.n) < o.normalTol) continue;
    let best = Infinity;
    for (const q of p.pts) best = Math.min(best, Math.hypot(q[0] - x.c[0], q[1] - x.c[1]) / ctx.pitch);
    out[p.i] = best;
  }
  return out;
}

interface Ctx {
  pose: Pose;
  pitch: number;
  cx: number;
  cy: number;
  focal: number;
  project: (q: V) => Pt | null;
  facing: (q: V, n: V) => number;
}

function context(pose: Pose, size: { width: number; height: number }, focal: number): Ctx | null {
  const project = (q: V): Pt | null => {
    const p = rotate(pose.R, q).map((v, i) => v + pose.t[i]);
    if (p[2] >= -0.1) return null;
    return [size.width / 2 + (focal * p[0]) / -p[2], size.height / 2 - (focal * p[1]) / -p[2]];
  };
  // マスの間隔（px）: 正面の中心付近の 1 マス
  const a = project([0, 0, 1.5]);
  const b = project([1, 0, 1.5]);
  const pitch = a && b ? Math.hypot(b[0] - a[0], b[1] - a[1]) : 0;
  if (!pitch) return null;
  // カメラへの向き: マスの中心からカメラ（原点）への向きと法線の内積
  const facing = (q: V, n: V) => {
    const p = rotate(pose.R, q).map((v, i) => v + pose.t[i]);
    return -dot(rotate(pose.R, n), p) / (Math.hypot(p[0], p[1], p[2]) || 1);
  };
  return { pose, pitch, cx: size.width / 2, cy: size.height / 2, focal, project, facing };
}

// 本体の姿勢の候補: 面ごとの姿勢と全部の面の姿勢のうち、マスの位置・向きに合うマーカーがいちばん多いもの。
// 回している層の外側の面（R を回しているときの R の面）も、マーカーどうしはそろっているので面として組み立てられるが、格子が本体から
// 回っている。そこから求めた姿勢は、その層のマーカーにしか合わない（層の外側の面がいちばん大きく見えているときは、層の方が
// 「本体」に選ばれることがある。そのときは残りの 2 層が回って見えるので、下の仮説で裏返す）
function anchorPose(faces: VisibleFace[], obs: Obs[], size: { width: number; height: number }, focal: number, o: TurnOptions, prev: Pose | null): Ctx | null {
  const full = faces.filter((f) => !f.partial);
  const est = (fs: VisibleFace[]) => (fs.length ? estimatePose(fs.map((f) => ({ slot: f.slot, H: f.H, rot: 0 })), size.width, size.height, focal) : null);
  let best: { ctx: Ctx; inliers: number } | null = null;
  // 全部の面・1 つ外した面（3 面以上のとき）・面 1 つずつ・直前のフレームの本体の姿勢
  const sets = [full, ...(full.length > 2 ? full.map((f) => full.filter((g) => g !== f)) : []), ...(full.length > 1 ? full.map((f) => [f]) : [])];
  for (const p of [...sets.map(est), prev]) {
    const ctx = p && context(p, size, focal);
    if (!ctx) continue;
    const all = placeStickers(ctx, () => true, 0, 0, o);
    const inliers = obs.filter((x) => nearestIn(ctx, all, x, cubeNormal(ctx, x), o).d < o.anchorTol).length;
    if (!best || inliers > best.inliers || (inliers === best.inliers && p.err < best.ctx.pose.err)) best = { ctx, inliers };
  }
  return best?.ctx ?? null;
}

// prev: 直前のフレームの本体の姿勢（あれば候補に入れ、層の外側の面と残りの 2 層のどちらが本体かで迷うとき、近い方を選ぶ）
export function recognizeTurn(markers: Marker[], faces: VisibleFace[], size: { width: number; height: number }, prev: Pose | null = null, o: TurnOptions = DEFAULT_TURN): TurnResult {
  const focal = defaultFocal(size.width, size.height);
  const obs: Obs[] = markers.map((m) => ({ m, c: centerOf(m), n: markerNormal(m, size, focal) }));
  const ctx = anchorPose(faces, obs, size, focal, o, prev);
  if (!ctx) return { pose: null, turn: null, placed: [], unexplained: markers.length };
  // 回していないときの、各マーカーと各マスのずれ（仮説ごとに使い回す）
  const normals = obs.map((x) => cubeNormal(ctx, x));
  const unturned = placeStickers(ctx, () => true, 0, 0, o);
  const still = obs.map((x, k) => distances(ctx, unturned, x, normals[k], o));
  const rest = obs.filter((_, k) => Math.min(...still[k]) >= o.bodyTol).length;
  // 回していないマスより合いそうなマーカーが 2 枚なければ、回している層はない（止まっているフレームの大半はここで終わる）
  if (obs.filter((_, k) => Math.min(...still[k]) >= o.gain).length < 2) return { pose: ctx.pose, turn: null, placed: placeAll(ctx, obs, null, o), unexplained: rest };
  // 層 × 角度の仮説。moving: 回るマス（外側の 1 層、または残りの 2 層 = 姿勢を求めた方が回している層だったとき）。
  // すべてのマーカーを「回っていないマス」か「回ったマス」のどちらかで説明できるか（片方だけで照らすと、R の層と R・M の 2 層が同じ点になる）
  // 層ごと（軸・側・どちらが回ったか）に、回るマスと、各マーカーのいちばん近い回らないマスのずれは角度によらないので先に求める
  const fixed = new Map<number, { use: (i: number) => boolean; ds: number[] }>();
  const fixedOf = (axis: number, layer: number, block: boolean) => {
    const key = axis * 4 + (layer > 0 ? 2 : 0) + (block ? 1 : 0);
    let f = fixed.get(key);
    if (!f) {
      const moving = Array.from({ length: 54 }, (_, i) => (block ? STICKERS[i].pos[axis] * layer <= 0.1 : STICKERS[i].pos[axis] * layer >= 0.9));
      const ds = obs.map((_, k) => {
        let d = Infinity;
        for (let i = 0; i < 54; i++) if (!moving[i] && still[k][i] < d) d = still[k][i];
        return d;
      });
      f = { use: (i: number) => moving[i], ds };
      fixed.set(key, f);
    }
    return f;
  };
  const score = (axis: number, layer: number, block: boolean, th: number) => {
    const { use, ds: dss } = fixedOf(axis, layer, block);
    const moved = placeStickers(ctx, use, axis, th, o);
    let cost = 0;
    let n = 0;
    let err = 0;
    obs.forEach((x, k) => {
      const ds = dss[k];
      const dm = nearestIn(ctx, moved, x, normals[k], o).d;
      if (dm < o.matchTol && dm < ds - o.gain) {
        n++;
        err += dm;
      }
      cost += Math.min(ds, dm, 0.6);
    });
    return { cost, n, err: n ? err / n : Infinity };
  };
  type Best = { axis: number; layer: number; block: boolean; th: number; cost: number; n: number; err: number };
  let best: Best | null = null;
  const step = o.step ?? 3;
  const STEP = (step * Math.PI) / 180;
  const FINE = STEP / Math.round(step / 0.5); // 既定（3°）は STEP / 6 と同じ
  for (let axis = 0; axis < 3; axis++)
      for (const layer of [-1, 1])
        for (const block of [false, true])
          for (let th = -Math.PI / 4 + STEP / 2; th < Math.PI / 4; th += STEP) {
            if (Math.abs(th) < o.minAngle) continue;
            const s = score(axis, layer, block, th);
            // 同じだけ合うなら（1 層と、それ以外の 2 層のどちらが回ったか見分けられない）、直前の本体の向きに近い方
            const tie = best && Math.abs(s.cost - best.cost) <= 1e-6;
            if (s.n >= 2 && (!best || s.cost < best.cost - 1e-6 || (tie && prev && bodyDiff(ctx.pose, axis, block ? th : 0, prev) < bodyDiff(ctx.pose, best.axis, best.block ? best.th : 0, prev))))
              best = { axis, layer, block, th, ...s };
          }
  if (best) {
    // 細かく（0.5°）
    const b0 = best;
    for (let th = b0.th - STEP; th <= b0.th + STEP; th += FINE) {
      if (Math.abs(th) < o.minAngle || Math.abs(th) > Math.PI / 4) continue;
      const s = score(b0.axis, b0.layer, b0.block, th);
      if (s.n >= best.n && s.cost < best.cost) best = { ...b0, th, ...s };
    }
  }
  // 回していないとしたときより、はっきり合うときだけ（小さな角度の雑音で、回していない層を回っているとしない）
  const stillCost = obs.reduce((sum, _, k) => sum + Math.min(Math.min(...still[k]), 0.6), 0);
  if (best && best.cost > stillCost - o.minGain) best = null;
  // 2 枚だけで合うときは、ずれがごく小さいこと（ぶれて読めたマーカーが 2 枚だけ、たまたま逆向きの角度に合うことがある）
  if (best && best.n < 3 && best.err > o.pairTol) best = null;
  if (!best) return { pose: ctx.pose, turn: null, placed: placeAll(ctx, obs, null, o), unexplained: rest };
  // 残りの 2 層が回って見えた: 本体はその 2 層。姿勢を 2 層の側に直し、回している層（姿勢を求めた側）の角度は逆向き
  let body = ctx;
  let angle = best.th;
  if (best.block) {
    const Rt = [0, 1, 2].map((c) => axisRot(best!.axis, best!.th, [c === 0 ? 1 : 0, c === 1 ? 1 : 0, c === 2 ? 1 : 0]));
    // R_body = R · Rot(θ)（列 c = Rot(θ) e_c を R で回したもの）
    const R = ctx.pose.R;
    const cols = Rt.map((v) => rotate(R, v));
    const Rb = [cols[0][0], cols[1][0], cols[2][0], cols[0][1], cols[1][1], cols[2][1], cols[0][2], cols[1][2], cols[2][2]];
    body = context({ ...ctx.pose, R: Rb }, size, focal) ?? ctx;
    angle = -best.th;
  }
  const slot = [
    [4, 1],
    [3, 0],
    [5, 2],
  ][best.axis][best.layer > 0 ? 1 : 0];
  const turn: TurnShape = { axis: best.axis, layer: best.layer, slot, angle, markers: best.n, err: best.err };
  const placed = placeAll(body, obs, turn, o);
  return { pose: body.pose, turn, placed, unexplained: obs.length - placed.length };
}

// 本体の向き（姿勢を求めた側から軸のまわりに th 回したもの）と、直前の本体の向きの差（ラジアン）
function bodyDiff(pose: Pose, axis: number, th: number, prev: Pose): number {
  const cols = [0, 1, 2].map((c) => rotate(pose.R, axisRot(axis, th, [c === 0 ? 1 : 0, c === 1 ? 1 : 0, c === 2 ? 1 : 0])));
  const pc = [0, 1, 2].map((c) => [prev.R[c], prev.R[3 + c], prev.R[6 + c]]);
  const tr = cols.reduce((sum, v, c) => sum + dot(v, pc[c]), 0);
  return Math.acos(Math.min(1, Math.max(-1, (tr - 1) / 2)));
}

// 各マーカーを、本体のマスか回している層のマス（turn の角度で回した位置）のうち合う方に置く
function placeAll(ctx: Ctx, obs: Obs[], turn: TurnShape | null, o: TurnOptions): PlacedMarker[] {
  const out: PlacedMarker[] = [];
  const inLayer = (i: number) => !!turn && STICKERS[i].pos[turn.axis] * turn.layer >= 0.9;
  const body = placeStickers(ctx, (i) => !inLayer(i), 0, 0, o);
  const layer = turn ? placeStickers(ctx, inLayer, turn.axis, turn.angle, o) : [];
  for (const x of obs) {
    const n = cubeNormal(ctx, x);
    const b = nearestIn(ctx, body, x, n, o);
    const l = turn ? nearestIn(ctx, layer, x, n, o) : { s: -1, d: Infinity };
    if (b.d < o.bodyTol && b.d <= l.d) out.push({ id: x.m.id, sticker: b.s, center: STICKERS[b.s].pos, normal: STICKERS[b.s].normal, layer: false, err: b.d });
    else if (turn && l.d < o.matchTol) out.push({ id: x.m.id, sticker: l.s, center: axisRot(turn.axis, turn.angle, STICKERS[l.s].pos), normal: axisRot(turn.axis, turn.angle, STICKERS[l.s].normal), layer: true, err: l.d });
  }
  return out;
}

// フレームごとの θ（-π/4〜π/4）をつないで、回し始めからの角度にする。同じ層を回している間、前のフレームから 45° 以上
// 跳んだら 90° ずらしてつなぐ。回している層が見えないフレーム（ぶれ・隠れた）が maxGapMs より長く続くか、層が変わったらつなぎ直す
export interface TurnTrack {
  slot: number;
  total: number; // 回し始めからの角度（ラジアン、軸の正の向きのまわり）
  last: number; // 最後に見えた θ
  lastT: number; // 最後に見えた時刻（ms）
}

export function unwrapTurn(prev: TurnTrack | null, turn: TurnShape | null, t = 0, maxGapMs = 80): TurnTrack | null {
  if (!turn) return prev && t - prev.lastT <= maxGapMs ? prev : null;
  if (!prev || prev.slot !== turn.slot || t - prev.lastT > maxGapMs) return { slot: turn.slot, total: turn.angle, last: turn.angle, lastT: t };
  let d = turn.angle - prev.last;
  while (d > Math.PI / 4) d -= Math.PI / 2;
  while (d < -Math.PI / 4) d += Math.PI / 2;
  return { slot: turn.slot, total: prev.total + d, last: turn.angle, lastT: t };
}

// 回している向き: 外から見て時計回りなら 1、反時計回りなら -1（total は軸の正の向きのまわり。上・右・正面の面は軸の正の側）
export const turnSense = (slot: number, total: number) => (total * (slot < 3 ? 1 : -1) < 0 ? 1 : -1);

// 回している層が通る面（層の外側の面とその反対の面を除く 4 面）の、層のマス（その面の外側の 1 列）
export function layerCells(slot: number, turn: TurnShape): number[] {
  if (slot === turn.slot || NORMAL[slot][turn.axis] !== 0) return [];
  const out: number[] = [];
  for (let cell = 0; cell < 9; cell++) if (STICKERS[slot * 9 + cell].pos[turn.axis] * turn.layer >= 0.9) out.push(cell);
  return out;
}

// 面 slot の格子（面の座標 0〜3 → 画像）を、本体の姿勢 pose で射影したもの。turn を渡すと、層の角度だけ回した面の平面
export function projectedFace(pose: Pose, size: { width: number; height: number }, slot: number, turn: TurnShape | null = null): Mat3 | null {
  const ctx = context(pose, size, defaultFocal(size.width, size.height));
  if (!ctx) return null;
  const corners: Pt[] = [
    [0, 0],
    [3, 0],
    [3, 3],
    [0, 3],
  ];
  const img: Pt[] = [];
  for (const [x, y] of corners) {
    const q = latticePoint(slot, x, y);
    const p = ctx.project(turn ? axisRot(turn.axis, turn.angle, q) : q);
    if (!p) return null;
    img.push(p);
  }
  return fitHomography(corners, img);
}
