// リザルト画面（src/ui/ResultScreen.tsx）のタイムラインの canvas: TPS の曲線（動かない絵。大きさが変わったときだけ描く）。描くだけで、状態は持たない。時間はどれも drawStats に数える（src/ui/stopDraw.ts）
import type { Series } from "../cube/solveStats";
import { type Size, drawTimed, fitCanvas } from "./stopDraw";

// 色（見た目ごと: ResultScreen の RESULT_INK）
export interface ResultInk {
  line: string; // TPS の曲線
  fill: string; // その下の塗り
}

export const DARK_INK: ResultInk = { line: "#8fb5ff", fill: "rgba(143,181,255,0.12)" };

export interface TrackOptions {
  ink?: ResultInk;
  tps: Series; // TPS（1 秒あたりの手）
  from: number; // 時間軸の始まり・終わり（ms）
  to: number;
}

// TPS の曲線（なめらかに: Catmull-Rom → 3 次ベジェ）と薄い塗り
export function drawTrack(canvas: HTMLCanvasElement, size: Size, o: TrackOptions): void {
  drawTimed(() => {
    const f = fitCanvas(canvas, size);
    if (!f) return;
    const { ctx, w, h } = f;
    const X = (t: number) => ((t - o.from) / Math.max(1, o.to - o.from)) * w;
    const top = 3;
    const ch = h - top - 2;
    const vals = o.tps.values;
    if (!vals.length || ch <= 4) return;
    const max = Math.max(4, ...vals) * 1.08;
    const pts = vals.map((v, k) => [X(o.tps.from + (k + 0.5) * o.tps.stepMs), top + ch - (v / max) * ch] as [number, number]);
    const path = new Path2D();
    path.moveTo(pts[0][0], pts[0][1]);
    for (let i = 0; i + 1 < pts.length; i++) {
      const p0 = pts[Math.max(0, i - 1)];
      const p1 = pts[i];
      const p2 = pts[i + 1];
      const p3 = pts[Math.min(pts.length - 1, i + 2)];
      path.bezierCurveTo(p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6, p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6, p2[0], p2[1]);
    }
    const area = new Path2D(path);
    area.lineTo(pts[pts.length - 1][0], top + ch);
    area.lineTo(pts[0][0], top + ch);
    area.closePath();
    const ink = o.ink ?? DARK_INK;
    ctx.fillStyle = ink.fill;
    ctx.fill(area);
    ctx.strokeStyle = ink.line;
    ctx.lineWidth = 1.8;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.stroke(path);
  });
}
