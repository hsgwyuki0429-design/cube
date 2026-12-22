import { describe, expect, it } from "vitest";
import { RoadSide, roadGoal } from "../src/ui/searchRoad";
import type { DirShow, SearchShow } from "../src/vision/showProtocol";

const dir = (t: number | null, path: number[] = [], rivals: number[][] = []): DirShow => ({ t, hyps: 1, near: 1, dropped: 0, steps: 1, seen: 1, path, rivals });
const show = (f: number | null, b: number | null, meetT: number | null = null): SearchShow => ({ kind: "search", token: 1, stage: "first", f: dir(f), b: dir(b), meetT });

describe("太い道（止めた後の画面）", () => {
  it("進んだ分だけ道が伸びる。前後が追い越しても間は残る", () => {
    const none = roadGoal(show(null, null), 1000, 11000);
    const some = roadGoal(show(5000, 9000), 1000, 11000);
    expect(some.f).toBeGreaterThan(none.f);
    expect(some.f).toBeGreaterThan(some.b);
    const over = roadGoal(show(11000, 3000), 1000, 11000);
    expect(over.f + over.b).toBeLessThan(0.9);
  });

  it("つながったら、つないだ所で合わさる", () => {
    const g = roadGoal(show(9000, 7000, 7000), 1000, 11000);
    expect(g.f).toBeCloseTo(0.6);
    expect(g.f + g.b).toBeCloseTo(1);
    expect(roadGoal(show(11000, 11000, 11000), 1000, 11000).b).toBeCloseTo(0.3); // 端でも両方の道が見える
  });

  it("枝: 消えたら切れた枝・一番よい道になったら枝でなくなる・手のない仮説は枝にしない", () => {
    const r = new RoadSide();
    r.update(dir(0, [0, 3, 6], [[2, 9], [3], [2, 9, 1], [1, 4, 5]]), 0);
    expect([...r.branches.keys()]).toEqual(["2:9", "1:4"]);
    expect(r.branches.get("2:9")!.lane).not.toBe(r.branches.get("1:4")!.lane);
    // 1:4 は消え、2:9 が一番よい道になった
    r.update(dir(0, [0, 3, 9], [[2, 6]]), 100);
    expect(r.branches.get("1:4")!.goneAt).toBe(100);
    expect(r.branches.has("2:9")).toBe(false);
    expect(r.branches.get("2:6")!.goneAt).toBeNull();
    // 道が長く伸びたら、前の枝は忘れる
    r.update(dir(0, [0, 3, 9, ...new Array<number>(20).fill(1)], []), 200);
    expect(r.branches.size).toBe(0);
  });

  it("枝: 場所がなければ切れた枝をどかし、それでもなければ置かない（重ねない）", () => {
    const r = new RoadSide();
    r.update(dir(0, [0, 3], [[2, 6], [2, 7], [2, 8]]), 0, 1);
    expect([...r.branches.keys()]).toEqual(["2:6", "2:7"]);
    r.update(dir(0, [0, 3], [[2, 7]]), 100, 1);
    r.update(dir(0, [0, 3], [[2, 7], [2, 8]]), 200, 1);
    expect([...r.branches.keys()]).toEqual(["2:7", "2:8"]);
  });
});
