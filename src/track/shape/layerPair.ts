// 層の回しの読み。本体では Swift の LayerPair（native/detect。1 ビットまで同じ答え）が動き、これは見本（道具とテストが使う）。
// キューブを「真ん中の層（体）と、その両側の層 2 つ」で当てはめる。
// lattice.ts は回っている層を 1 つに決めるので、両側が同時に回る・反対の層が 10° ほどずれるときに、選ぶ層がフレームごとに替わって崩れる。
// ここでは軸を 1 つ選び、両側の層の角度を別々に持つ。さらに、
// - どの ID がどのマスにあったかを覚え（向きも）、層の角度と一緒に動かす（格子は 90° ごとに同じ形なので、これがないと取り違える）
// - 軸の選び方の違う見立てをいくつか並べて進め、いちばん安い通り道を採る（キューブの状態・手順は使わない）
import { ORIENTATIONS, type Vec3 } from "../../cube/model";
import { type Camera, type MarkerObs, type Pose, expRot, mulRR, orthonormal } from "./fit";
import { LatticeTracker, SLOTS, markerKind } from "./lattice";

// 1 フレームの決まった答え（Swift からは latticeWire.ts で届く）
export interface PairStep {
  t: number;
  axis: number;
  a: readonly [number, number]; // −側・＋側の層の、この軸で回し始めてからの角度
  fresh: boolean; // ここから新しい軸
  faces: readonly [number, number]; // −側・＋側の面（U R F D L B の番号。−1 = まだ分からない）
}
// 回した層（90° ごと。見えない間に回ったものは 1 フレームで 90° 以上進む）
export interface PairTurn {
  axis: number;
  layer: number;
  quarters: number;
  start: number;
  mid: number; // 45° を越えた時刻
  end: number;
  seen: boolean; // 回っている所が途切れずに見えた（見えていなければ、時刻はあてにならない）
  face: number; // 回した面（センターの ID から。まだ 1 つも見えていなければ −1）
}

export interface PairOptions {
  width: number; // 並べる見立ての数
  tol: number; // 合うとみなす四隅のずれ（マーカーの辺に対する割合）
  tolMin: number;
  bodyPrior: number; // 当てはめで、体の回りを予測に引く強さ
  layerPrior: number; // 同じく層の角度
  slip: number; // 覚えたマスと違うマスに合ったマーカー 1 枚
  change: number; // 軸を替える
  leave: number; // 90° の倍数から離れた所で軸を替える（30° のとき。2 乗で増える）
  shut: number; // 度。これより離れていれば軸を替えない
  body: number; // 体が bodyRate（度/ms）で回る 1 フレームごと（2 乗で増える）
  bodyRate: number;
  layer: number; // 層が layerRate（度/ms）で回る 1 フレームごと
  layerRate: number;
  slack: number; // 層が 90° の倍数から離れている 1 フレームごと（10° まで。どの軸でも合うときに小さい角度の軸を選ぶ）
  drop: number; // いちばん安い見立てよりこれより高い見立ては捨てる
  still: number; // いちばん安い見立てが 1 枚あたりこのずれより合っていて、層も体も止まっていれば、軸を替えた見立ては作らない
  cap: number; // 1 フレームのずれの和の上限
  lost: number;
  jump: number; // 見えない間に層が 90° 回っていたとする（覚えたマスと違うマーカーが 2 枚以上あるときだけ比べる）
  lagMs: number; // これだけ先のフレームまで見てから決める
  reach: number; // 回した角度がこれ（90° の割合）を超えたら 1 回
}
export const DEFAULT_PAIR: PairOptions = { width: 6, tol: 0.4, tolMin: 3, bodyPrior: 0.3, layerPrior: 0.03, slip: 1, change: 0.5, leave: 1, shut: 35, body: 0.3, bodyRate: 0.5, layer: 0.1, layerRate: 1.5, slack: 0.1, drop: 8, still: 0.1, cap: 8, lost: 6, jump: 3, lagMs: 150, reach: 0.85 };

const Q = Math.PI / 2;
const DEG = 180 / Math.PI;
const near = (a: number) => a - Q * Math.round(a / Q);
const KIND = SLOTS.map((s) => s.kind);

function axisRot(a: number, th: number): number[] {
  const c = Math.cos(th);
  const s = Math.sin(th);
  return a === 0 ? [1, 0, 0, 0, c, -s, 0, s, c] : a === 1 ? [c, 0, s, 0, 1, 0, -s, 0, c] : [c, -s, 0, s, c, 0, 0, 0, 1];
}
const mv = (R: readonly number[], v: readonly number[]): Vec3 => [R[0] * v[0] + R[1] * v[1] + R[2] * v[2], R[3] * v[0] + R[4] * v[1] + R[5] * v[2], R[6] * v[0] + R[7] * v[1] + R[8] * v[2]];
// マス × 向き（s * 4 + r）を格子の回転で動かした先
function moved(R: readonly number[]): Uint8Array {
  const out = new Uint8Array(216);
  for (let s = 0; s < 54; s++) {
    const c = mv(R, SLOTS[s].c);
    const s2 = SLOTS.findIndex((x) => Math.hypot(x.c[0] - c[0], x.c[1] - c[1], x.c[2] - c[2]) < 0.01);
    for (let r = 0; r < 4; r++) {
      const k = mv(R, SLOTS[s].corners[r][0]);
      const r2 = [0, 1, 2, 3].findIndex((q) => Math.hypot(...SLOTS[s2].corners[q][0].map((x, i) => x - k[i])) < 0.01);
      out[s * 4 + r] = s2 * 4 + r2;
    }
  }
  return out;
}
const TURNED = [0, 1, 2].map((a) => [0, 1, 2, 3].map((n) => moved(axisRot(a, n * Q))));
const WHOLE = ORIENTATIONS.map((R) => ({ R: [...R] as number[], at: moved(R) }));
const NONE = 255;

interface Fit {
  pose: Pose;
  a: [number, number]; // −側・＋側の層の角度
  cost: number;
  hits: Int16Array; // 観測ごとのマス × 4 + 向き（−1 = 合わない）
  inliers: number;
  slips: number;
}
interface PairNode extends Fit {
  axis: number;
  home: Uint8Array; // ID → 角度 0 のときのマス × 4 + 向き
  sure: Uint8Array;
  total: number; // 通り道のここまでの費用
  prev: PairNode | null;
  t: number;
  frame: number;
  fresh: boolean; // 軸を替えた（ここから新しい角度）
}

function rotDeg(A: number[], B: number[]): number {
  let tr = 0;
  for (let k = 0; k < 9; k++) tr += A[k] * B[k];
  return Math.acos(Math.max(-1, Math.min(1, (tr - 1) / 2))) * DEG;
}

export class LayerPair {
  nodes: PairNode[] = [];
  private frame = -1;
  readonly steps: PairStep[] = []; // 決まったフレーム（古い順）
  private done = -1; // 決めた最後のフレーム
  constructor(readonly cam: Camera, readonly o: PairOptions = DEFAULT_PAIR) {}

  // 3 つの層（−側・真ん中・＋側）の回転 R と、その層のマスの真ん中を写したもの。四隅は使うマスだけ後で写す（corners）
  private project(pose: Pose, axis: number, a0: number, a1: number): void {
    const { f, cx, cy } = this.cam;
    const [t0, t1, t2] = pose.t;
    sideRot(pose.R, axis, a0, 0);
    sideRot(pose.R, axis, 0, 9);
    sideRot(pose.R, axis, a1, 18);
    KN[0] = KN[1] = KN[2] = 0;
    for (let s = 0; s < 54; s++) {
      const o = (GEO_POS[s * 3 + axis] + 1) * 9;
      const i = s * 3;
      const r6 = ROT[o + 6], r7 = ROT[o + 7], r8 = ROT[o + 8];
      const p0 = ROT[o] * GEO_C[i] + ROT[o + 1] * GEO_C[i + 1] + ROT[o + 2] * GEO_C[i + 2] + t0;
      const p1 = ROT[o + 3] * GEO_C[i] + ROT[o + 4] * GEO_C[i + 1] + ROT[o + 5] * GEO_C[i + 2] + t1;
      const p2 = r6 * GEO_C[i] + r7 * GEO_C[i + 1] + r8 * GEO_C[i + 2] + t2;
      if (p2 < 1) continue;
      const dot = (ROT[o] * GEO_N[i] + ROT[o + 1] * GEO_N[i + 1] + ROT[o + 2] * GEO_N[i + 2]) * p0 + (ROT[o + 3] * GEO_N[i] + ROT[o + 4] * GEO_N[i + 1] + ROT[o + 5] * GEO_N[i + 2]) * p1 + (r6 * GEO_N[i] + r7 * GEO_N[i + 1] + r8 * GEO_N[i + 2]) * p2;
      // 真横に近いマス（向きの余弦が 0.05 まで）は見えない
      if (dot >= 0 || dot * dot < 0.0025 * (p0 * p0 + p1 * p1 + p2 * p2)) continue;
      MID[s * 2] = cx + (f * p0) / p2;
      MID[s * 2 + 1] = cy + (f * p1) / p2;
      DONE[s] = 0;
      const k = KIND[s];
      KS[k * 54 + KN[k]++] = s;
    }
  }
  private corners(pose: Pose, axis: number, s: number): void {
    const { f, cx, cy } = this.cam;
    const [t0, t1, t2] = pose.t;
    const o = (GEO_POS[s * 3 + axis] + 1) * 9;
    for (let k = 0; k < 4; k++) {
      const i = s * 12 + k * 3;
      const z = ROT[o + 6] * GEO_Q[i] + ROT[o + 7] * GEO_Q[i + 1] + ROT[o + 8] * GEO_Q[i + 2] + t2;
      UV[s * 8 + 2 * k] = cx + (f * (ROT[o] * GEO_Q[i] + ROT[o + 1] * GEO_Q[i + 1] + ROT[o + 2] * GEO_Q[i + 2] + t0)) / z;
      UV[s * 8 + 2 * k + 1] = cy + (f * (ROT[o + 3] * GEO_Q[i] + ROT[o + 4] * GEO_Q[i + 1] + ROT[o + 5] * GEO_Q[i + 2] + t1)) / z;
    }
    DONE[s] = 1;
  }

  // 観測をマスに当てる（同じマスは 1 つだけ。覚えたマスに合うものが先、次にずれの小さい順）
  private match(pose: Pose, axis: number, a: readonly number[], markers: MarkerObs[], home: Uint8Array | null, wide: number, hits: Int16Array): { cost: number; inliers: number; slips: number } {
    const { o } = this;
    this.project(pose, axis, a[0], a[1]);
    let n = 0;
    for (let i = 0; i < markers.length; i++) {
      const m = markers[i];
      const mc = m.corners;
      hits[i] = -1;
      const tol = Math.max(o.tolMin, o.tol * m.side) * wide;
      const lim = 4 * tol * tol;
      const mx = (mc[0] + mc[4]) / 2;
      const my = (mc[1] + mc[5]) / 2;
      const kind = markerKind(m.id);
      const h = home ? home[m.id] : NONE;
      for (let q = 0; q < KN[kind]; q++) {
        const s = KS[kind * 54 + q];
        const dx = MID[s * 2] - mx;
        const dy = MID[s * 2 + 1] - my;
        if (dx * dx + dy * dy > lim) continue;
        if (!DONE[s]) this.corners(pose, axis, s);
        for (let r = 0; r < 4; r++) {
          let d = 0;
          for (let k = 0; k < 4 && d < lim; k++) {
            const j = s * 8 + 2 * ((k + r) & 3);
            const u = UV[j] - mc[2 * k];
            const v = UV[j + 1] - mc[2 * k + 1];
            d += u * u + v * v;
          }
          if (d >= lim || n >= LIST_MAX) continue;
          const at = s * 4 + r;
          const key = h === at ? d / lim - 1 : d / lim;
          let j = n++;
          for (; j > 0 && key < LD[j - 1]; j--) {
            LD[j] = LD[j - 1];
            LI[j] = LI[j - 1];
            LS[j] = LS[j - 1];
          }
          LD[j] = key;
          LI[j] = i;
          LS[j] = at;
        }
      }
    }
    USED.fill(0);
    let cost = markers.length;
    let inliers = 0;
    let slips = 0;
    for (let j = 0; j < n; j++) {
      const i = LI[j];
      const s = LS[j] >> 2;
      if (hits[i] >= 0 || USED[s]) continue;
      hits[i] = LS[j];
      USED[s] = 1;
      inliers++;
      cost += (LD[j] < 0 ? LD[j] + 1 : LD[j]) - 1;
      const h = home ? home[markers[i].id] : NONE;
      if (h !== NONE && h !== LS[j]) slips++;
    }
    return { cost, inliers, slips };
  }

  // 姿勢（傾き 3・場所 3）と両側の層の角度 2 を、四隅のずれが小さくなるように合わせる（当てるマスを毎回決め直すガウス・ニュートン）。
  // 見えているマーカーだけでは決まらない分は、予測（pose0・a0）に弱く引く
  private fit(pose0: Pose, axis: number, a0: readonly number[], markers: MarkerObs[], home: Uint8Array | null): Fit {
    const { cam, o } = this;
    let pose = pose0;
    let g0 = a0[0], g1 = a0[1];
    const hits = new Int16Array(markers.length);
    const z0 = cam.f / pose0.t[2];
    const w0 = z0 * z0;
    let w1 = 0, w2 = 0, w3 = 0; // 予測からの体の回り（近似）
    const M = SYS;
    for (let it = 0; it < 5; it++) {
      this.match(pose, axis, [g0, g1], markers, home, WIDE[it] ?? 1, hits);
      M.fill(0);
      const R = pose.R;
      const e0 = R[axis], e1 = R[3 + axis], e2 = R[6 + axis]; // 層の軸（カメラの向きで）
      for (let i = 0; i < markers.length; i++) {
        if (hits[i] < 0) continue;
        const s = hits[i] >> 2;
        const rr = hits[i] & 3;
        const side = GEO_POS[s * 3 + axis] + 1;
        const ro = side * 9;
        const mc = markers[i].corners;
        for (let k = 0; k < 4; k++) {
          const q = s * 12 + ((k + rr) & 3) * 3;
          const x0 = GEO_Q[q], x1 = GEO_Q[q + 1], x2 = GEO_Q[q + 2];
          const p0 = ROT[ro] * x0 + ROT[ro + 1] * x1 + ROT[ro + 2] * x2;
          const p1 = ROT[ro + 3] * x0 + ROT[ro + 4] * x1 + ROT[ro + 5] * x2;
          const p2 = ROT[ro + 6] * x0 + ROT[ro + 7] * x1 + ROT[ro + 8] * x2;
          const f = cam.f / (p2 + pose.t[2]);
          const u = f * (p0 + pose.t[0]);
          const v = f * (p1 + pose.t[1]);
          const u5 = -u / (p2 + pose.t[2]);
          const v5 = -v / (p2 + pose.t[2]);
          JU[0] = u5 * p1; JV[0] = v5 * p1 - f * p2;
          JU[1] = f * p2 - u5 * p0; JV[1] = -v5 * p0;
          JU[2] = -f * p1; JV[2] = f * p0;
          JU[3] = f; JV[3] = 0;
          JU[4] = 0; JV[4] = f;
          JU[5] = u5; JV[5] = v5;
          const c = 6 + (side >> 1); // 動く層の列（真ん中の層にはない）
          const last = side === 1 ? 6 : 7;
          if (side !== 1) {
            const c2 = e0 * p1 - e1 * p0;
            JU[6] = f * (e1 * p2 - e2 * p1) + u5 * c2;
            JV[6] = f * (e2 * p0 - e0 * p2) + v5 * c2;
          }
          const ru = mc[2 * k] - cam.cx - u;
          const rv = mc[2 * k + 1] - cam.cy - v;
          for (let r = 0; r < last; r++) {
            const row = (r === 6 ? c : r) * 9;
            for (let q2 = r; q2 < last; q2++) M[row + (q2 === 6 ? c : q2)] += JU[r] * JU[q2] + JV[r] * JV[q2];
            M[row + 8] += JU[r] * ru + JV[r] * rv;
          }
        }
      }
      for (let r = 0; r < 8; r++) {
        for (let q = 0; q < r; q++) M[r * 9 + q] = M[q * 9 + r];
        M[r * 10] = M[r * 10] * 1.0001 + 1e-6;
      }
      const pb = o.bodyPrior * w0;
      M[0] += pb; M[8] -= pb * w1;
      M[10] += pb; M[17] -= pb * w2;
      M[20] += pb; M[26] -= pb * w3;
      const pl = o.layerPrior * w0;
      M[60] += pl; M[62] -= pl * (g0 - a0[0]);
      M[70] += pl; M[71] -= pl * (g1 - a0[1]);
      if (!solve(M, SOL)) break;
      const d = SOL;
      pose = { R: orthonormal(mulRR(expRot([d[0], d[1], d[2]]), pose.R)), t: [pose.t[0] + d[3], pose.t[1] + d[4], pose.t[2] + d[5]] };
      g0 += d[6];
      g1 += d[7];
      w1 += d[0];
      w2 += d[1];
      w3 += d[2];
      let len = 0;
      for (let r = 0; r < 8; r++) len += d[r] * d[r];
      if (it >= WIDE.length && len < 1e-8) break;
    }
    const a: [number, number] = [g0, g1];
    return { pose, a, ...this.match(pose, axis, a, markers, home, 1, hits), hits };
  }

  push(t: number, markers: MarkerObs[]): void {
    const frame = ++this.frame;
    const o = this.o;
    if (markers.length < 2) return;
    const next: PairNode[] = [];
    let fit = 0;
    const alive = this.nodes.filter((n) => t - n.t < 400);
    let quiet = false; // いちばん安い見立てが止まっていて、よく合っている
    for (const p of alive) {
      if (quiet && p !== alive[0]) break;
      const dt = Math.max(1, t - p.t);
      const pp = p.prev && !p.fresh && p.t - p.prev.t < 50 ? p.prev : null;
      const go = (axis: number, home: Uint8Array, sure: Uint8Array, a0: [number, number], fresh: boolean, extra: number) => {
        const f = this.fit(p.pose, axis, a0, markers, home);
        fit = Math.max(fit, f.inliers);
        const from = fresh ? [0, 0] : p.a;
        const body = rotDeg(p.pose.R, f.pose.R) / dt / o.bodyRate;
        let cost = Math.min(o.cap, f.cost + o.slip * f.slips) + Math.min(6, o.body * body * body) + extra;
        for (let j = 0; j < 2; j++) {
          const v = (Math.abs(f.a[j] - from[j]) * DEG) / dt / o.layerRate;
          cost += Math.min(6, o.layer * v * v) + o.slack * Math.min(1, (Math.abs(near(f.a[j])) * DEG) / 10);
        }
        next.push({ ...f, axis, home, sure, total: p.total + cost, prev: p, t, frame, fresh });
        return f;
      };
      // 覚えたマスと違う ID が 2 枚以上: 見えない間に層が 1/4・1/2 回転していた形も比べる
      const jumps = (axis: number, home: Uint8Array, fresh: boolean, extra: number, f: Fit) => {
        if (!(o.jump < 50) || f.slips < 2) return;
        for (let j = 0; j < 2; j++)
          for (const q of [-1, 1, 2]) {
            const a = f.a.slice() as [number, number];
            a[j] += q * Q;
            const g = this.fit(p.pose, axis, a, markers, home);
            if (g.slips >= f.slips || Math.abs(g.a[j] - a[j]) > 0.6) continue;
            const body = rotDeg(p.pose.R, g.pose.R) / dt / o.bodyRate;
            const cost = Math.min(o.cap, g.cost + o.slip * g.slips) + Math.min(6, o.body * body * body) + extra + o.jump * Math.abs(q);
            next.push({ ...g, axis, home, sure: p.sure, total: p.total + cost, prev: p, t, frame, fresh });
          }
      };
      // 同じ軸のまま（角度は、前の速さで続けたときと、止まったときから合わせる）
      const same = go(p.axis, p.home, p.sure, p.a, false, 0);
      jumps(p.axis, p.home, false, 0, same);
      if (o.still && p === alive[0] && !same.slips && same.inliers === markers.length && same.cost < o.still * markers.length) {
        const w = Math.max(rotDeg(p.pose.R, same.pose.R), Math.abs(same.a[0] - p.a[0]) * DEG, Math.abs(same.a[1] - p.a[1]) * DEG) / dt;
        const off = Math.max(Math.abs(near(same.a[0])), Math.abs(near(same.a[1]))) * DEG;
        if (w < 0.1 && off < 5) quiet = true;
      }
      if (quiet) continue;
      if (pp) {
        const k = dt / Math.max(1, p.t - pp.t);
        const v = [0, 1].map((j) => Math.max(-0.6, Math.min(0.6, (p.a[j] - pp.a[j]) * k)));
        if (Math.abs(v[0]) + Math.abs(v[1]) > 0.03) go(p.axis, p.home, p.sure, [p.a[0] + v[0], p.a[1] + v[1]], false, 0);
      }
      // 別の軸へ（両側の層が 90° の倍数の近くにいるときだけ）
      const off = p.a.map((x) => Math.abs(near(x)) * DEG);
      if (Math.max(off[0], off[1]) > o.shut) continue;
      const base = settle(p);
      const away = o.change + o.leave * ((off[0] / 30) * (off[0] / 30) + (off[1] / 30) * (off[1] / 30));
      for (let b = 0; b < 3; b++) if (b !== p.axis) jumps(b, base, true, away, go(b, base, p.sure, [0, 0], true, away));
    }
    if (fit < Math.max(2, markers.length / 2)) {
      const c = new LatticeTracker(this.cam).acquire(markers, []);
      const p = this.nodes[0] ?? null;
      if (c) {
        // 格子の 24 通りの向きのうち、覚えた ID のマスといちばん合うもの
        const home = p ? settle(p) : new Uint8Array(54).fill(NONE);
        const sure = p ? p.sure : new Uint8Array(54);
        const hits = new Int16Array(markers.length);
        this.match(c.pose, 0, [0, 0], markers, null, 1, hits);
        let best = { n: -1, k: 0, d: 0 };
        WHOLE.forEach((w, k) => {
          let n = 0;
          markers.forEach((m, i) => hits[i] >= 0 && home[m.id] !== NONE && w.at[home[m.id]] === hits[i] && n++);
          const d = p ? rotDeg(p.pose.R, mulRR(c.pose.R, w.R)) : 0;
          if (n > best.n || (n === best.n && d < best.d)) best = { n, k, d };
        });
        const pose: Pose = { R: mulRR(c.pose.R, WHOLE[best.k].R), t: c.pose.t };
        for (let axis = 0; axis < 3; axis++) {
          const f = this.fit(pose, axis, [0, 0], markers, home);
          next.push({ ...f, axis, home, sure, total: (p?.total ?? 0) + o.lost + Math.min(o.cap, f.cost + o.slip * f.slips), prev: p, t, frame, fresh: true });
        }
      }
    }
    if (!next.length) return;
    next.sort((x, y) => x.total - y.total);
    const keep: PairNode[] = [];
    for (const n of next) {
      if (keep.length >= o.width || n.total > next[0].total + o.drop) break;
      if (keep.some((k) => k.axis === n.axis && Math.abs(k.a[0] - n.a[0]) + Math.abs(k.a[1] - n.a[1]) < 0.2 && rotDeg(k.pose.R, n.pose.R) < 6)) continue;
      keep.push(n);
    }
    const min = keep[0].total;
    for (const n of keep) {
      n.total -= min;
      learn(n, markers);
    }
    this.nodes = keep;
    this.settleBefore(t - o.lagMs);
  }

  // lagMs より前のフレームを決める: いちばん安い見立てから遡ったものを steps に出し、別の見立てから来たものは捨てる
  private settleBefore(t: number): void {
    const out: PairNode[] = [];
    for (let n: PairNode | null = this.nodes[0] ?? null; n; n = n.prev) if (n.t <= t && n.frame > this.done) out.push(n);
    if (!out.length) return;
    const last = out[0];
    for (const n of out.reverse()) this.steps.push({ t: n.t, axis: n.axis, a: n.a, fresh: n.fresh, faces: [faceAt(n.home, n.axis, -1), faceAt(n.home, n.axis, 1)] });
    this.done = last.frame;
    this.nodes = this.nodes.filter((x) => {
      let n: PairNode | null = x;
      while (n && n.frame > last.frame) n = n.prev;
      return n === last;
    });
    last.prev = null;
  }
  /** もうフレームは来ない: 残りを決める */
  finish(): PairStep[] {
    this.settleBefore(Number.POSITIVE_INFINITY);
    return this.steps;
  }
}

/** 決まった通り道から、回した層を 90° ごとに */
export function turnsOf(P: readonly PairStep[], reach = DEFAULT_PAIR.reach): PairTurn[] {
  const out: PairTurn[] = [];
  for (let i = 0; i < P.length; ) {
    let j = i;
    while (j + 1 < P.length && !P[j + 1].fresh && P[j + 1].axis === P[i].axis) j++;
    for (const side of [0, 1] as const) {
      let level = 0;
      let from = i;
      let half = i; // 45° を越えたフレーム
      for (let k = i; k <= j; k++) {
        const at = P[k].a[side] / Q - level;
        if (Math.abs(at) < 0.1) from = k;
        if (Math.abs(at) < 0.5) half = k + 1;
        if (Math.abs(at) < (k === j ? 0.5 : reach)) continue;
        const quarters = Math.round(at) || Math.sign(at);
        // 回し終わり: 90° に着く（か、止まる）まで
        let to = k;
        while (to < j && Math.abs(P[to].a[side] / Q - level) < Math.abs(quarters) - 0.03 && (P[to + 1].a[side] - P[to].a[side]) * quarters > 0.0005 * (P[to + 1].t - P[to].t)) to++;
        // 回し始めから見えていて、途切れず、飛ばずに回った
        let seen = Math.abs(P[from].a[side] / Q - level) <= 0.4;
        for (let m = from + 1; m <= k; m++) if (Math.abs(P[m].a[side] - P[m - 1].a[side]) > 0.6 || P[m].t - P[m - 1].t > 60) seen = false;
        out.push({ axis: P[i].axis, layer: side ? 1 : -1, quarters, start: P[from].t, end: P[to].t, seen, mid: P[Math.min(half, k)].t, face: P[k].faces[side] });
        level += quarters;
        from = k;
        half = k + 1;
      }
    }
    i = j + 1;
  }
  return out.sort((x, y) => x.end - y.end);
}

// 覚えたセンターの ID から、軸 axis の側 side にある面（向き 24 通りのうち、いちばん多くのセンターが合うもの）
export function faceAt(home: Uint8Array, axis: number, side: number): number {
  let best = { n: 0, k: -1 };
  WHOLE.forEach((w, k) => {
    let n = 0;
    for (let f = 0; f < 6; f++) if (home[f * 9 + 4] !== NONE && w.at[(f * 9 + 4) * 4] >> 2 === home[f * 9 + 4] >> 2) n++;
    if (n > best.n) best = { n, k };
  });
  if (best.k < 0) return -1;
  for (let f = 0; f < 6; f++) if (SLOTS[WHOLE[best.k].at[(f * 9 + 4) * 4] >> 2].n[axis] === side) return f;
  return -1;
}
/** 回した層を手（面 × 3 + 0 時計回り・2 反時計回り・1 半回転）に */
export const pairMove = (e: PairTurn): number => {
  const n = (((-e.quarters * e.layer) % 4) + 4) % 4;
  return e.face < 0 || !n ? -1 : e.face * 3 + n - 1;
};
// 軸を替える前に、両側の層の 90° ごとの回りを、覚えたマスに反映する
function settle(p: PairNode): Uint8Array {
  const n = p.a.map((x) => ((Math.round(x / Q) % 4) + 4) % 4);
  if (!n[0] && !n[1]) return p.home;
  const out = p.home.slice();
  for (let id = 0; id < 54; id++) {
    if (out[id] === NONE) continue;
    const side = SLOTS[out[id] >> 2].pos[p.axis];
    if (side) out[id] = TURNED[p.axis][n[side < 0 ? 0 : 1]][out[id]];
  }
  return out;
}
// 見えた ID のマスを覚える（違うマスに 2 回続けて見えたら書き換える）
function learn(n: PairNode, markers: MarkerObs[]): void {
  n.home = n.home.slice();
  n.sure = n.sure.slice();
  markers.forEach((m, i) => {
    const h = n.hits[i];
    if (h < 0) return;
    if (n.home[m.id] === h) n.sure[m.id] = Math.min(4, n.sure[m.id] + 1);
    else if (n.home[m.id] === NONE || n.sure[m.id] <= 1) {
      // センターが違うマスだった: キューブごとの向きを取り違えていたので、今見えていないほかのセンターの覚えも捨てる
      if (m.id % 9 === 4 && n.home[m.id] !== NONE && n.home[m.id] >> 2 !== h >> 2) for (let f = 0; f < 6; f++) if (!markers.some((x) => x.id === f * 9 + 4)) n.home[f * 9 + 4] = NONE;
      n.home[m.id] = h;
      n.sure[m.id] = 1;
    } else n.sure[m.id]--;
  });
}

const WIDE = [3, 1.5];
// マスの形（SLOTS を平たい表に）と作業場
const GEO_C = Float64Array.from(SLOTS.flatMap((sl) => sl.c));
const GEO_N = Float64Array.from(SLOTS.flatMap((sl) => sl.n));
const GEO_Q = Float64Array.from(SLOTS.flatMap((sl) => sl.corners[0].flat()));
const GEO_POS = Int8Array.from(SLOTS.flatMap((sl) => sl.pos));
const ROT = new Float64Array(27); // 層ごとの回転
const MID = new Float64Array(54 * 2);
const UV = new Float64Array(54 * 8);
const DONE = new Uint8Array(54); // 四隅を写した
const KN = new Int32Array(3); // 種類ごとの見えているマス
const KS = new Int32Array(54 * 3);
const LIST_MAX = 512;
const LD = new Float64Array(LIST_MAX);
const LI = new Int32Array(LIST_MAX);
const LS = new Int32Array(LIST_MAX);
const USED = new Uint8Array(54);
const JU = new Float64Array(7);
const JV = new Float64Array(7);
const SYS = new Float64Array(72);
const SOL = new Float64Array(8);

// R · Rot_axis(th) を ROT の o 番目から
function sideRot(R: readonly number[], axis: number, th: number, o: number): void {
  const c = Math.cos(th);
  const s = Math.sin(th);
  const b = (axis + 1) % 3;
  const d = (axis + 2) % 3;
  for (let r = 0; r < 9; r += 3) {
    ROT[o + r + axis] = R[r + axis];
    ROT[o + r + b] = R[r + b] * c + R[r + d] * s;
    ROT[o + r + d] = R[r + d] * c - R[r + b] * s;
  }
}
// 8 元の連立方程式（対称で正。書きつぶす）
function solve(M: Float64Array, out: Float64Array): boolean {
  for (let c = 0; c < 8; c++) {
    const p = M[c * 9 + c];
    if (!(p > 1e-12)) return false;
    for (let r = c + 1; r < 8; r++) {
      const k = M[r * 9 + c] / p;
      if (k) for (let j = c + 1; j < 9; j++) M[r * 9 + j] -= k * M[c * 9 + j];
    }
  }
  for (let r = 7; r >= 0; r--) {
    let x = M[r * 9 + 8];
    for (let j = r + 1; j < 8; j++) x -= M[r * 9 + j] * out[j];
    out[r] = x / M[r * 9 + r];
  }
  return true;
}
