// マーカーを先に読む（docs/roadmap.md の「認識: マーカーを先に読む」の M2。試作で、本体にはつないでいない）。
// 面を組み立てずに、読めたマーカー 1 個 1 個と前のフレームの姿勢から今の姿勢を出し、見えているはずのマスにグリッドを引いて読む:
//   1. 前の姿勢（呼ぶ側が渡す。面の組めたフレームの姿勢か、この部品が前のフレームで出した姿勢）でマスを画像に写す
//   2. 読めたマーカーを、写したマーカーの置き場所（4 個の配置はステッカーの中の 4 か所）のいちばん近いものに当てる。キューブの状態は
//      使わない。確かめ（外す）: 近さ（置き場所の間隔の 35% 以内）・マスの種類（角・辺・真ん中）・向き（ID の示す面の真ん中がマス (1, 1)
//      になる: codes.ts の centerOffset）・センター（ID で面が決まるので、格子の面ごとに 1 か所: 分かっている面のセンターと食い違わない）
//   3. 当てたマーカーの 4 隅で姿勢を当てはめ直す（pose.ts の refinePosePoints。前の姿勢に弱く引き戻す）。重みを外れの大きさで下げて
//      当てはめ、再投影の誤差が大きいマーカー（回している層・読み違い）を外してやり直し、新しい姿勢で当て直す
//   4. カメラを向いている面（70° 未満）の、マーカーの当たっていないマスを gridRead と同じ読み方（gridReadCell）で読む
// 座標は画像処理の座標系（x 右・y 下・z 奥）。格子は前の姿勢を出したフレームの「カメラフレームにそろえたキューブ」のスロット
// （pose.ts の latticePoint）で、姿勢 R はその格子 → カメラの回転（±45° に限らない）。DOM もカメラも知らない
import { NORMAL } from "../cube/model";
import { type Mat3, type Pt, applyH, cornerCenter, fitHomography, invertH } from "../vision/homography";
import { type Pose, type PointPose, latticePoint, refinePosePoints } from "../vision/pose";
import { type StickerScheme, centerOffset, decode } from "./codes";
import type { ImageLike, Marker } from "./detect";
import type { StickerDesign } from "./design";
import { DEFAULT_GRID, type GridOptions, colorFits, colorRefsOf, gridReadCell } from "./gridRead";

// 姿勢: 格子（画像処理の座標系）→ カメラ。focal・center は投影（px）
export interface CamPose extends PointPose {
  focal: number;
  center: Pt;
}

const flip = (v: readonly number[]) => [v[0], -v[1], -v[2]];
// pose.ts の Pose（アプリのカメラフレーム）→ 画像処理の座標系
export function camPoseOf(p: Pose, width: number, height: number): CamPose {
  const F = [1, -1, -1];
  return { R: p.R.map((v, k) => v * F[Math.floor(k / 3)] * F[k % 3]), t: flip(p.t), focal: p.focal, center: [width / 2, height / 2] };
}
export const latticeImg = (slot: number, x: number, y: number): number[] => flip(latticePoint(slot, x, y));
const mulV = (R: number[], v: readonly number[]) => [0, 1, 2].map((i) => R[i * 3] * v[0] + R[i * 3 + 1] * v[1] + R[i * 3 + 2] * v[2]);
export function toCam(p: CamPose, P: readonly number[]): number[] {
  const X = mulV(p.R, P);
  return [X[0] + p.t[0], X[1] + p.t[1], X[2] + p.t[2]];
}
export function project(p: CamPose, P: readonly number[]): Pt | null {
  const X = toCam(p, P);
  if (X[2] <= 0.1) return null;
  return [p.center[0] + (p.focal * X[0]) / X[2], p.center[1] + (p.focal * X[1]) / X[2]];
}
// 面 slot の法線とカメラへの向きの角度の cos（1 = 真正面、0 以下 = 裏）
export function facing(p: CamPose, slot: number): number {
  const n = mulV(p.R, flip(NORMAL[slot]));
  const c = toCam(p, latticeImg(slot, 1.5, 1.5));
  return -(n[0] * c[0] + n[1] * c[1] + n[2] * c[2]) / Math.hypot(c[0], c[1], c[2]);
}
// 面 slot の格子（面の座標 0〜3 → 画像）
export function faceHomography(p: CamPose, slot: number): Mat3 | null {
  const src: Pt[] = [
    [0, 0],
    [3, 0],
    [3, 3],
    [0, 3],
  ];
  const dst = src.map(([x, y]) => project(p, latticeImg(slot, x, y)));
  if (dst.some((d) => !d)) return null;
  return fitHomography(src, dst as Pt[]);
}

export const cellKind = (cell: number) => (cell === 4 ? 0 : cell % 2 ? 1 : 2); // 0 真ん中・1 辺・2 角

// マーカーの置き場所: スロット・マス・ステッカーの中の位置（design.at の番号）と、4 隅（面の座標の左上から時計回り）の 3D の点
interface Spot {
  slot: number;

  cell: number;
  sub: number;
  ctr: number[];
  corners: number[][];
}
function spotsOf(design: StickerDesign, S: number): Spot[] {
  const out: Spot[] = [];
  const h = (design.side * S) / 2;
  for (let slot = 0; slot < 6; slot++)
    for (let cell = 0; cell < 9; cell++)
      design.at.forEach(([ax, ay], sub) => {
        const u = (cell % 3) + 0.5 + (ax - 0.5) * S;
        const v = Math.floor(cell / 3) + 0.5 + (ay - 0.5) * S;
        out.push({
          slot,
          cell,
          sub,
          ctr: latticeImg(slot, u, v),
          corners: [
            [u - h, v - h],
            [u + h, v - h],
            [u + h, v + h],
            [u - h, v + h],
          ].map(([x, y]) => latticeImg(slot, x, y)),
        });
      });
  return out;
}

export type DropWhy = "gate" | "kind" | "orient" | "center" | "dup" | "outlier" | "few";
export interface Placed {
  id: number; // ステッカー（揃った状態の facelet 番号）
  marker: number; // 渡したマーカーの番号
  slot: number;
  cell: number;
  sub: number;
  dist: number; // 当てた置き場所の中心までの距離（px。前の姿勢で当てたとき）
  err: number; // 最後の姿勢での 4 隅の再投影の誤差（px、二乗平均）
  why?: DropWhy; // 外した理由（なければ残った）
}
export interface CellRead {
  slot: number;
  cell: number;
  id: number;
  why?: "color" | "center" | "dup"; // 外した理由
}
export interface MarkerFirstResult {
  pose: CamPose | null; // 当てはめ直した姿勢（残ったマーカーがなければ null）
  stickers: number; // 姿勢に使ったステッカーの数
  markers: number; // 姿勢に使ったマーカーの数
  rms: number; // 使ったマーカーの 4 隅の再投影の誤差（px、二乗平均）
  // 使ったステッカーがどれも 1 つの外側の層（キュービーの座標のどれかの軸が全部 +1 か全部 -1）にある: その層を回していると、姿勢が
  // キューブではなく層に付いていく（1 面だけ見えているときはいつもそう）
  slab: boolean;
  first: Placed[]; // 前の姿勢でいちばん近い置き場所に当てた（外す確かめの前。動きも合わせない）
  shift: Pt; // 合わせた動き（px）
  placed: Placed[]; // 最後の姿勢で当て直し、確かめたもの（why のあるものは外した）
  reads: CellRead[]; // ID のないマスを読んだもの（why のあるものは外した）
}

export interface MarkerFirstOptions {
  gate: number; // 当てる置き場所までの距離の上限（置き場所の間隔に対する割合）
  outlier: number; // 外す再投影の誤差（マスの辺 px に対する割合）
  outlierMin: number; // 同じく下限（px）
  prior: [number, number]; // 前の姿勢に引き戻す強さ（px / ラジアン・px / マスの辺）
  assignCos: number; // 当てる面: カメラへの向きの cos がこれより大きい
  readCos: number; // 読む面: 同じ（70° 未満 = cos 0.342）
  grid: GridOptions; // 読み方（gridReadCell）
  scales: number[];
  read: boolean;
  shift: boolean; // 前の姿勢からの動き（平行移動）を先に合わせてから当てる
  minStickers: number; // 姿勢に使うステッカーがこれより少なければ姿勢を出さない（1 枚ではずれの候補がどれも合ってしまう）
}
export const DEFAULT_MARKER_FIRST: MarkerFirstOptions = {
  gate: 0.35,
  outlier: 0.08,
  outlierMin: 2,
  prior: [20, 3],
  assignCos: 0.02,
  readCos: Math.cos((70 * Math.PI) / 180),
  grid: DEFAULT_GRID,
  scales: [0.92, 1, 1.08],
  read: true,
  shift: true,
  minStickers: 2,
};

// 回した回数 k（マーカーの角 i ↔ 置き場所の角 (i + k) % 4）でのマーカーの右向き（面の座標）
const RIGHT: Pt[] = [
  [1, 0],
  [0, 1],
  [-1, 0],
  [0, -1],
];
// 向きの確かめ: ID の示す面の真ん中（centerOffset: マーカーの右・下の向き）がマス (1, 1) になること（gridRead と同じ）
export function orientOk(sticker: number, cell: number, k: number): boolean {
  const [ox, oy] = centerOffset(sticker);
  const right = RIGHT[k];
  const down: Pt = [-right[1], right[0]];
  return (cell % 3) + ox * right[0] + oy * down[0] === 1 && Math.floor(cell / 3) + ox * right[1] + oy * down[1] === 1;
}

interface Hit {
  i: number;
  spot: Spot;
  k: number;
  dist: number;
  spacing: number;
  cellPx: number;
}

// centers: 格子のスロット → そのセンターの面（分かっているものだけ）。S: ステッカーの辺（面の座標）
export function markerFirst(
  img: ImageLike,
  markers: Marker[],
  prev: CamPose,
  scheme: StickerScheme,
  design: StickerDesign,
  S: number,
  centers: Map<number, number>,
  o: MarkerFirstOptions = DEFAULT_MARKER_FIRST,
): MarkerFirstResult {
  const spots = spotsOf(design, S);
  const quad = design.at.length > 1;
  const decoded = markers.map((m) => decode(scheme, m.id));

  // 姿勢 p で写した置き場所の中心（向いていない面は null）
  const projectSpots = (p: CamPose) => {
    const open = new Set<number>();
    for (let s = 0; s < 6; s++) if (facing(p, s) > o.assignCos) open.add(s);
    return spots.map((sp) => (open.has(sp.slot) ? project(p, sp.ctr) : null));
  };
  // マーカーの 4 隅と置き場所の 4 隅（どちらも中心をそろえて）がいちばん合う回した回数
  const turnOf = (m: Marker, pc: Pt[], shift: Pt = [0, 0]) => {
    let k = 0;
    let kd = Infinity;
    for (let r = 0; r < 4; r++) {
      let d = 0;
      for (let q = 0; q < 4; q++) d += Math.hypot(m.corners[q * 2] + shift[0] - pc[(q + r) % 4][0], m.corners[q * 2 + 1] + shift[1] - pc[(q + r) % 4][1]);
      if (d < kd) {
        kd = d;
        k = r;
      }
    }
    return k;
  };
  // 前の姿勢からの動き（画像の上の平行移動）: マーカーごとに、マスの種類と向きの合う置き場所までのずれを候補にし、いちばん多くの
  // マーカーが合うずれ（置き場所の間隔の 35% 以内）。前の姿勢でいちばん近い置き場所に当てると、フレームの間に 10〜40px 動いたときに
  // 隣の置き場所（4 個の配置はステッカーの中の隣）に当たる
  const shiftOf = (p: CamPose): Pt => {
    const proj = projectSpots(p);
    const cands: { i: number; d: Pt; tol: number }[] = [];
    let reach = 0;
    markers.forEach((m, i) => {
      const dec = decoded[i];
      if (!dec || dec.sticker < 0) return;
      const [mx, my] = cornerCenter(m.corners);
      for (let j = 0; j < spots.length; j++) {
        const q = proj[j];
        if (!q) continue;
        const sp = spots[j];
        if (cellKind(dec.sticker % 9) !== cellKind(sp.cell)) continue;
        if (!reach) {
          const a = project(p, latticeImg(sp.slot, 0, 0));
          const b = project(p, latticeImg(sp.slot, 3, 0));
          reach = a && b ? Math.hypot(b[0] - a[0], b[1] - a[1]) * 0.7 : 200; // 2 マスほど
        }
        const d: Pt = [q[0] - mx, q[1] - my];
        if (Math.hypot(d[0], d[1]) > reach) continue;
        if (dec.sticker % 9 !== 4) {
          const pc = sp.corners.map((c) => project(p, c));
          if (pc.some((c) => !c)) continue;
          if (!orientOk(dec.sticker, sp.cell, turnOf(m, pc as Pt[], d))) continue;
        }
        cands.push({ i, d, tol: (quad ? 0.5 * S : 1) * o.gate * (reach / 2.1) });
      }
    });
    let best: Pt = [0, 0];
    let bn = 0;
    let bsum = Infinity;
    for (const c of cands) {
      const hit = new Set<number>();
      let sum = 0;
      for (const e of cands) {
        const dd = Math.hypot(e.d[0] - c.d[0], e.d[1] - c.d[1]);
        if (dd <= c.tol && !hit.has(e.i)) {
          hit.add(e.i);
          sum += dd;
        }
      }
      if (hit.size > bn || (hit.size === bn && sum < bsum)) {
        bn = hit.size;
        bsum = sum;
        best = c.d;
      }
    }
    // 合ったマーカーのずれの平均
    if (bn) {
      const near = cands.filter((e) => Math.hypot(e.d[0] - best[0], e.d[1] - best[1]) <= e.tol);
      best = [near.reduce((a, e) => a + e.d[0], 0) / near.length, near.reduce((a, e) => a + e.d[1], 0) / near.length];
    }
    return best;
  };

  // 姿勢 p で、マーカー（shift だけ動かした位置）をいちばん近い置き場所に当てる
  const assign = (p: CamPose, shift: Pt = [0, 0]): Hit[] => {
    const proj = projectSpots(p);
    // マスの辺（px）: スロット・マスごとに隣のマスの中心との距離
    const cellPx = new Map<number, number>();
    const pitchOf = (slot: number, cell: number) => {
      const key = slot * 9 + cell;
      let v = cellPx.get(key);
      if (v === undefined) {
        const r = Math.floor(cell / 3);
        const c = cell % 3;
        const a = project(p, latticeImg(slot, c + 0.5, r + 0.5));
        const b = project(p, latticeImg(slot, c + 1.5, r + 0.5));
        const d = project(p, latticeImg(slot, c + 0.5, r + 1.5));
        v = a && b && d ? Math.sqrt(Math.abs((b[0] - a[0]) * (d[1] - a[1]) - (b[1] - a[1]) * (d[0] - a[0]))) : 0;
        cellPx.set(key, v);
      }
      return v;
    };
    const hits: Hit[] = [];
    markers.forEach((m, i) => {
      if (!decoded[i] || decoded[i]!.sticker < 0) return;
      const c0 = cornerCenter(m.corners);
      const mx = c0[0] + shift[0];
      const my = c0[1] + shift[1];
      let best = -1;
      let bd = Infinity;
      for (let j = 0; j < spots.length; j++) {
        const q = proj[j];
        if (!q) continue;
        const d = (q[0] - mx) ** 2 + (q[1] - my) ** 2;
        if (d < bd) {
          bd = d;
          best = j;
        }
      }
      if (best < 0) return;
      const sp = spots[best];
      const pc = sp.corners.map((c) => project(p, c));
      if (pc.some((c) => !c)) return;
      const k = turnOf(m, pc as Pt[], shift);
      const px = pitchOf(sp.slot, sp.cell);
      hits.push({ i, spot: sp, k, dist: Math.sqrt(bd), spacing: quad ? px * S * 0.5 : px, cellPx: px });
    });
    return hits;
  };

  // 確かめ（外す理由）。姿勢の外れは別に
  const check = (hits: Hit[]): Map<number, DropWhy> => {
    const why = new Map<number, DropWhy>();
    for (const h of hits) {
      const id = decoded[h.i]!.sticker;
      if (h.dist > o.gate * h.spacing) why.set(h.i, "gate");
      else if (cellKind(id % 9) !== cellKind(h.spot.cell)) why.set(h.i, "kind");
      else if (id % 9 !== 4 && !orientOk(id, h.spot.cell, h.k)) why.set(h.i, "orient");
      else if (id % 9 === 4) {
        const face = Math.floor(id / 9);
        const here = centers.get(h.spot.slot);
        const elsewhere = [...centers].some(([s, f]) => f === face && s !== h.spot.slot);
        if ((here !== undefined && here !== face) || elsewhere) why.set(h.i, "center");
      }
    }
    // 同じステッカーのマーカーは 1 つのマスに（多い方。同数ならどれも外す）。同じマスに違うステッカーなら多い方
    const live = hits.filter((h) => !why.has(h.i));
    const byId = new Map<number, Hit[]>();
    for (const h of live) byId.set(decoded[h.i]!.sticker, [...(byId.get(decoded[h.i]!.sticker) ?? []), h]);
    const cellOfId = new Map<number, number>();
    for (const [id, hs] of byId) {
      const cnt = new Map<number, number>();
      for (const h of hs) cnt.set(h.spot.slot * 9 + h.spot.cell, (cnt.get(h.spot.slot * 9 + h.spot.cell) ?? 0) + 1);
      const sorted = [...cnt].sort((a, b) => b[1] - a[1]);
      if (sorted.length > 1 && sorted[0][1] === sorted[1][1]) {
        for (const h of hs) why.set(h.i, "dup");
        continue;
      }
      cellOfId.set(id, sorted[0][0]);
      for (const h of hs) if (h.spot.slot * 9 + h.spot.cell !== sorted[0][0]) why.set(h.i, "dup");
    }
    const byCell = new Map<number, number[]>();
    for (const [id, key] of cellOfId) byCell.set(key, [...(byCell.get(key) ?? []), id]);
    for (const ids of byCell.values()) {
      if (ids.length < 2) continue;
      const n = ids.map((id) => byId.get(id)!.filter((h) => !why.has(h.i)).length);
      const top = Math.max(...n);
      const keep = n.filter((x) => x === top).length === 1 ? ids[n.indexOf(top)] : -1;
      for (const id of ids) if (id !== keep) for (const h of byId.get(id)!) why.set(h.i, "dup");
    }
    // 同じ置き場所に 2 つ（同じステッカーの 2 重の検出）: 近い方
    const bySpot = new Map<Spot, Hit[]>();
    for (const h of hits) if (!why.has(h.i)) bySpot.set(h.spot, [...(bySpot.get(h.spot) ?? []), h]);
    for (const hs of bySpot.values()) if (hs.length > 1) for (const h of [...hs].sort((a, b) => a.dist - b.dist).slice(1)) why.set(h.i, "dup");
    return why;
  };

  const errOf = (p: CamPose, h: Hit): number => {
    let s = 0;
    const m = markers[h.i];
    for (let q = 0; q < 4; q++) {
      const c = project(p, h.spot.corners[(q + h.k) % 4]);
      if (!c) return Infinity;
      s += (m.corners[q * 2] - c[0]) ** 2 + (m.corners[q * 2 + 1] - c[1]) ** 2;
    }
    return Math.sqrt(s / 4);
  };
  const limit = (h: Hit) => Math.max(o.outlierMin, o.outlier * h.cellPx);

  // 当てたマーカーの 4 隅で当てはめる。重みを外れの大きさで下げて 3 回、外れの大きいものを外して 1 回
  const fit = (p0: CamPose, hits: Hit[]): { pose: CamPose; used: Hit[] } | null => {
    let used = hits;
    if (!used.length) return null;
    let p = p0;
    const prior = o.prior;
    for (let round = 0; round < 4; round++) {
      const pts3: number[][] = [];
      const pts2: Pt[] = [];
      const w: number[] = [];
      for (const h of used) {
        const e = errOf(p, h);
        const c = limit(h);
        const wt = round < 3 ? 1 / (1 + (e / (2 * c)) ** 2) : 1;
        const m = markers[h.i];
        for (let q = 0; q < 4; q++) {
          pts3.push(h.spot.corners[(q + h.k) % 4]);
          pts2.push([m.corners[q * 2], m.corners[q * 2 + 1]]);
          w.push(wt);
        }
      }
      const r = refinePosePoints(pts3, pts2, p0, p0.focal, p0.center, { weights: w, prior });
      p = { ...p0, R: r.R, t: r.t };
      if (round === 2) {
        const kept = used.filter((h) => errOf(p, h) <= limit(h));
        if (!kept.length) return null;
        used = kept;
      }
    }
    return { pose: p, used };
  };

  // 外す確かめの前: 前の姿勢でいちばん近い置き場所
  const first0 = assign(prev);
  const first: Placed[] = first0.map((h) => ({ id: decoded[h.i]!.sticker, marker: h.i, slot: h.spot.slot, cell: h.spot.cell, sub: h.spot.sub, dist: h.dist, err: errOf(prev, h) }));
  // 動きを足して当て直し、確かめて当てはめる
  const shift = o.shift ? shiftOf(prev) : ([0, 0] as Pt);
  const hits0 = o.shift ? assign(prev, shift) : first0;
  const why0 = check(hits0);
  const f1 = fit(
    prev,
    hits0.filter((h) => !why0.has(h.i)),
  );
  let pose: CamPose | null = null;
  let used: Hit[] = [];
  let hits = hits0;
  let why = why0;
  if (f1) {
    // 新しい姿勢で当て直して、もう一度当てはめる
    hits = assign(f1.pose);
    why = check(hits);
    const f2 = fit(
      f1.pose,
      hits.filter((h) => !why.has(h.i)),
    );
    if (f2) {
      pose = f2.pose;
      used = f2.used;
    }
  }
  // ステッカーが少なければ姿勢を出さない
  const fewSt = new Set(used.map((h) => decoded[h.i]!.sticker)).size;
  let few = false;
  if (pose && fewSt < o.minStickers) {
    pose = null;
    used = [];
    few = true;
  }
  const usedSet = new Set(used.map((h) => h.i));
  const placed: Placed[] = hits.map((h) => {
    const w = why.get(h.i) ?? (few ? "few" : !pose || !usedSet.has(h.i) ? "outlier" : undefined);
    return { id: decoded[h.i]!.sticker, marker: h.i, slot: h.spot.slot, cell: h.spot.cell, sub: h.spot.sub, dist: h.dist, err: pose ? errOf(pose, h) : Infinity, ...(w ? { why: w } : {}) };
  });
  let rms = 0;
  for (const h of used) rms += errOf(pose!, h) ** 2;
  rms = used.length ? Math.sqrt(rms / used.length) : 0;

  // 読む: カメラを向いている面の、当たったマーカーのないマス
  const reads: CellRead[] = [];
  if (pose && o.read) {
    const taken = new Set(placed.filter((p) => !p.why).map((p) => p.slot * 9 + p.cell));
    const ids = new Set(placed.filter((p) => !p.why).map((p) => p.id));
    const refs = colorRefsOf(
      used.map((h) => markers[h.i]),
      scheme,
    );
    for (let slot = 0; slot < 6; slot++) {
      if (facing(pose, slot) <= o.readCos) continue;
      const H = faceHomography(pose, slot);
      if (!H) continue;
      for (let cell = 0; cell < 9; cell++) {
        if (taken.has(slot * 9 + cell)) continue;
        const g = gridReadCell(img, H, cell, scheme, design, S, o.grid, [0, 0], o.scales);
        if (!g) continue;
        const r: CellRead = { slot, cell, id: g.sticker };
        if (!colorFits(refs, g.face, g.markers[0].rgb)) r.why = "color";
        else if (g.sticker % 9 === 4 && (centers.get(slot) ?? g.face) !== g.face) r.why = "center";
        else if (g.sticker % 9 === 4 && [...centers].some(([s, f]) => f === g.face && s !== slot)) r.why = "center";
        else if (ids.has(g.sticker)) r.why = "dup";
        if (!r.why) ids.add(g.sticker);
        reads.push(r);
      }
    }
  }
  let slab = false;
  for (let a = 0; a < 3 && used.length; a++) {
    const vals = new Set(used.map((h) => Math.max(-1, Math.min(1, Math.round(latticeImg(h.spot.slot, (h.spot.cell % 3) + 0.5, Math.floor(h.spot.cell / 3) + 0.5)[a])))));
    if (vals.size === 1 && !vals.has(0)) slab = true;
  }
  return { pose, stickers: new Set(used.map((h) => decoded[h.i]!.sticker)).size, markers: used.length, rms, slab, first, shift, placed, reads };
}

// ステッカーの辺（面の座標）: 面の格子 H と、その面のマスに当たるマーカーの角から（gridRead の stickerSide と同じ考え）
export function stickerSideOf(H: Mat3, ms: Marker[], design: StickerDesign): number | null {
  const Hi = invertH(H);
  const sides: number[] = [];
  for (const m of ms) {
    const q = [0, 1, 2, 3].map((i) => applyH(Hi, m.corners[i * 2], m.corners[i * 2 + 1]));
    if (q.some(([x, y]) => x < 0 || y < 0 || x > 3 || y > 3)) continue;
    let side = 0;
    for (let i = 0; i < 4; i++) side += Math.hypot(q[(i + 1) % 4][0] - q[i][0], q[(i + 1) % 4][1] - q[i][1]) / 4;
    sides.push(side / design.side);
  }
  if (!sides.length) return null;
  sides.sort((a, b) => a - b);
  return sides[sides.length >> 1];
}
