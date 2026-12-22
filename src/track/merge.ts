// 表示用: 同じ面を続けて素早く回した手（R R）を1手（R2）にまとめる。
// 半回転をゆっくり回すと、途中の 90° の状態が一瞬安定して見えて2手に分かれることがあるため。
// 開始・終了時刻を持つ手（start / end）は、まとめた手の開始を前の手、終了を後の手から取る。前の手の回し終わりから
// 止まらずに（gapMs 以内に）次の手を回し始めていれば、観測の間隔が空いていても（カメラが遅い）まとめる。
import { type CubeState, OPPOSITE, VIEW, applyMove, moveFace } from "../cube/model";
import { stickerIds } from "../cube/stickers";
import type { DecodedMove, Observation } from "./types";

// keepApart(a, b): 2 つを別の手として残すか（どちらも層が動いたのを見た、間で層が止まった本当の 2 手。精密解析: separateMotions）
export function mergeQuickRepeats<T extends DecodedMove & { start?: number; end?: number }>(moves: T[], windowMs = 450, gapMs = 100, keepApart?: (a: T, b: T) => boolean): T[] {
  const out: T[] = [];
  for (const m of moves) {
    const last = out[out.length - 1];
    if (last && keepApart?.(last, m)) {
      out.push(m);
      continue;
    }
    const continuous = last?.end !== undefined && m.start !== undefined && m.start - last.end < gapMs;
    if (last && moveFace(last.move) === moveFace(m.move) && (m.t - last.t < windowMs || continuous)) {
      const amount = ((last.move % 3) + 1 + (m.move % 3) + 1) % 4;
      out.pop();
      if (amount) {
        const merged: T = { ...m, move: moveFace(m.move) * 3 + amount - 1, orient: last.orient, inferred: last.inferred || m.inferred };
        if (last.t0 !== undefined) merged.t0 = last.t0;
        if (last.start !== undefined) merged.start = last.start;
        if (!merged.inferred) delete merged.inferred;
        out.push(merged);
      }
      continue;
    }
    out.push(m);
  }
  return out;
}


// 再構成の結果を整える: 同じ面の手が続いたら 1 手にまとめ（R R → R2、U2 U' → U）、打ち消し合えば取り除く
// （R2 R2・F … F' → なし。取り除いて隣り合ったものも続けて）。反対の面の手は順番を入れ替えても同じなので、
// 1 手挟まっていてもまとめる（L R' L' → R'）。回転途中の見え方や指の誤読から、1 つの手が分かれて読まれたり、
// 回して戻す雑音が入ったりする。人が同じ面を続けて回すのは 180° を 2 回に分けたときくらいなので、まとめても失うものは少ない
// keepApart(a, b): まとめずに別の手として残すか。精密解析は、どちらも層が動いたのをフレームから見つけていて、間で層が止まっていた
// 手（separateMotions）は本当に回した 2 手なので残す（R R'・U U のような無駄な動きも、その人が実際に回した手順として記録する）
export function simplifyMoves<T extends DecodedMove>(moves: T[], keepApart?: (a: T, b: T) => boolean): T[] {
  const out: T[] = [];
  const amount = (m: number) => (m % 3) + 1; // 1 = 90°, 2 = 180°, 3 = -90°
  for (const m of moves) {
    const f = moveFace(m.move);
    let j = out.length - 1;
    if (j >= 1 && moveFace(out[j].move) === OPPOSITE[f] && moveFace(out[j - 1].move) === f) j--;
    if (j >= 0 && moveFace(out[j].move) === f && !keepApart?.(out[j], m)) {
      const sum = (amount(out[j].move) + amount(m.move)) % 4;
      if (!sum) {
        out.splice(j, 1);
        continue;
      }
      const a = out[j];
      const merged: T = { ...m, move: f * 3 + sum - 1, orient: a.orient, inferred: a.inferred || m.inferred };
      if (a.t0 !== undefined) merged.t0 = a.t0;
      if (!merged.inferred) delete merged.inferred;
      out[j] = merged;
      continue;
    }
    out.push(m);
  }
  return out;
}

// 2 つの手が、別々に回した本当の手（無駄な動き）か: 打ち消し合う組（R R'・U2 U2）で、どちらも層が動いたのをフレームから見つけていて
// （推定の手ではない）、前の手の回し終わり（層が止まって見えた: endExact）と次の手の回し始め（exact）の両方がフレームから決まり、
// その間 SEPARATE_MS より長く層が止まっていた。向きが逆の 2 手は 1 回の動きではありえない。同じ向きに続けて回した手（U U）は
// U2 と同じなのでまとめる（カメラが遅いと半回転の途中の 90° が止まって見え、1 回の U2 が 2 手に分かれて読まれる）。
// 決められない手は観測の時刻なので使わない。誤読を打ち消し合う 2 手で説明したもの（層は動いていない）は当てはまらない
export const SEPARATE_MS = 80;
interface MotionTiming {
  move: number;
  moved?: boolean;
  inferred?: boolean;
  start?: number;
  end?: number;
  exact?: boolean;
  endExact?: boolean;
}
// sameMs: 打ち消し合わない組（U U・U U2）も、間で層がこれ（ms）より長く止まっていれば残す（RefineInput.sameApart。240fps なら半回転の途中で
// こんなに長く止まって見えることはない）
export function separateMotions(a: MotionTiming, b: MotionTiming, sameMs?: number): boolean {
  if (!a.moved || !b.moved || a.inferred || b.inferred || !a.endExact || !b.exact) return false;
  if (a.start === undefined || a.end === undefined || b.start === undefined || a.end <= a.start) return false;
  if ((((a.move % 3) + 1 + (b.move % 3) + 1) % 4) !== 0) return sameMs !== undefined && b.start - a.end > sameMs;
  return b.start - a.end > SEPARATE_MS;
}

// 同じ面の 2 手の間の状態を観測がはっきり見ていたか（佑樹さん 12/18: 同じ層を間をあけて 2 回回した手 L L を L2 にまとめると、間の
// 状態が答えと食い違い、時刻もずれた → docs/history.md の「追跡の作り直し」）。手の並び moves を始まりの状態から回した各状態と、観測の
// 読んだ ID（カメラの面 × マス）を、いちばん合う向き（24 通り）で照らす。a の後・b の前の観測のうち、ID が minIds 枚以上読めて、その時刻の
// 状態に読みが misses 枚以内で合い、まとめたときの同じ時刻の状態（b を a と一緒に回したもの）より margin 枚以上よく合うものが minObs 個以上
// あれば、別の手として残す。
// moves に入っていない手（まとめた後の手）は分からないので false
export interface SeenApartOptions {
  minIds: number;
  misses: number;
  margin: number;
  minObs: number;
  minFaces?: number; // 読めた ID が 2 枚以上ある面がこの数以上の観測だけ数える（1 面だけだと向きを選べて合いやすい）
}
export const SEEN_APART: SeenApartOptions = { minIds: 6, misses: 1, margin: 3, minObs: 2, minFaces: 2 };
export function seenApart<T extends DecodedMove>(moves: T[], start: CubeState, observations: Observation[], o: SeenApartOptions = SEEN_APART): (a: T, b: T) => boolean {
  const index = new Map<T, number>();
  moves.forEach((m, i) => index.set(m, i));
  const states: CubeState[] = [start];
  for (const m of moves) states.push(applyMove(states[states.length - 1], m.move));
  const idsOf = new Map<CubeState, Int16Array>();
  const ids = (st: CubeState) => {
    let v = idsOf.get(st);
    if (!v) idsOf.set(st, (v = Int16Array.from(stickerIds(st))));
    return v;
  };
  const read = observations.map((ob) => {
    const out: number[] = [];
    let faces = 0;
    for (const f of ob.faces) {
      let k = 0;
      f.ids?.forEach((id, c) => id >= 0 && k++ >= 0 && out.push(f.slot * 9 + c, id));
      if (k >= 2) faces++;
    }
    return faces >= (o.minFaces ?? 0) ? out : [];
  });
  const fit = (st: CubeState, r: number[]) => {
    const s = ids(st);
    let best = 0;
    for (let q = 0; q < 24; q++) {
      let a = 0;
      for (let j = 0; j < r.length; j += 2) if (s[VIEW[q * 54 + r[j]]] === r[j + 1]) a++;
      if (a > best) best = a;
    }
    return best;
  };
  return (a, b) => {
    const ia = index.get(a);
    const ib = index.get(b);
    if (ia === undefined || ib === undefined || ib <= ia) return false;
    let n = 0;
    for (let j = 0; j < observations.length && n < o.minObs; j++) {
      const ob = observations[j];
      if (ob.t < a.t || ob.t >= b.t) continue;
      const r = read[j];
      const cnt = r.length / 2;
      if (cnt < o.minIds) continue;
      // その観測の時刻の状態（a の後〜b の前。間に反対の面の手が挟まっていれば、その時刻までに回したもの）と、まとめた並びの同じ時刻の
      // 状態（b を a と一緒に回した: 反対の面の手とは入れ替えられるので、その状態に b を当てたもの）を比べる
      let k = ia + 1;
      for (let j = ia + 1; j < ib; j++) if (moves[j].t <= ob.t) k = j + 1;
      const mid = fit(states[k], r);
      if (mid >= cnt - o.misses && mid - fit(applyMove(states[k], b.move), r) >= o.margin) n++;
    }
    return n >= o.minObs;
  };
}
