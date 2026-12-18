import { describe, expect, it } from "vitest";
import { CROP_FILL, CROP_MAX, CropFollower, cropFor, panFor } from "../src/ui/cubeCrop";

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

  it("拡大しない切り抜き: はみ出した向きだけキューブに合わせてずらす", () => {
    // 400×400 の正方形の枠に、左右に 150 ずつはみ出した横長の映像。キューブは右寄り（x 450〜530）
    const c = panFor([[450, 150], [530, 150], [530, 230], [450, 230]], 400, 400, 150, 0)!;
    expect(c.k).toBe(1);
    expect(c.tx).toBe(-150); // 真ん中（490）まではずらせない。はみ出した分まで
    expect(c.ty).toBe(0); // 上下ははみ出していないのでずらさない
    const d = panFor([[200, 100], [260, 100], [260, 160], [200, 160]], 400, 400, 150, 0)!;
    expect(d.tx).toBeCloseTo(-30);
    const f = new CropFollower();
    f.see(d, 0);
    for (let t = 16; t < 2000; t += 16) f.step(t, 16, 400, 400, 150, 0);
    expect(f.shown.k).toBe(1);
    expect(f.shown.tx).toBeCloseTo(-30);
  });
});
