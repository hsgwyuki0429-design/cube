// 録画のフレームを canvas を通さずに RGBA にする変換（src/vision/framePixels.ts）: RGB → YUV（BT.709・BT.601、限られた範囲・全範囲）
// → RGBA で元の色に戻ること。I420・NV12・BGRA、行の詰め物（stride）があっても
import { describe, expect, it } from "vitest";
import { planesToRgba, yuvFast, yuvFloat, yuvSimd } from "../src/vision/framePixels";

const COLORS: [number, number, number][] = [
  [255, 0, 0],
  [0, 255, 0],
  [0, 0, 255],
  [255, 255, 255],
  [0, 0, 0],
  [255, 140, 0],
  [250, 220, 30],
  [120, 120, 120],
];

// 2×2 ごとに同じ色の画像（色差は 2×2 で 1 つなので、ブロックの中は同じ色にする）
function encode(format: "I420" | "NV12", kr: number, kb: number, full: boolean, w: number, h: number, pad: number) {
  const kg = 1 - kr - kb;
  const color = (x: number, y: number) => COLORS[((x >> 1) + (y >> 1) * 3) % COLORS.length];
  const ys = w + pad;
  const cs = (format === "NV12" ? w : w / 2) + pad;
  const ySize = ys * h;
  const cSize = cs * (h / 2);
  const src = new Uint8Array(ySize + (format === "NV12" ? cSize : cSize * 2));
  const planes = format === "NV12" ? [{ offset: 0, stride: ys }, { offset: ySize, stride: cs }] : [{ offset: 0, stride: ys }, { offset: ySize, stride: cs }, { offset: ySize + cSize, stride: cs }];
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const [r, g, b] = color(x, y).map((v) => v / 255);
      const l = kr * r + kg * g + kb * b;
      const u = (b - l) / (2 * (1 - kb));
      const v = (r - l) / (2 * (1 - kr));
      src[y * ys + x] = Math.round(full ? l * 255 : 16 + l * 219);
      if (x % 2 || y % 2) continue;
      const U = Math.min(255, Math.round(128 + u * (full ? 255 : 224)));
      const V = Math.min(255, Math.round(128 + v * (full ? 255 : 224)));
      const cy = y / 2;
      const cx = x / 2;
      if (format === "NV12") {
        src[ySize + cy * cs + cx * 2] = U;
        src[ySize + cy * cs + cx * 2 + 1] = V;
      } else {
        src[ySize + cy * cs + cx] = U;
        src[ySize + cSize + cy * cs + cx] = V;
      }
    }
  return { src, planes, color };
}

describe("planesToRgba", () => {
  for (const format of ["I420", "NV12"] as const)
    for (const [matrix, kr, kb] of [
      ["bt709", 0.2126, 0.0722],
      ["smpte170m", 0.299, 0.114],
    ] as const)
      for (const full of [false, true])
        it(`${format} ${matrix} ${full ? "全範囲" : "限られた範囲"}`, () => {
          const w = 12;
          const h = 8;
          const { src, planes, color } = encode(format, kr, kb, full, w, h, 4);
          const out = planesToRgba(src, planes, format, w, h, matrix, full);
          for (let y = 0; y < h; y++)
            for (let x = 0; x < w; x++) {
              const c = color(x, y);
              for (let k = 0; k < 3; k++) expect(Math.abs(out[(y * w + x) * 4 + k] - c[k])).toBeLessThanOrEqual(3);
              expect(out[(y * w + x) * 4 + 3]).toBe(255);
            }
        });

  it("BGRA（行の詰め物あり）", () => {
    const w = 3;
    const h = 2;
    const stride = w * 4 + 8;
    const src = new Uint8Array(stride * h);
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const [r, g, b] = COLORS[x + y * w];
        src.set([b, g, r, 0], y * stride + x * 4);
      }
    const out = planesToRgba(src, [{ offset: 0, stride }], "BGRA", w, h);
    for (let i = 0; i < w * h; i++) expect([...out.slice(i * 4, i * 4 + 4)]).toEqual([...COLORS[i], 255]);
  });
});

// BT.709・全範囲（iPhone の録画）は整数の速い版（yuvFast）を通る: 浮動小数の版と全く同じ画素になること。
// どの Y・U・V の組でも同じなのは足す数の表で確かめてある（R・B は Y と V・U、G は Y・U・V の全部の組）
describe("planesToRgba の速い版", () => {
  for (const format of ["I420", "NV12"] as const)
    for (const [w, h] of [
      [64, 48],
      [66, 35],
    ])
      it(`${format} ${w}×${h}（でたらめな画素・行の詰め物あり）`, () => {
        const pad = 6;
        const ys = w + pad;
        const cw = format === "NV12" ? w : w / 2;
        const cs = cw + pad;
        const ch = Math.ceil(h / 2);
        const ySize = ys * h;
        const cSize = cs * ch;
        const src = new Uint8Array(ySize + cSize * 2);
        let seed = 12345;
        for (let i = 0; i < src.length; i++) {
          seed = (seed * 1103515245 + 12345) >>> 0;
          src[i] = seed >>> 24;
        }
        const planes = format === "NV12" ? [{ offset: 0, stride: ys }, { offset: ySize, stride: cs }] : [{ offset: 0, stride: ys }, { offset: ySize, stride: cs }, { offset: ySize + cSize, stride: cs }];
        const fast = planesToRgba(src, planes, format, w, h, "bt709", true);
        const ref = yuvFloat(src, planes, format, w, h, "bt709", true);
        expect(Buffer.from(fast).equals(Buffer.from(ref))).toBe(true);
      });

  it("WASM の版は yuvFast と同じ画素（U・V の全部の組・いろいろな Y・幅が 16 の倍数でない・高さが奇数）", () => {
    for (const nv12 of [true, false])
      for (const [w, h] of [
        [512, 512],
        [530, 511],
        [16, 3],
      ]) {
        const cw = w / 2;
        const ch = Math.ceil(h / 2);
        const ys = w + 2;
        const cs = nv12 ? w + 4 : cw + 4;
        const at = 5; // 先頭のずれ
        const src = new Uint8Array(at + ys * h + cs * ch * 2);
        for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) src[at + y * ys + x] = (x * 37 + y * 101 + ((x * y) >> 3)) & 255;
        const uo = at + ys * h;
        const vo = nv12 ? uo + 1 : uo + cs * ch;
        const step = nv12 ? 2 : 1;
        for (let y = 0; y < ch; y++)
          for (let x = 0; x < cw; x++) {
            src[uo + y * cs + x * step] = x & 255;
            src[vo + y * cs + x * step] = y & 255;
          }
        const planes = [{ offset: at, stride: ys }, { offset: uo, stride: cs }, ...(nv12 ? [] : [{ offset: vo, stride: cs }])];
        const a = yuvSimd(src, planes, nv12, w, h, new Uint8ClampedArray(w * h * 4));
        if (!a) return; // SIMD のない環境
        const b = yuvFast(src, planes, nv12, w, h, new Uint8ClampedArray(w * h * 4));
        expect(Buffer.from(a).equals(Buffer.from(b))).toBe(true);
      }
  });

  it("足す数の表: 全部の Y・U・V で浮動小数の式と同じ", () => {
    const kr = 0.2126;
    const kb = 0.0722;
    const kg = 1 - kr - kb;
    const rv = 2 * (1 - kr);
    const bu = 2 * (1 - kb);
    const gu = (2 * (1 - kb) * kb) / kg;
    const gv = (2 * (1 - kr) * kr) / kg;
    const c = new Uint8ClampedArray(1);
    const cl = (x: number) => Math.max(0, Math.min(255, x));
    let bad = 0;
    for (let u = -128; u < 128; u++)
      for (let v = -128; v < 128; v++) {
        const ro = Math.round(rv * v);
        const bo = Math.round(bu * u);
        const go = Math.round(-gu * u - gv * v);
        for (let y = 0; y < 256; y++) {
          c[0] = y - gu * u - gv * v;
          if (c[0] !== cl(y + go)) bad++;
          if (u === -128) {
            c[0] = y + rv * v;
            if (c[0] !== cl(y + ro)) bad++;
          }
          if (v === -128) {
            c[0] = y + bu * u;
            if (c[0] !== cl(y + bo)) bad++;
          }
        }
      }
    expect(bad).toBe(0);
  });
});
