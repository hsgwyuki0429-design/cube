import { describe, expect, it } from "vitest";
import { CROP_FILL, CROP_MAX, CropFollower, cropFor } from "../src/ui/cubeCrop";

describe("cubeCrop", () => {
  it("キューブを囲む四角を真ん中に CROP_FILL の大きさで映す", () => {
    // 400×400 の枠の右上寄りに 100×100 のキューブ
    const c = cropFor([[250, 50], [350, 50], [350, 150], [250, 150]], 400, 400)!;
    expect(c.k).toBeCloseTo(CROP_FILL * 4);
    // 拡大した後の四角の真ん中が枠の真ん中に来る（はみ出さない範囲なら）
    const cx = 200 + c.k * (300 - 200) + c.tx;
    const cy = 200 + c.k * (100 - 200) + c.ty;
    expect(cx).toBeCloseTo(200);
    expect(cy).toBeCloseTo(200);
  });

  it("映像の外が見えるほどはずらさない・拡大しすぎない", () => {
    const c = cropFor([[0, 0], [4, 0], [4, 4], [0, 4]], 400, 400)!;
    expect(c.k).toBe(CROP_MAX);
    expect(Math.abs(c.tx)).toBeLessThanOrEqual(((c.k - 1) * 400) / 2 + 1e-9);
    // 大きく映っているときは拡大しない
    expect(cropFor([[0, 0], [400, 0], [400, 400], [0, 400]], 400, 400)!.k).toBe(1);
  });

  it("なめらかに追い、長く見えなければ映像全体に戻る", () => {
    const f = new CropFollower();
    const c = cropFor([[150, 150], [250, 150], [250, 250], [150, 250]], 400, 400)!;
    f.see(c, 0);
    f.step(16, 16, 400, 400);
    expect(f.shown.k).toBeGreaterThan(1);
    expect(f.shown.k).toBeLessThan(c.k);
    for (let t = 32; t < 2000; t += 16) f.step(t, 16, 400, 400);
    expect(f.shown.k).toBeCloseTo(c.k);
    for (let t = 2000; t < 8000; t += 16) f.step(t, 16, 400, 400);
    expect(f.shown.k).toBeCloseTo(1);
  });
});
