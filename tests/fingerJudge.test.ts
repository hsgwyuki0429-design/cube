// 指の判定（src/aruco/colorFill.ts）: 既定（fingerJudge.rule = null）は今の skinFraction と同じ。案（FINGER_RULES）は、マーカーの黒と
// ステッカーの色が混ざった暗い点（肌の色の範囲に入る）を指に数えず、明るい肌の色は今と同じく数える
import { afterEach, describe, expect, it } from "vitest";
import { FINGER_RULES, fingerFraction, fingerJudge, skinFraction, skinFractionRule } from "../src/aruco/colorFill";
import { skinLike } from "../src/track/colorModel";
import { rgbToLab } from "../src/vision/color";

// 1 マス 30px の 3×3 の面（H: 面の座標 → 画像）を、マスごとの色で塗った画像
function face(colors: [number, number, number][]) {
  const S = 30;
  const width = S * 3;
  const height = S * 3;
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const c = colors[Math.floor(y / S) * 3 + Math.floor(x / S)];
      data.set([...c, 255], (y * width + x) * 4);
    }
  return { img: { width, height, data }, H: [S, 0, 0, 0, S, 0, 0, 0, 1] };
}

const SKIN: [number, number, number] = [214, 160, 130]; // 明るい肌の色
const DARK_ORANGE: [number, number, number] = [96, 52, 20]; // 橙のステッカーとマーカーの黒が混ざった暗い点
const GRAY: [number, number, number] = [120, 120, 120];

describe("fingerJudge", () => {
  afterEach(() => {
    fingerJudge.rule = null;
  });

  it("色の前提: 明るい肌・暗い橙はどちらも肌の色の範囲（skinLike）、L は 30 より上・下", () => {
    const a = rgbToLab(...SKIN);
    const b = rgbToLab(...DARK_ORANGE);
    expect(skinLike(a)).toBe(true);
    expect(skinLike(b)).toBe(true);
    expect(a[0]).toBeGreaterThan(30);
    expect(b[0]).toBeLessThan(30);
  });

  it("既定は今の skinFraction と同じ", () => {
    const { img, H } = face([SKIN, DARK_ORANGE, GRAY, SKIN, DARK_ORANGE, GRAY, SKIN, DARK_ORANGE, GRAY]);
    for (let cell = 0; cell < 9; cell++) expect(fingerFraction(img, H, cell)).toBe(skinFraction(img, H, cell));
  });

  it("案は暗い点を指に数えず、明るい肌は今と同じ", () => {
    const { img, H } = face([SKIN, DARK_ORANGE, GRAY, SKIN, DARK_ORANGE, GRAY, SKIN, DARK_ORANGE, GRAY]);
    for (const name of Object.keys(FINGER_RULES)) {
      fingerJudge.rule = FINGER_RULES[name];
      expect(skinFraction(img, H, 1)).toBe(1); // 今は暗い橙のマスを指と見る
      expect(fingerFraction(img, H, 1)).toBe(0);
      expect(fingerFraction(img, H, 0)).toBe(skinFraction(img, H, 0));
      expect(fingerFraction(img, H, 2)).toBe(0);
      expect(fingerFraction(img, H, 1)).toBe(skinFractionRule(img, H, 1, FINGER_RULES[name]));
    }
  });

  it("minL・minC が 0 の決まりは今の skinFraction と同じ", () => {
    const { img, H } = face([SKIN, DARK_ORANGE, GRAY, SKIN, DARK_ORANGE, GRAY, SKIN, DARK_ORANGE, GRAY]);
    for (let cell = 0; cell < 9; cell++) expect(skinFractionRule(img, H, cell, { minL: 0, minC: 0 })).toBe(skinFraction(img, H, cell));
  });
});
