// カメラの映像に重ねる、当てはめたキューブの印（drawMarks。src/ui/CameraView.tsx）と、録画に重ねる線（drawFit。src/ui/ClipVideo.tsx）。DOM を使わない（描くのは渡された ctx へ。tests/fitShow.test.ts）
import { rotateAxis } from "../track/shape/model";
import type { LiveFit } from "../track/shape/liveFit";
import type { Vec3 } from "../cube/model";
import type { Pt } from "../vision/homography";

export interface FitBlock {
  turning: boolean; // 回っている層
  faces: { outline: Pt[]; grid: [Pt, Pt][] }[]; // カメラを向いた面の外枠と、マスの境目
}

/** 当てはめたキューブを、一緒に動く塊（回っている層と残り）ごとの見えている面にする。奥の塊から順に */
export function fitBlocks(fit: LiveFit): FitBlock[] {
  const { pose, turn, f, width, height } = fit;
  const { R, t } = pose;
  const axis = turn?.axis ?? 0;
  const ranges: [number, number, boolean][] = !turn
    ? [[-1.5, 1.5, false]]
    : turn.layer === 0
      ? [[-1.5, -0.5, false], [-0.5, 0.5, true], [0.5, 1.5, false]]
      : turn.layer < 0
        ? [[-1.5, -0.5, true], [-0.5, 1.5, false]]
        : [[-1.5, 0.5, false], [0.5, 1.5, true]];
  // カメラの場所（キューブの座標の、層を分ける軸の成分）: 遠い塊から描く
  const eye = -(R[axis] * t[0] + R[3 + axis] * t[1] + R[6 + axis] * t[2]);
  ranges.sort((a, b) => Math.abs((b[0] + b[1]) / 2 - eye) - Math.abs((a[0] + a[1]) / 2 - eye));
  return ranges.map(([lo, hi, turning]) => {
    const cam = (v: Vec3): Vec3 => {
      const p = turning ? rotateAxis(axis, turn!.angle, v) : v;
      return [0, 3, 6].map((r, i) => R[r] * p[0] + R[r + 1] * p[1] + R[r + 2] * p[2] + t[i]) as Vec3;
    };
    const px = (v: Vec3): Pt => {
      const c = cam(v);
      return [width / 2 + (f * c[0]) / c[2], height / 2 + (f * c[1]) / c[2]];
    };
    const span = (k: number): [number, number] => (k === axis ? [lo, hi] : [-1.5, 1.5]);
    const faces: FitBlock["faces"] = [];
    for (let k = 0; k < 3; k++)
      for (const side of [0, 1]) {
        const [u, v] = [(k + 1) % 3, (k + 2) % 3];
        const [u0, u1] = span(u);
        const [v0, v1] = span(v);
        const at = (a: number, b: number): Vec3 => {
          const p: Vec3 = [0, 0, 0];
          p[k] = span(k)[side];
          p[u] = a;
          p[v] = b;
          return p;
        };
        // カメラを向いた面だけ: 面の真ん中と、そこから外へ 1 進んだ点のどちらがカメラに近いか
        const mid = at((u0 + u1) / 2, (v0 + v1) / 2);
        const out: Vec3 = [...mid];
        out[k] += side ? 1 : -1;
        const c = cam(mid);
        const o = cam(out);
        if (c[2] < 0.5 || (o[0] - c[0]) * c[0] + (o[1] - c[1]) * c[1] + (o[2] - c[2]) * c[2] >= 0) continue;
        const grid: [Pt, Pt][] = [];
        // 塊の間の面（ステッカーがない）には境目を引かない
        if (Math.abs(span(k)[side]) === 1.5) {
          for (let a = u0 + 1; a < u1; a++) grid.push([px(at(a, v0)), px(at(a, v1))]);
          for (let b = v0 + 1; b < v1; b++) grid.push([px(at(u0, b)), px(at(u1, b))]);
        }
        faces.push({ outline: [px(at(u0, v0)), px(at(u1, v0)), px(at(u1, v1)), px(at(u0, v1))], grid });
      }
    return { turning, faces };
  });
}

type Path = (pts: Pt[], close: boolean) => void;
type Paint = (path: () => void, color: string, width: number) => void;

// 塊を奥から順に、手前の塊に隠れる線を消しながら描く。ctx には、ほかの絵より先に描く
function drawBlocks(ctx: CanvasRenderingContext2D, fit: LiveFit, map: (p: Pt) => Pt, draw: (b: FitBlock, line: Path, stroke: Paint) => void): void {
  const line: Path = (pts, close) => {
    pts.forEach((p, i) => (i ? ctx.lineTo(...map(p)) : ctx.moveTo(...map(p))));
    if (close) ctx.closePath();
  };
  const stroke: Paint = (path, color, width) => {
    ctx.beginPath();
    path();
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.stroke();
  };
  ctx.save();
  ctx.lineJoin = "round";
  const alpha = fit.held ? 0.4 : 1;
  for (const b of fitBlocks(fit)) {
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = "destination-out";
    for (const f of b.faces) {
      ctx.beginPath();
      line(f.outline, true);
      ctx.fill();
    }
    ctx.globalCompositeOperation = "source-over";
    ctx.globalAlpha = alpha;
    draw(b, line, stroke);
  }
  ctx.restore();
}

/** 録画に重ねる線: 白い太線（黒い縁つき）とマスの境目、回っている層だけ accent */
export function drawFit(ctx: CanvasRenderingContext2D, fit: LiveFit, map: (p: Pt) => Pt, accent: string): void {
  drawBlocks(ctx, fit, map, (b, line, stroke) => {
    const outlines = () => b.faces.forEach((f) => line(f.outline, true));
    const grids = () => b.faces.forEach((f) => f.grid.forEach((g) => line(g, false)));
    const color = b.turning ? accent : "#fff";
    stroke(grids, "#000", 3);
    stroke(outlines, "#000", 6);
    stroke(grids, color, 1.25);
    stroke(outlines, color, 3);
  });
}

const CORNER = 0.2; // 角の線の長さ（辺に対する割合）

/** 四角の角ごとの、短い折れ線 */
export function cornersOf(outline: Pt[]): Pt[][] {
  const n = outline.length;
  const toward = (a: Pt, b: Pt): Pt => [a[0] + (b[0] - a[0]) * CORNER, a[1] + (b[1] - a[1]) * CORNER];
  return outline.map((p, i) => [toward(p, outline[(i + n - 1) % n]), p, toward(p, outline[(i + 1) % n])]);
}

// 点の外側から: 黒い縁・白い縁・読めた色（マーカーの大きさに対する割合）。同じ色のマスの上でも、画面録画の粗い画質でも見えるように
const DOT_EDGE = 0.52;
const DOT_RING = 0.44;
const DOT = 0.32;

/** 読めたマスごとの点（マーカーと同じ形に縮めた四角）を、外側から順に */
export function dotsOf(fit: LiveFit, colors: readonly string[]): { quad: Pt[]; color: string }[] {
  return (fit.marks ?? []).flatMap(({ id, corners: c }) => {
    const x = (c[0] + c[2] + c[4] + c[6]) / 4;
    const y = (c[1] + c[3] + c[5] + c[7]) / 4;
    const quad = (k: number): Pt[] => [0, 2, 4, 6].map((i) => [x + (c[i] - x) * k, y + (c[i + 1] - y) * k]);
    return [
      { quad: quad(DOT_EDGE), color: "#000" },
      { quad: quad(DOT_RING), color: "#fff" },
      { quad: quad(DOT), color: colors[Math.floor(id / 9)] },
    ];
  });
}

/** ライブの映像に重ねる印: 見えている面の角だけの線（回っている層だけ accent）と、読めたマスに読めた色の点。キューブをなるべく隠さない */
export function drawMarks(ctx: CanvasRenderingContext2D, fit: LiveFit, map: (p: Pt) => Pt, accent: string, colors: readonly string[]): void {
  drawBlocks(ctx, fit, map, (b, line, stroke) => {
    const corners = () => b.faces.forEach((f) => cornersOf(f.outline).forEach((c) => line(c, false)));
    stroke(corners, "#000", b.turning ? 4 : 3.4);
    stroke(corners, b.turning ? accent : "#fff", b.turning ? 2.4 : 1.8);
  });
  for (const { quad, color } of dotsOf(fit, colors)) {
    ctx.beginPath();
    quad.forEach((p, i) => (i ? ctx.lineTo(...map(p)) : ctx.moveTo(...map(p))));
    ctx.fillStyle = color;
    ctx.fill();
  }
}
