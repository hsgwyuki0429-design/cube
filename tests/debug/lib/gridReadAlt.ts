// 格子で読む（gridRead.ts の gridReadCell）の、読む前の明るさの取り方だけを変えた版（調査用。本体では使わない）。
// 読めないマス（ぶれ・圧縮・色の暗いステッカー）に別の読み方を掛けて何マス救えるかを測るためのもの（docs/history.md の
// 「読めないマスを別の読み方で読む」・tests/debug/unreadCells.debug.test.ts）。流れ（位置と大きさを合わせる → 明暗の基準 → 枠が黒いマーカー →
// 符号 → 向きの確かめ）は gridReadCell と同じで、変えられるのは:
//   channel: 明るさ = max(R,G,B)（今）・R・G・B・輝度・"best"（R・G・B のうち、位置を合わせた点で枠とステッカーの差がいちばん大きいもの）
//   sharpen: ぶれの向き dir（画像の単位ベクトル）だけに 1 次元の逆フィルタ [-a, 1+2a, -a]（間隔 step px。隣の点は双線形）を掛けた明るさ
//   aniso: ぶれの向きで枠の線の扱いを変える。relax の線（"perp" = ぶれに直角な向きの線 = ぶれで両側の明るい所と混ざる線、"along" = ぶれに
//          沿った線）は、位置合わせの点数で重みを下げ（weight）、「枠が黒いか」・暗さの基準・fit に数えない。符号のマスの 2×2 点は、ぶれの
//          向きにいちばん近い面の軸の向きだけマスの真ん中に寄せる（ぶれで隣のマスと混ざる縁を読まない）
// 何も指定しなければ gridReadCell と同じ結果になる（tests/debug/lib/gridReadAlt.debug.test.ts）。DOM もカメラも知らない
import { type StickerScheme, centerOffset, codesOf, decode, rotCode } from "../../../src/aruco/codes";
import type { ImageLike, Marker } from "../../../src/aruco/detect";
import type { StickerDesign } from "../../../src/aruco/design";
import { DEFAULT_GRID, type GridOptions, type GridRead } from "../../../src/aruco/gridRead";
import { type Mat3, type Pt, applyH } from "../../../src/vision/homography";

export type Channel = "max" | "r" | "g" | "b" | "luma";
export interface AltReadOptions {
  channel?: Channel | "best";
  sharpen?: { a: number; dir: Pt; step: number };
  aniso?: { dir: Pt; relax: "perp" | "along"; weight?: number };
}

// gridRead.ts と同じ定数
const MODULES = 5;
const SCALES = [0.92, 1, 1.08];
const CLEAR = 0.2;
const JOINT_CLEAR = 0.08;
const SUB = 0.15;

const tables = new Map<StickerScheme, Map<number, { id: number; rot: number }>>();
function codeTable(scheme: StickerScheme): Map<number, { id: number; rot: number }> {
  let t = tables.get(scheme);
  if (!t) {
    t = new Map();
    codesOf(scheme).forEach((code, id) => {
      let x = code;
      for (let rot = 0; rot < 4; rot++, x = rotCode(x, 3)) if (!t!.has(x)) t!.set(x, { id, rot });
    });
    tables.set(scheme, t);
  }
  return t;
}

interface Layout {
  border: Pt[];
  borderAxis: number[]; // 枠の点の線の向き: 0 = 面の x 軸に沿った線（上下の辺）・1 = y 軸に沿った線（左右の辺）・2 = 角（両方）
  inner: Pt[];
  innerBase: Pt[]; // 符号のマスの中心（inner の 4 点ごとに 1 つ）
  gap: Pt[];
  squares: Pt[][];
  single: boolean;
}
function layoutOf(design: StickerDesign): Layout {
  const m = design.side / MODULES;
  const border: Pt[] = [];
  const borderAxis: number[] = [];
  const inner: Pt[] = [];
  const innerBase: Pt[] = [];
  const squares: Pt[][] = [];
  for (const [ax, ay] of design.at) {
    for (let i = 0; i < MODULES; i++)
      for (let j = 0; j < MODULES; j++) {
        const u = ax - 0.5 + (j - 2) * m;
        const v = ay - 0.5 + (i - 2) * m;
        const rowEdge = i === 0 || i === MODULES - 1;
        const colEdge = j === 0 || j === MODULES - 1;
        if (rowEdge || colEdge) {
          border.push([u, v]);
          borderAxis.push(rowEdge && colEdge ? 2 : rowEdge ? 0 : 1);
        } else {
          innerBase.push([u, v]);
          for (const dy of [-SUB, SUB]) for (const dx of [-SUB, SUB]) inner.push([u + dx * m, v + dy * m]);
        }
      }
    const h = design.side / 2;
    squares.push([
      [ax - 0.5 - h, ay - 0.5 - h],
      [ax - 0.5 + h, ay - 0.5 - h],
      [ax - 0.5 + h, ay - 0.5 + h],
      [ax - 0.5 - h, ay - 0.5 + h],
    ]);
  }
  const gap: Pt[] = [];
  const insideAny = (u: number, v: number, pad: number) => design.at.some(([ax, ay]) => Math.abs(u - (ax - 0.5)) < design.side / 2 + pad && Math.abs(v - (ay - 0.5)) < design.side / 2 + pad);
  for (let i = 0; i <= 16; i++)
    for (let j = 0; j <= 16; j++) {
      const u = -0.42 + (0.84 * j) / 16;
      const v = -0.42 + (0.84 * i) / 16;
      if (!insideAny(u, v, 0.4 * m)) gap.push([u, v]);
    }
  const single = !gap.length;
  if (single) {
    const r = (design.side / 2 + 0.5) / 2;
    const n = 12;
    for (let k = 0; k < n; k++) {
      const t = -design.side / 2 + (design.side * (k + 0.5)) / n;
      gap.push([t, -r], [r, t], [-t, r], [-r, -t]);
    }
  }
  return { border, borderAxis, inner, innerBase, gap, squares, single };
}
const layouts = new WeakMap<StickerDesign, Layout>();

type Sampler = (xi: number, yi: number) => number;
// 明るさの取り方（整数の画素）
function pixelOf(img: ImageLike, ch: Channel): Sampler {
  const { data, width: W } = img;
  switch (ch) {
    case "r":
      return (x, y) => data[(y * W + x) * 4];
    case "g":
      return (x, y) => data[(y * W + x) * 4 + 1];
    case "b":
      return (x, y) => data[(y * W + x) * 4 + 2];
    case "luma":
      return (x, y) => {
        const i = (y * W + x) * 4;
        return 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
      };
    default:
      return (x, y) => {
        const i = (y * W + x) * 4;
        const r = data[i];
        const g = data[i + 1];
        const b = data[i + 2];
        return r > g ? (r > b ? r : b) : g > b ? g : b;
      };
  }
}
// ぶれの向きの逆フィルタ: 真ん中は整数の画素、隣の 2 点は双線形（画像の外は端の画素）
function sharpened(img: ImageLike, px: Sampler, s: NonNullable<AltReadOptions["sharpen"]>): Sampler {
  const W = img.width;
  const H = img.height;
  const sx = s.dir[0] * s.step;
  const sy = s.dir[1] * s.step;
  const bil = (x: number, y: number) => {
    const cx = Math.min(W - 1.001, Math.max(0, x));
    const cy = Math.min(H - 1.001, Math.max(0, y));
    const x0 = Math.floor(cx);
    const y0 = Math.floor(cy);
    const fx = cx - x0;
    const fy = cy - y0;
    return (px(x0, y0) * (1 - fx) + px(x0 + 1, y0) * fx) * (1 - fy) + (px(x0, y0 + 1) * (1 - fx) + px(x0 + 1, y0 + 1) * fx) * fy;
  };
  const a = s.a;
  return (x, y) => (1 + 2 * a) * px(x, y) - a * bil(x + sx, y + sy) - a * bil(x - sx, y - sy);
}

// gridReadCell と同じ引数・同じ結果の形。alt で明るさの取り方を変える
export function gridReadCellAlt(img: ImageLike, H: Mat3, cell: number, scheme: StickerScheme, design: StickerDesign, sticker: number, o: GridOptions = DEFAULT_GRID, prior: Pt = [0, 0], scales: number[] = SCALES, alt: AltReadOptions = {}): GridRead | null {
  let L = layouts.get(design);
  if (!L) layouts.set(design, (L = layoutOf(design)));
  const r = Math.floor(cell / 3);
  const c = cell % 3;
  const cx = c + 0.5;
  const cy = r + 0.5;
  const c0 = applyH(H, cx, cy);
  const ex = applyH(H, cx + 0.01, cy);
  const ey = applyH(H, cx, cy + 0.01);
  const J = [(ex[0] - c0[0]) / 0.01, (ey[0] - c0[0]) / 0.01, (ex[1] - c0[1]) / 0.01, (ey[1] - c0[1]) / 0.01];
  const pitch = Math.sqrt(Math.abs(J[0] * J[3] - J[1] * J[2]));
  if (pitch * sticker * design.side < 9) return null;
  const W = img.width;
  const Hh = img.height;
  const pack = (pts: Pt[]) => {
    const a = new Float32Array(pts.length * 2);
    pts.forEach(([u, v], i) => {
      a[i * 2] = (J[0] * u + J[1] * v) * sticker;
      a[i * 2 + 1] = (J[2] * u + J[3] * v) * sticker;
    });
    return a;
  };
  const bA = pack(L.border);
  const gA = pack(L.gap);
  const nb = L.border.length;
  const ng = L.gap.length;
  const bv = new Float32Array(nb);
  const gv = new Float32Array(ng);
  // 非等方: 線ごとの扱い（true = 甘く見る）。面の軸の画像の向きとぶれの向きの角度で決める
  const relaxed = new Uint8Array(nb);
  let innerPts = L.inner;
  if (alt.aniso) {
    const [dx, dy] = alt.aniso.dir;
    const axes = [
      [J[0], J[2]],
      [J[1], J[3]],
    ].map(([x, y]) => {
      const n = Math.hypot(x, y) || 1;
      return Math.abs((x / n) * dx + (y / n) * dy); // 軸（線の向き）とぶれの向きの |cos|
    });
    // "perp": ぶれに直角な向きの線（|cos| < 0.71）を甘く。"along": ぶれに沿った線（|cos| ≥ 0.71）を甘く
    const relaxAxis = axes.map((cs) => (alt.aniso!.relax === "perp" ? cs < Math.SQRT1_2 : cs >= Math.SQRT1_2));
    L.borderAxis.forEach((ax, q) => (relaxed[q] = ax < 2 && relaxAxis[ax] ? 1 : 0));
    // 符号のマスの点: ぶれの向きにいちばん近い軸の向きだけ、マスの真ん中に寄せる
    const blurAxis = axes[0] >= axes[1] ? 0 : 1;
    const m = design.side / MODULES;
    innerPts = [];
    for (const [u, v] of L.innerBase)
      for (const sy of [-SUB, SUB]) for (const sx of [-SUB, SUB]) innerPts.push([u + (blurAxis === 0 ? 0 : sx * m), v + (blurAxis === 1 ? 0 : sy * m)]);
  }
  const wRel = alt.aniso?.weight ?? 0.5;
  let wSum = 0;
  for (let q = 0; q < nb; q++) wSum += relaxed[q] ? wRel : 1;
  const strictN = nb - relaxed.reduce((s, x) => s + x, 0);

  const makeVal = (ch: Channel): Sampler => {
    const px = pixelOf(img, ch);
    return alt.sharpen && alt.sharpen.a ? sharpened(img, px, alt.sharpen) : px;
  };
  // 点の明るさを out に読み、（重みつきの）合計を返す。画像の外に出たら -1
  const readWith = (val: Sampler, A: Float32Array, n: number, k: number, ox: number, oy: number, out: Float32Array, w?: Uint8Array): number => {
    let sum = 0;
    for (let q = 0; q < n; q++) {
      const xi = Math.round(c0[0] + ox + k * A[q * 2]);
      const yi = Math.round(c0[1] + oy + k * A[q * 2 + 1]);
      if (xi < 0 || yi < 0 || xi >= W || yi >= Hh) return -1;
      const v = val(xi, yi);
      out[q] = v;
      sum += w && w[q] ? v * wRel : v;
    }
    return sum;
  };
  const scoreWith = (val: Sampler, k: number, dx: number, dy: number): number => {
    const ox = J[0] * dx + J[1] * dy;
    const oy = J[2] * dx + J[3] * dy;
    const sb = readWith(val, bA, nb, k, ox, oy, bv, alt.aniso ? relaxed : undefined);
    if (sb < 0) return -Infinity;
    const sg = readWith(val, gA, ng, k, ox, oy, gv);
    if (sg < 0) return -Infinity;
    return sg / ng - sb / wSum;
  };
  const search = (val: Sampler) => {
    const score = (k: number, dx: number, dy: number) => scoreWith(val, k, dx, dy);
    let best = { k: 1, dx: prior[0], dy: prior[1], s: score(1, prior[0], prior[1]) };
    if (o.climb) {
      for (let n = 0; n < 6; n++) {
        const b0 = best;
        for (let dy = -0.04; dy <= 0.04 + 1e-9; dy += 0.04)
          for (let dx = -0.04; dx <= 0.04 + 1e-9; dx += 0.04) {
            if (!dx && !dy) continue;
            const x = b0.dx + dx;
            const y = b0.dy + dy;
            if (Math.abs(x - prior[0]) > o.reach + 1e-9 || Math.abs(y - prior[1]) > o.reach + 1e-9) continue;
            const sc = score(1, x, y);
            if (sc > best.s) best = { k: 1, dx: x, dy: y, s: sc };
          }
        if (best === b0) break;
      }
    } else {
      const step0 = o.step ?? 0.04;
      for (const k of scales)
        for (let dy = -o.reach; dy <= o.reach + 1e-9; dy += step0)
          for (let dx = -o.reach; dx <= o.reach + 1e-9; dx += step0) {
            const sc = score(k, prior[0] + dx, prior[1] + dy);
            if (sc > best.s) best = { k, dx: prior[0] + dx, dy: prior[1] + dy, s: sc };
          }
    }
    for (const [step, ks] of [
      [0.02, 0.04],
      [0.01, 0.02],
    ]) {
      const b0 = best;
      for (let dy = -step; dy <= step + 1e-9; dy += step)
        for (let dx = -step; dx <= step + 1e-9; dx += step) {
          if (!dx && !dy) continue;
          const sc = score(b0.k, b0.dx + dx, b0.dy + dy);
          if (sc > best.s) best = { k: b0.k, dx: b0.dx + dx, dy: b0.dy + dy, s: sc };
        }
      const b1 = best;
      for (const dk of [-ks, ks]) {
        const sc = score(b1.k + dk, b1.dx, b1.dy);
        if (sc > best.s) best = { k: b1.k + dk, dx: b1.dx, dy: b1.dy, s: sc };
      }
    }
    return best;
  };

  // 明るさの取り方を決める（"best" は R・G・B を位置合わせの点数で比べる）
  let val: Sampler;
  let best: { k: number; dx: number; dy: number; s: number };
  if (alt.channel === "best") {
    let pick: { val: Sampler; best: typeof best } | null = null;
    for (const ch of ["r", "g", "b"] as const) {
      const v = makeVal(ch);
      const b = search(v);
      if (!pick || b.s > pick.best.s) pick = { val: v, best: b };
    }
    val = pick!.val;
    best = pick!.best;
  } else {
    val = makeVal(alt.channel ?? "max");
    best = search(val);
  }
  if (!(best.s >= o.minContrast)) return null;
  scoreWith(val, best.k, best.dx, best.dy);
  const sortedG = Array.from(gv).sort((a, b) => a - b);
  let light = sortedG[Math.floor(ng * 0.5)];
  // 暗さの基準: 甘く見る線の点は使わない
  const strictB: number[] = [];
  for (let q = 0; q < nb; q++) if (!relaxed[q]) strictB.push(bv[q]);
  strictB.sort((a, b) => a - b);
  const dark = strictB[Math.floor(strictB.length * 0.25)];
  const ox = J[0] * best.dx + J[1] * best.dy;
  const oy = J[2] * best.dx + J[3] * best.dy;
  const markers = design.at.length;
  const perB = nb / markers;
  const iA = pack(innerPts);
  const iv = new Float32Array(innerPts.length);
  if (readWith(val, iA, innerPts.length, best.k, ox, oy, iv) < 0) return null;
  if (L.single) light = Math.max(light, Array.from(iv).sort((a, b) => a - b)[Math.floor(iv.length * 0.75)]);
  if (light - dark < o.minContrast) return null;
  const thr = (light + dark) / 2;
  const perI = innerPts.length / markers;
  const perStrict = strictN / markers;
  const valid: boolean[] = [];
  const bits: Float32Array[] = [];
  for (let m = 0; m < markers; m++) {
    let darkN = 0;
    let n = 0;
    for (let q = 0; q < perB; q++) {
      if (relaxed[m * perB + q]) continue;
      n++;
      if (bv[m * perB + q] < thr) darkN++;
    }
    valid.push(darkN >= n - 2 * (n / perB));
    const b = new Float32Array(9);
    for (let cellI = 0; cellI < 9; cellI++) {
      const at = m * perI + cellI * 4;
      b[cellI] = ((iv[at] + iv[at + 1] + iv[at + 2] + iv[at + 3]) / 4 - thr) / (light - dark);
    }
    bits.push(b);
  }
  if (!valid.some(Boolean)) return null;
  let code = 0;
  let nValid = 0;
  for (let k = 0; k < markers; k++) if (valid[k]) nValid++;
  for (let i = 0; i < 9; i++) {
    let sum = 0;
    for (let k = 0; k < markers; k++) if (valid[k]) sum += bits[k][i];
    const mean = sum / nValid;
    if (Math.abs(mean) < JOINT_CLEAR) return null;
    if (mean > 0) code |= 1 << i;
  }
  for (let k = 0; k < markers; k++) if (valid[k] && bits[k].some((v, i) => Math.abs(v) >= CLEAR && v > 0 !== ((code >> i) & 1) > 0)) return null;
  const hit = codeTable(scheme).get(code);
  if (!hit) return null;
  const dec = decode(scheme, hit.id);
  if (!dec) return null;
  let agree = 0;
  let total = 0;
  for (let k = 0; k < markers; k++) {
    if (!valid[k]) continue;
    for (let q = 0; q < perB; q++) {
      if (relaxed[k * perB + q]) continue;
      if (bv[k * perB + q] < thr) agree++;
    }
    total += perStrict;
    for (let i = 0; i < 9; i++) if (bits[k][i] > 0 === ((code >> i) & 1) > 0) agree++;
    total += 9;
  }
  const fit = agree / total;
  if (fit < o.minFit) return null;
  const right: Pt = ([
    [1, 0],
    [0, 1],
    [-1, 0],
    [0, -1],
  ] as Pt[])[hit.rot];
  const down: Pt = [-right[1], right[0]];
  const [cxo, cyo] = centerOffset(dec.sticker);
  if (c + cxo * right[0] + cyo * down[0] !== 1 || r + cxo * right[1] + cyo * down[1] !== 1) return null;
  // 色は元の画像の画素で（明るさの取り方に関わらず。gridReadCell と同じ点）
  const rgbSum = [0, 0, 0];
  let rgbN = 0;
  const addRgb = (x: number, y: number) => {
    const xi = Math.min(W - 1, Math.max(0, Math.round(x)));
    const yi = Math.min(Hh - 1, Math.max(0, Math.round(y)));
    const kk = (yi * W + xi) * 4;
    rgbSum[0] += img.data[kk];
    rgbSum[1] += img.data[kk + 1];
    rgbSum[2] += img.data[kk + 2];
    rgbN++;
  };
  if (L.single) {
    const iA0 = pack(L.inner);
    for (let i = 0; i < 9; i++) if ((code >> i) & 1) for (let q = 0; q < 4; q++) addRgb(c0[0] + ox + best.k * iA0[(i * 4 + q) * 2], c0[1] + oy + best.k * iA0[(i * 4 + q) * 2 + 1]);
  }
  if (!rgbN) for (let q = 0; q < ng; q++) addRgb(c0[0] + ox + best.k * gA[q * 2], c0[1] + oy + best.k * gA[q * 2 + 1]);
  const rgb: [number, number, number] = [Math.round(rgbSum[0] / rgbN), Math.round(rgbSum[1] / rgbN), Math.round(rgbSum[2] / rgbN)];
  const out: Marker[] = [];
  for (let k = 0; k < markers; k++) {
    if (!valid[k]) continue;
    const sq = L.squares[k];
    const corners: number[] = [];
    for (let i = 0; i < 4; i++) {
      const [u, v] = sq[(i + hit.rot) % 4];
      const p = applyH(H, cx + u * sticker * best.k + best.dx, cy + v * sticker * best.k + best.dy);
      corners.push(Math.round(p[0] * 10) / 10, Math.round(p[1] * 10) / 10);
    }
    let side = 0;
    for (let i = 0; i < 4; i++) side += Math.hypot(corners[((i + 1) % 4) * 2] - corners[i * 2], corners[((i + 1) % 4) * 2 + 1] - corners[i * 2 + 1]) / 4;
    const angle = (Math.atan2(corners[3] - corners[1], corners[2] - corners[0]) * 180) / Math.PI;
    let mk = 0;
    let mt = 0;
    for (let q = 0; q < perB; q++) {
      if (relaxed[k * perB + q]) continue;
      mt++;
      if (bv[k * perB + q] < thr) mk++;
    }
    for (let i = 0; i < 9; i++) if (bits[k][i] > 0 === ((code >> i) & 1) > 0) mk++;
    out.push({ id: hit.id, corners, side, angle, rgb, contrastGray: Math.round(light - dark), contrastMax: Math.round(light - dark), fit: mk / (mt + 9) });
  }
  return { cell, id: hit.id, face: dec.face, sticker: dec.sticker, fit, markers: out, offset: [best.dx, best.dy] };
}
