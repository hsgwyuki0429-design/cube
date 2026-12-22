// F2L のスロット: クロスの面を下にしたときの 4 つ（コーナー 1 つ + エッジ 1 つの組）と、手順のどの時点でどのペアを入れているか
// （段階の区切りは src/cube/stages.ts）。リザルト画面の 3D で、いま入れているペアを目立たせる・追うのに使う。DOM を知らない
import { type CubeState, NORMAL, OPPOSITE, faceletGeometry } from "./model";
import type { Stages } from "./stages";

const GEOM = Array.from({ length: 54 }, (_, i) => faceletGeometry(i));
const dot = (a: readonly number[], b: readonly number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const same = (a: readonly number[], b: readonly number[]) => a[0] === b[0] && a[1] === b[1] && a[2] === b[2];
const add = (...vs: (readonly number[])[]) => [0, 1, 2].map((k) => vs.reduce((s, v) => s + v[k], 0));

// スロット = クロスの面 c に接する 2 つの側面 a・b（a < b）
export type Slot = [number, number];

export function slotsFor(c: number): Slot[] {
  const sides = [0, 1, 2, 3, 4, 5].filter((f) => f !== c && f !== OPPOSITE[c]);
  const out: Slot[] = [];
  for (const a of sides) for (const b of sides) if (a < b && dot(NORMAL[a], NORMAL[b]) === 0) out.push([a, b]);
  return out;
}

// スロットのコーナー（3 枚）とエッジ（2 枚）の facelet
export function slotFacelets(c: number, [a, b]: Slot): number[] {
  const corner = add(NORMAL[c], NORMAL[a], NORMAL[b]);
  const edge = add(NORMAL[a], NORMAL[b]);
  return GEOM.map((g, i) => ({ g, i }))
    .filter(({ g }) => same(g.pos, corner) || same(g.pos, edge))
    .map(({ i }) => i);
}

const home = (s: CubeState, i: number) => s[i] === Math.floor(i / 9);
export const slotDone = (s: CubeState, c: number, slot: Slot) => slotFacelets(c, slot).every((i) => home(s, i));

export interface F2LStep {
  slot: Slot; // いま入れているペア（同じ手で 2 つ入るなら 1 つ目）
  slots: Slot[]; // 同じ手で入るペア全部
  doneAt: number; // 入った手の数（moves の先頭からこの数だけ回した後に入っている）
  solved: Slot[]; // 前の区間までに入れたペア（途中で一度出して入れ直していても）
}

// k 手回した後（k = 0..n）ごとに、いま入れているペア。クロスの前・F2L が済んだ後は null
export function f2lPlan(stages: Stages | null, n: number): (F2LStep | null)[] {
  return Array.from({ length: n + 1 }, (_, k) => {
    if (!stages || k < stages.cross) return null;
    const j = stages.pairs.findIndex((p) => k < p);
    return j < 0 ? null : { slot: stages.slots[j][0], slots: stages.slots[j], doneAt: stages.pairs[j], solved: stages.slots.slice(0, j).flat() };
  });
}

// クロスを作っている間に、クロスのエッジ 4 つを目立たせる見せ方
export const crossLook = (c: number) => (colors: number[]): PairLook => (colors.length === 1 ? "solved" : colors.length === 2 && colors.includes(c) ? "pair" : "rest");

// いま入れているペアを目立たせる見せ方（ピースの色の組 → pair / solved / rest）。F2L の途中でなければ null（全部ふつう）
export type PairLook = "pair" | "solved" | "rest";
export function f2lLook(c: number, step: F2LStep | null): ((colors: number[]) => PairLook) | null {
  if (!step) return null;
  const k = (fs: number[]) => [...fs].sort().join(",");
  const look = new Map<string, PairLook>();
  for (const f of [0, 1, 2, 3, 4, 5]) if (f !== c && f !== OPPOSITE[c]) look.set(k([c, f]), "solved");
  const put = (slots: Slot[], v: PairLook) => {
    for (const [a, b] of slots) {
      look.set(k([c, a, b]), v);
      look.set(k([a, b]), v);
    }
  };
  put(step.solved, "solved");
  put(step.slots, "pair");
  return (colors) => (colors.length === 1 ? "solved" : (look.get(k(colors)) ?? "rest"));
}
