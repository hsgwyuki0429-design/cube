// 「フレームの取り出し方を測る」（src/ui/GrabProbePanel.tsx）の Worker: カメラの VideoFrame 1 枚から画素を取り出すやり方ごとの時間を測る。
// ライブの Worker と同じ「OffscreenCanvas に描いて getImageData」と、VideoFrame.copyTo で YUV のまま取り出して JS で RGBA にする
// （精密解析と同じ: src/vision/framePixels.ts）・copyTo でマーカーのあたり（真ん中の半分）だけ取り出す、を比べる。
// 取り出した 2 つの画素の差（同じ向き・色か）も出す
import { type PlaneFormat, planesToRgba } from "./framePixels";

export interface GrabSample {
  drawMs: number;
  readMs: number;
  copyMs?: number;
  convMs?: number;
  roiMs?: number;
  format?: string | null;
  matrix?: string | null;
  fullRange?: boolean | null;
  diff?: number; // getImageData と copyTo → RGBA の差（画素の平均。0〜255）
  error?: string;
}

let ctx: OffscreenCanvasRenderingContext2D | null = null;
let buf: Uint8Array | null = null;
let roiBuf: Uint8Array | null = null;

self.onmessage = async (ev: MessageEvent<{ frame: VideoFrame; w: number; h: number }>) => {
  const { frame, w, h } = ev.data;
  const out: GrabSample = { drawMs: 0, readMs: 0 };
  try {
    if (!ctx || ctx.canvas.width !== w || ctx.canvas.height !== h) ctx = new OffscreenCanvas(w, h).getContext("2d", { willReadFrequently: true });
    const t0 = performance.now();
    ctx!.drawImage(frame, 0, 0, w, h);
    const t1 = performance.now();
    const img = ctx!.getImageData(0, 0, w, h);
    const t2 = performance.now();
    out.drawMs = t1 - t0;
    out.readMs = t2 - t1;
    out.format = frame.format;
    out.matrix = frame.colorSpace?.matrix ?? null;
    out.fullRange = frame.colorSpace?.fullRange ?? null;
    if (frame.format && typeof frame.copyTo === "function") {
      try {
        const rect = frame.visibleRect!;
        const size = frame.allocationSize({ rect });
        if (!buf || buf.byteLength < size) buf = new Uint8Array(size);
        const t3 = performance.now();
        const layout = await frame.copyTo(buf, { rect });
        const t4 = performance.now();
        out.copyMs = t4 - t3;
        if (["I420", "NV12", "RGBA", "RGBX", "BGRA", "BGRX"].includes(frame.format)) {
          const rgba = planesToRgba(buf, layout, frame.format as PlaneFormat, rect.width, rect.height, out.matrix, out.fullRange);
          out.convMs = performance.now() - t4;
          if (rect.width === w && rect.height === h) {
            let s = 0;
            let n = 0;
            for (let i = 0; i < rgba.length; i += 4 * 97, n++) s += Math.abs(rgba[i] - img.data[i]) + Math.abs(rgba[i + 1] - img.data[i + 1]) + Math.abs(rgba[i + 2] - img.data[i + 2]);
            out.diff = Math.round((s / Math.max(1, n * 3)) * 10) / 10;
          }
        }
        // マーカーのあたりだけ（真ん中の縦横半分。4:2:0 なので偶数に揃える）
        const roi = { x: rect.x + ((rect.width >> 2) & ~1), y: rect.y + ((rect.height >> 2) & ~1), width: (rect.width >> 1) & ~1, height: (rect.height >> 1) & ~1 };
        const rsize = frame.allocationSize({ rect: roi });
        if (!roiBuf || roiBuf.byteLength < rsize) roiBuf = new Uint8Array(rsize);
        const t5 = performance.now();
        await frame.copyTo(roiBuf, { rect: roi });
        out.roiMs = performance.now() - t5;
      } catch (e) {
        out.error = String(e);
      }
    }
  } catch (e) {
    out.error = String(e);
  } finally {
    frame.close();
  }
  (self as unknown as Worker).postMessage(out);
};
