// 「動画と比べる」の切り抜き: キューブを枠の真ん中に、3D と同じくらいの大きさで映す。
// 撮り終えた動画なので、前後の点を使ってならす（遅れない・時刻だけで決まる）。大きさはソルブの間ずっと同じ（拡大率が揺れると、キューブの動きと
// 見分けにくい）
import type { Look } from "../app/clips";

const STEP_MS = 50;
const SIGMA_MS = 260;
const FILL = 0.7; // キューブを囲む四角が枠に占める割合（3D と同じくらい）
const MAX_ZOOM = 3; // 映像を枠いっぱいに広げた大きさから、これ以上は拡大しない

export interface ClipCrop {
  size: number; // キューブの大きさ（映像の幅に対する割合。0 = 分からない）
  at: (t: number) => [number, number]; // キューブの真ん中（映像の幅・高さに対する割合）
}

export function clipCrop(looks: Look[], from: number, to: number): ClipCrop {
  const near = looks.filter((l) => l[0] >= from - 1000 && l[0] <= to + 1000);
  if (near.length < 3) return { size: 0, at: () => [0.5, 0.5] };
  const sizes = near.map((l) => l[3]).sort((a, b) => a - b);
  // 1 面しか見えないときは小さく出るので、大きい方から 1/4 の所
  const size = sizes[Math.floor(sizes.length * 0.75)];
  const n = Math.max(1, Math.ceil((to - from) / STEP_MS)) + 1;
  const path: [number, number][] = [];
  for (let i = 0; i < n; i++) {
    const t = from + i * STEP_MS;
    let w = 0;
    let x = 0;
    let y = 0;
    let best = near[0];
    for (const l of near) {
      const d = Math.abs(l[0] - t);
      if (d < Math.abs(best[0] - t)) best = l;
      if (d > SIGMA_MS * 4) continue;
      const g = Math.exp(-0.5 * (d / SIGMA_MS) ** 2);
      w += g;
      x += g * l[1];
      y += g * l[2];
    }
    path.push(w > 1e-3 ? [x / w, y / w] : [best[1], best[2]]);
  }
  return {
    size,
    at: (t) => {
      const k = Math.min(n - 1, Math.max(0, (t - from) / STEP_MS));
      const i = Math.floor(k);
      const a = path[i];
      const b = path[Math.min(n - 1, i + 1)];
      return [a[0] + (b[0] - a[0]) * (k - i), a[1] + (b[1] - a[1]) * (k - i)];
    },
  };
}

/** 枠 W×H に映す、映像（vw×vh）の表示の幅・高さと左上の位置。映像の外は見せない */
export function clipPlace(c: ClipCrop, t: number, W: number, H: number, vw: number, vh: number): { w: number; h: number; x: number; y: number } {
  const cover = Math.max(W / vw, H / vh);
  const want = c.size > 0 ? (FILL * Math.min(W, H)) / (c.size * vw) : cover;
  const k = Math.min(cover * MAX_ZOOM, Math.max(cover, want));
  const w = vw * k;
  const h = vh * k;
  const [cx, cy] = c.at(t);
  return { w, h, x: Math.min(0, Math.max(W - w, W / 2 - cx * w)), y: Math.min(0, Math.max(H - h, H / 2 - cy * h)) };
}
