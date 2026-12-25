// 見えた通りの 3D 再生の材料（latticeMotion.ts の MotionTrack）を、答えの手順から直接求める。
// 手順が決まれば、どのマーカーがどのマスにあるかは全部分かっている。残る分からないものは「手順がどこまで進んだか」と「キューブの傾きと場所」
// だけなので、フレームごとに進みの候補を並べ、候補ごとに傾きを読めたマーカーに当てはめ、進みが戻らず体がなめらかに動く並びを選ぶ（動的計画法）。
// 層が回ったのか体が回ったのかは、読めたマーカー全部に合うほうに決まる。手順と時刻は変えない。DOM もカメラも知らない
import { type CubeState, NORMAL, OPPOSITE, type Vec3, faceletGeometry, moveFace } from "../../cube/model";
import { stickerIds } from "../../cube/stickers";
import { type WideGroup, axisTurn, moveQuarters, slicePair, wideTurnSeen } from "../../cube/wideMoves";
import { type Camera, type MarkerObs, type Pose, expRot, mulRR, orthonormal, rotDiff } from "./fit";
import { type MotionTrack, bodyRotOf, orientTurned, quatOf } from "./latticeMotion";
import { ROT24, STICKERS, type ShapeState, rotateAxis, turnSlice } from "./model";

export interface AnswerFrame {
  t: number;
  markers?: MarkerObs[];
  pose?: Pose; // 追跡の姿勢。格子は 24 通りに回しても同じ形なので、入り直すときの手がかりにだけ使う
}
export interface AnswerMove {
  move: number;
  start: number;
  end: number;
  orient?: number;
}
export interface AnswerMotionOptions {
  every: number; // 使うフレームの間隔（ms）
  pad: number; // 答えの時刻の前後これだけは、その手が回っているかもしれないとみる（ms）
  grid: number; // 1/4 回転の進みの候補の数
  tol: number; // 合うとみなす四隅のずれ（マーカーの辺に対する割合）
  tolMin: number; // その下限（px）
  body: number; // 体が bodyRate（度/ms）で回る 1 フレームごと（2 乗で増える）
  bodyRate: number;
  time: number; // 答えの時刻から 1 手ずれているフレームごと（層が見えていないときに効く）
  fastest: number; // 1 手がこれ（ms）より速く進む分に罰
  lost: number; // いちばん合う候補でも、合わないマーカーがこの割合を超えたら入り直す
  settled: number; // 当てはめの 1 回で傾きがこれ（ラジアン）より動かなければ終える
  keep: number; // いちばん安い並びよりこれより高い候補は捨てる
}
export const DEFAULT_ANSWER_MOTION: AnswerMotionOptions = { every: 12, pad: 120, grid: 6, tol: 0.35, tolMin: 3, body: 0.6, bodyRate: 0.4, time: 0.1, fastest: 25, lost: 0.25, settled: 0.01, keep: 12 };

const DEG = 180 / Math.PI;
const BEFORE_MS = 600; // 最初の手の前・最後の手の後も、これだけ材料にする
const AFTER_MS = 400;
const WIDE_PAD = 80;
const WIDEN = [3, 2, 1.4, 1]; // 当てはめの 1 回ごとに、合うとみなす範囲を狭める

// 色の状態 → ピースごとの向き（センターは動かない。向きは分からないので 0）
export function shapeOf(state: ArrayLike<number>): ShapeState {
  const at = new Int16Array(54).fill(-1);
  stickerIds(Array.from(state)).forEach((id, f) => id >= 0 && (at[id] = f));
  const out = new Int8Array(26);
  for (let c = 0; c < 26; c++) {
    const on = STICKERS.flatMap((h, id) => (h.cubie === c && id % 9 !== 4 && at[id] >= 0 ? [[h.normal, faceletGeometry(at[id]).normal]] : []));
    const r = ROT24.findIndex((R) => on.every(([a, b]) => [0, 1, 2].every((k) => R[k * 3] * a[0] + R[k * 3 + 1] * a[1] + R[k * 3 + 2] * a[2] === b[k])));
    out[c] = Math.max(0, r);
  }
  return out;
}

// 進みの候補: k 手を終え、次の手が u まで、（反対の面を同時に回すとき）その次の手が v まで進んだ
interface Step {
  k: number;
  u: number;
  v: number;
  at: number; // 合わせた進み（手の数）
  pts: (Float64Array | undefined)[]; // ID ごとの四隅（要るときに作る）
}
interface Node {
  s: Step;
  pose: Pose;
  cost: number;
  total: number;
  from: number;
}
export interface AnswerPoint {
  t: number;
  k: number;
  u: number;
  v: number;
  pose: Pose;
  cost: number; // 合わないマーカーの数（打ち切ったずれの和）
  n: number; // マーカーの数
}

export function answerPath(frames: readonly AnswerFrame[], moves: readonly AnswerMove[], start: ArrayLike<number>, cam: Camera, o: AnswerMotionOptions = DEFAULT_ANSWER_MOTION): AnswerPoint[] {
  const turns = moves.map((m) => {
    const n = NORMAL[moveFace(m.move)];
    const axis = n.findIndex((x) => x !== 0);
    const side = n[axis];
    const q = [1, 2, -1][m.move % 3];
    return { axis, side, q, full: (-Math.PI / 2) * side * q, half: q === 2 };
  });
  // k 手を終えた後のピースの向き
  const shapes: ShapeState[] = [shapeOf(start)];
  turns.forEach((x, i) => shapes.push(turnSlice(shapes[i], x.axis, x.side, x.side * x.q)));
  const together = moves.map((m, i) => i + 1 < moves.length && moveFace(moves[i + 1].move) === OPPOSITE[moveFace(m.move)] && moves[i + 1].start < m.end + 60);

  const steps = new Map<number, Step[]>(); // k ごとの候補（初めの 1 つは止まっているとき）
  const stepsOf = (k: number): Step[] => {
    let l = steps.get(k);
    if (l) return l;
    l = [];
    const g = k < moves.length ? o.grid * (turns[k].half ? 2 : 1) : 1;
    const g2 = together[k] ? o.grid * (turns[k + 1].half ? 2 : 1) : 1;
    for (let i = 0; i < g; i++) for (let j = 0; j < g2 + (together[k] ? 1 : 0); j++) l.push({ k, u: i / g, v: j / g2, at: k + i / g + j / g2, pts: [] });
    steps.set(k, l);
    return l;
  };
  const ptsOf = (s: Step, id: number): Float64Array => {
    const had = s.pts[id];
    if (had) return had;
    const R = ROT24[shapes[s.k][STICKERS[id].cubie]];
    let X = STICKERS[id].corners.map((p) => [0, 1, 2].map((r) => R[r * 3] * p[0] + R[r * 3 + 1] * p[1] + R[r * 3 + 2] * p[2]) as Vec3);
    for (const [i, u] of [[s.k, s.u], [s.k + 1, s.v]]) {
      if (!u) continue;
      const { axis, side, full } = turns[i];
      if ((X[0][axis] + X[2][axis]) * side > 1) X = X.map((p) => rotateAxis(axis, full * u, p));
    }
    return (s.pts[id] = Float64Array.from(X.flat()));
  };

  // 進み s のときの姿勢を、読めたマーカーの四隅に合わせる（ガウス・ニュートン。合わないマーカーは重みを落とす）
  const A = new Float64Array(42);
  const uv = new Float64Array(8);
  const ju = new Float64Array(6);
  const jv = new Float64Array(6);
  const fit = (s: Step, ms: readonly MarkerObs[], from: Pose): { pose: Pose; cost: number } => {
    let R = from.R;
    let t = from.t;
    let cost = 0;
    let still = false; // もう動かない: 残りの回を飛ばし、ずれだけ測る
    for (let it = 0; it <= WIDEN.length; it++) {
      const last = still || it === WIDEN.length;
      A.fill(0);
      cost = 0;
      for (const m of ms) {
        const X = ptsOf(s, m.id);
        const C = m.corners;
        let behind = false;
        for (let c = 0; c < 4; c++) {
          const x = X[3 * c];
          const y = X[3 * c + 1];
          const w = X[3 * c + 2];
          const z = R[6] * x + R[7] * y + R[8] * w + t[2];
          if (z < 0.5) behind = true;
          uv[2 * c] = cam.cx + (cam.f * (R[0] * x + R[1] * y + R[2] * w + t[0])) / z;
          uv[2 * c + 1] = cam.cy + (cam.f * (R[3] * x + R[4] * y + R[5] * w + t[1])) / z;
        }
        if (behind) {
          cost++;
          continue;
        }
        // センターのキャップは貼った向きが分からないので、4 通りのうちいちばん合うもの
        let e = Infinity;
        let shift = 0;
        for (let r = 0; r < (m.id % 9 === 4 ? 4 : 1); r++) {
          let d = 0;
          for (let c = 0; c < 4; c++) d += (uv[2 * ((c + r) % 4)] - C[2 * c]) ** 2 + (uv[2 * ((c + r) % 4) + 1] - C[2 * c + 1]) ** 2;
          if (d < e) {
            e = d;
            shift = r;
          }
        }
        const tol = Math.max(o.tolMin, o.tol * m.side);
        const d2 = e / 4 / (tol * tol);
        cost += Math.min(1, d2);
        if (last) continue;
        const near = d2 / WIDEN[it] ** 2;
        if (near >= 1) continue;
        const w = (1 - near) ** 2;
        for (let c = 0; c < 4; c++) {
          const q = (c + shift) % 4;
          const x = X[3 * q];
          const y = X[3 * q + 1];
          const v = X[3 * q + 2];
          const a0 = R[0] * x + R[1] * y + R[2] * v;
          const a1 = R[3] * x + R[4] * y + R[5] * v;
          const a2 = R[6] * x + R[7] * y + R[8] * v;
          const fz = cam.f / (a2 + t[2]);
          const px = (a0 + t[0]) / (a2 + t[2]);
          const py = (a1 + t[1]) / (a2 + t[2]);
          ju[0] = -px * a1 * fz;
          ju[1] = fz * a2 + px * a0 * fz;
          ju[2] = -fz * a1;
          ju[3] = fz;
          ju[4] = 0;
          ju[5] = -px * fz;
          jv[0] = -fz * a2 - py * a1 * fz;
          jv[1] = py * a0 * fz;
          jv[2] = fz * a0;
          jv[3] = 0;
          jv[4] = fz;
          jv[5] = -py * fz;
          const ru = C[2 * c] - uv[2 * q];
          const rv = C[2 * c + 1] - uv[2 * q + 1];
          for (let i = 0; i < 6; i++) {
            for (let j = i; j < 6; j++) A[i * 7 + j] += w * (ju[i] * ju[j] + jv[i] * jv[j]);
            A[i * 7 + 6] += w * (ju[i] * ru + jv[i] * rv);
          }
        }
      }
      if (last) break;
      for (let i = 0; i < 6; i++) {
        for (let j = 0; j < i; j++) A[i * 7 + j] = A[j * 7 + i];
        A[i * 8] = A[i * 8] * 1.0001 + 1;
      }
      for (let c = 0; c < 6; c++)
        for (let r = 0; r < 6; r++) {
          if (r === c) continue;
          const g = A[r * 7 + c] / A[c * 8];
          for (let j = c; j < 7; j++) A[r * 7 + j] -= g * A[c * 7 + j];
        }
      const d = (i: number) => A[i * 7 + 6] / A[i * 8];
      R = mulRR(expRot([d(0), d(1), d(2)]), R);
      t = [t[0] + d(3), t[1] + d(4), t[2] + d(5)];
      still = it > 0 && Math.abs(d(0)) + Math.abs(d(1)) + Math.abs(d(2)) < o.settled;
    }
    return { pose: { R: orthonormal(R), t }, cost };
  };
  // 追跡の姿勢を 24 通りに回して、手の途中でない候補のどれかにいちばん合うもの
  const enter = (still: Step[], fr: AnswerFrame): { pose: Pose; cost: number } | null => {
    let best: { pose: Pose; cost: number } | null = null;
    if (fr.pose)
      for (const s of still)
        for (const q of ROT24) {
          const f = fit(s, fr.markers!, { R: mulRR(fr.pose.R, q as number[]), t: fr.pose.t });
          if (!best || f.cost < best.cost) best = f;
        }
    return best;
  };

  const plan = (t: number) => moves.reduce((s, m) => s + Math.min(1, Math.max(0, (t - m.start) / Math.max(1, m.end - m.start))), 0);
  const cols: { t: number; ms: readonly MarkerObs[]; nodes: Node[] }[] = [];
  let lastT = -Infinity;
  for (const fr of frames) {
    if (fr.t - lastT < o.every || (fr.markers?.length ?? 0) < 2) continue;
    const ms = fr.markers!;
    let lo = 0;
    while (lo < moves.length && moves[lo].end + o.pad <= fr.t) lo++;
    let hi = lo;
    while (hi < moves.length && moves[hi].start - o.pad < fr.t) hi++;
    const list: Step[] = [];
    for (let k = lo; k <= hi; k++)
      for (const s of stepsOf(k)) if ((!s.u || k < hi) && (!s.v || k + 1 < hi)) list.push(s);
    const still = list.filter((s) => !s.u && !s.v);
    const prev = cols[cols.length - 1];
    const want = plan(fr.t);
    const late = (s: Step) => o.time * Math.abs(s.at - want);
    let nodes: Node[];
    if (!prev) {
      const f = ms.length >= 4 ? enter(still, fr) : null;
      if (!f || f.cost > 0.3 * ms.length) continue;
      nodes = list.map((s) => {
        const x = fit(s, ms, f.pose);
        const cost = x.cost + late(s);
        return { s, pose: x.pose, cost, total: cost, from: -1 };
      });
    } else {
      const dt = fr.t - prev.t;
      nodes = list.map((s) => {
        // 始めの姿勢は、前のフレームの、進みが近くて安い候補のもの
        let init = prev.nodes[0];
        let bd = Infinity;
        for (const p of prev.nodes) {
          const d = Math.abs(s.at - p.s.at) + 0.3 * p.total;
          if (d < bd) {
            bd = d;
            init = p;
          }
        }
        const x = fit(s, ms, init.pose);
        return { s, pose: x.pose, cost: x.cost + late(s), total: Infinity, from: -1 };
      });
      let low = Infinity;
      for (const n of nodes) low = Math.min(low, n.cost);
      if (ms.length >= 4 && low > o.lost * ms.length) {
        const f = enter(still, fr);
        if (f && f.cost < low)
          for (const n of nodes) {
            const x = fit(n.s, ms, f.pose);
            const cost = x.cost + late(n.s);
            if (cost < n.cost) {
              n.cost = cost;
              n.pose = x.pose;
            }
          }
      }
      for (const n of nodes) {
        let best = Infinity;
        prev.nodes.forEach((p, i) => {
          const a = p.s;
          const b = n.s;
          if (p.total >= best || b.at < a.at - 1e-9 || (a.k === b.k && (b.u < a.u || b.v < a.v))) return;
          const fast = Math.max(0, ((b.at - a.at) * o.fastest) / dt - 1);
          const spin = (rotDiff(p.pose.R, n.pose.R) * DEG) / dt / o.bodyRate;
          const c = p.total + 0.3 * fast * fast + o.body * Math.min(9, spin * spin);
          if (c < best) {
            best = c;
            n.from = i;
          }
        });
        n.total = best + n.cost;
      }
      nodes = nodes.filter((n) => n.total < Infinity);
      if (!nodes.length) continue;
    }
    nodes.sort((a, b) => a.total - b.total);
    const low = nodes[0].total;
    nodes = nodes.filter((n) => n.total <= low + o.keep);
    for (const n of nodes) n.total -= low;
    cols.push({ t: fr.t, ms, nodes });
    lastT = fr.t;
  }
  const out: AnswerPoint[] = [];
  let i = 0;
  for (let c = cols.length - 1; c >= 0; c--) {
    const { t, ms, nodes } = cols[c];
    const { s, pose, cost, from } = nodes[i];
    i = from;
    let p: AnswerPoint = { t, k: s.k, u: s.u, v: s.v, pose, cost, n: ms.length };
    // 候補の間の進みに合わせ直す: 両隣との 3 点のずれを放物線とみて、いちばん低い所
    const near = (x: { k: number; u: number; v: number }): AnswerPoint => ({ ...p, ...x, ...fit({ ...x, at: 0, pts: [] }, ms, p.pose) });
    const half = (k: number) => 0.5 / o.grid / (turns[k].half ? 2 : 1);
    for (const key of ["u", "v"] as const) {
      if (!p[key]) continue;
      const { k, u, v } = p;
      const h = half(k + (key === "v" ? 1 : 0));
      const at = (d: number) => near({ k, u, v, [key]: Math.min(1, Math.max(0, p[key] + d)) });
      const [a, mid, b] = [at(-h), at(0), at(h)];
      const bend = a.cost + b.cost - 2 * mid.cost;
      p = [mid, a, b, ...(bend > 1e-9 ? [at(Math.max(-h, Math.min(h, (0.5 * h * (a.cost - b.cost)) / bend)))] : [])].reduce((x, y) => (y.cost < x.cost ? y : x));
    }
    // 止まっているとした所でも、すぐ後か前で回っている手なら、回し始め・回し終わりかもしれない
    if (!s.u && !s.v) {
      const next = out[out.length - 1];
      const prev = i >= 0 ? cols[c - 1].nodes[i].s : null;
      const tries = [...(next?.k === s.k && next.u ? [{ k: s.k, u: half(s.k), v: 0 }] : []), ...(prev?.k === s.k - 1 && prev.u ? [{ k: s.k - 1, u: 1 - half(s.k - 1), v: 0 }] : [])];
      for (const x of tries) {
        const q = near(x);
        if (q.cost < p.cost) p = q;
      }
    }
    out.push(p);
  }
  return out.reverse();
}

/** 答えの手順（moves・start）と、読めたマーカー（frames）から、傾き・層の進み・2 層回し */
export function answerMotion(all: readonly AnswerFrame[], moves: readonly AnswerMove[], start: CubeState | number[], cam: Camera, o: AnswerMotionOptions = DEFAULT_ANSWER_MOTION): MotionTrack {
  if (!moves.length) return { poses: [], curves: [] };
  const from = moves[0].start - BEFORE_MS;
  const to = moves[moves.length - 1].end + AFTER_MS;
  const path = answerPath(all.filter((f) => f.t >= from && f.t <= to), moves, start, cam, o);
  const round = (v: number, d: number) => Math.round(v * d) / d;
  const poses = path.map((p) => [round(p.t, 10), ...quatOf(p.pose.R.map((v, k) => (k < 3 ? v : -v))).map((v) => round(v, 10000))]);
  // 手ごとの進み: 止まっていた最後の点から、回り切った最初の点まで
  const curves: MotionTrack["curves"] = [];
  let a = 0;
  moves.forEach((_, i) => {
    const at = (p: AnswerPoint) => (i < p.k ? 1 : i === p.k ? p.u : i === p.k + 1 ? p.v : 0);
    while (a < path.length && at(path[a]) === 0) a++;
    let z = a;
    while (z < path.length && at(path[z]) < 1) z++;
    if (a > 0 && z < path.length) curves.push({ i, pts: path.slice(a - 1, z + 1).map((p) => [round(p.t, 10), round(at(p), 1000)]) });
    a = Math.max(0, a - 1); // 次の手が同時に回っていることがある
  });
  // 2 層回し・中層回し: 手の間に、キューブ全体がその手の軸のまわりに手と反対に回った
  const wide: WideGroup[] = [];
  const body = path.map((p) => ({ t: p.t, R: p.pose.R, turn: null, sight: new Int16Array(0) }));
  const rot = bodyRotOf(body);
  const turned = (i: number, n: number): boolean => {
    const { axis, q } = moveQuarters(moves[i].move);
    if (!orientTurned(moves, i, n, axisTurn(axis, -q))) return false;
    const group = moves.slice(i, i + n);
    const s = Math.min(...group.map((m) => m.start)) - WIDE_PAD;
    const D = rot(s, Math.max(...group.map((m) => m.end)) + WIDE_PAD);
    const f = body.filter((x) => x.t <= s).pop();
    // 軸のカメラでの向き（y 上・z 手前）
    return !!D && !!f && wideTurnSeen(moves[i].move, D, [f.R[axis], -f.R[3 + axis], -f.R[6 + axis]]);
  };
  for (let i = 0; i < moves.length; i++) {
    if (i + 1 < moves.length && slicePair(moves[i], moves[i + 1]) && turned(i, 2)) {
      wide.push({ i, n: 2 });
      i++;
    } else if (turned(i, 1)) wide.push({ i, n: 1 });
  }
  return { poses, curves, ...(wide.length ? { wide } : {}) };
}
