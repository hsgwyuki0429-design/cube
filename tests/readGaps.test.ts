// Swift の読みの途切れ（src/vision/readGaps.ts）: 録画はあるのに読みだけがない長い間だけを途切れとみなす
import { describe, expect, it } from "vitest";
import { READ_GAP_MS, readGap } from "../src/vision/readGaps";

const every = (from: number, to: number, step: number) => Array.from({ length: Math.floor((to - from) / step) + 1 }, (_, i) => from + i * step);
const without = (ts: number[], a: number, b: number) => ts.filter((t) => t < a || t > b);
const reads = every(0, 10000, 4);
const rec = every(0, 10000, 16);

describe("readGap", () => {
  it("途切れていなければ 0", () => {
    expect(readGap(reads, rec, 1000, 10000)).toBe(0);
    expect(readGap(without(reads, 3000, 3000 + READ_GAP_MS - 20), rec, 1000, 10000)).toBe(0);
  });
  it("録画があるのに読みがない間の長さを返す（途中・終わり・全部）", () => {
    expect(readGap(without(reads, 3000, 5000), rec, 1000, 10000)).toBeCloseTo(2008, 0);
    expect(readGap(without(reads, 9000, 10000), rec, 1000, 10000)).toBeGreaterThan(READ_GAP_MS);
    expect(readGap([], rec, 1000, 10000)).toBe(9000);
  });
  it("録画がない・録画も途切れていれば途切れとみなさない", () => {
    expect(readGap(without(reads, 3000, 5000), [], 1000, 10000)).toBe(0);
    expect(readGap(without(reads, 3000, 5000), without(rec, 3000, 5000), 1000, 10000)).toBe(0);
  });
  it("見る範囲の外（インスペクションの間・止めた後）は数えない", () => {
    expect(readGap(without(reads, 1000, 3000), rec, 4000, 10000)).toBe(0);
    expect(readGap(every(0, 8000, 4), rec, 1000, 8000)).toBe(0);
  });
});
