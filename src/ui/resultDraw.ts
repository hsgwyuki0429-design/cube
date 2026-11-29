// リザルト画面（src/ui/ResultScreen.tsx）のタイムラインの canvas: 止まり具合のヒートマップ・TPS の曲線（動かない絵。大きさが変わったときだけ
// 描く）と、帯の上を流れる手順（再生位置が動くたびに描く）。描くだけで、状態は持たない。時間はどれも drawStats に数える（src/ui/stopDraw.ts）
import type { Series } from "../cube/solveStats";
import { type Size, drawTimed, fitCanvas } from "./stopDraw";

const RED = [255, 90, 82];

// 灰色の斜線（分からない所）の模様
let hatch: CanvasPattern | null = null;
function hatchPattern(ctx: CanvasRenderingContext2D): CanvasPattern | null {
  if (hatch) return hatch;
  const c = document.createElement("canvas");
  c.width = c.height = 6;
  const g = c.getContext("2d");
  if (!g) return null;
  g.fillStyle = "rgba(160,160,170,0.28)";
  g.fillRect(0, 0, 6, 6);
  g.strokeStyle = "rgba(220,220,230,0.55)";
  g.lineWidth = 1.2;
  g.beginPath();
  g.moveTo(-1, 7);
  g.lineTo(7, -1);
  g.stroke();
  hatch = ctx.createPattern(c, "repeat");
  return hatch;
}

export interface TrackOptions {
  idle: Series; // 止まり具合（0..1）
  tps: Series; // TPS（1 秒あたりの手）
  from: number; // 時間軸の始まり・終わり（ms）
  to: number;
  heatH: number; // ヒートマップの高さ（px）
  gap: number; // ヒートマップと曲線の間
}

// ヒートマップ（上）と TPS の曲線（下）
export function drawTrack(canvas: HTMLCanvasElement, size: Size, o: TrackOptions): void {
  drawTimed(() => {
    const f = fitCanvas(canvas, size);
    if (!f) return;
    const { ctx, w, h } = f;
    const X = (t: number) => ((t - o.from) / Math.max(1, o.to - o.from)) * w;
    // 止まり具合: 区間ごとに赤の濃さ。分からない区間は灰色の斜線
    const pat = hatchPattern(ctx);
    const { idle } = o;
    for (let k = 0; k < idle.values.length; k++) {
      const a = X(idle.from + k * idle.stepMs);
      const b = Math.min(w, X(idle.from + (k + 1) * idle.stepMs));
      if (b <= a) continue;
      if (idle.unknown[k] && pat) ctx.fillStyle = pat;
      else ctx.fillStyle = `rgba(${RED[0]},${RED[1]},${RED[2]},${(0.06 + 0.84 * idle.values[k]).toFixed(3)})`;
      ctx.fillRect(a, 0, b - a + 0.5, o.heatH);
    }
    // TPS の曲線（なめらかに: Catmull-Rom → 3 次ベジェ）と薄い塗り
    const top = o.heatH + o.gap;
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
    ctx.fillStyle = "rgba(143,181,255,0.12)";
    ctx.fill(area);
    ctx.strokeStyle = "#8fb5ff";
    ctx.lineWidth = 1.8;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.stroke(path);
  });
}

export interface TickerMove {
  s: number; // 回し始め（ms）
  label: string;
  inferred?: boolean;
}

// 帯の上を流れる手順: 再生位置 t のまわり span ms の手を、時刻どおりの位置に（右から左へ流れる）。cur = 今の手（黄色で大きく）、それより前は薄く
export function drawTicker(canvas: HTMLCanvasElement, size: Size, moves: TickerMove[], t: number, cur: number, span = 2400): void {
  drawTimed(() => {
    const f = fitCanvas(canvas, size);
    if (!f) return;
    const { ctx, w, h } = f;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    const y = h / 2;
    for (let i = 0; i < moves.length; i++) {
      const x = ((moves[i].s - t) / span) * w + w / 2;
      if (x < -30 || x > w + 30) continue;
      const now = i === cur;
      ctx.font = `${now ? 700 : 500} ${now ? 19 : 15}px ui-monospace, Menlo, monospace`;
      ctx.fillStyle = now ? "#ffd60a" : i < cur ? "rgba(235,235,245,0.38)" : "rgba(242,242,244,0.9)";
      ctx.fillText(moves[i].label, x, y);
      if (moves[i].inferred) {
        // 推定の手: 点線の下線
        const tw = ctx.measureText(moves[i].label).width;
        ctx.strokeStyle = "rgba(255,159,10,0.9)";
        ctx.lineWidth = 1;
        ctx.setLineDash([2, 2]);
        ctx.beginPath();
        ctx.moveTo(x - tw / 2, y + 11);
        ctx.lineTo(x + tw / 2, y + 11);
        ctx.stroke();
        ctx.setLineDash([]);
      }
    }
  });
}
