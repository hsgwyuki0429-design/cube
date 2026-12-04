// 指の判定の決まり（src/aruco/colorFill.ts の isFinger）: now は今の skinFraction と同じ、A〜C は直接読めたマスを指と見ない、
// B は暗い肌らしい点を数えない、C は肌らしい点の明るさの中央で決める
import { describe, expect, it } from "vitest";
import { FINGER_RULES, isFinger, skinFraction } from "../src/aruco/colorFill";
import { skinLike } from "../src/track/colorModel";
import { rgbToLab } from "../src/vision/color";
import type { Mat3 } from "../src/vision/homography";

const SIZE = 90; // 3×3 のマス・1 マス 30px
const H: Mat3 = [30, 0, 0, 0, 30, 0, 0, 0, 1];

// マス 4（真ん中）を、frac の割合の行だけ color、残りを rest で塗った画像
function image(color: [number, number, number], frac: number, rest: [number, number, number] = [20, 20, 20]) {
  const data = new Uint8ClampedArray(SIZE * SIZE * 4);
  for (let y = 0; y < SIZE; y++)
    for (let x = 0; x < SIZE; x++) {
      const inCell = x >= 30 && x < 60 && y >= 30 && y < 60;
      const c = inCell && y - 30 < 30 * frac ? color : rest;
      const k = (y * SIZE + x) * 4;
      data.set([...c, 255], k);
    }
  return { data, width: SIZE, height: SIZE };
}

const LIGHT_SKIN: [number, number, number] = [205, 150, 125];
const DARK_SKIN: [number, number, number] = [75, 45, 30];

describe("isFinger", () => {
  it("色の前提: どちらも肌らしく、明るさが 30 の両側", () => {
    const a = rgbToLab(...LIGHT_SKIN);
    const b = rgbToLab(...DARK_SKIN);
    expect(skinLike(a) && skinLike(b)).toBe(true);
    expect(a[0]).toBeGreaterThan(30);
    expect(b[0]).toBeLessThan(30);
  });

  it("now は skinFraction > 0.15 と同じ（読めたかは見ない）", () => {
    for (const [c, f] of [
      [LIGHT_SKIN, 0.5],
      [DARK_SKIN, 0.5],
      [LIGHT_SKIN, 0.1],
    ] as const) {
      const img = image(c, f);
      expect(isFinger(img, H, 4, "now", true)).toBe(skinFraction(img, H, 4) > 0.15);
      expect(isFinger(img, H, 4)).toBe(skinFraction(img, H, 4) > 0.15);
    }
  });

  it("A〜C は直接読めたマスを指と見ない", () => {
    const img = image(LIGHT_SKIN, 1);
    for (const r of FINGER_RULES) expect(isFinger(img, H, 4, r, true)).toBe(r === "now");
    for (const r of FINGER_RULES) expect(isFinger(img, H, 4, r, false)).toBe(true);
  });

  it("B・C は暗い肌らしい点（マーカーの黒と色が混ざった点）だけなら指と見ない", () => {
    const img = image(DARK_SKIN, 0.6);
    expect(isFinger(img, H, 4, "A")).toBe(true);
    expect(isFinger(img, H, 4, "B")).toBe(false);
    expect(isFinger(img, H, 4, "C")).toBe(false);
  });

  it("明るい指に暗い点が混じる: 明るい点が多ければ B・C とも指", () => {
    // 明るい点 4/7・暗い点 3/7: 中央は明るい → C は指、B も明るい点だけで 4/7 > 15% なので指
    const data = image(LIGHT_SKIN, 4 / 7, [0, 0, 0]);
    for (let y = 30 + Math.ceil((30 * 4) / 7); y < 60; y++)
      for (let x = 30; x < 60; x++) data.data.set([...DARK_SKIN, 255], (y * SIZE + x) * 4);
    expect(isFinger(data, H, 4, "C")).toBe(true);
    expect(isFinger(data, H, 4, "B")).toBe(true);
  });
});
