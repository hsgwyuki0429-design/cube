// リザルト画面（src/ui/ResultScreen.tsx）のタイムラインの canvas: TPS の曲線（動かない絵。大きさが変わったときだけ描く）と、帯の上を流れる
// 手順（再生位置が動くたびに描く）。描くだけで、状態は持たない。時間はどれも drawStats に数える（src/ui/stopDraw.ts）
import type { Series } from "../cube/solveStats";
import { type Size, drawTimed, fitCanvas } from "./stopDraw";

// 色（見た目ごと: ResultScreen の RESULT_INK）
export interface ResultInk {
  line: string; // TPS の曲線
  fill: string; // その下の塗り
  text: string; // これからの手
  done: string; // 回し終えた手
  now: string; // 今の手
}

export const DARK_INK: ResultInk = { line: "#8fb5ff", fill: "rgba(143,181,255,0.12)", text: "rgba(242,242,244,0.9)", done: "rgba(235,235,245,0.38)", now: "#ffd60a" };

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

export interface TickerMove {
  s: number; // 回し始め（ms）
  label: string;
  inferred?: boolean;
}

// 帯の上を流れる手順: 再生位置 t のまわり span ms の手を、時刻どおりの位置に（右から左へ流れる）。cur = 今の手（黄色で大きく）、それより前は薄く
// 手と手の間隔（回し始めの差）の下から 2 割の値。帯を流す速さを決める（速い所でも文字が重ならないように）
const tickGap = new WeakMap<TickerMove[], number>();
function shortGap(moves: TickerMove[]): number {
  let g = tickGap.get(moves);
  if (g === undefined) {
    const gaps: number[] = [];
    // 表記のない手（中層回しの 2 手目: 前の手と 1 手で出す）は数えない
    const shown = moves.filter((m) => m.label);
    for (let i = 1; i < shown.length; i++) gaps.push(shown[i].s - shown[i - 1].s);
    gaps.sort((a, b) => a - b);
    g = gaps.length ? Math.max(40, gaps[Math.floor(gaps.length * 0.2)]) : 300;
    tickGap.set(moves, g);
  }
  return g;
}
const TICK_MIN_PX = 36; // 隣の手との最小の間（画面の画素）
const TICK_MIN_SPAN = 700; // これより速くは流さない（目で追えない）

// 帯の上を流れる手順。流す速さは手の間隔に合わせ（span は一番遅いとき）、それでも近い手は右へずらして重ねない
export function drawTicker(canvas: HTMLCanvasElement, size: Size, moves: TickerMove[], t: number, cur: number, span = 2400, ink: ResultInk = DARK_INK): void {
  drawTimed(() => {
    const f = fitCanvas(canvas, size);
    if (!f) return;
    const { ctx, w, h } = f;
    const sp = Math.max(TICK_MIN_SPAN, Math.min(span, (w * shortGap(moves)) / TICK_MIN_PX));
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    const y = h / 2;
    // 見える範囲の手の位置（前の手から TICK_MIN_PX 以上あける。今の手はずらさず、前の手を左へ寄せる）
    const xs = new Map<number, number>();
    for (let i = 0; i < moves.length; i++) {
      if (!moves[i].label) continue;
      const x = ((moves[i].s - t) / sp) * w + w / 2;
      if (x < -60 || x > w + 60) continue;
      xs.set(i, x);
    }
    const idx = [...xs.keys()];
    const at = idx.indexOf(cur);
    const pivot = at >= 0 ? at : idx.findIndex((i) => i > cur);
    for (let k = Math.max(0, pivot) + 1; k < idx.length; k++) xs.set(idx[k], Math.max(xs.get(idx[k])!, xs.get(idx[k - 1])! + TICK_MIN_PX));
    for (let k = Math.max(0, pivot) - 1; k >= 0; k--) xs.set(idx[k], Math.min(xs.get(idx[k])!, xs.get(idx[k + 1])! - TICK_MIN_PX));
    for (const [i, x] of xs) {
      if (x < -20 || x > w + 20) continue;
      const now = i === cur;
      ctx.globalAlpha = Math.max(0, Math.min(1, Math.min(x, w - x) / 40));
      ctx.font = `${now ? 800 : 600} ${now ? 20 : 14}px ui-monospace, Menlo, monospace`;
      ctx.fillStyle = now ? ink.now : i < cur ? ink.done : ink.text;
      ctx.fillText(moves[i].label, x, y);
      if (moves[i].inferred) {
        // 推定の手: 点線の下線
        const tw = ctx.measureText(moves[i].label).width;
        ctx.strokeStyle = ink.done;
        ctx.lineWidth = 1;
        ctx.setLineDash([2, 2]);
        ctx.beginPath();
        ctx.moveTo(x - tw / 2, y + 11);
        ctx.lineTo(x + tw / 2, y + 11);
        ctx.stroke();
        ctx.setLineDash([]);
      }
    }
    ctx.globalAlpha = 1;
  });
}
