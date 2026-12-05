// 「マーカーを先に読む」M2 の測り方（tests/debug/markerFirst2.debug.test.ts・realVideo の REAL_MF2）: 認識のフレームごとに
// （src/vision/arucoFrame.ts の idFunnel.tap）、面を使わずに部品（src/aruco/markerFirst.ts）を動かし、面の組み立てと比べる材料を記録する。
// 正解との照らし合わせは集計の側（正解の状態は記録に入れない）。
// 前の姿勢の決め方（つなぎ方）ごとに部品を動かす:
//   v0: 直前 100ms 以内に面の組めたフレームの姿勢だけ（つながない）
//   cN: この部品の出した姿勢も次の前の姿勢にする（最後に面が組めてから N ms まで。1 つの外側の層だけで決めた姿勢（slab）はつながない:
//       その層を回していると姿勢が層に付いていく）
// どの変種も、前の姿勢は 100ms 以内のものだけ。面が組めたフレーム（姿勢の誤差が max(4, 幅/100)px 未満）では面の姿勢が前の姿勢になる。
import { type VisibleFace, cellH } from "../../../src/aruco/cube";
import type { StickerScheme } from "../../../src/aruco/codes";
import { skinFraction } from "../../../src/aruco/colorFill";
import type { StickerDesign } from "../../../src/aruco/design";
import type { Marker } from "../../../src/aruco/detect";
import { DEFAULT_GRID, gridReadCell } from "../../../src/aruco/gridRead";
import { type CamPose, DEFAULT_MARKER_FIRST, type MarkerFirstOptions, type MarkerFirstResult, camPoseOf, facing, faceHomography, latticeImg, markerFirst, project, stickerSideOf } from "../../../src/aruco/markerFirst";
import { NORMAL } from "../../../src/cube/model";
import type { FunnelFrame } from "../../../src/vision/arucoFrame";
import { applyH, cornerCenter, invertH } from "../../../src/vision/homography";
import type { PixelSource } from "../../../src/vision/image";
import { FocalTracker } from "../../../src/vision/pose";

const PREV_MS = 100;
const READ_COS = Math.cos((70 * Math.PI) / 180);
const r1 = (x: number) => Math.round(x * 10) / 10;
const r4 = (x: number) => Math.round(x * 1e4) / 1e4;

type Prev = { t: number; pose: CamPose; centers: Map<number, number>; root: number; own: boolean };
interface Variant {
  name: string;
  chain: number; // 0 = つながない
  prev: Prev | null;
  lastFace: number;
}
interface TagState {
  focal: FocalTracker;
  S: number;
  lastFace: Prev | null;
  variants: Variant[];
}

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
// 面の姿勢の格子 ← 部品の格子: 見えているマスの中心がいちばん重なる回転（中央のずれ）。Rf^T Ro を丸めるより確か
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
const mulV = (R: number[], v: readonly number[]) => [0, 1, 2].map((i) => R[i * 3] * v[0] + R[i * 3 + 1] * v[1] + R[i * 3 + 2] * v[2]);
export const mulTV = (R: number[], v: readonly number[]) => [0, 1, 2].map((i) => R[i] * v[0] + R[3 + i] * v[1] + R[6 + i] * v[2]);
// 格子の点 → いちばん近いスロット・マス（3D の点から。面の中心からの向きでスロット）
function cellOfPoint(P: number[]): [number, number] {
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
  let cell = 0;
  let bd = Infinity;
  for (let c = 0; c < 9; c++) {
    const Q = latticeImg(slot, (c % 3) + 0.5, Math.floor(c / 3) + 0.5);
    const d = (Q[0] - P[0]) ** 2 + (Q[1] - P[1]) ** 2 + (Q[2] - P[2]) ** 2;
    if (d < bd) {
      bd = d;
      cell = c;
    }
  }
  return [slot, cell];
}
// 格子の点（ステッカーの中の位置まで）: 部品の格子の (slot, cell, sub) → 3D
function spotPoint(design: StickerDesign, S: number, slot: number, cell: number, sub: number): number[] {
  const [ax, ay] = design.at[sub];
  return latticeImg(slot, (cell % 3) + 0.5 + (ax - 0.5) * S, Math.floor(cell / 3) + 0.5 + (ay - 0.5) * S);
}
// 面の組み立ての当て方: マーカーの中心が入る面のマスと、ステッカーの中の位置（4 個の配置: 左上・右上・左下・右下）
function faceSpot(faces: VisibleFace[], m: Marker, sticker: number, quad: boolean): [number, number, number] | null {
  const [mx, my] = cornerCenter(m.corners);
  for (const f of faces) {
    if (f.partial) continue;
    const [x, y] = applyH(invertH(f.H), mx, my);
    if (!(x >= 0 && y >= 0 && x < 3 && y < 3)) continue;
    const cell = Math.floor(y) * 3 + Math.floor(x);
    if (f.ids[cell] !== sticker) continue;
    const sub = quad ? (y - Math.floor(y) >= 0.5 ? 2 : 0) + (x - Math.floor(x) >= 0.5 ? 1 : 0) : 0;
    return [f.slot, cell, sub];
  }
  return null;
}

export interface MF2Frame {
  t: number;
  tag: string;
  nf: number; // 面（1 列・1 枚でない）の数
  why: string; // 面 0 の理由（FunnelFrame.frame。"" = 面ができなかった / 面あり）
  built: number;
  det: number[]; // 組み立ての前に読めたステッカー
  faces: { slot: number; ids: number[]; held: boolean }[];
  fp: number[] | null; // 面の姿勢（画像処理の座標系の R。誤差の小さいときだけ）
  S: number;
  v: Record<string, MF2Var>;
  d?: number[][]; // 面の中の ID のないマス: [slot, cell, 画像の外, 層, 指, 狭く読めた ID, 広く読めた ID, 部品の格子で読めた ID, マーカーの辺 px, 1 フレームの動き px]
}
export interface MF2Var {
  same?: string; // 同じ前の姿勢の変種（結果は同じ）
  root: number; // 格子のもとの面のフレームの時刻
  age: number; // 前の姿勢からの時間
  faceAge: number; // 最後に面が組めてからの時間
  own: boolean; // 前の姿勢がこの部品の出したもの
  st: number;
  mk: number;
  rms: number;
  ms: number;
  pose: boolean;
  sh: number; // 合わせた動き（px）
  slab: boolean; // 使ったステッカーがどれも 1 つの外側の層
  first: number[][]; // [id, slot, cell, sub, dist]
  placed: (number | string)[][]; // [id, slot, cell, sub, why, err]
  reads: (number | string)[][]; // [slot, cell, id, why, 面にそのマスの ID があるか（1 / 0 / -1 = 比べられない）]
  a?: number[]; // 面の姿勢とのマスの中心のずれ（px。見えているマス）
  a0?: number[]; // 同じく、前の姿勢のまま（当てはめ直す前）
  b?: number[]; // [前: 比べた数・マスが同じ・中の位置が同じ, 後: 同じ]
}

export class MarkerFirstTap {
  frames: MF2Frame[] = [];
  private tags = new Map<string, TagState>();
  constructor(
    private chains: number[] = [0, 250, 500, 1000],
    private opts: MarkerFirstOptions = DEFAULT_MARKER_FIRST,
    private from = -Infinity,
  ) {}

  private state(tag: string): TagState {
    let s = this.tags.get(tag);
    if (!s) this.tags.set(tag, (s = { focal: new FocalTracker(), S: 0.9, lastFace: null, variants: this.chains.map((c) => ({ name: c ? `c${c}` : "v0", chain: c, prev: null, lastFace: -Infinity })) }));
    return s;
  }

  tap = (x: { img: PixelSource; t: number; tag: string; det: Marker[]; faces: VisibleFace[]; frame: FunnelFrame; design: StickerDesign; scheme: StickerScheme }) => {
    const { img, t, det, design, scheme } = x;
    const st = this.state(x.tag);
    const W = img.width;
    const H = img.height;
    const quad = design.at.length > 1;
    // 面（正面のある、出した面）と面の姿勢
    const faces = x.frame.faces.length ? x.faces : [];
    const full = faces.filter((f) => !f.partial);
    let fpose: CamPose | null = null;
    if (full.length) {
      const p = st.focal.estimate(
        faces.map((f) => ({ slot: f.slot, H: f.H, rot: 0, held: !!f.partial })),
        W,
        H,
      );
      if (p && p.err < Math.max(4, W / 100)) fpose = camPoseOf(p, W, H);
    }
    // 部品を動かす（同じ前の姿勢の変種は 1 回）
    const record = t >= this.from;
    const out: Record<string, MF2Var> = {};
    const byPrev = new Map<Prev, { name: string; res: MarkerFirstResult; ms: number }>();
    const results = new Map<string, MarkerFirstResult>();
    for (const v of st.variants) {
      const prev = v.prev && t - v.prev.t <= PREV_MS && t > v.prev.t ? v.prev : null;
      if (!prev) continue;
      const done = byPrev.get(prev);
      let res: MarkerFirstResult;
      let ms: number;
      if (done) {
        res = done.res;
        ms = done.ms;
      } else {
        const a = performance.now();
        res = markerFirst(img, det, prev.pose, scheme, design, st.S, prev.centers, this.opts);
        ms = performance.now() - a;
        byPrev.set(prev, { name: v.name, res, ms });
      }
      results.set(v.name, res);
      if (!record) continue;
      const rec: MF2Var = {
        ...(done ? { same: done.name } : {}),
        root: prev.root,
        age: Math.round(t - prev.t),
        faceAge: Math.round(t - v.lastFace),
        own: prev.own,
        st: res.stickers,
        mk: res.markers,
        rms: r1(res.rms),
        ms: Math.round(ms * 100) / 100,
        pose: !!res.pose,
        sh: r1(Math.hypot(res.shift[0], res.shift[1])),
        slab: res.slab,
        first: done ? [] : res.first.map((p) => [p.id, p.slot, p.cell, p.sub, r1(p.dist)]),
        placed: done ? [] : res.placed.map((p) => [p.id, p.slot, p.cell, p.sub, p.why ?? "", r1(Number.isFinite(p.err) ? p.err : 9999)]),
        reads: [],
      };
      // 面の姿勢と比べる（a・b）・読んだマスに面の ID があるか
      if (fpose) {
        const Gp = latticeFit(fpose, prev.pose, W, H);
        const G = res.pose ? latticeFit(fpose, res.pose, W, H) : null;
        const disp = (p: CamPose, g: number[] | null) => {
          if (!g) return undefined;
          const ds: number[] = [];
          for (let slot = 0; slot < 6; slot++) {
            if (facing(fpose!, slot) <= READ_COS) continue;
            for (let cell = 0; cell < 9; cell++) {
              const X = latticeImg(slot, (cell % 3) + 0.5, Math.floor(cell / 3) + 0.5);
              const a = project(fpose!, X);
              if (!a || a[0] < 0 || a[1] < 0 || a[0] >= W || a[1] >= H) continue;
              const b = project(p, mulTV(g, X));
              if (b) ds.push(r1(Math.hypot(a[0] - b[0], a[1] - b[1])));
            }
          }
          return ds;
        };
        if (!done) {
          if (res.pose) rec.a = disp(res.pose, G);
          rec.a0 = disp(prev.pose, Gp);
          const bOf = (list: { id: number; marker: number; slot: number; cell: number; sub: number; why?: string }[], g: number[] | null, after: boolean) => {
            const c = [0, 0, 0];
            if (!g) return c;
            for (const p of list) {
              if (after && p.why) continue;
              const fs = faceSpot(full, det[p.marker], p.id, quad);
              if (!fs) continue;
              const P = mulV(g, spotPoint(design, st.S, p.slot, p.cell, p.sub));
              const [slot, cell] = cellOfPoint(P);
              // ステッカーの中の位置: 面の格子の 4 か所でいちばん近いもの
              let sub = 0;
              let bd = Infinity;
              design.at.forEach((_, k) => {
                const Q = spotPoint(design, st.S, slot, cell, k);
                const d = (Q[0] - P[0]) ** 2 + (Q[1] - P[1]) ** 2 + (Q[2] - P[2]) ** 2;
                if (d < bd) {
                  bd = d;
                  sub = k;
                }
              });
              c[0]++;
              if (slot === fs[0] && cell === fs[1]) {
                c[1]++;
                if (sub === fs[2]) c[2]++;
              }
            }
            return c;
          };
          rec.b = [...bOf(res.first, Gp, false), ...bOf(res.placed, G ?? Gp, true)];
        }
        const idAt = new Map(full.flatMap((f) => f.ids.map((id, cell) => [f.slot * 9 + cell, id] as const)));
        rec.reads = res.reads.map((r) => {
          let has = -1;
          if (G) {
            const [slot, cell] = cellOfPoint(mulV(G, latticeImg(r.slot, (r.cell % 3) + 0.5, Math.floor(r.cell / 3) + 0.5)));
            has = (idAt.get(slot * 9 + cell) ?? -1) >= 0 ? 1 : 0;
          }
          return [r.slot, r.cell, r.id, r.why ?? "", has];
        });
      } else rec.reads = res.reads.map((r) => [r.slot, r.cell, r.id, r.why ?? "", full.length ? -1 : 0]);
      out[v.name] = rec;
    }

    // 面の中の ID のないマスが読めない理由の材料（d）
    let d: number[][] | undefined;
    if (record && fpose) {
      d = [];
      const v0 = results.get("v0");
      const G = v0?.pose ? latticeFit(fpose, v0.pose, W, H) : null;
      const prevFace = st.lastFace && t - st.lastFace.t <= 50 ? st.lastFace.pose : null;
      const Gm = prevFace ? latticeFit(fpose, prevFace, W, H) : null;
      const side = (() => {
        const s = det.map((m) => m.side).sort((a, b) => a - b);
        return s.length ? s[s.length >> 1] : 0;
      })();
      for (const f of full)
        for (let cell = 0; cell < 9; cell++) {
          if (f.ids[cell] >= 0) continue;
          const Hc = cellH(f, cell);
          const r = Math.floor(cell / 3);
          const c = cell % 3;
          const corners = [
            [c, r],
            [c + 1, r],
            [c + 1, r + 1],
            [c, r + 1],
          ].map(([u, w]) => applyH(Hc, u, w));
          const outImg = corners.some(([u, w]) => u < 0 || w < 0 || u >= W || w >= H) ? 1 : 0;
          const layer = f.layer?.cells.includes(cell) ? 1 : 0;
          const skin = outImg ? 0 : skinFraction(img as never, Hc, cell) > 0.15 ? 1 : 0;
          const narrow = outImg ? null : gridReadCell(img as never, Hc, cell, scheme, design, st.S, DEFAULT_GRID, [0, 0], [0.92, 1, 1.08]);
          const wide = outImg ? null : gridReadCell(img as never, Hc, cell, scheme, design, st.S, { ...DEFAULT_GRID, reach: 0.3 }, [0, 0], [0.85, 0.92, 1, 1.08, 1.15]);
          let ours = -1;
          if (G && v0?.pose && !outImg) {
            // 部品の格子で同じマス
            const X = mulTV(G, latticeImg(f.slot, c + 0.5, r + 0.5));
            const [os, oc] = cellOfPoint(X);
            const Hp = faceHomography(v0.pose, os);
            const g = Hp ? gridReadCell(img as never, Hp, oc, scheme, design, st.S, DEFAULT_GRID, [0, 0], [0.92, 1, 1.08]) : null;
            ours = g ? g.sticker : -1;
          }
          // 1 フレームの動き: 直前（50ms 以内）の面の姿勢とのこのマスの中心の画像の上のずれ
          let motion = -1;
          if (prevFace && Gm) {
            const X = latticeImg(f.slot, c + 0.5, r + 0.5);
            const a = project(fpose, X);
            const b = project(prevFace, mulTV(Gm, X));
            if (a && b) motion = r1(Math.hypot(a[0] - b[0], a[1] - b[1]) / Math.max(1, (t - st.lastFace!.t) / 16.7));
          }
          d.push([f.slot, cell, outImg, layer, skin, narrow ? narrow.sticker : -1, wide ? wide.sticker : -1, ours, r1(side), motion]);
        }
    }

    if (record)
      this.frames.push({
        t: Math.round(t * 10) / 10,
        tag: x.tag,
        nf: full.length,
        why: x.frame.frame,
        built: x.frame.built ?? 0,
        det: x.frame.det.map((dd) => dd[0]),
        faces: faces.map((f) => ({ slot: f.slot, ids: [...f.ids], held: !!f.partial })),
        fp: fpose ? fpose.R.map(r4) : null,
        S: r4(st.S),
        v: out,
        ...(d ? { d } : {}),
      });

    // 次のフレームの前の姿勢
    if (fpose) {
      // ステッカーの辺（面の座標）を面から測ってならす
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
      if (sides.length) st.S = 0.9 * st.S + 0.1 * sides.sort((a, b) => a - b)[sides.length >> 1];
      // 格子のセンター: このフレームの面のセンターの ID と、前の格子（500ms 以内）から回して持ってきたもの
      const centers = new Map<number, number>();
      if (st.lastFace && t - st.lastFace.t <= 500) {
        const G = latticeFit(fpose, st.lastFace.pose, W, H);
        if (G)
          for (const [s0, face] of st.lastFace.centers) {
            const n = mulV(G, latticeImg(s0, 1.5, 1.5));
            centers.set(cellOfPoint(n)[0], face);
          }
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
      const prev: Prev = { t, pose: fpose, centers, root: t, own: false };
      st.lastFace = prev;
      for (const v of st.variants) {
        v.prev = prev;
        v.lastFace = t;
      }
    } else {
      for (const v of st.variants) {
        if (!v.chain || !v.prev) continue;
        const res = results.get(v.name);
        if (!res?.pose || res.slab || t - v.lastFace > v.chain) continue;
        v.prev = { t, pose: res.pose, centers: v.prev.centers, root: v.prev.root, own: true };
      }
    }
  };
}
