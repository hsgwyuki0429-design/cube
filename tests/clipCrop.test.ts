// 動画と比べる画面の切り抜き（src/ui/clipCrop.ts）: キューブが枠の真ん中に来る・映像の外を見せない・大きさは変わらない
import { describe, expect, it } from "vitest";
import type { Look } from "../src/app/clips";
import { clipCrop, clipPlace } from "../src/ui/clipCrop";

const VW = 720;
const VH = 1280;
// キューブが右下へゆっくり動き、点が揺れる（±1%）
const looks: Look[] = Array.from({ length: 100 }, (_, i) => [i * 60, 0.4 + i * 0.002 + (i % 2 ? 0.01 : -0.01), 0.5 + i * 0.001, i % 5 ? 0.4 : 0.25]);

describe("動画と比べる画面の切り抜き", () => {
  const c = clipCrop(looks, 0, 6000);
  it("キューブの真ん中が枠の真ん中に来て、点の揺れはならす", () => {
    for (const t of [1000, 3000, 5000]) {
      const p = clipPlace(c, t, 260, 260, VW, VH);
      expect(p.x + (0.4 + (t / 60) * 0.002) * p.w).toBeCloseTo(130, -0.5);
      expect(p.y + (0.5 + (t / 60) * 0.001) * p.h).toBeCloseTo(130, -0.5);
    }
  });
  it("大きさはソルブの間ずっと同じで、キューブは枠の 7 割", () => {
    const a = clipPlace(c, 0, 260, 260, VW, VH);
    const b = clipPlace(c, 6000, 260, 260, VW, VH);
    expect(a.w).toBe(b.w);
    expect((a.w * 0.4) / 260).toBeCloseTo(0.7, 2);
  });
  it("端に寄っても、点がなくても、映像の外は見せない", () => {
    const edge = clipCrop(looks.map(([t]) => [t, 0.02, 0.98, 0.4]), 0, 6000);
    for (const k of [edge, clipCrop([], 0, 6000)]) {
      const p = clipPlace(k, 500, 260, 200, VW, VH);
      expect(p.x).toBeLessThanOrEqual(0);
      expect(p.y).toBeLessThanOrEqual(0);
      expect(p.x + p.w).toBeGreaterThanOrEqual(260 - 1e-6);
      expect(p.y + p.h).toBeGreaterThanOrEqual(200 - 1e-6);
    }
  });
});
