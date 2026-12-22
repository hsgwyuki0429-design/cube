// CFOP の各段階（クロス / F2L / OLL）が済んだ形かと、クロスを作った面。段階の区切りは src/cube/stages.ts
import { dot3 as dot } from "../lib/util";
import { type CubeState, NORMAL, OPPOSITE, applyMove, faceletGeometry } from "./model";

const GEOM = Array.from({ length: 54 }, (_, i) => faceletGeometry(i));
const nonZero = (p: number[]) => p.filter((v) => v !== 0).length;

// 面 c を底面としたときの各条件で調べる facelet
const CROSS: number[][] = [];
const F2L: number[][] = [];
for (let c = 0; c < 6; c++) {
  CROSS.push(GEOM.map((g, i) => ({ g, i })).filter(({ g }) => dot(g.pos, NORMAL[c]) === 1 && nonZero(g.pos) === 2).map(({ i }) => i));
  F2L.push(GEOM.map((g, i) => ({ g, i })).filter(({ g }) => dot(g.pos, NORMAL[c]) >= 0).map(({ i }) => i));
}

// facelet i が自分の面のセンターと同じ色か（センターは動かないので面番号と比較）
const home = (s: CubeState, i: number) => s[i] === Math.floor(i / 9);

export const crossDone = (s: CubeState, c: number) => CROSS[c].every((i) => home(s, i));
export const f2lDone = (s: CubeState, c: number) => F2L[c].every((i) => home(s, i));
export function ollDone(s: CubeState, c: number): boolean {
  const o = OPPOSITE[c];
  for (let k = 0; k < 9; k++) if (s[o * 9 + k] !== o) return false;
  return true;
}

// F2L が最も早く揃った面（クロスの面）。揃わなければ -1
function crossFaceIn(states: CubeState[]): number {
  let bestFace = -1;
  let bestIdx = Infinity;
  for (let c = 0; c < 6; c++) {
    const idx = states.findIndex((s) => f2lDone(s, c));
    if (idx >= 0 && idx < bestIdx) {
      bestIdx = idx;
      bestFace = c;
    }
  }
  return bestFace;
}

// そのソルブでクロスを作った面（F2L が最も早く揃った面）。分からなければ -1
export function crossFaceOf(start: CubeState, moves: number[]): number {
  const states: CubeState[] = [start];
  for (const m of moves) states.push(applyMove(states[states.length - 1], m));
  return crossFaceIn(states);
}
