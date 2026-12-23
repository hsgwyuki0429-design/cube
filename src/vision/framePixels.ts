// 復号した録画のフレーム（VideoFrame）を、canvas を通さずに画素（RGBA）にする。精密解析の Worker で使う。
// iPhone の Safari では、映像のフレームを canvas に描いて getImageData で読むのを繰り返すと、canvas の側のメモリが溜まって
// タブごと落ちることがある（WebKit の報告: 259676・254974・256366・212214）。止めた後の残りの解析は 1 秒に何十枚もこれを繰り返す。
// VideoFrame.copyTo で YUV（I420・NV12）か RGB のまま取り出し、JS で RGBA に直す。対応しない形式なら null（呼び出し側は canvas で）
import type { PixelSource } from "./image";
import { YUV_WASM } from "./yuvWasm";

export type PlaneFormat = "I420" | "NV12" | "RGBA" | "RGBX" | "BGRA" | "BGRX";
const FORMATS: readonly string[] = ["I420", "NV12", "RGBA", "RGBX", "BGRA", "BGRX"];

interface Plane {
  offset: number;
  stride: number;
}

// YUV → RGB の係数（Kr・Kb）。H.264 の色の表し方が分からなければ BT.709
function coefficients(matrix: string | null | undefined): { kr: number; kb: number } {
  if (matrix === "smpte170m" || matrix === "bt470bg") return { kr: 0.299, kb: 0.114 };
  return { kr: 0.2126, kb: 0.0722 };
}

// copyTo で取り出した画素（planes の並び）を RGBA にする。テストのために VideoFrame から切り離してある
export function planesToRgba(src: Uint8Array, planes: Plane[], format: PlaneFormat, width: number, height: number, matrix?: string | null, fullRange?: boolean | null): Uint8ClampedArray {
  const out = new Uint8ClampedArray(width * height * 4);
  if (format === "RGBA" || format === "RGBX" || format === "BGRA" || format === "BGRX") {
    const { offset, stride } = planes[0];
    const bgr = format[0] === "B";
    for (let y = 0; y < height; y++) {
      let s = offset + y * stride;
      let o = y * width * 4;
      for (let x = 0; x < width; x++, s += 4, o += 4) {
        out[o] = src[s + (bgr ? 2 : 0)];
        out[o + 1] = src[s + 1];
        out[o + 2] = src[s + (bgr ? 0 : 2)];
        out[o + 3] = 255;
      }
    }
    return out;
  }
  const { kr, kb } = coefficients(matrix);
  // BT.709 の広い範囲（iPhone の録画）は整数の足し算だけで同じ画素になる（yuvFast。全部の Y・U・V で確かめた: tests/framePixels.test.ts）
  if (fullRange && kr === 0.2126 && kb === 0.0722 && width % 2 === 0 && LITTLE) return yuvSimd(src, planes, format === "NV12", width, height, out) ?? yuvFast(src, planes, format === "NV12", width, height, out);
  return yuvFloat(src, planes, format, width, height, matrix, fullRange, out);
}

// YUV → RGBA を浮動小数で（どの係数・範囲でも。yuvFast と比べるためにも出す）
export function yuvFloat(src: Uint8Array, planes: Plane[], format: PlaneFormat, width: number, height: number, matrix?: string | null, fullRange?: boolean | null, out = new Uint8ClampedArray(width * height * 4)): Uint8ClampedArray {
  const { kr, kb } = coefficients(matrix);
  const kg = 1 - kr - kb;
  // 限られた範囲（16〜235・16〜240）なら広げる
  const ys = fullRange ? 1 : 255 / 219;
  const y0 = fullRange ? 0 : 16;
  const cs = fullRange ? 1 : 255 / 224;
  const rv = 2 * (1 - kr) * cs;
  const bu = 2 * (1 - kb) * cs;
  const gu = ((2 * (1 - kb) * kb) / kg) * cs;
  const gv = ((2 * (1 - kr) * kr) / kg) * cs;
  const Y = planes[0];
  const nv12 = format === "NV12";
  const U = planes[1];
  const V = nv12 ? planes[1] : planes[2];
  for (let y = 0; y < height; y++) {
    const yRow = Y.offset + y * Y.stride;
    const cy = y >> 1;
    const uRow = U.offset + cy * U.stride;
    const vRow = V.offset + cy * V.stride;
    let o = y * width * 4;
    for (let x = 0; x < width; x++, o += 4) {
      const l = (src[yRow + x] - y0) * ys;
      const cx = x >> 1;
      const u = (nv12 ? src[uRow + cx * 2] : src[uRow + cx]) - 128;
      const v = (nv12 ? src[vRow + cx * 2 + 1] : src[vRow + cx]) - 128;
      out[o] = l + rv * v;
      out[o + 1] = l - gu * u - gv * v;
      out[o + 2] = l + bu * u;
      out[o + 3] = 255;
    }
  }
  return out;
}

// BT.709・広い範囲の YUV → RGBA を整数で。浮動小数の版（yuvFloat: Uint8ClampedArray に入れるときの丸め）と全く同じ画素になる:
// R = Y + round(1.5748 V)・B = Y + round(1.8556 U)・G = Y + round(-0.187 U - 0.468 V) を 0〜255 に切る（全部の Y・U・V で確かめた:
// tests/framePixels.test.ts）。2×2 の画素で U・V は同じなので 1 回だけ引き、画素は 32 ビットで 1 回ずつ書く。浮動小数の版の約 1/3 の時間
let fastTables: { r: Int16Array; b: Int16Array; g: Int16Array } | null = null;
function tablesOf(): NonNullable<typeof fastTables> {
  if (fastTables) return fastTables;
  const kr = 0.2126;
  const kb = 0.0722;
  const kg = 1 - kr - kb;
  const rv = 2 * (1 - kr);
  const bu = 2 * (1 - kb);
  const gu = (2 * (1 - kb) * kb) / kg;
  const gv = (2 * (1 - kr) * kr) / kg;
  const r = new Int16Array(256);
  const b = new Int16Array(256);
  const g = new Int16Array(65536); // [U << 8 | V]
  for (let i = 0; i < 256; i++) {
    r[i] = Math.round(rv * (i - 128));
    b[i] = Math.round(bu * (i - 128));
  }
  for (let u = 0; u < 256; u++) for (let v = 0; v < 256; v++) g[(u << 8) | v] = Math.round(-gu * (u - 128) - gv * (v - 128));
  fastTables = { r, b, g };
  return fastTables;
}

const LITTLE = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;

function px(l: number, ro: number, go: number, bo: number): number {
  let r = l + ro;
  let g = l + go;
  let b = l + bo;
  r = r < 0 ? 0 : r > 255 ? 255 : r;
  g = g < 0 ? 0 : g > 255 ? 255 : g;
  b = b < 0 ? 0 : b > 255 ? 255 : b;
  return (0xff000000 | (b << 16) | (g << 8) | r) >>> 0;
}

export function yuvFast(src: Uint8Array, planes: Plane[], nv12: boolean, width: number, height: number, out: Uint8ClampedArray): Uint8ClampedArray {
  const { r: rT, b: bT, g: gT } = tablesOf();
  const o32 = new Uint32Array(out.buffer, out.byteOffset, width * height);
  const Y = planes[0];
  const U = planes[1];
  const V = nv12 ? planes[1] : planes[2];
  const step = nv12 ? 2 : 1;
  const vOff = nv12 ? 1 : 0;
  for (let y = 0; y < height; y += 2) {
    const two = y + 1 < height;
    const row0 = Y.offset + y * Y.stride;
    const row1 = row0 + Y.stride;
    const cy = y >> 1;
    let ui = U.offset + cy * U.stride;
    let vi = V.offset + cy * V.stride + vOff;
    const p0 = y * width;
    const p1 = p0 + width;
    for (let x = 0; x < width; x += 2, ui += step, vi += step) {
      const u = src[ui];
      const v = src[vi];
      const ro = rT[v];
      const bo = bT[u];
      const go = gT[(u << 8) | v];
      o32[p0 + x] = px(src[row0 + x], ro, go, bo);
      o32[p0 + x + 1] = px(src[row0 + x + 1], ro, go, bo);
      if (two) {
        o32[p1 + x] = px(src[row1 + x], ro, go, bo);
        o32[p1 + x + 1] = px(src[row1 + x + 1], ro, go, bo);
      }
    }
  }
  return out;
}

// yuvFast と同じ画素を WASM SIMD で（scripts/wasm/yuv.wat）。SIMD がない・幅が小さい・面の並びがふつうでなければ null
let simd: { mem: WebAssembly.Memory; fn: (...a: number[]) => void } | null | undefined;
function loadSimd(): NonNullable<typeof simd> | null {
  if (simd !== undefined) return simd;
  simd = null;
  try {
    const bin = atob(YUV_WASM);
    const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
    if (typeof WebAssembly !== "undefined" && WebAssembly.validate(bytes)) {
      const e = new WebAssembly.Instance(new WebAssembly.Module(bytes), {}).exports;
      simd = { mem: e.mem as WebAssembly.Memory, fn: e.yuv as never };
    }
  } catch {
    simd = null; // yuvFast で
  }
  return simd;
}
export function yuvSimd(src: Uint8Array, planes: Plane[], nv12: boolean, width: number, height: number, out: Uint8ClampedArray): Uint8ClampedArray | null {
  if (width < 16 || width % 2) return null;
  const m = loadSimd();
  if (!m) return null;
  const ch = (height + 1) >> 1;
  const size = (p: Plane, w: number, h: number) => p.stride * (h - 1) + w;
  const Y = planes[0];
  const U = planes[1];
  const V = nv12 ? null : planes[2];
  const parts = [
    { p: Y, n: size(Y, width, height) },
    { p: U, n: size(U, nv12 ? width : width >> 1, ch) },
    ...(V ? [{ p: V, n: size(V, width >> 1, ch) }] : []),
  ];
  let at = 0;
  const off = parts.map(({ n }) => {
    const o = at;
    at = (at + n + 31) & ~15;
    return o;
  });
  const need = at + out.length;
  try {
    if (need > m.mem.buffer.byteLength) m.mem.grow(Math.ceil((need - m.mem.buffer.byteLength) / 65536));
  } catch {
    return null; // メモリが足りない
  }
  const mem = new Uint8Array(m.mem.buffer);
  parts.forEach(({ p, n }, k) => mem.set(src.subarray(p.offset, p.offset + n), off[k]));
  m.fn(off[0], Y.stride, off[1], U.stride, V ? off[2] : 0, V ? V.stride : 0, nv12 ? 1 : 0, width, height, at);
  out.set(mem.subarray(at, at + out.length));
  return out;
}

// 取り出しに使う入れ物は使い回す（RGBA にした画素は解析が何枚か持っておくので、毎回新しく作る）
let scratch: Uint8Array | null = null;

export async function framePixels(frame: VideoFrame, width: number, height: number): Promise<PixelSource | null> {
  const format = frame.format;
  const rect = frame.visibleRect;
  if (!format || !FORMATS.includes(format) || !rect || rect.width !== width || rect.height !== height || typeof frame.copyTo !== "function") return null;
  try {
    const size = frame.allocationSize({ rect });
    if (!scratch || scratch.byteLength < size) scratch = new Uint8Array(size);
    const layout = await frame.copyTo(scratch, { rect });
    const cs = frame.colorSpace;
    return { data: planesToRgba(scratch, layout, format as PlaneFormat, width, height, cs?.matrix, cs?.fullRange), width, height };
  } catch {
    return null; // 取り出せない（ハードウェアのフレームなど）: canvas で
  }
}
