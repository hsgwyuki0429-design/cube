import { describe, expect, it } from "vitest";
import { SHOW_ALGS } from "../src/cube/algNames";
import { toCenterMoves } from "../src/cube/algorithms";
import { f2lDone } from "../src/cube/analysis";
import { ORIENTATIONS, absoluteMove, applyMoves, cubeFaceAt, invertMoves, parseMoves, solvedState } from "../src/cube/model";
import { pllName } from "../src/cube/pll";
import { showAt, solveShow, spreadTimes } from "../src/cube/solveShow";
describe("覚えた手順の表", () => {
  for (const [name, text] of SHOW_ALGS) it(`${name} ${text}`, () => {
    const s = applyMoves(solvedState(), invertMoves(toCenterMoves(text)));
    expect(f2lDone(s, 3)).toBe(true);
    if (name.endsWith("-perm")) expect(`${pllName(s, 3)}-perm`).toBe(name);
  });
});

// 白を下・赤を前に持った向き
const HOLD = ORIENTATIONS.findIndex((_, o) => cubeFaceAt(o, 3) === 0 && cubeFaceAt(o, 2) === 1);
const make = (alg: string, orient: (i: number) => number, gap = 120) => {
  const moves = parseMoves(alg).map((m, i) => ({ move: absoluteMove(m, HOLD), s: i * gap, t: i * gap + 100, orient: orient(i) }));
  return solveShow({ start: applyMoves(solvedState(), invertMoves(moves.map((m) => m.move))), moves, timeMs: moves[moves.length - 1].t, crossFace: 0 });
};
const TPERM = "R U R' U' R' F R2 U' R' U' R U R' F'";

describe("見せる動き", () => {
  it("向きの読みがところどころ違っても、手順の間は正面が変わらない", () => {
    const show = make(TPERM, (i) => (i % 4 === 1 ? 6 : i % 4 === 3 ? 10 : HOLD));
    expect(show.steps.map((s) => s.label).join(" ")).toBe(TPERM);
    expect(show.steps.every((s) => s.hold0 === HOLD && s.hold1 === HOLD)).toBe(true);
    expect(show.parts.map((p) => p.name)).toEqual(["T-perm"]);
  });
  it("2 層回し・中層回しは覚えた手順の名前で出し、手の列はそのまま", () => {
    const text = "M2 U M U2 M' U M2";
    const ids = toCenterMoves(text);
    const start = applyMoves(solvedState(), invertMoves(ids));
    const show = solveShow({ start, moves: ids.map((move, i) => ({ move, s: i * 100, t: i * 100 + 90, orient: 0 })), timeMs: ids.length * 100, crossFace: 3 });
    expect(show.steps.map((s) => s.label).join(" ")).toBe(text);
    expect(show.steps.flatMap((s) => s.moves)).toEqual(ids.map((_, i) => i));
  });
  it("動きは重ならず、計測の範囲に収まる", () => {
    // 時刻が全部重なった読み
    const moves = parseMoves(TPERM).map((m) => ({ move: absoluteMove(m, HOLD), s: 1000, t: 1400, orient: HOLD }));
    const show = solveShow({ start: applyMoves(solvedState(), invertMoves(moves.map((m) => m.move))), moves, timeMs: 2500, crossFace: 0 });
    for (let i = 1; i < show.steps.length; i++) expect(show.steps[i].t0).toBeGreaterThanOrEqual(show.steps[i - 1].t1 - 1e-6);
    expect(show.steps[0].t0).toBeGreaterThanOrEqual(0);
    expect(show.steps[show.steps.length - 1].t1).toBeLessThanOrEqual(2500 + 1e-6);
    expect(showAt(show, 2500).step).toBe(show.steps.length - 1);
  });
  it("混んだ所は前後に同じだけ広がり、遅れが溜まらない", () => {
    expect(spreadTimes([500, 500, 500], [1, 1, 1], [100, 100, 100], 0, 2000)).toEqual([400, 500, 600]);
    expect(spreadTimes([500, 500, 900], [1, 1, 1], [100, 100, 100], 0, 2000)).toEqual([450, 550, 900]);
  });
});
