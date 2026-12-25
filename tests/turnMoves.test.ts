// どの面を何回回したか（src/track/shape/turnMoves.ts）: デコーダの答えと、見えた回しの並びの突き合わせ
import { describe, expect, it } from "vitest";
import { MOVE_NAMES, applyMoves, parseMoves, solvedState, statesEqual } from "../src/cube/model";
import type { PairTurn } from "../src/track/shape/layerPair";
import { APART_MS, movesFromTurns } from "../src/track/shape/turnMoves";
import type { DecodedMove } from "../src/track/types";

const from = solvedState();
/** 90° 1 つを 100ms とした見えた回し */
const turn = (name: string, start: number, seen = true): PairTurn => {
  const [m] = parseMoves(name);
  const face = Math.floor(m / 3);
  return { axis: [1, 0, 2][face % 3], layer: face < 3 ? 1 : -1, quarters: (m % 3 === 0 ? -1 : 1) * (face < 3 ? 1 : -1), start, mid: start + 50, end: start + 100, seen, face };
};
const answer = (s: string, at: number[]): DecodedMove[] => parseMoves(s).map((move, i) => ({ move, orient: 0, t0: at[i], t: at[i] + 100 }) as DecodedMove);
const read = (moves: DecodedMove[], turns: PairTurn[]) => {
  const out = movesFromTurns(moves, from, turns);
  const state = (ms: readonly number[]) => applyMoves(from, [...ms]);
  expect(statesEqual(state(out.map((x) => x.m.move)), state(moves.map((m) => m.move)))).toBe(true);
  return out.map((x) => MOVE_NAMES[x.m.move]).join(" ");
};

describe("見えた回しの並びとの突き合わせ", () => {
  it("回してすぐ戻した手（L L'）を、答えになくても残す", () => {
    expect(read(answer("R U", [0, 600]), [turn("R", 0), turn("L", 200), turn("L'", 350), turn("U", 600)])).toBe("R L L' U");
  });
  it("最初の手の前と最後の手の後には足さない", () => {
    expect(read(answer("R U", [500, 700]), [turn("L", 100), turn("L'", 250), turn("R", 500), turn("U", 700), turn("D", 850), turn("D'", 1000)])).toBe("R U");
  });
  it("前後の手が見えた回しと合わない所には足さない", () => {
    expect(read(answer("R U F", [0, 600, 800]), [turn("L", 200), turn("L'", 350), turn("U", 600), turn("F", 800)])).toBe("R U F");
  });
  it("途切れて見えた回しでは足さない", () => {
    expect(read(answer("R U", [0, 600]), [turn("R", 0), turn("L", 200, false), turn("L'", 350), turn("U", 600)])).toBe("R U");
  });
  it("U2 は、間で止まっていれば U U、続けて回していれば U2", () => {
    const at = (gap: number) => [turn("R", 0), turn("U", 200), turn("U", 300 + gap), turn("F", 900)];
    expect(read(answer("R U2 F", [0, 250, 900]), at(APART_MS + 20))).toBe("R U U F");
    expect(read(answer("R U2 F", [0, 250, 900]), at(APART_MS - 20))).toBe("R U2 F");
    expect(read(answer("R U U F", [0, 200, 350, 900]), at(20))).toBe("R U2 F");
  });
  it("答えだけにある、打ち消し合う手は消す", () => {
    expect(read(answer("R D D' F", [0, 200, 300, 500]), [turn("R", 0), turn("F", 500)])).toBe("R F");
  });
  it("打ち消し合う手は、違う面の打ち消し合う回しに置き換えない", () => {
    expect(read(answer("U B B' F", [0, 200, 300, 600]), [turn("U", 0), turn("R", 200), turn("R'", 300), turn("F", 600)])).not.toMatch(/R/);
    expect(read(answer("U B B' F", [0, 200, 300, 600]), [turn("U", 0), turn("B", 200), turn("B'", 300), turn("F", 600)])).toBe("U B B' F");
  });
  it("見えた回しがなければ答えのまま", () => {
    expect(read(answer("R U F'", [0, 200, 400]), [])).toBe("R U F'");
  });
  it("端の手を 2 手に分けても、端の時刻は答えのまま", () => {
    const out = movesFromTurns(answer("U2 R", [100, 600]), from, [turn("U", 0), turn("U", 300), turn("R", 600)]);
    expect(out.map((x) => MOVE_NAMES[x.m.move])).toEqual(["U", "U", "R"]);
    expect(out[0].m.t0).toBe(100);
    expect(out[0].at).toEqual({ start: 0, end: 100, seen: true });
  });
});
