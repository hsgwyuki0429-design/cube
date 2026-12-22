// キューブの所を切り抜いて映す。
// - プレイ画面の 2 分割（`panFor`）: 拡大はしない。カメラの枠は正方形で、映像を枠いっぱいに広げた（はみ出す分を切る）まま、
//   はみ出した向き（横長の映像なら左右）だけキューブに合わせてずらす。映像の外が見えないように、ずらす量ははみ出した分まで
// - 止めた後の早送り（`cropFor`）: 面の外枠を囲む四角を、3D（cubeScene の FIT_R に収めた大きさ）と同じくらいの大きさに拡大して真ん中に
// どちらも四角は揺れるので、なめらかに追う。キューブが見えなくなってもしばらくはそのまま、長く見えなければ真ん中（映像全体）に戻す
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

// 枠（W×H）の中の点 pts を囲む四角を真ん中に、CROP_FILL の大きさで映す切り抜き。minBox: 四角がこれより小さければこの大きさとみなす
// （読めたマーカーが 1〜2 個だけのとき、そのマーカーだけを大きく映してキューブがはみ出さないように）
export function cropFor(pts: Pt[], W: number, H: number, minBox = 1): Crop | null {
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
  const bw = Math.max(x1 - x0, minBox);
  const bh = Math.max(y1 - y0, minBox);
  const k = Math.min(CROP_MAX, Math.max(1, CROP_FILL * Math.min(W / bw, H / bh)));
  return clampCrop({ k, tx: -k * ((x0 + x1) / 2 - W / 2), ty: -k * ((y0 + y1) / 2 - H / 2) }, W, H);
}

// 拡大しない切り抜き: キューブを囲む四角の真ん中を枠の真ん中へずらす。ex・ey は映像が枠から片側にはみ出している幅（画面の画素）
export function panFor(pts: Pt[], W: number, H: number, ex: number, ey: number): Crop | null {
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
  return clampCrop({ k: 1, tx: W / 2 - (x0 + x1) / 2, ty: H / 2 - (y0 + y1) / 2 }, W, H, ex, ey);
}

// 拡大した映像が枠からはみ出さない範囲にずらす量を収める（ex・ey: もともと枠からはみ出している片側の幅）
export function clampCrop(c: Crop, W: number, H: number, ex = 0, ey = 0): Crop {
  const mx = ((c.k - 1) * W) / 2 + Math.max(0, ex) * c.k;
  const my = ((c.k - 1) * H) / 2 + Math.max(0, ey) * c.k;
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
  step(now: number, dtMs: number, W: number, H: number, ex = 0, ey = 0): boolean {
    const lost = now - this.seenAt > HOLD_MS;
    const goal = !this.target || lost ? NO_CROP : this.target;
    const a = 1 - Math.exp(-Math.max(0, dtMs) / (lost ? RELEASE_TAU_MS : TAU_MS));
    const s = this.shown;
    // 拡大率は比で追う（拡大と縮小で同じ速さに見える）
    const k = Math.exp(Math.log(s.k) + (Math.log(goal.k) - Math.log(s.k)) * a);
    const next = clampCrop({ k, tx: s.tx + (goal.tx - s.tx) * a, ty: s.ty + (goal.ty - s.ty) * a }, W, H, ex, ey);
    const moving = Math.abs(next.k - goal.k) > 1e-3 || Math.abs(next.tx - goal.tx) > 0.3 || Math.abs(next.ty - goal.ty) > 0.3;
    this.shown = moving ? next : clampCrop({ ...goal }, W, H, ex, ey);
    return moving;
  }

  reset(): void {
    this.shown = { ...NO_CROP };
    this.target = null;
    this.seenAt = -Infinity;
  }
}
