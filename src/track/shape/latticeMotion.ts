// 見えた通りの 3D 再生の材料（佑樹さんの設計メモ: 3D 再生は「見え方が全部同じ」）: 格子の追跡がフレームごとに出した姿勢と回っている層の
// 角度を、精密解析の答え（手順と時刻）のキューブの向きに直す。
// - poses: [時刻 ms, x, y, z, w] キューブ固定 → カメラ（デコーダのカメラフレーム: x 右・y 上・z 手前）の四元数。controller.poseLog と同じ形
// - curves: 答えの手ごとに、その手の層が実際に回った進み（0〜1 = 回し始め〜回し終わり）の時刻ごとの値。格子の追跡がその手の層の回転を
//   見たときだけ
// 格子は 24 通りに回しても同じ形なので、格子の向きとキューブ固定の向きの対応は、そのフレームの読み（格子のマス → ID）と答えの状態から
// いちばん多く合う向きで決める。DOM もカメラも知らない
import { type CubeState, NORMAL, ORIENTATIONS, apply, applyMove, faceletAt, faceletGeometry, moveAmount, moveFace } from "../../cube/model";
import { stickerIds } from "../../cube/stickers";
import type { Camera, MarkerObs, Pose } from "./fit";
import { latticeCost, refineLattice } from "./lattice";

export interface LatticeFrame {
  t: number;
  R: number[]; // 格子 → カメラ（画像処理の向き: x 右・y 下・z 奥）
  turn: { axis: number; layer: number; angle: number } | null; // 角度は回し始めからの合計（格子の軸のまわりに右手）
  sight: Int16Array; // 格子のマス → ID（-1 = なし）
  // 層の進みを答えの手の層に絞って測り直すとき（fillCurves）: そのフレームの格子の姿勢と、読めたマーカー
  pose?: Pose;
  markers?: MarkerObs[];
}

export interface MotionTrack {
  poses: number[][];
  curves: { i: number; pts: number[][] }[]; // i: 答えの手の番号。pts: [時刻 ms, 進み]
}

const camRot = (R: number[]) => [R[0], R[1], R[2], -R[3], -R[4], -R[5], -R[6], -R[7], -R[8]];
function mul(a: readonly number[], b: readonly number[]): number[] {
  const o = new Array(9).fill(0);
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) o[r * 3 + c] = a[r * 3] * b[c] + a[r * 3 + 1] * b[3 + c] + a[r * 3 + 2] * b[6 + c];
  return o;
}
// 行優先の回転行列 → 四元数 [x, y, z, w]
export function quatOf(m: readonly number[]): number[] {
  const tr = m[0] + m[4] + m[8];
  let x: number, y: number, z: number, w: number;
  if (tr > 0) {
    const s = Math.sqrt(tr + 1) * 2;
    w = s / 4;
    x = (m[7] - m[5]) / s;
    y = (m[2] - m[6]) / s;
    z = (m[3] - m[1]) / s;
  } else if (m[0] > m[4] && m[0] > m[8]) {
    const s = Math.sqrt(1 + m[0] - m[4] - m[8]) * 2;
    w = (m[7] - m[5]) / s;
    x = s / 4;
    y = (m[1] + m[3]) / s;
    z = (m[2] + m[6]) / s;
  } else if (m[4] > m[8]) {
    const s = Math.sqrt(1 + m[4] - m[0] - m[8]) * 2;
    w = (m[2] - m[6]) / s;
    x = (m[1] + m[3]) / s;
    y = s / 4;
    z = (m[5] + m[7]) / s;
  } else {
    const s = Math.sqrt(1 + m[8] - m[0] - m[4]) * 2;
    w = (m[3] - m[1]) / s;
    x = (m[2] + m[6]) / s;
    y = (m[5] + m[7]) / s;
    z = s / 4;
  }
  return [x, y, z, w];
}

// ORIENTATIONS[o] をキューブ固定 → 格子とみたときの、キューブ固定のマス → 格子のマス
const TO_LATTICE: Uint8Array[] = ORIENTATIONS.map((Q) =>
  Uint8Array.from({ length: 54 }, (_, f) => {
    const g = faceletGeometry(f);
    return faceletAt(apply(Q, g.pos), apply(Q, g.normal));
  }),
);

export interface MotionOptions {
  every: number; // poses の間隔（ms）
  minAgree: number; // 向きを決めるのに要る、答えの状態と合う ID の数
  // 格子の追跡が層の回転を見つけられなかった答えの手を、その手の層だけに絞って測り直す（fillCurves。カメラがあるときだけ）。
  // 回していない層のマーカーで姿勢を、回した層に見えているマーカーでその層の角度を決める（佑樹さん 12/18）
  fill: boolean;
  fillGain: number; // 回っているとした方が、回っていないとしたときよりこれだけ合う（latticeCost の単位: 合わないマーカー 1 枚 = 1）
}
export const DEFAULT_MOTION: MotionOptions = { every: 8, minAgree: 3, fill: true, fillGain: 0.3 };

export function buildMotion(frames: LatticeFrame[], moves: { move: number; start: number; end: number }[], start: CubeState | number[], o: MotionOptions = DEFAULT_MOTION, cam?: Camera): MotionTrack {
  // k 手回した後の、ID → キューブ固定のマス
  const where: Int16Array[] = [];
  let st = Uint8Array.from(start) as CubeState;
  for (let k = 0; k <= moves.length; k++) {
    const ids = stickerIds(st);
    const w = new Int16Array(54).fill(-1);
    ids.forEach((id, f) => id >= 0 && (w[id] = f));
    where.push(w);
    if (k < moves.length) st = applyMove(st, moves[k].move);
  }
  const poses: number[][] = [];
  const curves = new Map<number, number[][]>();
  let k = 0;
  let lastO = -1;
  let lastT = -Infinity;
  const frameO: number[] = []; // フレームごとの格子 ↔ キューブ固定の向き（-1 = まだ決まらない）
  for (const fr of frames) {
    // 回し終えた手の数（回している間は回す前の状態。回っている層の読みは 1/4 回転の倍数の近くだけなので、多くは合う）
    while (k < moves.length && moves[k].end <= fr.t) k++;
    const w = where[k];
    let bo = -1;
    let bn = 0;
    let n = 0;
    for (let s = 0; s < 54; s++) if (fr.sight[s] >= 0) n++;
    for (let q = 0; q < 24; q++) {
      let a = 0;
      const T = TO_LATTICE[q];
      for (let s = 0; s < 54; s++) {
        const id = fr.sight[s];
        if (id >= 0 && w[id] >= 0 && T[w[id]] === s) a++;
      }
      if (a > bn || (a === bn && q === lastO)) {
        bn = a;
        bo = q;
      }
    }
    if (bn >= o.minAgree && bn >= 0.6 * n) lastO = bo;
    frameO.push(lastO);
    if (lastO < 0) continue;
    const L = ORIENTATIONS[lastO];
    if (fr.t - lastT >= o.every) {
      const q = quatOf(mul(camRot(fr.R), L));
      poses.push([Math.round(fr.t * 10) / 10, ...q.map((v) => Math.round(v * 10000) / 10000)]);
      lastT = fr.t;
    }
    // 答えの手の層が回っているフレーム: 進み = 外から見た回転の角度 / 手の角度
    if (!fr.turn) continue;
    for (let i = Math.max(0, k - 1); i < Math.min(moves.length, k + 2); i++) {
      const m = moves[i];
      if (fr.t < m.start - 30 || fr.t > m.end + 30) continue;
      const n2 = apply(L, NORMAL[moveFace(m.move)]);
      const ax = n2.findIndex((v) => v !== 0);
      const sign = n2[ax];
      if (ax !== fr.turn.axis || fr.turn.layer !== sign) continue;
      const amt = moveAmount(m.move);
      const out = sign * fr.turn.angle; // 外向きの法線のまわりの角度
      const u = amt === 2 ? Math.abs(out) / Math.PI : out / (amt === 1 ? -Math.PI / 2 : Math.PI / 2);
      const pts = curves.get(i) ?? [];
      pts.push([Math.round(fr.t * 10) / 10, Math.round(Math.max(-0.2, Math.min(1.2, u)) * 1000) / 1000]);
      curves.set(i, pts);
    }
  }
  const out: MotionTrack["curves"] = [];
  for (const [i, pts] of curves) {
    const c = cleanCurve(pts);
    if (c) out.push({ i, pts: c });
  }
  if (cam && o.fill) {
    const have = new Set(out.map((c) => c.i));
    for (let i = 0; i < moves.length; i++) {
      if (have.has(i)) continue;
      const c = fillCurve(frames, frameO, moves[i], cam, o);
      if (c) out.push({ i, pts: c });
    }
  }
  return { poses, curves: out.sort((a, b) => a.i - b.i) };
}

// 答えの手 m の層だけが回っているとして、回し始め〜回し終わりの前後のフレームで層の角度を測る（fill）。1/4 回転の倍数の近くは
// 格子が同じ形で 0 と 1 を分けられないので、はっきり途中（0.1〜0.9）の所だけ点にし、cleanCurve で 0〜1 の曲線にする
const STEPS = Array.from({ length: 9 }, (_, k) => 0.1 + (0.8 * k) / 8);
function fillCurve(frames: LatticeFrame[], frameO: number[], m: { move: number; start: number; end: number }, cam: Camera, o: MotionOptions): number[][] | null {
  const amt = moveAmount(m.move);
  const pts: number[][] = [];
  for (let j = 0; j < frames.length; j++) {
    const fr = frames[j];
    if (fr.t < m.start - 60) continue;
    if (fr.t > m.end + 60) break;
    if (!fr.pose || !fr.markers?.length || frameO[j] < 0) continue;
    const n2 = apply(ORIENTATIONS[frameO[j]], NORMAL[moveFace(m.move)]);
    const axis = n2.findIndex((v) => v !== 0);
    const sign = n2[axis];
    const base = latticeCost(cam, fr.pose, null, fr.markers, []);
    // 回っていないとして全部のマーカーが合う: 回した層に途中の角度のマーカーが見えていない（測れない）
    if (base.inliers >= fr.markers.length) continue;
    const c0 = base.cost;
    // 外向きの法線のまわりの角度 = 進み × 手の角度（半回転はどちら向きでも）
    const dirs = amt === 2 ? [-Math.PI, Math.PI] : [amt === 1 ? -Math.PI / 2 : Math.PI / 2];
    let best: { u: number; cost: number; free: number } | null = null;
    for (const full of dirs)
      for (const u of STEPS) {
        const turn = { axis, layer: sign, angle: sign * u * full };
        const r = latticeCost(cam, fr.pose, turn, fr.markers, []);
        if (!best || r.cost < best.cost) best = { u, cost: r.cost, free: r.freeHits };
      }
    if (!best || best.u < 0.1 || best.u > 0.9 || !best.free) continue;
    // 姿勢と角度を一緒に合わせ直す（回していない層のマーカーで姿勢、回した層のマーカーで角度）
    const full = amt === 2 ? Math.PI : amt === 1 ? -Math.PI / 2 : Math.PI / 2;
    const r = refineLattice(cam, fr.pose, { axis, layer: sign, angle: sign * best.u * full }, fr.markers, []);
    const cost = latticeCost(cam, r.pose, r.turn, fr.markers, []);
    if (!r.turn || !cost.freeHits || !cost.bodyHits || cost.cost + o.fillGain > c0) continue;
    const u = amt === 2 ? Math.abs(r.turn.angle) / Math.PI : (sign * r.turn.angle) / full;
    if (u < 0.1 || u > 0.9) continue;
    pts.push([Math.round(fr.t * 10) / 10, Math.round(u * 1000) / 1000]);
  }
  return pts.length >= 2 ? cleanCurve(pts) : null;
}

// 1 手の進みの点を、0 で始まり 1 で終わる、時刻とともに減らない曲線にする（見えた通りの 3D 再生でそのまま使う）。
// - いちばん回った所（山）より後は捨てる（同じ層の次の手・回し終えた後の読みが続いて付く）。山の手前で最後に 0.05 以下だった所から
// - 途中の小さな戻り（読みの揺れ）はそれまでの最大で埋める
// - 回し始め・回し終わりの所が写っていなければ、端の 2 点の傾きで 0・1 まで延ばす（60ms まで。延ばせなければ 1 フレームあけて置く）
// 使えない（3 点未満・山が 0.5 未満）なら null
export function cleanCurve(raw: number[][]): number[][] | null {
  const pts = [...raw].sort((a, b) => a[0] - b[0]);
  let top = 0;
  for (let j = 1; j < pts.length; j++) if (pts[j][1] > pts[top][1]) top = j;
  if (pts[top][1] < 0.5) return null;
  let from = 0;
  for (let j = top; j >= 0; j--)
    if (pts[j][1] <= 0.05) {
      from = j;
      break;
    }
  const kept = pts.slice(from, top + 1).map((p) => [p[0], Math.min(1, Math.max(0, p[1]))]);
  if (kept.length < 3) return null;
  for (let j = 1; j < kept.length; j++) kept[j][1] = Math.max(kept[j][1], kept[j - 1][1]);
  const r = (v: number) => Math.round(v * 10) / 10;
  const a = kept[0];
  if (a[1] > 0.02) {
    const b = kept[1];
    const slope = b[0] > a[0] ? (b[1] - a[1]) / (b[0] - a[0]) : 0;
    const back = slope > 0 ? Math.min(60, a[1] / slope) : 4;
    kept.unshift([r(a[0] - Math.max(4, back)), 0]);
  } else kept[0][1] = 0;
  const z = kept[kept.length - 1];
  if (z[1] < 0.98) {
    const y = kept[kept.length - 2];
    const slope = z[0] > y[0] ? (z[1] - y[1]) / (z[0] - y[0]) : 0;
    const ahead = slope > 0 ? Math.min(60, (1 - z[1]) / slope) : 4;
    kept.push([r(z[0] + Math.max(4, ahead)), 1]);
  } else z[1] = 1;
  return kept;
}

// 曲線 pts（cleanCurve の形）の、回し始めからの割合 tau（0〜1）での進み（リザルト画面の 3D の回し方）
export function curveEase(pts: number[][]): (tau: number) => number {
  const t0 = pts[0][0];
  const span = Math.max(1e-6, pts[pts.length - 1][0] - t0);
  return (tau) => {
    if (tau <= 0) return 0;
    if (tau >= 1) return 1;
    const t = t0 + tau * span;
    let j = 1;
    while (j < pts.length - 1 && pts[j][0] < t) j++;
    const a = pts[j - 1];
    const b = pts[j];
    const k = b[0] > a[0] ? (t - a[0]) / (b[0] - a[0]) : 1;
    return a[1] + (b[1] - a[1]) * Math.min(1, Math.max(0, k));
  };
}
