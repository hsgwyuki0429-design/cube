import { describe, expect, it } from "vitest";
import { moveIndex } from "../src/cube/model";
import { axisAngle, countMoves, groupLabel, groupLabels, joinedMoves, slicePair, wideTurnSeen } from "../src/cube/wideMoves";

const mv = (name: string, start: number) => ({ move: moveIndex(name), start, end: start + 150 });
const rx = (th: number) => [1, 0, 0, 0, Math.cos(th), -Math.sin(th), 0, Math.sin(th), Math.cos(th)];

describe("2 層回し・中層回し", () => {
  it("表記", () => {
    expect(groupLabel(["L"])).toBe("Rw");
    expect(groupLabel(["L'"])).toBe("Rw'");
    expect(groupLabel(["D2"])).toBe("Uw2");
    expect(groupLabel(["R'", "L"])).toBe("M'");
    expect(groupLabel(["L", "R'"])).toBe("M'");
    expect(groupLabel(["R", "L'"])).toBe("M");
    expect(groupLabel(["R2", "L2"])).toBe("M2");
    expect(groupLabel(["U", "D'"])).toBe("E");
    expect(groupLabel(["U'", "D"])).toBe("E'");
    expect(groupLabel(["F'", "B"])).toBe("S");
    expect(groupLabel(["F", "B'"])).toBe("S'");
  });

  it("組の表記・一緒に回す手・手数", () => {
    const g = [
      { i: 1, n: 1 as const },
      { i: 2, n: 2 as const },
    ];
    expect(groupLabels(["U", "L", "R'", "L", "U"], g)).toEqual(["U", "Rw", "M'", "", "U"]);
    expect(joinedMoves(5, g)).toEqual([false, false, false, true, false]);
    expect(countMoves(5, g)).toBe(4);
  });

  it("中層回しの候補は同時に同じ向きに回した反対の面の 2 手", () => {
    expect(slicePair(mv("R'", 0), mv("L", 10))).toBe(true);
    expect(slicePair(mv("R'", 0), mv("L'", 10))).toBe(false);
    expect(slicePair(mv("R'", 0), mv("L", 600))).toBe(false);
    expect(slicePair(mv("R'", 0), mv("U", 10))).toBe(false);
  });

  it("2 層回しは手の間にキューブ全体が手と反対に回ったときだけ", () => {
    // L ＋ x: キューブ全体は x 軸のまわりに −90°
    expect(wideTurnSeen(moveIndex("L"), rx(-Math.PI / 2), [1, 0, 0])).toBe(true);
    expect(wideTurnSeen(moveIndex("L"), rx(-Math.PI / 2), [-1, 0, 0])).toBe(false);
    expect(wideTurnSeen(moveIndex("L"), rx(Math.PI / 2), [1, 0, 0])).toBe(false);
    expect(wideTurnSeen(moveIndex("L"), rx(-0.1), [1, 0, 0])).toBe(false);
    expect(wideTurnSeen(moveIndex("L2"), rx(Math.PI), [1, 0, 0])).toBe(true);
    expect(wideTurnSeen(moveIndex("L"), rx(-Math.PI / 2), [0, 1, 0])).toBe(false);
  });

  it("回転行列の軸と角度", () => {
    const a = axisAngle(rx(0.7));
    expect(a.th).toBeCloseTo(0.7);
    expect(a.w[0]).toBeCloseTo(1);
    const h = axisAngle([-1, 0, 0, 0, 1, 0, 0, 0, -1]);
    expect(h.th).toBeCloseTo(Math.PI);
    expect(Math.abs(h.w[1])).toBeCloseTo(1);
  });
});
