import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { CLIPS, CLIP_S, LAND_S, clipStart, clipVolume, nextClip } from "../src/app/turnSound";

describe("3D が回る音", () => {
  it("はまる瞬間が、手の回り終わりに来る", () => {
    for (const left of [0, 0.03, 0.078, 0.19, 0.65])
      for (const rate of [0.97, 1, 1.03]) {
        const { wait, skip } = clipStart(left, rate);
        expect(wait).toBeGreaterThanOrEqual(0);
        expect(wait + (LAND_S - skip) / rate).toBeCloseTo(left, 6);
      }
  });

  it("続けて回すほど小さく、離れていれば元の大きさ", () => {
    expect(clipVolume(1)).toBe(1);
    expect(clipVolume(0.12)).toBeLessThan(clipVolume(0.2));
    expect(clipVolume(0)).toBe(0.55);
    expect(clipVolume(-1)).toBe(0.55); // 巻き戻した後
  });

  it("同じ音を続けない", () => {
    for (let last = 0; last < CLIPS; last++) {
      const seen = new Set(Array.from({ length: 100 }, (_, i) => nextClip(last, i / 100)));
      expect(seen.has(last)).toBe(false);
      expect(seen.size).toBe(CLIPS - 1);
      expect(Math.max(...seen)).toBeLessThan(CLIPS);
    }
  });

  it("turn.wav は 1 音ずつ決まった長さで並び、どれも LAND_S の所がいちばん大きい", () => {
    const f = readFileSync("src/assets/turn.wav");
    const rate = f.readUInt32LE(24);
    const n = Math.round(CLIP_S * rate);
    expect((f.length - 44) / 2).toBe(n * CLIPS);
    for (let c = 0; c < CLIPS; c++) {
      let at = 0;
      let max = 0;
      for (let i = 0; i < n; i++) {
        const v = Math.abs(f.readInt16LE(44 + 2 * (c * n + i)));
        if (v > max) [max, at] = [v, i];
      }
      expect(Math.abs(at / rate - LAND_S)).toBeLessThan(0.004);
      expect(max).toBeLessThan(32000);
    }
  });
});
