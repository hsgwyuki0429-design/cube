// 案B（計画メモ 3 章）: キューブ当てはめの「体が回った」を、前後のフレームで「層を回した」に決め直す。
// カメラにいちばん近い面の層（スロー 2 本ではほぼ D）を回すと、止まっている層のマーカーは 0〜2 枚しか読めないことが多い。当てはめは
// 1 フレームずつ一番合う形を選ぶので、見えているマーカーが全部その層にあると「キューブ全体が回った」と見る（体 = 回っている層）。
// そこで、層が回っていないことになっている区間で、見えているマーカーがずっと 1 つの層にあり、その間に体がその層の軸のまわりに
// 短い時間で 90° の倍数だけ回って止まったら、体は回し始めの前の姿勢のまま、その層を回したとする。
// 区間の後の姿勢は当てはめのまま（格子は 1/4 回転で同じ形なので、見えているマスの場所はどちらでも同じ）。DOM もカメラも知らない
import type { LatticeFrame } from "./latticeMotion";
import { SLOTS } from "./lattice";

export interface RedoOptions {
  speed: number; // 体がこれ（度/フレーム）より速く回ったフレームを区間にする
  minDeg: number; // 区間の間に回った角度がこれ以上
  slack: number; // 90° の倍数からこれ以内
  axisSlack: number; // 回転の角度と、層の軸のまわりの角度の差がこれ以内（ほかの軸のまわりにも回っていれば使わない）
  maxMs: number; // 区間の長さ（回し始めの前のフレームから）
  share: number; // 区間のフレームのうち、見えているマーカーが 1 つの層にある（外れ 1 枚まで・層に 2 枚以上）フレームの割合
  // 当てはめが別の層を回していると見たフレームも区間に入れる（見えているマーカーの多くが回っている層にあれば、その層の向きを見えている向きにする）。
  // ID の読めない四角も当てはめに渡すと、見えている層だけが回ったのを「別の層が回った」と見ることが増えるため
  turnFrames?: boolean;
}
export const DEFAULT_REDO: RedoOptions = { speed: 2, minDeg: 60, slack: 25, axisSlack: 8, maxMs: 250, share: 0.8 };

export interface RedoSegment {
  from: number; // frames の番号（回し始めの前のフレーム）
  to: number;
  axis: number;
  layer: number;
  deg: number; // 体が回ったことになっていた角度（格子の軸のまわりに右手）
}

const RAD = 180 / Math.PI;
// Aᵀ·B
function mt(A: readonly number[], B: readonly number[]): number[] {
  const o = new Array(9).fill(0);
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) o[r * 3 + c] = A[r] * B[c] + A[3 + r] * B[3 + c] + A[6 + r] * B[6 + c];
  return o;
}
function angle(A: readonly number[], B: readonly number[]): number {
  let tr = 0;
  for (let k = 0; k < 9; k++) tr += A[k] * B[k];
  return Math.acos(Math.max(-1, Math.min(1, (tr - 1) / 2))) * RAD;
}
// 格子の軸 a のまわりの角度（ラジアン）
const about = (D: readonly number[], a: number) => (a === 0 ? Math.atan2(D[7], D[4]) : a === 1 ? Math.atan2(D[2], D[0]) : Math.atan2(D[3], D[0]));

// 見えているマーカーの向き: 当てはめが層を回していて、見えているマーカーの半分より多くがその層にあれば 体 · 層の回転、ほかは体
function seen(f: LatticeFrame): number[] {
  const tn = f.turn;
  if (!tn) return f.R;
  let inL = 0;
  let n = 0;
  for (let s = 0; s < 54; s++)
    if (f.sight[s] >= 0) {
      n++;
      if (SLOTS[s].pos[tn.axis] === tn.layer) inL++;
    }
  if (inL * 2 <= n) return f.R;
  const c = Math.cos(tn.angle);
  const sn = Math.sin(tn.angle);
  const T = tn.axis === 0 ? [1, 0, 0, 0, c, -sn, 0, sn, c] : tn.axis === 1 ? [c, 0, sn, 0, 1, 0, -sn, 0, c] : [c, -sn, 0, sn, c, 0, 0, 0, 1];
  const R = f.R;
  const o = new Array(9).fill(0);
  for (let r = 0; r < 3; r++) for (let q = 0; q < 3; q++) o[r * 3 + q] = R[r * 3] * T[q] + R[r * 3 + 1] * T[3 + q] + R[r * 3 + 2] * T[6 + q];
  return o;
}

// frames を書き換えたものを返す（元の配列とフレームは変えない）。決め直した区間のフレームは、姿勢を回し始めの前のまま・回っている層を
// その層・読み（sight）をなし（回っている途中の層のマスを止まった位置として読まない）にする
export function redoLayerTurns(frames: LatticeFrame[], o: RedoOptions = DEFAULT_REDO): { frames: LatticeFrame[]; segments: RedoSegment[] } {
  const out = frames.slice();
  const segments: RedoSegment[] = [];
  const tf = !!o.turnFrames;
  const Rv = frames.map((f) => (tf ? seen(f) : f.R));
  const blocked = (k: number) => !tf && !!frames[k].turn;
  const v = Rv.map((R, j) => (j ? angle(R, Rv[j - 1]) : 0));
  let j = 1;
  while (j < frames.length) {
    if (v[j] <= o.speed || blocked(j)) {
      j++;
      continue;
    }
    const s0 = j - 1;
    let e = j;
    // 1 フレームだけ遅いのは続きとする
    while (e + 1 < frames.length && !blocked(e + 1) && (v[e + 1] > o.speed || (e + 2 < frames.length && v[e + 2] > o.speed)) && frames[e + 1].t - frames[s0].t <= o.maxMs) e++;
    const D = mt(Rv[s0], Rv[e]);
    const tot = angle(Rv[e], Rv[s0]);
    let found: RedoSegment | null = null;
    for (let a = 0; a < 3 && !found; a++) {
      const deg = about(D, a) * RAD;
      if (Math.abs(Math.abs(deg) - tot) > o.axisSlack) continue;
      if (Math.abs(deg) < o.minDeg || Math.abs(deg - 90 * Math.round(deg / 90)) > o.slack) continue;
      for (const layer of [-1, 0, 1]) {
        let good = 0;
        for (let k = s0; k <= e; k++) {
          let inL = 0;
          let off = 0;
          const sg = frames[k].sight;
          for (let s = 0; s < 54; s++) if (sg[s] >= 0) SLOTS[s].pos[a] === layer ? inL++ : off++;
          if (inL >= 2 && off <= 1) good++;
        }
        if (good >= o.share * (e - s0 + 1)) {
          found = { from: s0, to: e, axis: a, layer, deg };
          break;
        }
      }
    }
    if (found) {
      segments.push(found);
      const a = found.axis;
      const R0 = frames[s0].R;
      let acc = 0;
      let prev = 0;
      for (let k = s0 + 1; k <= e; k++) {
        const x = about(mt(Rv[s0], Rv[k]), a);
        let d = x - prev;
        d -= 2 * Math.PI * Math.round(d / (2 * Math.PI));
        acc += d;
        prev = x;
        out[k] = { ...frames[k], R: R0, turn: { axis: a, layer: found.layer, angle: acc }, sight: new Int16Array(54).fill(-1) };
      }
    }
    j = e + 1;
  }
  return { frames: out, segments };
}
