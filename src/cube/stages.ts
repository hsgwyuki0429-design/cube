// ソルブの段階（CFOP: クロス / F2L 1〜4 / OLL / PLL）の区切りと、F2L のどの区間でどのペアを入れたか。手順だけから決める。DOM を知らない。
// 「最初に条件を満たした手」だけで区切ると、次の所でずれた（docs/history.md「段階の区切りと F2L のペアの見せ方」）:
// - 手順と手順の境で手がまとまる・打ち消し合う（L' の次に L2 → L、F' の次に F → 手なし）と、OLL が済んだ形が手と手の間に現れず、
//   PLL の終わりまで OLL になる → 境に隠れた 1 手を補って見る（merged）
// - OLL の途中の手を読み違えて F2L が崩れたままの記録では、覚えた手順（Sune など）の終わりを OLL の終わりとみなす（guessed）
// - F2L では、次のペアを入れるために、入れたペアを一度出して入れ直すことがある → 区間の始めと終わりを比べて、増えたペアを入れたとみなす
import { crossDone, crossFaceOf, f2lDone, ollDone } from "./analysis";
import { SHOW_ALGS } from "./algNames";
import { toCenterMoves } from "./algorithms";
import { type Slot, slotDone, slotsFor } from "./f2l";
import { type CubeState, NUM_ORIENTATIONS, OPPOSITE, applyMove, cubeFaceAt, isSolved, moveFace, relativeMove } from "./model";

export interface Stages {
  face: number; // クロスの面
  cross: number; // 以下、何手回した後に済んだか
  pairs: [number, number, number, number];
  slots: Slot[][]; // F2L 1〜4 の区間で入ったペア（同じ手で 2 つ入れば、はじめの区間に 2 つ）
  oll: number;
  pll: number;
  guessed: boolean; // OLL の終わりを、覚えた手順の終わりから見込んだ
}

export function statesOf(start: CubeState, moves: number[]): CubeState[] {
  const states: CubeState[] = [start];
  for (const m of moves) states.push(applyMove(states[states.length - 1], m));
  return states;
}

// from 手目から後で、条件が最初に満たされる手の数。手と手の間に隠れた形も見る: 次の手と同じ面の手がまとまっている（その手までを前の段階に
// 入れる）・上の面でない同じ面の手が打ち消し合って消えている。見つからなければ −1
function firstDone(states: CubeState[], moves: number[], from: number, top: number, done: (s: CubeState) => boolean): number {
  for (let k = from; k < states.length; k++) {
    if (done(states[k])) return k;
    if (k >= moves.length) break;
    for (let x = 0; x < 18; x++) {
      if (x === moves[k] || moveFace(x) === top) continue;
      if (done(applyMove(states[k], x))) return moveFace(x) === moveFace(moves[k]) ? k + 1 : k;
    }
  }
  return -1;
}

// 最後の面のコーナーの向きをそろえる手順（OLL の終わりに来る）。クロスの面を下にした 4 通りの持ち方で探す
const CORNER_OLL = new Set(["Sune", "Antisune", "H", "Pi", "U", "T", "L"]);
const PLL_MIN = 7; // これより短い残りは PLL ではない
let ollAlgs: number[][] | null = null;
function lastOllAlg(moves: number[], from: number, to: number, face: number): number {
  ollAlgs ??= SHOW_ALGS.filter(([n]) => CORNER_OLL.has(n)).map(([, a]) => toCenterMoves(a));
  let end = -1;
  for (let o = 0; o < NUM_ORIENTATIONS; o++) {
    if (cubeFaceAt(o, 3) !== face) continue;
    const rel = moves.slice(from, to).map((m) => relativeMove(m, o));
    for (const a of ollAlgs) for (let i = 0; i + a.length <= rel.length; i++) if (a.every((m, j) => rel[i + j] === m)) end = Math.max(end, from + i + a.length);
  }
  return end;
}

// F2L 1〜4 が済んだ手の数と、それぞれの区間で入ったペア。クロスができている時点だけを見て、入っている数が初めて j になった所を j つ目の終わりと
// する。その時点で入っていたペアが次の区間の終わりには入っていないなら、たまたま揃っただけなので飛ばす（終わりから前へ決める）。
// 次のペアのために一度出して入れ直したペアは、区間の始めと終わりの両方で入っているので、その区間のペアにならない
function pairsOf(states: CubeState[], face: number, cross: number, end: number): Pick<Stages, "pairs" | "slots"> {
  const all = slotsFor(face);
  const inAt = states.slice(0, end + 1).map((s, k) => (k === end ? all.map(() => true) : k >= cross && crossDone(s, face) ? all.map((sl) => slotDone(s, face, sl)) : null));
  const count = (k: number) => inAt[k]?.filter(Boolean).length ?? -1;
  const at = [end, end, end, end];
  for (let j = 2; j >= 0; j--) at[j] = inAt.findIndex((v, k) => v && count(k) > j && v.every((x, i) => !x || inAt[at[j + 1]]![i]));
  const slots = at.map((k, j) => (j && k === at[j - 1] ? [] : all.filter((_, i) => inAt[k]![i] && !(j && inAt[at[j - 1]]![i]))));
  return { pairs: at as Stages["pairs"], slots };
}

// 揃わない・F2L が済まない・クロスの面が決まらないなら null
export function stagesOf(start: CubeState, moves: number[]): Stages | null {
  const states = statesOf(start, moves);
  const n = moves.length;
  if (!isSolved(states[n])) return null;
  const face = crossFaceOf(start, moves);
  if (face < 0) return null;
  const top = OPPOSITE[face];
  const cross = states.findIndex((s) => crossDone(s, face));
  const f2l = Math.max(cross, firstDone(states, moves, cross, top, (s) => f2lDone(s, face)));
  const { pairs, slots } = pairsOf(states, face, cross, f2l);
  let oll = firstDone(states, moves, f2l, top, (s) => f2lDone(s, face) && ollDone(s, face));
  let guessed = false;
  const alg = lastOllAlg(moves, f2l, oll, face);
  if (alg >= 0 && oll - alg >= PLL_MIN && !f2lDone(states[alg], face)) {
    oll = alg;
    guessed = true;
  }
  return { face, cross, pairs, slots, oll, pll: n, guessed };
}

export interface Split {
  name: string;
  index: number; // その区間が終わった手の番号（0 = 開始時点で既に満たしていた）
}

export function cfopSplits(start: CubeState, moves: number[]): Split[] | null {
  const s = stagesOf(start, moves);
  return s && [
    { name: "クロス", index: s.cross },
    { name: "F2L", index: s.pairs[3] },
    { name: "OLL", index: s.oll },
    { name: "PLL", index: s.pll },
  ];
}
