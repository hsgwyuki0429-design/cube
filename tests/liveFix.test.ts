// ライブの 3D の表示の手当て（src/ui/liveFix.ts・?livefix=1）: 直接読めた ID と食い違い続けたら、1〜2 手で読みに合う状態に塗り替える
import { describe, expect, it } from "vitest";
import { VIEW, applyMoves, parseMoves, solvedState, statesEqual } from "../src/cube/model";
import { stickerIds } from "../src/cube/stickers";
import type { SightFace } from "../src/track/sight";
import { LiveFix, contradictions, fixByMoves } from "../src/ui/liveFix";
import { LiveShow, type ShowInput } from "../src/ui/liveShow";
import { SimScene } from "./liveShowSim";

// 本当の状態を姿勢 0 で、カメラの面 slots から直接読んだ見え方
function sight(state: Uint8Array, slots = [0, 1, 2]): SightFace[] {
  const P = stickerIds(state);
  return slots.map((slot) => ({ slot, ids: Array.from({ length: 9 }, (_, c) => P[VIEW[slot * 9 + c]]), rot: new Array(9).fill(0), quad: [] }));
}
const input = (moves: number[]): ShowInput => ({ epoch: 1, setupMoves: [], moves, moveSeen: moves.map(() => true) });

describe("LiveFix", () => {
  it("食い違いを数え、1 手・2 手で読みに合う状態を探す", () => {
    const s0 = solvedState();
    const truth = applyMoves(s0, "R U");
    expect(contradictions(s0, sight(s0)).bad).toBe(0);
    expect(contradictions(s0, sight(truth)).bad).toBeGreaterThanOrEqual(2);
    expect(statesEqual(fixByMoves(s0, sight(applyMoves(s0, "R")))!, applyMoves(s0, "R"))).toBe(true);
    expect(statesEqual(fixByMoves(s0, sight(truth))!, truth)).toBe(true);
    expect(fixByMoves(s0, sight(truth), 1)).toBeNull();
  });

  it("2 フレーム続いたら塗り替え、追跡が追いついたら回し直さない", () => {
    const sc = new SimScene(solvedState());
    const show = new LiveShow();
    const fix = new LiveFix();
    const [R] = parseMoves("R");
    const truth = applyMoves(solvedState(), [R]);
    fix.wrap(sc, () => show.apply(sc, input([])));
    fix.frame(sc, sight(truth), 0);
    expect(fix.count).toBe(0);
    fix.frame(sc, sight(truth), 20);
    expect(fix.count).toBe(1);
    expect(statesEqual(sc.state, truth)).toBe(true);
    // 追跡が R を足した: 回し直さずにそのまま
    fix.wrap(sc, () => show.apply(sc, input([R])));
    expect(sc.turning()).toBe(false);
    expect(statesEqual(sc.state, truth)).toBe(true);
    // 追跡が別の手を足した: 手当てをやめて追跡の見せ方に戻す
    const [U] = parseMoves("U");
    fix.wrap(sc, () => show.apply(sc, input([R, U])));
    sc.advance(1000);
    expect(statesEqual(sc.state, applyMoves(solvedState(), [R, U]))).toBe(true);
  });

  it("回して見せている間は、食い違いが続くまで待つ", () => {
    const sc = new SimScene(solvedState());
    const show = new LiveShow();
    const fix = new LiveFix();
    const [R, U] = parseMoves("R U");
    fix.wrap(sc, () => show.apply(sc, input([])));
    fix.wrap(sc, () => show.apply(sc, input([R])));
    sc.advance(0);
    expect(sc.turning()).toBe(true);
    const truth = applyMoves(solvedState(), [R, U]);
    fix.frame(sc, sight(truth), 0);
    fix.frame(sc, sight(truth), 20);
    expect(fix.count).toBe(0);
    fix.frame(sc, sight(truth), 500, 400);
    expect(fix.count).toBe(1);
    expect(statesEqual(sc.state, truth)).toBe(true);
  });
});
