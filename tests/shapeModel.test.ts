// 形の追跡の模型（src/track/shape/model.ts）: ピースの向きで持つ状態と、色の状態（src/cube/model.ts）が合うこと
import { describe, expect, it } from "vitest";
import { applyMoves, solvedState } from "../src/cube/model";
import { stickerIds } from "../src/cube/stickers";
import { ROT24, STICKERS, solvedShape, stickerCorners, toColorState, turnSlice, turnWhole, axisQuarter } from "../src/track/shape/model";

describe("形の模型", () => {
  it("回転は 24 通りで、軸の 1/4 回転を 4 回で戻る", () => {
    expect(ROT24.length).toBe(24);
    for (let a = 0; a < 3; a++) {
      let s = solvedShape();
      for (let k = 0; k < 4; k++) s = turnSlice(s, a, 1, 1);
      expect(Array.from(s)).toEqual(Array.from(solvedShape()));
    }
  });
  it("外側の層は面を回す手と同じ（R・U・F は軸の正の側を時計回り、L・D・B は負の側を逆向き）", () => {
    const cases: [number, number, number, string][] = [
      [0, 1, 1, "R"],
      [1, 1, 1, "U"],
      [2, 1, 1, "F"],
      [0, -1, -1, "L"],
      [1, -1, -1, "D"],
      [2, -1, -1, "B"],
      [0, 1, 2, "R2"],
      [1, -1, 1, "D'"],
    ];
    for (const [axis, layer, q, name] of cases) expect(Array.from(toColorState(turnSlice(solvedShape(), axis, layer, q)).state)).toEqual(Array.from(applyMoves(solvedState(), name)));
  });
  it("真ん中の層はセンター固定の色の状態では両側の面を逆に回したのと同じ", () => {
    // 真ん中を R と同じ向きに 1/4 = キューブ全体を x、R' と L（色の状態ではキューブ全体の回転は見えない）
    expect(Array.from(toColorState(turnSlice(solvedShape(), 0, 0, 1)).state)).toEqual(Array.from(applyMoves(solvedState(), "R' L")));
    expect(Array.from(toColorState(turnSlice(solvedShape(), 1, 0, -1)).state)).toEqual(Array.from(applyMoves(solvedState(), "U D'")));
  });
  it("手の並びと全体の回転を混ぜても色の状態と合う", () => {
    let s = solvedShape();
    s = turnSlice(s, 0, 1, 1); // R
    s = turnWhole(s, axisQuarter(1, 1)); // y
    s = turnSlice(s, 0, 1, 1); // （y の後の）R = 元の B
    s = turnSlice(s, 1, 0, 1); // 真ん中を U の向きに = 全体の y と U' D
    const { state } = toColorState(s);
    expect(Array.from(state)).toEqual(Array.from(applyMoves(solvedState(), "R B U' D")));
    // ステッカーの並びもありえる（各色 9 枚・ピースとして合う）
    expect(Array.from(stickerIds(state)).every((x) => x >= 0)).toBe(true);
  });
  it("マーカーの四隅は面の上で印刷の向き（左上 → 右上が列の向き）", () => {
    // F の真ん中（facelet 22）: 手前の面 z = 1.5、左上は x が負・y が正
    const c = stickerCorners(solvedShape(), 22);
    expect(c[0][2]).toBeCloseTo(1.5);
    expect(c[0][0]).toBeLessThan(0);
    expect(c[0][1]).toBeGreaterThan(0);
    expect(c[1][0]).toBeGreaterThan(0);
    expect(STICKERS[22].center).toEqual([0, 0, 1.5]);
  });
});
