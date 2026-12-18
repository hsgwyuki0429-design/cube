import { describe, expect, it } from "vitest";
import { solvedShape, turnSlice } from "../src/track/shape/model";
import { evidenceMisses, searchTo, stickerSlot } from "../src/track/shape/repair";

describe("形の追跡の直し", () => {
  it("揃った形ではステッカーは自分のマスに向き 0 でいる", () => {
    const s = solvedShape();
    for (let id = 0; id < 54; id++) expect(stickerSlot(s, id)).toEqual({ slot: id, rot: 0 });
  });
  it("見落とした 3 手（真ん中の層も）を置き方から探す", () => {
    const from = solvedShape();
    let to = turnSlice(from, 0, 1, 1);
    to = turnSlice(to, 1, 0, -1);
    to = turnSlice(to, 2, -1, 2);
    // 見えていたのは 2 面ぶんのマーカー
    const ids = [0, 1, 2, 3, 5, 6, 7, 8, 18, 19, 20, 21, 23, 24, 25, 26, 4, 22];
    const ev = ids.map((id) => ({ id, ...stickerSlot(to, id) }));
    const r = searchTo(from, ev, 6);
    expect(r).not.toBeNull();
    expect(r!.moves.length).toBeLessThanOrEqual(3);
    expect(evidenceMisses(r!.state, ev)).toBe(0);
  });
});
