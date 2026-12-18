// 形の追跡（docs/roadmap.md の「追跡の作り直し」）のキューブの模型: 26 個のピース（キュービー）それぞれの向きでキューブを持つ。
// 面を中心に固定した色の状態（src/cube/model.ts の CubeState）と違い、M・E・S（真ん中の層）を回してもそのまま回し、センターの向きも持つ。
// 「キューブの座標」は、揃えたときのキューブ固定フレーム（U 上・F 手前・R 右。単位はマスの間隔、キューブの真ん中が原点、面は ±1.5）。
// 各ステッカーのマーカーの四隅の 3D の位置は、ピースの向きと、回している途中の層の角度から決まる。DOM もカメラも知らない
import { COLDIR, FACE_TURN, type Mat3, NORMAL, ROWDIR, type Vec3, apply, faceletAt, faceletGeometry, mul, transpose } from "../../cube/model";

// 回転 24 通り（キューブの対称）。0 = 回さない
export const ROT24: Mat3[] = (() => {
  const I: Mat3 = [1, 0, 0, 0, 1, 0, 0, 0, 1];
  const out: Mat3[] = [I];
  const seen = new Set([I.join()]);
  for (let i = 0; i < out.length; i++)
    for (const g of [FACE_TURN[1], FACE_TURN[0], FACE_TURN[2]]) {
      const m = mul(g, out[i]);
      if (!seen.has(m.join())) {
        seen.add(m.join());
        out.push(m);
      }
    }
  return out;
})();
const ROT_INDEX = new Map(ROT24.map((m, i) => [m.join(), i]));
export const rotIndex = (m: Mat3): number => {
  const i = ROT_INDEX.get(m.map((v) => Math.round(v) + 0).join());
  if (i === undefined) throw new Error("キューブの回転ではない");
  return i;
};
// ROT_MUL[a * 24 + b] = ROT24[a] · ROT24[b]
const ROT_MUL = new Int8Array(24 * 24);
for (let a = 0; a < 24; a++) for (let b = 0; b < 24; b++) ROT_MUL[a * 24 + b] = rotIndex(mul(ROT24[a], ROT24[b]));
export const rotMul = (a: number, b: number) => ROT_MUL[a * 24 + b];
export const rotInv = (a: number) => rotIndex(transpose(ROT24[a]));

// 軸（0 = x・1 = y・2 = z）の正の向きの面（R・U・F）を外から見て時計回りに 90° × q
export function axisQuarter(axis: number, q: number): number {
  const base = rotIndex(FACE_TURN[[1, 0, 2][axis]]);
  let r = 0;
  for (let k = 0; k < (((q % 4) + 4) % 4); k++) r = rotMul(base, r);
  return r;
}

// ピース: 揃えたときの位置（各成分 −1・0・1、真ん中を除く 26 個）
export const CUBIES: Vec3[] = [];
for (let x = -1; x <= 1; x++) for (let y = -1; y <= 1; y++) for (let z = -1; z <= 1; z++) if (x || y || z) CUBIES.push([x, y, z]);
const cubieIndex = (p: Vec3) => CUBIES.findIndex((c) => c[0] === p[0] && c[1] === p[1] && c[2] === p[2]);

// マーカーの大きさ（マスの間隔 = 1）: ステッカー 16mm を 19mm 間隔（0.84）・マーカーはステッカーの 0.84（src/aruco/design.ts の standard）
export const STICKER_SIDE = 0.84;
export const MARKER_SIDE = 0.84 * STICKER_SIDE;

// ステッカー（ID = 揃った状態の facelet 番号）ごとに: 載っているピースと、揃えたときのマーカーの四隅（印刷した左上・右上・右下・左下）と法線
export interface StickerHome {
  cubie: number;
  corners: Vec3[]; // キューブの座標
  center: Vec3;
  normal: Vec3;
}
export const STICKERS: StickerHome[] = Array.from({ length: 54 }, (_, id) => {
  const g = faceletGeometry(id);
  const f = Math.floor(id / 9);
  const n = NORMAL[f];
  const c: Vec3 = [g.pos[0] + 0.5 * n[0], g.pos[1] + 0.5 * n[1], g.pos[2] + 0.5 * n[2]];
  const h = MARKER_SIDE / 2;
  const col = COLDIR[f];
  const row = ROWDIR[f];
  const at = (a: number, b: number): Vec3 => [c[0] + h * (a * col[0] + b * row[0]), c[1] + h * (a * col[1] + b * row[1]), c[2] + h * (a * col[2] + b * row[2])];
  return { cubie: cubieIndex(g.pos), corners: [at(-1, -1), at(1, -1), at(1, 1), at(-1, 1)], center: c, normal: n };
});
// ピースごとのステッカー
export const CUBIE_STICKERS: number[][] = CUBIES.map((_, i) => STICKERS.flatMap((s, id) => (s.cubie === i ? [id] : [])));

// 形の状態: ピースごとの向き（ROT24 の番号。揃えたとき 0）。ピースの今の位置 = 向き · 揃えたときの位置
export type ShapeState = Int8Array;
export const solvedShape = (): ShapeState => new Int8Array(26);

export function cubiePos(s: ShapeState, c: number): Vec3 {
  return apply(ROT24[s[c]], CUBIES[c]);
}

// 層（軸 axis の座標が layer の 9 個のピース）を q × 90° 回す（axisQuarter の向き）
export function turnSlice(s: ShapeState, axis: number, layer: number, q: number): ShapeState {
  const out = Int8Array.from(s);
  const r = axisQuarter(axis, q);
  for (let c = 0; c < 26; c++) if (cubiePos(s, c)[axis] === layer) out[c] = rotMul(r, s[c]);
  return out;
}

// キューブ全体を回す（追跡の姿勢が持つので、ふだんは使わない）
export function turnWhole(s: ShapeState, r: number): ShapeState {
  return Int8Array.from(s, (v) => rotMul(r, v));
}

// ピース c が層（axis・layer）にいるか
export const inSlice = (s: ShapeState, c: number, axis: number, layer: number) => cubiePos(s, c)[axis] === layer;

// ステッカー id の今の四隅（キューブの座標）。回している途中の層なら、その層の角度だけ軸のまわりに回す（turn: 軸と層ごとの角度、ラジアン）
export interface SliceAngles {
  axis: number;
  angle: [number, number, number]; // 層 −1・0・1 の角度（軸の正の向きのまわりに右手で。axisQuarter の 1/4 回転は −π/2）
}
export function rotateAxis(axis: number, th: number, v: Vec3): Vec3 {
  const c = Math.cos(th);
  const s = Math.sin(th);
  if (axis === 0) return [v[0], c * v[1] - s * v[2], s * v[1] + c * v[2]];
  if (axis === 1) return [c * v[0] + s * v[2], v[1], -s * v[0] + c * v[2]];
  return [c * v[0] - s * v[1], s * v[0] + c * v[1], v[2]];
}
export function stickerCorners(s: ShapeState, id: number, turn?: SliceAngles | null): Vec3[] {
  const st = STICKERS[id];
  const R = ROT24[s[st.cubie]];
  let pts = st.corners.map((p) => apply(R, p));
  if (turn) {
    const layer = apply(R, CUBIES[st.cubie])[turn.axis];
    const th = turn.angle[layer + 1];
    if (th) pts = pts.map((p) => rotateAxis(turn.axis, th, p));
  }
  return pts;
}
// ステッカー id がいる層（軸 axis の −1・0・1）
export const stickerLayer = (s: ShapeState, id: number, axis: number) => cubiePos(s, STICKERS[id].cubie)[axis];
// ステッカー id の今の法線
export const stickerNormal = (s: ShapeState, id: number): Vec3 => apply(ROT24[s[STICKERS[id].cubie]], STICKERS[id].normal);

// 色の状態（センター固定。src/cube/model.ts の CubeState）に直す: センターを元の位置に戻す回転をかけてから、各 facelet にいるステッカーの面。
// also: その回転（形の状態のキューブの座標 → 色の状態のキューブ固定フレーム）
export function toColorState(s: ShapeState): { state: Uint8Array; frame: number } {
  // センター 6 個のうち U と F の今の向きから、全体の回転を決める（センターは剛体として動く）
  const cU = cubieIndex([0, 1, 0]);
  const cF = cubieIndex([0, 0, 1]);
  const pU = cubiePos(s, cU);
  const pF = cubiePos(s, cF);
  let frame = -1;
  for (let r = 0; r < 24; r++) {
    const a = apply(ROT24[r], pU);
    const b = apply(ROT24[r], pF);
    if (a[1] === 1 && b[2] === 1) {
      frame = r;
      break;
    }
  }
  const out = new Uint8Array(54);
  const G = ROT24[frame];
  for (let id = 0; id < 54; id++) {
    const R = mul(G, ROT24[s[STICKERS[id].cubie]]);
    const g = faceletGeometry(id);
    const f = faceletAt(apply(R, g.pos), apply(R, g.normal));
    out[f] = Math.floor(id / 9);
  }
  return { state: out, frame };
}
