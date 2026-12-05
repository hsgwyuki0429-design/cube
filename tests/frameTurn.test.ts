import { describe, expect, it } from "vitest";
import { FrameTurn, bestTurn, rotateGrid, sampleGray } from "../src/vision/frameTurn";

// 横長の模様の絵（RGBA）
function scene(w: number, h: number): Uint8ClampedArray {
  const d = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      // 左上が明るい斜めの明るさ + 右下寄りの暗い四角（どの回転とも違う絵）
      let v = 255 - (x / w) * 120 - (y / h) * 80;
      if (x > w * 0.6 && x < w * 0.85 && y > h * 0.55 && y < h * 0.9) v = 20;
      d[i] = d[i + 1] = d[i + 2] = v;
      d[i + 3] = 255;
    }
  return d;
}

// 絵を時計回りに q × 90° 回す（画素ごと）
function rotateImage(d: Uint8ClampedArray, w: number, h: number, q: number): { d: Uint8ClampedArray; w: number; h: number } {
  let cur = { d, w, h };
  for (let k = 0; k < q; k++) {
    const { d: s, w: sw, h: sh } = cur;
    const out = new Uint8ClampedArray(s.length);
    // 回した後は幅 sh・高さ sw。元の (x, y) → (sh - 1 - y, x)
    for (let y = 0; y < sh; y++)
      for (let x = 0; x < sw; x++) {
        const j = (x * sh + (sh - 1 - y)) * 4;
        const i = (y * sw + x) * 4;
        out.set(s.subarray(i, i + 4), j);
      }
    cur = { d: out, w: sh, h: sw };
  }
  return cur;
}

describe("frameTurn: VideoFrame の向きを映像に合わせる", () => {
  const W = 160;
  const H = 90;
  const sensor = scene(W, H); // カメラのセンサーの向きの絵（VideoFrame をそのまま描くとこれを引き伸ばした絵になる）

  for (const q of [0, 1, 2, 3]) {
    it(`映像がセンサーから ${q * 90}° 回っていれば、描いた絵を ${q * 90}° 回すと合う`, () => {
      const video = rotateImage(sensor, W, H, q);
      const ref = sampleGray(video.d, video.w, video.h);
      // Worker は映像の大きさにセンサーの絵を引き伸ばして描く（N×N に引き伸ばすので、大きさは比べ方に効かない）
      const drawn = sampleGray(sensor, W, H);
      expect(bestTurn(ref, drawn).turn).toBe(q);
    });
  }

  it("rotateGrid を 4 回で元に戻る・時計回り", () => {
    const g = new Uint8Array([1, 2, 3, 4]); // 2×2: 左上 1・右上 2・左下 3・右下 4
    expect([...rotateGrid(g, 2, 1)]).toEqual([3, 1, 4, 2]);
    expect([...rotateGrid(rotateGrid(g, 2, 1), 2, 3)]).toEqual([1, 2, 3, 4]);
  });

  it("模様のない絵では回さない", () => {
    const flat = new Uint8Array(24 * 24).fill(128);
    expect(bestTurn(flat, flat).turn).toBe(0);
  });

  it("FrameTurn は同じ回転が 2 回続いてから切り替え、回した後は 0 で落ち着く", () => {
    const t = new FrameTurn();
    const video = rotateImage(sensor, W, H, 1);
    const ref = sampleGray(video.d, video.w, video.h);
    const drawn0 = sampleGray(sensor, W, H);
    expect(t.update(ref, drawn0)).toBe(false);
    expect(t.update(ref, drawn0)).toBe(true);
    expect(t.turn).toBe(1);
    // 回して描いた絵は映像と合う
    expect(t.update(ref, ref)).toBe(false);
    expect(t.turn).toBe(1);
    // 端末をさらに回した（映像がセンサーから 180°）
    const v2 = rotateImage(sensor, W, H, 2);
    const ref2 = sampleGray(v2.d, v2.w, v2.h);
    const drawn1 = rotateGrid(drawn0, 24, 1); // 今は 90° 回して描いている
    t.update(ref2, drawn1);
    t.update(ref2, drawn1);
    expect(t.turn).toBe(2);
  });
});
