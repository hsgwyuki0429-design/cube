import { describe, expect, it } from "vitest";
import { SHOW_ALGS } from "../src/cube/algNames";
import { toCenterMoves } from "../src/cube/algorithms";
import { f2lDone } from "../src/cube/analysis";
import { ORIENTATIONS, absoluteMove, applyMoves, cubeFaceAt, invertMoves, mul, parseMoves, rotateOrientation, solvedState } from "../src/cube/model";
import { pllName } from "../src/cube/pll";
import { showAt, solveShow, spreadTimes } from "../src/cube/solveShow";
import { quatOf } from "../src/track/shape/latticeMotion";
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
  // 上から 25° 見下ろしたカメラで、t の間だけ上の面を手前に倒す（deg）
  const tiltPoses = (deg: (t: number) => number, end: number, relabel = (_: number) => false) => {
    const out: number[][] = [];
    for (let t = -300; t <= end + 300; t += 16) {
      const th = ((25 + deg(t)) * Math.PI) / 180;
      const m = mul([1, 0, 0, 0, Math.cos(th), -Math.sin(th), 0, Math.sin(th), Math.cos(th)], ORIENTATIONS[relabel(t) ? rotateOrientation(HOLD, "y") : HOLD]);
      out.push([t, ...quatOf(m)]);
    }
    return out;
  };
  const swayWith = (poses: number[][]) => {
    const moves = parseMoves("R U R' U'").map((m, i) => ({ move: absoluteMove(m, HOLD), s: i < 2 ? i * 150 : 2000 + i * 150, t: (i < 2 ? i * 150 : 2000 + i * 150) + 120, orient: HOLD }));
    const show = solveShow({ start: applyMoves(solvedState(), invertMoves(moves.map((m) => m.move))), moves, timeMs: 2600, crossFace: 0, poses });
    expect(show.steps.every((s) => s.hold1 === HOLD)).toBe(true);
    return show.sway.map((p) => ({ t: p[0], deg: (Math.hypot(p[1], p[2], p[3]) * 180) / Math.PI, x: p[1] }));
  };
  it("のぞき込んだ所は残し、細かい揺れは消す", () => {
    const peek = swayWith(tiltPoses((t) => (t > 1000 && t < 1500 ? 50 : 3 * Math.sin(t / 15)), 2600));
    expect(peek.find((p) => p.t === 1240)!.deg).toBeGreaterThan(20);
    expect(peek.find((p) => p.t === 1240)!.x).toBeGreaterThan(0); // 上の面が手前へ
    expect(Math.max(...peek.filter((p) => p.t < 700 || p.t > 1800).map((p) => p.deg))).toBeLessThan(2);
  });
  it("90° ずれた向きの読みは、のぞき込みにしない", () => {
    const s = swayWith(tiltPoses(() => 0, 2600, (t) => t > 1000 && t < 1300));
    expect(Math.max(...s.map((p) => p.deg))).toBeLessThan(3);
  });
});
