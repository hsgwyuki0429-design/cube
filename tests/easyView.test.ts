import { describe, expect, it } from "vitest";
import { type Eye, easyEyes, easyPace, easyPath, evenPace, eyeDir, facing, trackedPieces } from "../src/cube/easyView";
import { f2lPlan } from "../src/cube/f2l";
import { ORIENTATIONS, applyMoves, cubeFaceAt, parseMoves, solvedState } from "../src/cube/model";
import { solveShow } from "../src/cube/solveShow";
import { stagesOf, statesOf } from "../src/cube/stages";

const HOLD = ORIENTATIONS.findIndex((_, o) => cubeFaceAt(o, 3) === 3 && cubeFaceAt(o, 2) === 2); // 上 U・前 F
const LL = " R U R' U R U2 R' R U R' U' R' F R2 U' R' U' R U R' F'";
// 奥の左（BL）のペアを入れてから、手前の右（FR）。間に 1 秒の止まり
const alg = "L U L' U' R U R'" + LL;
const moves = parseMoves(alg);
const start = applyMoves(solvedState(), [...moves].reverse().map((m) => (m % 3 === 1 ? m : m + (m % 3 === 0 ? 2 : -2))));
const ms = moves.map((move, i) => ({ move, s: i * 150 + (i > 3 ? 1000 : 0), t: i * 150 + 100 + (i > 3 ? 1000 : 0), orient: HOLD }));
const end = ms[ms.length - 1].t;
const stages = stagesOf(start, moves)!;
const show = solveShow({ start, moves: ms, timeMs: end, crossFace: 3 });
const states = statesOf(start, moves);
const plan = f2lPlan(stages, moves.length);

describe("見やすい向き", () => {
  it("時間: 手だけが遅くなり、止まっている間は実際の速さ。行って戻ると元の時刻", () => {
    const p = easyPace(show, 4);
    const s = show.steps[1];
    expect(p.wall(s.t1) - p.wall(s.t0)).toBeCloseTo(Math.max(s.t1 - s.t0, Math.min(650, 4 * (s.t1 - s.t0))), 3);
    const i = show.steps.findIndex((x, k) => k > 0 && x.t0 - show.steps[k - 1].t1 > 500);
    const [a, b] = [show.steps[i - 1].t1, show.steps[i].t0];
    expect(p.wall(b) - p.wall(a)).toBeCloseTo(b - a, 3);
    for (const t of [-50, 0, 333, 1234, end, end + 40]) expect(p.at(p.wall(t))).toBeCloseTo(t, 3);
    expect(evenPace(2).at(evenPace(2).wall(700))).toBe(700);
  });

  it("追うピースは、いま入れているペアの 2 つ", () => {
    const ps = trackedPieces(states[0], 3, 0, stages.cross, plan[0]);
    expect(ps.map((p) => p.length).sort()).toEqual([2, 3]);
    expect(trackedPieces(states[moves.length], 3, moves.length, stages.cross, null)).toEqual([]);
  });

  it("目の方を向いた面ほど大きい", () => {
    const eye: Eye = { lat: 0.5, lon: 0.4 };
    expect(eyeDir(eye).reduce((s, x) => s + x * x, 0)).toBeCloseTo(1);
    const H = ORIENTATIONS[HOLD];
    expect(facing(4, H, eye)).toBeGreaterThan(0.3); // 上
    expect(facing(3 * 9 + 4, H, eye)).toBeLessThan(0); // 下
    // 右の層を 90° 回すと、前の右の列は上へ行く
    expect(facing(2 * 9 + 5, H, { lat: 1.4, lon: 0 }, { face: 1, angle: Math.PI / 2 })).toBeGreaterThan(0.8);
  });

  it("F2L の間、入れているペアはどの手の間も見えている", () => {
    const pace = easyPace(show, 4);
    const keys = easyEyes({ show, states, moves, face: 3, cross: stages.cross, plan, pace });
    for (const s of show.steps) {
      const ps = trackedPieces(states[s.from], 3, s.from, stages.cross, plan[s.from]);
      const key = [...keys].reverse().find((k) => k.t <= s.t0 + 1e-6) ?? keys[0];
      for (const p of ps) expect(Math.max(...p.map((i) => facing(i, ORIENTATIONS[key.hold], key.eye)))).toBeGreaterThan(0.2);
    }
    const path = easyPath(keys, pace, end);
    expect(path.length).toBeGreaterThan(pace.wall(end) / 30);
    for (let i = 1; i < path.length; i++) {
      expect(Math.hypot(...path[i])).toBeCloseTo(1);
      expect(path[i].reduce((q, v, c) => q + v * path[i - 1][c], 0)).toBeGreaterThan(0.99); // 飛ばない
    }
  });
});
