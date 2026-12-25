import { describe, expect, it } from "vitest";
import { drawnFrame } from "../src/ui/clipClock";

describe("動画と比べる: 描かれるフレームの時刻", () => {
  it("知らせの後に進んだコマの分だけ先にする", () => {
    expect(drawnFrame(1000, 0, 1, 240, 80)).toBe(1000);
    expect(drawnFrame(1000, 4, 1, 240, 80)).toBe(1000);
    expect(drawnFrame(1000, 9, 1, 240, 80)).toBeCloseTo(1000 + 2000 / 240, 6);
  });
  it("遅い再生では進みも遅い", () => {
    expect(drawnFrame(1000, 12, 4, 240, 80)).toBe(1000);
    expect(drawnFrame(1000, 18, 4, 240, 80)).toBeCloseTo(1000 + 1000 / 240, 6);
  });
  it("動画がつかえている間は進めすぎず、fps が分からなければ知らせたフレームのまま", () => {
    expect(drawnFrame(1000, 5000, 1, 240, 80)).toBeLessThanOrEqual(1080);
    expect(drawnFrame(1000, -5, 1, 240, 80)).toBe(1000);
    expect(drawnFrame(1000, 30, 1, null, 80)).toBe(1000);
  });
});
