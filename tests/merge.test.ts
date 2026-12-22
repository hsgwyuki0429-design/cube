import { describe, expect, it } from "vitest";
import { VIEW, applyMoves, moveIndex, solvedState } from "../src/cube/model";
import { stickerIds } from "../src/cube/stickers";
import { mergeQuickRepeats, seenApart, separateMotions, simplifyMoves } from "../src/track/merge";

const mv = (name: string, t: number) => ({ move: moveIndex(name), t, orient: 0 });

describe("mergeQuickRepeats", () => {
  it("素早い R R は R2、R R' は消える、間が空けば別の手", () => {
    expect(mergeQuickRepeats([mv("R", 0), mv("R", 200)]).map((m) => m.move)).toEqual([moveIndex("R2")]);
    expect(mergeQuickRepeats([mv("R", 0), mv("R'", 200)])).toEqual([]);
    expect(mergeQuickRepeats([mv("R", 0), mv("R", 900)]).length).toBe(2);
    expect(mergeQuickRepeats([mv("U", 0), mv("R", 100), mv("R", 300), mv("U'", 500)]).map((m) => m.move)).toEqual([moveIndex("U"), moveIndex("R2"), moveIndex("U'")]);
  });

  it("観測の間隔が空いても（遅いカメラ）、止まらずに続けて回していれば 1 手にまとめる", () => {
    const timed = (name: string, start: number, end: number) => ({ ...mv(name, end), start, end });
    const merged = mergeQuickRepeats([timed("F", 1490, 1730), timed("F", 1730, 2210)]);
    expect(merged.map((m) => [m.move, m.start, m.end])).toEqual([[moveIndex("F2"), 1490, 2210]]);
    // 一度止まってから回したなら別の手
    expect(mergeQuickRepeats([timed("F", 0, 300), timed("F", 900, 1200)]).length).toBe(2);
  });

  it("分かれて読まれた手をまとめ、打ち消し合う手を取り除く", () => {
    const seq = (s: string) => s.split(" ").map((n, i) => mv(n, i * 100));
    const names = (ms: { move: number }[]) => ms.map((m) => m.move);
    expect(names(simplifyMoves(seq("R F R2 R2 F' U R'")))).toEqual(names(seq("R U R'")));
    // 実際の動画（T-perm）で出た形
    expect(names(simplifyMoves(seq("R U2 U' R' U' R' F' F2 R R U' R' U' R U L R' L' F'")))).toEqual(names(seq("R U R' U' R' F R2 U' R' U' R U R' F'")));
    expect(names(simplifyMoves(seq("R U R' U'")))).toEqual(names(seq("R U R' U'")));
  });
});

// 精密解析: 層が動いたのを見つけていて、間で層が止まっていた 2 手は、本当に回した手（無駄な動き）として残す
describe("separateMotions", () => {
  const tm = (name: string, start: number, end: number, moved = true) => ({ move: moveIndex(name), t: end, t0: start, orient: 0, start, end, moved, exact: moved, endExact: moved });
  const names = (ms: { move: number }[]) => ms.map((m) => m.move);
  it("keeps a real R R' (both seen moving, a stop between) but merges U U into U2", () => {
    expect(names(simplifyMoves([tm("U", 0, 150), tm("U", 400, 550)], separateMotions))).toEqual([moveIndex("U2")]);
    const ms = [tm("R", 0, 150), tm("R'", 400, 550), tm("U", 700, 850)];
    expect(names(simplifyMoves(ms, separateMotions))).toEqual(names(ms));
    expect(names(mergeQuickRepeats(ms, undefined, undefined, separateMotions))).toEqual(names(ms));
  });
  it("still removes a misread pair (layer never seen moving) and merges one continuous half turn", () => {
    expect(names(simplifyMoves([tm("U", 0, 150), tm("R", 300, 400, false), tm("R'", 420, 500, false), tm("F", 700, 800)], separateMotions))).toEqual(names([tm("U", 0, 0), tm("F", 0, 0)]));
    expect(names(simplifyMoves([tm("U", 0, 150), tm("U", 160, 300)], separateMotions))).toEqual([moveIndex("U2")]);
    // 前の手の回し終わりがフレームから決まっていない（観測の時刻のまま）なら、間が空いて見えてもまとめる
    expect(names(simplifyMoves([{ ...tm("L", 5041, 5041), endExact: false }, tm("L", 5416, 5575)], separateMotions))).toEqual([moveIndex("L2")]);
  });
  it("sameMs: 同じ向きに続けた 2 手（U U）も、間で層が sameMs より長く止まっていれば残す", () => {
    const keep = (a: Parameters<typeof separateMotions>[0], b: Parameters<typeof separateMotions>[1]) => separateMotions(a, b, 100);
    expect(names(simplifyMoves([tm("U", 0, 150), tm("U", 400, 550)], keep))).toEqual([moveIndex("U"), moveIndex("U")]);
    expect(names(simplifyMoves([tm("U", 0, 150), tm("U2", 300, 450)], keep))).toEqual([moveIndex("U"), moveIndex("U2")]);
    // 間が短い（半回転の途中で止まって見えた）・前の手の終わりがフレームから決まっていないならまとめる
    expect(names(simplifyMoves([tm("U", 0, 150), tm("U", 200, 350)], keep))).toEqual([moveIndex("U2")]);
    expect(names(simplifyMoves([{ ...tm("U", 0, 150), endExact: false }, tm("U", 400, 550)], keep))).toEqual([moveIndex("U2")]);
  });
});

describe("seenApart", () => {
  // 姿勢 0 のカメラの面 slot に見える ID を並べた観測
  const obsOf = (state: ReturnType<typeof solvedState>, t: number, slots: number[]) => {
    const ids = stickerIds(state);
    return {
      t,
      tPrevEnd: t,
      faces: slots.map((slot) => ({ slot, cost: new Float32Array(54), labels: new Int8Array(9), ids: Int16Array.from({ length: 9 }, (_, k) => ids[VIEW[slot * 9 + k]]) })),
    };
  };
  it("間の状態を 2 面以上ではっきり見ていた同じ面の 2 手は別の手に残す", () => {
    const moves = [mv("L", 100), mv("L", 700)];
    const mid = applyMoves(solvedState(), "L");
    const obs = [obsOf(solvedState(), 0, [0, 2]), obsOf(mid, 200, [0, 2]), obsOf(mid, 400, [0, 2]), obsOf(applyMoves(solvedState(), "L2"), 700, [0, 2])];
    const apart = seenApart(moves, solvedState(), obs);
    expect(apart(moves[0], moves[1])).toBe(true);
    expect(simplifyMoves(moves, apart).length).toBe(2);
    // 間の観測がない・1 面だけでは向きを選べて合いやすいので、まとめる
    expect(seenApart(moves, solvedState(), [obs[0], obs[3]])(moves[0], moves[1])).toBe(false);
    const one = [obsOf(mid, 200, [2]), obsOf(mid, 400, [2])];
    expect(seenApart(moves, solvedState(), one)(moves[0], moves[1])).toBe(false);
    expect(simplifyMoves(moves).map((m) => m.move)).toEqual([moveIndex("L2")]);
  });
});
