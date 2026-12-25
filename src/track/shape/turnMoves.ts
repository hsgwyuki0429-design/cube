// どの面を何回回したかを、デコーダの答えと層の回しの読み（layerPair.ts）を突き合わせて決める。
// デコーダの答えは状態の変化（ID）で決まるので、回してすぐ戻した手（L L'）は間の状態が見えないと出てこず、U2 を続けて回したか 2 回に分けたかも
// 分からない。見えた回しの並びと突き合わせ、同じだけ状態が変わる区間は、見えた回しの並びに置き換える。状態の変化は変えない
import { type CubeState, OPPOSITE, applyMove, moveFace } from "../../cube/model";
import type { DecodedMove } from "../types";
import { type PairTurn, pairMove } from "./layerPair";

// 突き合わせの重さ: 合わない答えの手 1 つ・使わない見えた回し 1 つがそれぞれ 1
const EXTRA = 0.5; // 答えより多い・少ない回し 1 つ（90° ごと）
const SPLIT = 0.1; // 答えの 2 手以上をまとめて置き換える
const REACH_MS = 500; // 答えの手の時刻から、これより離れた回しは使わない
const SLACK_MS = 400; // 時刻のずれがこれだけで、手 1 つ分の重さ
const MAX_MOVES = 4; // 1 つの区間の答えの手の数
const MAX_TURNS = 8; // 同じく見えた回しの数
/** 同じ向きに続けた 2 回の間が、これより長く止まっていれば 2 手（短ければ 180° の 1 手） */
export const APART_MS = 100;

export interface TurnTime {
  start: number;
  end: number;
  seen: boolean;
}
export interface TurnedMove<T> {
  m: T;
  at: TurnTime | null; // 見えた回しの回し始めと回し終わり（null = 見えていない）
}
interface Step {
  i: number; // 前の答えの手の番号
  j: number;
  used: number[] | null; // 置き換える回し（null = 答えの手をそのまま残すか、回しを使わない）
}
const same = (x: CubeState, y: CubeState) => {
  for (let i = 0; i < 54; i++) if (x[i] !== y[i]) return false;
  return true;
};
const amount = (m: number) => (m % 3) + 1; // 1 = 90°, 2 = 180°, 3 = -90°
const quarters = (m: DecodedMove) => (m.move % 3 === 1 ? 2 : 1);

/** moves はデコーダの答え（まとめる前）、from は始まりの状態 */
export function movesFromTurns<T extends DecodedMove>(moves: readonly T[], from: CubeState, all: readonly PairTurn[]): TurnedMove<T>[] {
  const n = moves.length;
  if (!n) return [];
  const t0 = (i: number) => moves[i].t0 ?? moves[i].t;
  const turns = all.filter((e) => pairMove(e) >= 0 && e.mid > t0(0) - REACH_MS && e.mid < moves[n - 1].t + REACH_MS).sort((x, y) => x.mid - y.mid);
  const hand = turns.map(pairMove);
  const states: CubeState[] = [from];
  for (const m of moves) states.push(applyMove(states[states.length - 1], m.move));

  const W = turns.length + 1;
  const cost = new Float64Array((n + 1) * W).fill(Number.POSITIVE_INFINITY);
  const back = new Array<Step>((n + 1) * W);
  cost[0] = 0;
  const go = (i: number, j: number, c: number, s: Step) => {
    if (c >= cost[i * W + j]) return;
    cost[i * W + j] = c;
    back[i * W + j] = s;
  };
  for (let i = 0; i <= n; i++)
    for (let j = 0; j < W; j++) {
      const c = cost[i * W + j];
      if (c === Number.POSITIVE_INFINITY) continue;
      if (i < n) go(i + 1, j, c + 1, { i, j, used: null });
      if (j < W - 1) go(i, j + 1, c + (turns[j].seen ? 1 : 0.5), { i, j, used: null });
      // 同じ状態に着くまで回しを足していく（着いたら、その先は次の区間）
      let s = states[i];
      const used: number[] = [];
      for (let q = j, met = false; q < W - 1 && used.length < MAX_TURNS && !met; q++) {
        s = applyMove(s, hand[q]);
        used.push(q);
        if (same(s, states[i])) {
          met = true;
          // 打ち消し合う回しを足す。最初の手の前と最後の手の後には足さない（タイムの両端を延ばさない）
          if (i > 0 && i < n && used.every((x) => turns[x].seen && turns[x].mid > t0(i - 1) && turns[x].mid < moves[i].t)) go(i, q + 1, c + EXTRA * used.length, { i, j, used: [...used] });
        }
        for (let a = 1; a <= MAX_MOVES && i + a <= n; a++) {
          if (!same(s, states[i + a])) continue;
          met = true;
          // 打ち消し合って何も変わらない区間どうし（B B' と R R'）は、同じ面のときだけ同じ手とみる
          if (same(s, states[i]) && used.some((x) => !moves.slice(i, i + a).some((m) => moveFace(m.move) === moveFace(hand[x])))) continue;
          const away = used.map((x) => Math.max(0, t0(i) - turns[x].mid, turns[x].mid - moves[i + a - 1].t));
          if (Math.max(...away) > REACH_MS) continue;
          const old = moves.slice(i, i + a).reduce((z, m) => z + quarters(m), 0);
          go(i + a, q + 1, c + EXTRA * Math.abs(used.length - old) + (a > 1 ? SPLIT : 0) + away.reduce((x, y) => x + y, 0) / away.length / SLACK_MS, { i, j, used: [...used] });
        }
      }
    }

  const path: { i: number; s: Step }[] = [];
  for (let i = n, j = W - 1; i || j; ) {
    const s = back[i * W + j];
    path.unshift({ i, s });
    ({ i, j } = s);
  }
  const out: TurnedMove<T>[] = [];
  path.forEach(({ i, s }, x) => {
    const old = moves.slice(s.i, i);
    if (!s.used) {
      for (const m of old) push(out, { m, at: null });
      return;
    }
    // 打ち消し合う回しは、前後の手が見えた回しと合っている所だけ（食い違っている所の回しは、層の取り違えかもしれない）
    if (!old.length && !(path[x - 1]?.s.used && path[x + 1]?.s.used)) return;
    for (const q of s.used) {
      const e = turns[q];
      const at = { start: e.start, end: Math.max(e.start + 1, e.end), seen: e.seen };
      if (old.length === 1 && s.used.length === 1) {
        push(out, { m: old[0], at });
        continue;
      }
      // タイムの両端は答えの時刻のまま（端は refine.ts がフレームから決める）
      const first = !s.i && q === s.used[0];
      const last = i === n && q === s.used[s.used.length - 1];
      const m = { ...(old[0] ?? moves[s.i - 1]), move: hand[q], t0: first ? t0(0) : e.start, t: last ? moves[n - 1].t : e.end } as T;
      delete m.inferred;
      if (old.some((o) => o.inferred)) m.inferred = true;
      push(out, { m, at });
    }
  });
  return out;
}

// 続けて回した同じ面の 2 手（間に反対の面の手が 1 つあってもよい）を、1 手にするか、2 手のまま残すか
function push<T extends DecodedMove>(out: TurnedMove<T>[], b: TurnedMove<T>): void {
  const f = moveFace(b.m.move);
  let j = out.length - 1;
  if (j >= 1 && moveFace(out[j].m.move) === OPPOSITE[f] && moveFace(out[j - 1].m.move) === f) j--;
  const a = out[j];
  if (!a || moveFace(a.m.move) !== f) {
    out.push(b);
    return;
  }
  const sum = (amount(a.m.move) + amount(b.m.move)) % 4;
  // 打ち消し合う 2 手は、どちらかの回しが見えていれば本当に回した手。見えていなければ、回転途中の見え方・誤読
  if (!sum) {
    if (a.at || b.at) out.push(b);
    else out.splice(j, 1);
    return;
  }
  // 同じ向きの 90° が 2 つなら、間で止まっていれば 2 手（見えていない回しは、答えの時刻で）。ほかの組は、どちらも見えていれば 2 手
  const gap = (b.at?.start ?? b.m.t0 ?? b.m.t) - (a.at?.end ?? a.m.t);
  if (sum === 2 && a.m.move % 3 !== 1 ? gap > APART_MS : a.at && b.at) {
    out.push(b);
    return;
  }
  const m = { ...b.m, move: f * 3 + sum - 1, orient: a.m.orient } as T;
  if (a.m.t0 !== undefined) m.t0 = a.m.t0;
  if (a.m.inferred) m.inferred = true;
  out[j] = { m, at: a.at && b.at ? { start: a.at.start, end: b.at.end, seen: a.at.seen && b.at.seen } : null };
}
