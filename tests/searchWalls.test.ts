import { describe, expect, it } from "vitest";
import { teethOf, wallGoal } from "../src/ui/searchWalls";
import type { DirShow, SearchShow } from "../src/vision/showProtocol";

const dir = (t: number | null): DirShow => ({ t, hyps: 1, near: 1, dropped: 0, steps: 1, seen: 1 });
const show = (f: number | null, b: number | null, meetT: number | null = null): SearchShow => ({ kind: "search", token: 1, stage: "first", f: dir(f), b: dir(b), meetT });

describe("挟み撃ち（止めた後の画面）", () => {
  it("進んだ分だけ壁が厚くなる。前後が追い越してもすき間は残る", () => {
    const none = wallGoal(show(null, null), 1000, 11000);
    const some = wallGoal(show(5000, 9000), 1000, 11000);
    expect(some.f).toBeGreaterThan(none.f);
    expect(some.b).toBeGreaterThan(none.b);
    expect(some.f).toBeGreaterThan(some.b);
    const over = wallGoal(show(11000, 3000), 1000, 11000);
    expect(over.f + over.b).toBeLessThan(0.9);
  });

  it("つながったら、つないだ所で合わさる", () => {
    const g = wallGoal(show(9000, 7000, 7000), 1000, 11000);
    expect(g.f).toBeCloseTo(0.6);
    expect(g.f + g.b).toBeCloseTo(1);
    // 端でつながっても両方の壁が見える
    expect(wallGoal(show(11000, 11000, 11000), 1000, 11000).b).toBeCloseTo(0.3);
  });

  it("歯は一番に近い仮説ほど長く、仮説のない所は出さない", () => {
    const t = teethOf([0, 3, 9]);
    expect(t[0]).toBe(1);
    expect(t[1]).toBeGreaterThan(t[2]);
    expect(t[3]).toBe(0);
  });
});
