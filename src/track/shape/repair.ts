// 形の追跡の直し（読めない区間だけのつじつま合わせ）: 姿勢が分かっているフレームで、ID の読めたマーカーが実際にどのマス（キューブの座標の
// 54 か所）に、どの向きで写っているかを読み（slotEvidence）、最後に確かだった形の状態から、その置き方に全部合う層の回し方のいちばん短い
// 並びを、前と後ろから広げて探す（searchTo。src/track/recover.ts と同じ探し方を、真ん中の層も回せる 27 通りの手で）。DOM もカメラも知らない
import { NORMAL, ROWDIR, COLDIR, type Vec3, apply, faceletAt, faceletGeometry } from "../../cube/model";
import { type Camera, type MarkerObs, type Pose, projectPt } from "./fit";
import { CUBIES, MARKER_SIDE, ROT24, STICKERS, type ShapeState, axisQuarter, turnSlice } from "./model";

// マス（キューブの座標の facelet 番号: 位置と法線）ごとの、マーカーの四隅（向き r = 0..3: 左上がどの角か）
const SLOT_CORNERS: Vec3[][][] = Array.from({ length: 54 }, (_, f) => {
  const g = faceletGeometry(f);
  const n = NORMAL[Math.floor(f / 9)];
  const c: Vec3 = [g.pos[0] + 0.5 * n[0], g.pos[1] + 0.5 * n[1], g.pos[2] + 0.5 * n[2]];
  const col = COLDIR[Math.floor(f / 9)];
  const row = ROWDIR[Math.floor(f / 9)];
  const h = MARKER_SIDE / 2;
  const at = (a: number, b: number): Vec3 => [c[0] + h * (a * col[0] + b * row[0]), c[1] + h * (a * col[1] + b * row[1]), c[2] + h * (a * col[2] + b * row[2])];
  const base = [at(-1, -1), at(1, -1), at(1, 1), at(-1, 1)];
  return [0, 1, 2, 3].map((r) => [0, 1, 2, 3].map((k) => base[(k + r) % 4]));
});

// ステッカー id が形の状態 s でいるマス（キューブの座標の facelet 番号）と、そのときのマーカーの向き（SLOT_CORNERS の r）
export function stickerSlot(s: ShapeState, id: number): { slot: number; rot: number } {
  const st = STICKERS[id];
  const R = ROT24[s[st.cubie]];
  const pos = apply(R, CUBIES[st.cubie]);
  const n = apply(R, st.normal);
  const slot = faceletAt(pos, n);
  // 印刷した左上の角がマスのどの角に来たか
  const tl = apply(R, st.corners[0]);
  let rot = 0;
  let bd = Infinity;
  for (let r = 0; r < 4; r++) {
    const p = SLOT_CORNERS[slot][r][0];
    const d = (p[0] - tl[0]) ** 2 + (p[1] - tl[1]) ** 2 + (p[2] - tl[2]) ** 2;
    if (d < bd) {
      bd = d;
      rot = r;
    }
  }
  return { slot, rot };
}

export interface SlotEvidence {
  id: number;
  slot: number;
  rot: number;
}

// 姿勢 pose（回していない形）で、マーカーごとにいちばんよく合うマスと向き。ずれが tol（マーカーの辺に対する割合）より大きいもの・
// 2 番目のマスとの差がはっきりしないものは入れない。同じマスに 2 枚・同じ ID が 2 か所なら両方入れない
export function slotEvidence(cam: Camera, pose: Pose, markers: MarkerObs[], tol = 0.25): SlotEvidence[] {
  const out: SlotEvidence[] = [];
  const proj = SLOT_CORNERS.map((rs) => rs[0].map((p) => projectPt(cam, pose, p)));
  for (const m of markers) {
    let best = -1;
    let br = 0;
    let bd = Infinity;
    let second = Infinity;
    for (let f = 0; f < 54; f++) {
      const P = proj[f];
      if (P.some((p) => !p)) continue;
      // 真ん中が遠ければ見ない
      const cx = (P[0]![0] + P[2]![0]) / 2;
      const cy = (P[0]![1] + P[2]![1]) / 2;
      const mx = (m.corners[0] + m.corners[4]) / 2;
      const my = (m.corners[1] + m.corners[5]) / 2;
      if ((cx - mx) ** 2 + (cy - my) ** 2 > (m.side * 1.2) ** 2) continue;
      for (let r = 0; r < 4; r++) {
        let d = 0;
        for (let k = 0; k < 4; k++) {
          const p = P[(k + r) % 4]!;
          d += (p[0] - m.corners[2 * k]) ** 2 + (p[1] - m.corners[2 * k + 1]) ** 2;
        }
        d /= 4;
        if (d < bd) {
          if (best !== f) second = Math.min(second, bd);
          bd = d;
          best = f;
          br = r;
        } else if (f !== best && d < second) second = d;
      }
    }
    const t = Math.max(3, tol * m.side);
    if (best < 0 || bd > t * t || second < bd * 4) continue;
    // 真ん中のマスの向きは ID の向き（centerOffset）とは別に、ピースの向きで決まる（センターは 4 通りとも合う）
    out.push({ id: m.id, slot: best, rot: br });
  }
  const bySlot = new Map<number, number>();
  const byId = new Map<number, number>();
  for (const e of out) {
    bySlot.set(e.slot, (bySlot.get(e.slot) ?? 0) + 1);
    byId.set(e.id, (byId.get(e.id) ?? 0) + 1);
  }
  return out.filter((e) => bySlot.get(e.slot) === 1 && byId.get(e.id) === 1);
}

// 形の状態 s が置き方に合わない数
export function evidenceMisses(s: ShapeState, ev: SlotEvidence[]): number {
  let n = 0;
  for (const e of ev) {
    const w = stickerSlot(s, e.id);
    // 位置だけ見る（センター以外は位置が合えば向きも決まる。センターのキャップの向きは実物では模型とずれる）
    if (w.slot !== e.slot) n++;
  }
  return n;
}

// 27 通りの手（軸 × 層 × 1/4・半・逆）がマスをどこへ運ぶか
export interface LayerMove {
  axis: number;
  layer: number;
  q: number;
}
export const LAYER_MOVES: LayerMove[] = [0, 1, 2].flatMap((axis) => [-1, 0, 1].flatMap((layer) => [1, 2, -1].map((q) => ({ axis, layer, q }))));
// SLOT_DEST[mv][slot]
const SLOT_DEST: Uint8Array[] = LAYER_MOVES.map(({ axis, layer, q }) => {
  const R = ROT24[axisQuarter(axis, q)];
  return Uint8Array.from({ length: 54 }, (_, f) => {
    const g = faceletGeometry(f);
    if (g.pos[axis] !== layer) return f;
    return faceletAt(apply(R, g.pos), apply(R, g.normal));
  });
});
const SLOT_SRC: Uint8Array[] = LAYER_MOVES.map((_, i) => {
  const inv = new Uint8Array(54);
  SLOT_DEST[i].forEach((d, f) => (inv[d] = f));
  return inv;
});
// 同じ軸の手は順番を入れ替えても同じ（探すときは軸の中の層の順を決めておく）
const sameAxis = (a: number, b: number) => LAYER_MOVES[a].axis === LAYER_MOVES[b].axis;
const layerOf = (a: number) => LAYER_MOVES[a].layer;

function hashOf(buf: Uint8Array, off: number, m: number): number {
  let x = 0x811c9dc5;
  let y = 0x1b873593;
  for (let i = 0; i < m; i++) {
    const v = buf[off + i];
    x = Math.imul(x ^ v, 0x01000193);
    y = Math.imul(y + v, 0x85ebca6b) ^ (y >>> 13);
  }
  return (x >>> 0) * 0x200000 + ((y >>> 0) & 0x1fffff);
}

interface Layer {
  pos: Uint8Array;
  parent: Int32Array;
  move: Int8Array;
  depth: Uint8Array;
  count: number;
  index: Map<number, number>;
}
function expand(start: Uint8Array, m: number, depth: number, cap: number, backward: boolean): Layer {
  const L: Layer = { pos: new Uint8Array(cap * m), parent: new Int32Array(cap), move: new Int8Array(cap), depth: new Uint8Array(cap), count: 1, index: new Map() };
  L.pos.set(start);
  L.parent[0] = -1;
  L.move[0] = -1;
  L.index.set(hashOf(L.pos, 0, m), 0);
  for (let i = 0; i < L.count && L.depth[i] < depth; i++) {
    const last = L.move[i];
    for (let mv = 0; mv < LAYER_MOVES.length && L.count < cap; mv++) {
      // 同じ層は続けない・同じ軸の層は層の番号の順（後ろ向きは逆）
      if (last >= 0 && sameAxis(mv, last) && (layerOf(mv) === layerOf(last) || (backward ? layerOf(mv) > layerOf(last) : layerOf(mv) < layerOf(last)))) continue;
      const D = backward ? SLOT_SRC[mv] : SLOT_DEST[mv];
      const o = L.count * m;
      for (let k = 0; k < m; k++) L.pos[o + k] = D[L.pos[i * m + k]];
      const key = hashOf(L.pos, o, m);
      if (L.index.has(key)) continue;
      L.index.set(key, L.count);
      L.parent[L.count] = i;
      L.move[L.count] = mv;
      L.depth[L.count] = L.depth[i] + 1;
      L.count++;
    }
  }
  return L;
}

// 形の状態 from から、置き方 ev に全部合ういちばん短い層の回し方（maxLen 手まで。見つからなければ null。同じ長さの並びが
// いくつもあれば最初のもの: 見えていない所の違いは後のフレームで直す）
export function searchTo(from: ShapeState, ev: SlotEvidence[], maxLen = 6, cap = 60000): { moves: LayerMove[]; state: ShapeState } | null {
  // センター以外の位置（センターは向きも見たいが、位置だけでも真ん中の層の回し方は決まる）
  const m = ev.length;
  if (!m) return null;
  const start = Uint8Array.from(ev, (e) => stickerSlot(from, e.id).slot);
  const goal = Uint8Array.from(ev, (e) => e.slot);
  const front = Math.ceil(maxLen / 2);
  const F = expand(start, m, front, cap, false);
  const B = expand(goal, m, maxLen - front, cap, true);
  let best: [number, number] | null = null;
  let bl = Infinity;
  for (let i = 0; i < F.count; i++) {
    const j = B.index.get(hashOf(F.pos, i * m, m));
    if (j === undefined) continue;
    const len = F.depth[i] + B.depth[j];
    if (len < bl) {
      bl = len;
      best = [i, j];
    }
  }
  if (!best) return null;
  const seq: number[] = [];
  for (let p = best[0]; F.parent[p] >= 0; p = F.parent[p]) seq.push(F.move[p]);
  seq.reverse();
  for (let p = best[1]; B.parent[p] >= 0; p = B.parent[p]) seq.push(B.move[p]);
  let state = from;
  const moves = seq.map((i) => LAYER_MOVES[i]);
  for (const mv of moves) state = turnSlice(state, mv.axis, mv.layer, mv.q);
  return { moves, state };
}

