// ライブの 3D を決まった遅れで流す（src/ui/liveDelay.ts）: 遅れの間に直った読みは 3D に出ず、手は同じ間隔で回る
import { describe, expect, it } from "vitest";
import { applyMoves, parseMoves, solvedState, statesEqual } from "../src/cube/model";
import { type DelayInput, DelayedShow } from "../src/ui/liveDelay";
import { SimScene } from "./liveShowSim";

const track = (moves: [string, number][], over: Partial<DelayInput> = {}): DelayInput => ({ moves: moves.map(([m, t]) => ({ move: parseMoves(m)[0], t })), base: null, view: null, ...over });

// 時刻ごとに届いた手順を流し、until まで 10ms ごとに 3D を進める
function run(delay: number, updates: [number, DelayInput][], until: number): SimScene {
  const s = new SimScene(solvedState());
  const d = new DelayedShow(solvedState(), delay, 0);
  let k = 0;
  for (let t = 0; t <= until; t += 10) {
    for (; k < updates.length && updates[k][0] <= t; k++) d.push(updates[k][1], updates[k][0]);
    s.advance(t);
    d.apply(s, t);
    s.advance(t);
  }
  return s;
}

describe("DelayedShow", () => {
  it("手は撮った時刻から遅れの分だけ後に回し始める（間隔はそのまま。届くのが遅れても同じ）", () => {
    const s = run(500, [[1010, track([["R", 1000]])], [1390, track([["R", 1000], ["U", 1300]])]], 2500);
    expect(s.log.map((x) => [x.move, x.t, x.instant])).toEqual([[parseMoves("R")[0], 1500, false], [parseMoves("U")[0], 1800, false]]);
    expect(statesEqual(s.state, applyMoves(solvedState(), parseMoves("R U")))).toBe(true);
  });

  it("遅れの間に直った読みは出さない", () => {
    const s = run(500, [[1010, track([["R", 1000]])], [1200, track([["R'", 1000]])]], 2500);
    expect(s.log.map((x) => x.move)).toEqual(parseMoves("R'"));
  });

  it("手順がつながらない作り変えでも、1 手で行ける状態なら回して見せる", () => {
    const start = Array.from(applyMoves(solvedState(), parseMoves("R U")));
    const s = run(100, [[1010, track([["R", 1000]])], [1500, track([], { base: { n: 1, at: 0, state: start } })]], 2500);
    expect(s.log.map((x) => [x.move, x.t])).toEqual([[parseMoves("R")[0], 1100], [parseMoves("U")[0], 1600]]);
  });

  it("遠い状態への作り変えは、回さずにその状態にする", () => {
    const far = Array.from(applyMoves(solvedState(), parseMoves("R U F L D")));
    const s = run(100, [[1010, track([["R", 1000]])], [1500, track([], { base: { n: 1, at: 0, state: far } })]], 1700);
    expect(s.log.length).toBe(1);
    expect(statesEqual(s.state, Uint8Array.from(far))).toBe(true);
  });

  it("流し始める前に見せた手は巻き戻さない", () => {
    const s = new SimScene(applyMoves(solvedState(), parseMoves("R")));
    const d = new DelayedShow(solvedState(), 500, 1050);
    d.push(track([["R", 1000]]), 1050);
    d.apply(s, 1050);
    s.advance(1050);
    expect(statesEqual(s.state, applyMoves(solvedState(), parseMoves("R")))).toBe(true);
    expect(s.log.length).toBe(0);
  });
});
