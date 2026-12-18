// プレイ画面の 2 分割（2026-12 のデザインの一新）: カメラの半分は、映像からキューブの所だけを切り抜いて大きく映す。
// 認識の結果の面の外枠（画面の座標）を囲む四角を、隣の 3D（cubeScene の FIT_R に収めた大きさ）と同じくらいの大きさになるように
// 拡大して真ん中に置く。四角は揺れるので、拡大率と位置はなめらかに追う。キューブが見えなくなってもしばらくはそのまま、長く見えなければ
// 映像全体に戻す。映像の外（黒）が見えないように、ずらす量は拡大した分までにする
import type { Pt } from "../vision/homography";

// キューブを囲む四角が枠に占める割合（3D はキューブの外接球を枠いっぱいに収めるので、傾いたキューブは枠の 7〜8 割ほどに見える）
export const CROP_FILL = 0.74;
export const CROP_MAX = 5; // これ以上は拡大しない（遠すぎて粗くなる）
const TAU_MS = 220; // 追う時定数
const HOLD_MS = 2500; // キューブが見えなくなってもこれだけは今の切り抜きのまま
const RELEASE_TAU_MS = 600; // 映像全体へ戻る時定数

export interface Crop {
  k: number; // 拡大率（枠の真ん中を中心に）
  tx: number; // 拡大した後にずらす量（画面の画素）
  ty: number;
}

export const NO_CROP: Crop = { k: 1, tx: 0, ty: 0 };

// 枠（W×H）の中の点 pts を囲む四角を真ん中に、CROP_FILL の大きさで映す切り抜き
export function cropFor(pts: Pt[], W: number, H: number): Crop | null {
  if (pts.length < 3 || W <= 0 || H <= 0) return null;
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const [x, y] of pts) {
    if (x < x0) x0 = x;
    if (x > x1) x1 = x;
    if (y < y0) y0 = y;
    if (y > y1) y1 = y;
  }
  const bw = Math.max(x1 - x0, 1);
  const bh = Math.max(y1 - y0, 1);
  const k = Math.min(CROP_MAX, Math.max(1, CROP_FILL * Math.min(W / bw, H / bh)));
  return clampCrop({ k, tx: -k * ((x0 + x1) / 2 - W / 2), ty: -k * ((y0 + y1) / 2 - H / 2) }, W, H);
}

// 拡大した映像が枠からはみ出さない範囲にずらす量を収める
export function clampCrop(c: Crop, W: number, H: number): Crop {
  const mx = ((c.k - 1) * W) / 2;
  const my = ((c.k - 1) * H) / 2;
  return { k: c.k, tx: Math.max(-mx, Math.min(mx, c.tx)), ty: Math.max(-my, Math.min(my, c.ty)) };
}

// 切り抜きをなめらかに追う
export class CropFollower {
  shown: Crop = { ...NO_CROP };
  private target: Crop | null = null;
  private seenAt = -Infinity;

  // 新しいフレームの結果（キューブが見えなければ null）
  see(c: Crop | null, now: number): void {
    if (!c) return;
    this.target = c;
    this.seenAt = now;
  }

  // 戻り値: まだ動いている
  step(now: number, dtMs: number, W: number, H: number): boolean {
    const lost = now - this.seenAt > HOLD_MS;
    const goal = !this.target || lost ? NO_CROP : this.target;
    const a = 1 - Math.exp(-Math.max(0, dtMs) / (lost ? RELEASE_TAU_MS : TAU_MS));
    const s = this.shown;
    // 拡大率は比で追う（拡大と縮小で同じ速さに見える）
    const k = Math.exp(Math.log(s.k) + (Math.log(goal.k) - Math.log(s.k)) * a);
    const next = clampCrop({ k, tx: s.tx + (goal.tx - s.tx) * a, ty: s.ty + (goal.ty - s.ty) * a }, W, H);
    const moving = Math.abs(next.k - goal.k) > 1e-3 || Math.abs(next.tx - goal.tx) > 0.3 || Math.abs(next.ty - goal.ty) > 0.3;
    this.shown = moving ? next : clampCrop({ ...goal }, W, H);
    return moving;
  }

  reset(): void {
    this.shown = { ...NO_CROP };
    this.target = null;
    this.seenAt = -Infinity;
  }
}
