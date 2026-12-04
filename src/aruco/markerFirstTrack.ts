// マーカーを先に読む M3（docs/roadmap.md の「認識: マーカーを先に読む」）: 精密解析の認識で、面が 0 のフレームに読めたマーカーを、前の姿勢で
// マスに当てる（src/aruco/markerFirst.ts）。前の姿勢をフレームの間で引き継ぐ入れ物（映像ごとに 1 つ: arucoFrame.ts の memory ごと）。
// 測り方（M2 の tests/debug/lib/markerFirstTap.ts）と同じ決め方:
//   前の姿勢: 面（1 列・1 枚でない）の組めたフレームの姿勢（焦点距離は FocalTracker を時刻の順に。誤差 max(4, 幅/100)px 以上は使わない）。
//     chain > 0 なら、この部品が面 0 のフレームで出した姿勢も次の前の姿勢にする（最後に面が組めてから chain ms まで。1 つの外側の層だけで
//     決めた姿勢（slab）はつながない: その層を回していると、姿勢がキューブではなく層に付いていく）。どちらも前の姿勢は 100ms 以内のものだけ
//   格子のスロット: 前の姿勢を出した面のフレームのスロット（カメラフレームにそろえたキューブ）の続き。面の割り当てのラベルでは決めない
//   格子のセンター: 面のフレームのセンターの ID と、前の格子（500ms 以内）から回して持ってきたもの
// 面のあるフレームでは姿勢を覚えるだけで、マーカーは当てない（面ありのフレームの捨てたマーカーを拾う・見えているはずのマスを読むのは M3 では入れない）。
// DOM もカメラも知らない
import { NORMAL } from "../cube/model";
import type { PixelSource } from "../vision/image";
import { FocalTracker } from "../vision/pose";
import type { StickerScheme } from "./codes";
import type { VisibleFace } from "./cube";
import type { StickerDesign } from "./design";
import type { Marker } from "./detect";
import { type CamPose, DEFAULT_MARKER_FIRST, type MarkerFirstOptions, type Placed, camPoseOf, facing, latticeImg, markerFirst, project, stickerSideOf } from "./markerFirst";

export const MARKER_FIRST_PREV_MS = 100; // 前の姿勢はこれより古ければ使わない（M1: 面 0 のフレームの 77〜91% は直前 100ms 以内に面）
const CENTER_CARRY_MS = 500; // 格子のセンターを前の格子から持ってくる
const READ_COS = Math.cos((70 * Math.PI) / 180);

// 精密解析の設定（PipelineConfig.arucoMarkerFirst）: chain = つなぐ長さ（ms。0 = つながない v0）
export interface MarkerFirstConfig {
  chain: number;
  opts?: Partial<MarkerFirstOptions>;
}

// 面 0 のフレームの結果（FrameResult.weak）
export interface WeakSticker {
  slot: number; // 格子のスロット（前の姿勢の面のフレームのスロットの続き）
  cell: number;
  id: number; // ステッカー（揃った状態の facelet 番号）
}
export interface WeakFrame {
  // 面 0 の理由: none = 面ができなかった、slotjump・nofront = 組んだ面を面の割り当ての入れ替わり・正面なし（62° を含む）で捨てた
  why: "none" | "slotjump" | "nofront";
  prior: boolean; // 前の姿勢があった（100ms 以内）
  age: number; // 前の姿勢からの時間（ms。prior のときだけ）
  own: boolean; // 前の姿勢がこの部品の出したもの（つないだ）
  faceT: number; // 前の姿勢のもとになった面のフレームの時刻（つないだ姿勢でも、つなぎ始めた面のフレーム。prior のときだけ）
  pose: boolean; // 姿勢が出た（ステッカー 2 枚以上）
  stickers: WeakSticker[]; // 当てて確かめを通ったステッカー（1 つのステッカーは 1 か所。4 個の配置は同じ ID のマーカーをまとめた）
  markers: number; // 組み立ての前に読めたマーカー
  ms: number; // 部品にかかった時間（調査用）
}

type Prev = { t: number; pose: CamPose; centers: Map<number, number>; own: boolean; faceT: number };

// 24 通りの格子の回転（符号つきの置換で行列式 1）
const ROTS: number[][] = (() => {
  const out: number[][] = [];
  const perms = [
    [0, 1, 2],
    [0, 2, 1],
    [1, 0, 2],
    [1, 2, 0],
    [2, 0, 1],
    [2, 1, 0],
  ];
  for (const pm of perms)
    for (let sg = 0; sg < 8; sg++) {
      const G = new Array(9).fill(0);
      pm.forEach((c, r) => (G[r * 3 + c] = sg & (1 << r) ? -1 : 1));
      const det = G[0] * (G[4] * G[8] - G[5] * G[7]) - G[1] * (G[3] * G[8] - G[5] * G[6]) + G[2] * (G[3] * G[7] - G[4] * G[6]);
      if (det > 0) out.push(G);
    }
  return out;
})();
const mulV = (R: number[], v: readonly number[]) => [0, 1, 2].map((i) => R[i * 3] * v[0] + R[i * 3 + 1] * v[1] + R[i * 3 + 2] * v[2]);
const mulTV = (R: number[], v: readonly number[]) => [0, 1, 2].map((i) => R[i] * v[0] + R[3 + i] * v[1] + R[6 + i] * v[2]);

// 姿勢 fp の格子 ← 姿勢 p の格子: 見えているマスの中心がいちばん重なる回転（中央のずれ。markerFirstTap.ts の latticeFit と同じ）
export function latticeFit(fp: CamPose, p: CamPose, W: number, H: number): number[] | null {
  const cells: { X: number[]; a: number[] }[] = [];
  for (let slot = 0; slot < 6; slot++) {
    if (facing(fp, slot) <= READ_COS) continue;
    for (let cell = 0; cell < 9; cell++) {
      const X = latticeImg(slot, (cell % 3) + 0.5, Math.floor(cell / 3) + 0.5);
      const a = project(fp, X);
      if (a && a[0] >= 0 && a[1] >= 0 && a[0] < W && a[1] < H) cells.push({ X, a });
    }
  }
  if (!cells.length) return null;
  let best: number[] | null = null;
  let bd = Infinity;
  for (const G of ROTS) {
    const ds = cells.map(({ X, a }) => {
      const b = project(p, mulTV(G, X));
      return b ? Math.hypot(a[0] - b[0], a[1] - b[1]) : 1e9;
    });
    ds.sort((x, y) => x - y);
    const m = ds[ds.length >> 1];
    if (m < bd) {
      bd = m;
      best = G;
    }
  }
  return best;
}
// 格子の点 → いちばん近いスロット（面の中心からの向き）
function slotOfPoint(P: number[]): number {
  let slot = 0;
  let best = -Infinity;
  for (let s = 0; s < 6; s++) {
    const n = NORMAL[s];
    const d = P[0] * n[0] - P[1] * n[1] - P[2] * n[2]; // 画像処理の座標系の法線 flip(n)
    if (d > best) {
      best = d;
      slot = s;
    }
  }
  return slot;
}

export class MarkerFirstTracker {
  private focal = new FocalTracker();
  private S = 0.9; // ステッカーの辺（面の座標）。面から測ってならす
  private lastFace: Prev | null = null; // 最後に面の組めたフレーム
  private prev: Prev | null = null; // 次のフレームの前の姿勢
  private lastFaceT = Number.NEGATIVE_INFINITY;
  private opts: MarkerFirstOptions;

  constructor(private config: MarkerFirstConfig) {
    // 見えているはずのマスを読みに行くのは M3 では入れない（精密解析では 0.1 枚ほどしか増えない: M2）
    this.opts = { ...DEFAULT_MARKER_FIRST, read: false, ...config.opts };
  }

  // 面のあるフレーム（faces: このフレームの出した面。正面のある）: 姿勢を覚える。det: 組み立ての前のマーカー
  faceFrame(img: { width: number; height: number }, t: number, faces: VisibleFace[], det: Marker[], design: StickerDesign): void {
    const W = img.width;
    const H = img.height;
    const full = faces.filter((f) => !f.partial);
    if (!full.length) return;
    const p = this.focal.estimate(
      faces.map((f) => ({ slot: f.slot, H: f.H, rot: 0, held: !!f.partial })),
      W,
      H,
    );
    if (!p || p.err >= Math.max(4, W / 100)) return;
    const fpose = camPoseOf(p, W, H);
    const sides: number[] = [];
    for (const f of full) {
      const ids = new Set(f.ids.filter((v) => v >= 0));
      const s = stickerSideOf(
        f.H,
        det.filter((m) => ids.has(m.id)),
        design,
      );
      if (s) sides.push(s);
    }
    if (sides.length) this.S = 0.9 * this.S + 0.1 * sides.sort((a, b) => a - b)[sides.length >> 1];
    const centers = new Map<number, number>();
    if (this.lastFace && t - this.lastFace.t <= CENTER_CARRY_MS) {
      const G = latticeFit(fpose, this.lastFace.pose, W, H);
      if (G) for (const [s0, face] of this.lastFace.centers) centers.set(slotOfPoint(mulV(G, latticeImg(s0, 1.5, 1.5))), face);
    }
    for (const f of full) if (f.ids[4] >= 0 && f.ids[4] % 9 === 4) centers.set(f.slot, Math.floor(f.ids[4] / 9));
    // 同じ面が 2 か所にあれば、このフレームの読みを残す
    const seen = new Map<number, number>();
    for (const [s, face] of [...centers]) {
      if (seen.has(face) && seen.get(face) !== s) {
        const keep = full.some((f) => f.slot === s && f.ids[4] === face * 9 + 4) ? s : seen.get(face)!;
        centers.delete(keep === s ? seen.get(face)! : s);
      }
      seen.set(face, s);
    }
    this.lastFace = { t, pose: fpose, centers, own: false, faceT: t };
    this.prev = this.lastFace;
    this.lastFaceT = t;
  }

  // 面 0 のフレーム: 前の姿勢でマーカーをマスに当てる
  emptyFrame(img: PixelSource, t: number, det: Marker[], why: WeakFrame["why"], scheme: StickerScheme, design: StickerDesign): WeakFrame {
    const prev = this.prev && t - this.prev.t <= MARKER_FIRST_PREV_MS && t > this.prev.t ? this.prev : null;
    const base = { why, prior: !!prev, age: prev ? Math.round(t - prev.t) : -1, own: !!prev?.own, faceT: prev ? prev.faceT : -1, markers: det.length };
    if (!prev || !det.length) return { ...base, pose: false, stickers: [], ms: 0 };
    const a = performance.now();
    const res = markerFirst(img as never, det, prev.pose, scheme, design, this.S, prev.centers, this.opts);
    const ms = performance.now() - a;
    const stickers = weakStickers(res.pose ? res.placed : []);
    if (this.config.chain > 0 && res.pose && !res.slab && t - this.lastFaceT <= this.config.chain) this.prev = { t, pose: res.pose, centers: prev.centers, own: true, faceT: prev.faceT };
    return { ...base, pose: !!res.pose, stickers, ms: Math.round(ms * 100) / 100 };
  }
}

// 確かめを通ったマーカー → ステッカー（同じステッカーは 1 か所: markerFirst の確かめで決まっている）
function weakStickers(placed: Placed[]): WeakSticker[] {
  const out = new Map<number, WeakSticker>();
  for (const p of placed) if (!p.why && !out.has(p.id)) out.set(p.id, { slot: p.slot, cell: p.cell, id: p.id });
  return [...out.values()];
}
