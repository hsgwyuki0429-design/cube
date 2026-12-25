// 計測中のライブの 3D に精密解析の途中を出し、見失ったときだけ多数決に切り替える（src/ui/liveBlend.ts）
import { describe, expect, it } from "vitest";
import { applyMoves, parseMoves, solvedState, statesEqual } from "../src/cube/model";
import { LiveBlend } from "../src/ui/liveBlend";
import type { DelayInput } from "../src/ui/liveDelay";

const START = Array.from(solvedState());
const seq = (text: string) => parseMoves(text).map((move, i) => ({ move, t: 1000 + i * 100 }));
const live = (text: string): DelayInput => ({ moves: seq(text), base: null, view: null });
const isState = (x: Uint8Array, text: string) => statesEqual(x, applyMoves(solvedState(), text));
const bad = (t: number) => [{ t, cost: 3 }];
const good = (t: number) => [{ t, cost: 0 }];

describe("LiveBlend", () => {
  it("ふだんは精密解析の途中を出す（多数決と違っても、読みと合っていれば切り替えない）", () => {
    const b = new LiveBlend(solvedState(), 300);
    b.push(live("R F"), 1200);
    for (let t = 1200; t <= 2000; t += 50) b.pushForward({ t, moves: seq("R U"), costs: good(t) }, START);
    expect(b.lost).toBe(false);
    expect(isState(b.at(1900), "R U")).toBe(true);
  });

  it("読みと続けて食い違い、多数決とも違えば多数決を出し、同じ状態が続いたら戻す", () => {
    const b = new LiveBlend(solvedState(), 300);
    b.push(live("R F"), 1200);
    for (const t of [1050, 1100, 1150]) b.pushForward({ t, moves: seq("R U"), costs: bad(t) }, START);
    expect(b.lost).toBe(false); // 3 回までは決めない（前向きは自分で直すことが多い）
    b.pushForward({ t: 1200, moves: seq("R U"), costs: bad(1200) }, START);
    expect(b.lost).toBe(true);
    expect(isState(b.at(1200), "R F")).toBe(true);
    // 前向きが多数決と同じ状態に戻った: 200ms 続いてから
    b.pushForward({ t: 1300, moves: seq("R F"), costs: good(1300) }, START);
    b.pushForward({ t: 1450, moves: seq("R F"), costs: good(1450) }, START);
    expect(b.lost).toBe(true);
    b.pushForward({ t: 1500, moves: seq("R F"), costs: good(1500) }, START);
    expect(b.lost).toBe(false);
  });

  it("食い違っていても、多数決と同じ状態なら切り替えない", () => {
    const b = new LiveBlend(solvedState(), 300);
    b.push(live("R U"), 1200);
    for (let t = 1200; t <= 1500; t += 50) b.pushForward({ t, moves: seq("R U"), costs: bad(t) }, START);
    expect(b.lost).toBe(false);
  });

  it("精密解析がまだ読んでいない所は多数決を出す", () => {
    const b = new LiveBlend(solvedState(), 300);
    b.push(live("R U"), 1200);
    expect(isState(b.at(1200), "R U")).toBe(true); // 1 つも届いていない
    b.pushForward({ t: 1050, moves: seq("R"), costs: good(1050) }, START);
    expect(isState(b.at(1050), "R")).toBe(true);
    expect(isState(b.at(1300), "R U")).toBe(true);
  });

  it("手順は解析の始まりの状態から（スクランブルした後）", () => {
    const b = new LiveBlend(solvedState(), 300);
    b.pushForward({ t: 1300, moves: seq("U"), costs: good(1300) }, Array.from(applyMoves(solvedState(), "R F2 D")));
    expect(isState(b.at(1300), "R F2 D U")).toBe(true);
  });
});
