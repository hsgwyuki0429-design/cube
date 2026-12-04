// 読めないマスを別の読み方で読む（docs/history.md の「読めないマスを別の読み方で読む」）の測り方: 認識のフレームごとに（src/vision/arucoFrame.ts の
// idFunnel.tap。realVideo の REAL_UNREAD）、組み立てた面（1 列・1 枚でない）のマスごとに、指の判定・直接読めた ID・別の読み方の結果を記録する。
// 正解との照らし合わせは集計の側（tests/debug/unreadCells.debug.test.ts）。本体は変えない。
//   指の判定: 今の skinFraction（colorFill.ts。マスの中の 7×7 点のうち肌らしい点の割合）と、直し方の案（そのフレームの読めたマーカーの色の基準
//     frameRefs に色味が近い点は肌に数えない: 近さ 0.10・0.16）
//   直接読めた ID: 組み立ての前に読めたマーカー（det）の中心がそのマスに入るステッカー
//   読み方（src/aruco/gridReadAlt.ts）: base = 今の読み方（M2 の d の「同じ格子で大きさを合わせ直す」と同じ: 位置 ±0.12・大きさ 0.92〜1.08）と、
//     明るさの取り方を変えたもの。ぶれの向きは、直前（50ms 以内）の面の姿勢からのマスの中心の動き（M2 と同じ）。なければ、マスの中の明るさの
//     勾配の向き（構造テンソルで勾配のいちばん小さい向き）
import { mkdirSync, writeFileSync } from "node:fs";
import { decode } from "../../../src/aruco/codes";
import type { StickerScheme } from "../../../src/aruco/codes";
import { frameRefs, isFinger, skinFraction } from "../../../src/aruco/colorFill";
import { type VisibleFace, cellH } from "../../../src/aruco/cube";
import type { StickerDesign } from "../../../src/aruco/design";
import type { Marker } from "../../../src/aruco/detect";
import { DEFAULT_GRID } from "../../../src/aruco/gridRead";
import { type AltReadOptions, gridReadCellAlt } from "../../../src/aruco/gridReadAlt";
import { type CamPose, camPoseOf, latticeImg, project, stickerSideOf } from "../../../src/aruco/markerFirst";
import { chroma } from "../../../src/lib/util";
import { skinLike } from "../../../src/track/colorModel";
import { rgbToLab } from "../../../src/vision/color";
import type { FunnelFrame } from "../../../src/vision/arucoFrame";
import { type Mat3, applyH, cornerCenter, invertH } from "../../../src/vision/homography";
import type { PixelSource } from "../../../src/vision/image";
import { FocalTracker } from "../../../src/vision/pose";
import { latticeFit, mulTV } from "./markerFirstTap";

const r1 = (x: number) => Math.round(x * 10) / 10;
const r2 = (x: number) => Math.round(x * 100) / 100;

// 読み方の名前と設定（dir・step はマスごとに決める）
export type Dir = { dir: [number, number]; step: number };
export const VARIANTS: { name: string; needDir: boolean; make: (d: Dir | null) => AltReadOptions }[] = [
  { name: "base", needDir: false, make: () => ({}) },
  { name: "r", needDir: false, make: () => ({ channel: "r" }) },
  { name: "g", needDir: false, make: () => ({ channel: "g" }) },
  { name: "b", needDir: false, make: () => ({ channel: "b" }) },
  { name: "luma", needDir: false, make: () => ({ channel: "luma" }) },
  { name: "best", needDir: false, make: () => ({ channel: "best" }) },
  { name: "sh2", needDir: true, make: (d) => ({ sharpen: { a: 0.2, ...d! } }) },
  { name: "sh3", needDir: true, make: (d) => ({ sharpen: { a: 0.3, ...d! } }) },
  { name: "sh5", needDir: true, make: (d) => ({ sharpen: { a: 0.5, ...d! } }) },
  { name: "anP", needDir: true, make: (d) => ({ aniso: { dir: d!.dir, relax: "perp" } }) },
  { name: "anA", needDir: true, make: (d) => ({ aniso: { dir: d!.dir, relax: "along" } }) },
  { name: "best+sh3", needDir: true, make: (d) => ({ channel: "best", sharpen: { a: 0.3, ...d! } }) },
  { name: "best+anP", needDir: true, make: (d) => ({ channel: "best", aniso: { dir: d!.dir, relax: "perp" } }) },
  { name: "sh3+anP", needDir: true, make: (d) => ({ sharpen: { a: 0.3, ...d! }, aniso: { dir: d!.dir, relax: "perp" } }) },
];

// マスの中の点の指の判定（skinFraction と同じ 7×7 点）。refs があれば、どれかの色の基準に色味が maxDist より近い点は肌に数えない
export function skinFractionRefs(img: PixelSource, H: Mat3, cell: number, refs: ([number, number, number] | null)[], maxDist: number): number {
  const r = Math.floor(cell / 3);
  const c = cell % 3;
  let n = 0;
  let skin = 0;
  const data = (img as unknown as { data: Uint8ClampedArray }).data;
  for (let i = 0; i < 7; i++)
    for (let j = 0; j < 7; j++) {
      const [x, y] = applyH(H, c + 0.08 + (0.84 * (j + 0.5)) / 7, r + 0.08 + (0.84 * (i + 0.5)) / 7);
      const xi = Math.round(x);
      const yi = Math.round(y);
      if (xi < 0 || yi < 0 || xi >= img.width || yi >= img.height) continue;
      const k = (yi * img.width + xi) * 4;
      n++;
      const rgb = [data[k], data[k + 1], data[k + 2]] as const;
      if (!skinLike(rgbToLab(rgb[0], rgb[1], rgb[2]))) continue;
      const x3 = chroma(rgb);
      if (refs.some((ref) => ref && Math.hypot(x3[0] - ref[0], x3[1] - ref[1], x3[2] - ref[2]) <= maxDist)) continue;
      skin++;
    }
  return n ? skin / n : 0;
}

// 指の判定の直し方の案 2: 肌らしい点のうち Lab の明るさ L が minL より暗い点は数えない（マーカーの黒とステッカーの色が混ざった暗い点が
// 赤・橙・黄では肌の色の範囲に入る。IMG_5046 の 1.5Mbps の切り抜きで、ID の読めた橙・黄・赤のマスの肌らしい点は L の中央 18〜28、指の点は 37〜46）。
// refs・maxDist を渡せば案 1（色の基準に近い点は数えない）も重ねる
export function skinFractionLight(img: PixelSource, H: Mat3, cell: number, minL: number, refs?: ([number, number, number] | null)[], maxDist = 0): number {
  const r = Math.floor(cell / 3);
  const c = cell % 3;
  let n = 0;
  let skin = 0;
  const data = (img as unknown as { data: Uint8ClampedArray }).data;
  for (let i = 0; i < 7; i++)
    for (let j = 0; j < 7; j++) {
      const [x, y] = applyH(H, c + 0.08 + (0.84 * (j + 0.5)) / 7, r + 0.08 + (0.84 * (i + 0.5)) / 7);
      const xi = Math.round(x);
      const yi = Math.round(y);
      if (xi < 0 || yi < 0 || xi >= img.width || yi >= img.height) continue;
      const k = (yi * img.width + xi) * 4;
      n++;
      const lab = rgbToLab(data[k], data[k + 1], data[k + 2]);
      if (!skinLike(lab) || lab[0] < minL) continue;
      if (refs) {
        const x3 = chroma([data[k], data[k + 1], data[k + 2]]);
        if (refs.some((ref) => ref && Math.hypot(x3[0] - ref[0], x3[1] - ref[1], x3[2] - ref[2]) <= maxDist)) continue;
      }
      skin++;
    }
  return n ? skin / n : 0;
}
// 案 2 の列（行の終わり: VARIANTS の後に足す）
export const SKIN_FIXES = ["L30", "L40", "L30+fix16"] as const;
// 指の判定の案 A〜C（src/aruco/colorFill.ts の isFinger）の列（SKIN_FIXES の後）: 本体で直接読めた ID があった（0/1）・案 B の肌・案 C の肌（0/1）
export const FINGER_COLS = ["bodyDirect", "fingerB", "fingerC"] as const;

// マスの中の明るさ（max(R,G,B)）の構造テンソル: 勾配のいちばん小さい向き（ぶれの向き）と、その強さ（(λ1 − λ2) / (λ1 + λ2)）
function tensorDir(img: PixelSource, H: Mat3, cell: number): { dir: [number, number]; aniso: number } | null {
  const data = (img as unknown as { data: Uint8ClampedArray }).data;
  const W = img.width;
  const Hh = img.height;
  const v = (x: number, y: number) => {
    const i = (y * W + x) * 4;
    return Math.max(data[i], data[i + 1], data[i + 2]);
  };
  const r = Math.floor(cell / 3);
  const c = cell % 3;
  let jxx = 0;
  let jxy = 0;
  let jyy = 0;
  for (let i = 0; i < 16; i++)
    for (let j = 0; j < 16; j++) {
      const [x, y] = applyH(H, c + 0.1 + (0.8 * (j + 0.5)) / 16, r + 0.1 + (0.8 * (i + 0.5)) / 16);
      const xi = Math.round(x);
      const yi = Math.round(y);
      if (xi < 1 || yi < 1 || xi >= W - 1 || yi >= Hh - 1) return null;
      const gx = (v(xi + 1, yi) - v(xi - 1, yi)) / 2;
      const gy = (v(xi, yi + 1) - v(xi, yi - 1)) / 2;
      jxx += gx * gx;
      jxy += gx * gy;
      jyy += gy * gy;
    }
  const tr = jxx + jyy;
  if (!tr) return null;
  const d = Math.sqrt(((jxx - jyy) / 2) ** 2 + jxy * jxy);
  const l1 = tr / 2 + d;
  const l2 = tr / 2 - d;
  // 小さい固有値の固有ベクトル
  let ex = jxy;
  let ey = l2 - jxx;
  if (Math.abs(ex) + Math.abs(ey) < 1e-9) {
    ex = l2 - jyy;
    ey = jxy;
  }
  if (Math.abs(ex) + Math.abs(ey) < 1e-9) return null;
  const n = Math.hypot(ex, ey);
  return { dir: [ex / n, ey / n], aniso: (l1 - l2) / (l1 + l2) };
}

// 1 マスの記録: [slot, cell, 面の ID, 画像の外, 回している層, 指（今）, 指（直し 0.10）, 指（直し 0.16）, 直接読めた ID, 動き px/フレーム,
//   向きの出どころ（0 なし・1 動き・2 勾配）, 向き x, 向き y, 勾配の強さ, マーカーの辺 px, マーカーのマス px, ...VARIANTS の読んだ ID（-1 読めない・-2 向きがない・
//   -3 読まなかった: only）, ...SKIN_FIXES の指の割合, ...FINGER_COLS]
export type UnreadRow = number[];
export interface UnreadFrame {
  t: number;
  nf: number;
  faces: { slot: number; ids: number[] }[];
  rows: UnreadRow[];
}

export class UnreadTap {
  frames: UnreadFrame[] = [];
  ms: Record<string, [number, number]> = {}; // 読み方ごとの時間の合計・マス
  private focal = new FocalTracker();
  private S = 0.9;
  private last: { t: number; pose: CamPose } | null = null;
  private crops = 0;
  constructor(
    private from = -Infinity,
    private to = Infinity,
    private cropDir: string | null = null,
    private name = "",
    private tagOnly = "R",
    private only: string[] | null = null, // 読む読み方（省略時は全部。指の判定だけを測り直すときは ["base"]）
  ) {
    if (cropDir) mkdirSync(cropDir, { recursive: true });
  }

  tap = (x: { img: PixelSource; t: number; tag: string; det: Marker[]; faces: VisibleFace[]; frame: FunnelFrame; design: StickerDesign; scheme: StickerScheme; direct?: Map<number, boolean[]> }) => {
    if (x.tag !== this.tagOnly) return;
    const { img, t, det, design, scheme } = x;
    const W = img.width;
    const H = img.height;
    const faces = x.frame.faces.length ? x.faces : [];
    const full = faces.filter((f) => !f.partial);
    let fpose: CamPose | null = null;
    if (full.length) {
      const p = this.focal.estimate(
        faces.map((f) => ({ slot: f.slot, H: f.H, rot: 0, held: !!f.partial })),
        W,
        H,
      );
      if (p && p.err < Math.max(4, W / 100)) fpose = camPoseOf(p, W, H);
    }
    const record = t >= this.from && t <= this.to && full.length > 0;
    if (record) {
      const prevFace = fpose && this.last && t - this.last.t <= 50 ? this.last.pose : null;
      const Gm = prevFace ? latticeFit(fpose!, prevFace, W, H) : null;
      const sides = det.map((m) => m.side).sort((a, b) => a - b);
      const side = sides.length ? sides[sides.length >> 1] : 0;
      // そのフレームの色の基準（読めたマーカーの色・ID の面）
      const refs = frameRefs(
        det.flatMap((m) => {
          const d = decode(scheme, m.id);
          return d ? [{ rgb: m.rgb, face: d.face }] : [];
        }),
      );
      // 組み立ての前のマーカーの中心（ステッカー）
      const detAt = det.flatMap((m) => {
        const d = decode(scheme, m.id);
        return d && d.sticker >= 0 ? [{ sticker: d.sticker, c: cornerCenter(m.corners) }] : [];
      });
      const rows: UnreadRow[] = [];
      for (const f of full)
        for (let cell = 0; cell < 9; cell++) {
          const Hc = cellH(f, cell);
          const rr = Math.floor(cell / 3);
          const cc = cell % 3;
          const corners = [
            [cc, rr],
            [cc + 1, rr],
            [cc + 1, rr + 1],
            [cc, rr + 1],
          ].map(([u, w]) => applyH(Hc, u, w));
          const outImg = corners.some(([u, w]) => u < 0 || w < 0 || u >= W || w >= H) ? 1 : 0;
          const layer = f.layer?.cells.includes(cell) ? 1 : 0;
          const row: UnreadRow = [f.slot, cell, f.ids[cell], outImg, layer];
          if (outImg) {
            rows.push(row);
            continue;
          }
          row.push(r2(skinFraction(img as never, Hc, cell)), r2(skinFractionRefs(img, Hc, cell, refs, 0.1)), r2(skinFractionRefs(img, Hc, cell, refs, 0.16)));
          // 直接読めた ID: 中心がこのマスに入るマーカー（面の ID と同じものを優先）
          const Hi = invertH(Hc);
          let direct = -1;
          for (const d of detAt) {
            const [u, w] = applyH(Hi, d.c[0], d.c[1]);
            if (u >= cc && u < cc + 1 && w >= rr && w < rr + 1 && (direct < 0 || d.sticker === f.ids[cell])) direct = d.sticker;
          }
          row.push(direct);
          // 動き・ぶれの向き
          let motion = -1;
          let dir: [number, number] | null = null;
          let src = 0;
          if (prevFace && Gm) {
            const X = latticeImg(f.slot, cc + 0.5, rr + 0.5);
            const a = project(fpose!, X);
            const b = project(prevFace, mulTV(Gm, X));
            if (a && b) {
              const dx = a[0] - b[0];
              const dy = a[1] - b[1];
              const n = Math.hypot(dx, dy);
              motion = n / Math.max(1, (t - this.last!.t) / 16.7);
              if (n > 0.5) {
                dir = [dx / n, dy / n];
                src = 1;
              }
            }
          }
          const tz = tensorDir(img, Hc, cell);
          if (!dir && tz) {
            dir = tz.dir;
            src = 2;
          }
          // マーカーのマス（px）: マスの辺 × ステッカーの辺 × マーカーの辺 / 5
          const pitch = Math.sqrt(Math.abs((corners[1][0] - corners[0][0]) * (corners[3][1] - corners[0][1]) - (corners[1][1] - corners[0][1]) * (corners[3][0] - corners[0][0])));
          const module = (pitch * this.S * design.side) / 5;
          row.push(r1(motion), src, dir ? r2(dir[0]) : 0, dir ? r2(dir[1]) : 0, tz ? r2(tz.aniso) : -1, r1(side), r1(module));
          // ぶれの長さ（px）: 動きがあればその長さ、なければマーカーのマスの 2/3。間隔はその半分（1 px〜マーカーのマスの半分）
          const blur = src === 1 ? motion : (module * 2) / 3;
          const d: Dir | null = dir ? { dir, step: Math.max(1, Math.min(Math.max(1, module / 2), blur / 2)) } : null;
          for (const v of VARIANTS) {
            if (this.only && !this.only.includes(v.name)) {
              row.push(-3);
              continue;
            }
            if (v.needDir && !d) {
              row.push(-2);
              continue;
            }
            const a0 = performance.now();
            const g = gridReadCellAlt(img as never, Hc, cell, scheme, design, this.S, DEFAULT_GRID, [0, 0], [0.92, 1, 1.08], v.make(d));
            const ms = performance.now() - a0;
            const acc = (this.ms[v.name] ??= [0, 0]);
            acc[0] += ms;
            acc[1]++;
            row.push(g ? g.sticker : -1);
          }
          row.push(r2(skinFractionLight(img, Hc, cell, 30)), r2(skinFractionLight(img, Hc, cell, 40)), r2(skinFractionLight(img, Hc, cell, 30, refs, 0.16)));
          // 指の判定の案（FINGER_COLS）: 本体で ID なし追跡の前に ID が入っていたか（案 A〜C はそのマスを指と見ない）・案 B・C の肌の判定（読めたかは見ない）
          row.push(x.direct?.get(f.slot)?.[cell] ? 1 : 0, isFinger(img as never, Hc, cell, "B") ? 1 : 0, isFinger(img as never, Hc, cell, "C") ? 1 : 0);
          rows.push(row);
          // 指と判定したマスの切り抜き（今の判定か直した判定のどちらか）
          if (this.cropDir && this.crops < 4000 && (row[5] > 0.15 || row[7] > 0.15)) this.saveCrop(img, corners, `${this.name}_${Math.round(t)}_${f.slot}_${cell}`);
        }
      this.frames.push({ t: Math.round(t * 10) / 10, nf: full.length, faces: full.map((f) => ({ slot: f.slot, ids: [...f.ids] })), rows });
    }
    // 次のフレームのために: 面の姿勢・ステッカーの辺
    if (fpose) {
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
      this.last = { t, pose: fpose };
    }
  };

  // マスの外枠を 15% 広げた範囲を PPM で
  private saveCrop(img: PixelSource, corners: number[][], key: string): void {
    const xs = corners.map((p) => p[0]);
    const ys = corners.map((p) => p[1]);
    const pad = 0.15 * Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys));
    const x0 = Math.max(0, Math.floor(Math.min(...xs) - pad));
    const y0 = Math.max(0, Math.floor(Math.min(...ys) - pad));
    const x1 = Math.min(img.width, Math.ceil(Math.max(...xs) + pad));
    const y1 = Math.min(img.height, Math.ceil(Math.max(...ys) + pad));
    const w = x1 - x0;
    const h = y1 - y0;
    if (w <= 0 || h <= 0) return;
    const data = (img as unknown as { data: Uint8ClampedArray }).data;
    const buf = Buffer.alloc(w * h * 3);
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const k = ((y + y0) * img.width + x + x0) * 4;
        buf.set([data[k], data[k + 1], data[k + 2]], (y * w + x) * 3);
      }
    writeFileSync(`${this.cropDir}/${key}.ppm`, Buffer.concat([Buffer.from(`P6\n${w} ${h}\n255\n`), buf]));
    this.crops++;
  }
}
