// 層の動きから手順を組み立てる（つじつま合わせ）。240fps 前提の新しい設計の中心（docs/history.md の「層の動きを直接測る」）。
//
// 今までの解き直し（decoder.ts のビームサーチ）は、観測と観測の間に 0〜4 手をどの面からも当てはめて探していた。ここでは手は
// 測った層の動き（segment.ts の LayerMotion）から立てる: 動いた層（カメラの面）・向き・量は測ってあるので、仮説ごとに
// 「その姿勢でカメラのその面にある面」を回すだけ。探すのは、測れなかった所のつじつま合わせだけ:
//   - 測った動きの読み違い（量の違い・動いていない）: 別の量・動きなしも小さい候補にする
//   - 測れなかった手（見えない面・指で隠れた層）: 止まっている間の読み（ステッカーの ID）と合わなくなる仮説には、見えていなかった層の
//     手を足す（足した手は推定）
//   - キューブ全体の持ち替え: 止まっている間の読みから姿勢を決める（持ち替えは小さいコスト）
// 止まっている間（どの層の動きも測っていない）のフレームのステッカーの ID で、仮説（状態 + 姿勢）を照らす。DOM もカメラも知らない
import { hashState } from "../../cube/hash";
import { type CubeState, NORMAL, NUM_ORIENTATIONS, ORIENTATIONS, VIEW, applyMove, cubeFaceAt, faceletGeometry, statesEqual } from "../../cube/model";
import { stickerIds } from "../../cube/stickers";
import type { DecodedMove } from "../types";
import type { LayerMotion, MotionFrame } from "./types";

export interface MotionDecodeOptions {
  beamWidth: number;
  idCost: number; // 読んだステッカーが仮説と合わない 1 枚あたり
  frameCap: number; // 1 フレームで数える食い違いの上限（読み違いの多いフレームに引きずられない）
  altCost: number; // 測った動きを別の量として取る（確かな動き）
  altCostUnsure: number; // 同じ（量が確かでない動き）
  skipCost: number; // 測った動きを手にしない（確かな動き）
  skipCostUnsure: number;
  wobbleMoveCost: number; // 戻した・揺れただけの動きを 1/4 回転として取る
  hiddenCost: number; // 測れなかった層（側面が読めない）の手を足す
  unseenCost: number; // 側面が読めていたのに動きを測れなかった層の手を足す
  checkFrames: number; // 止まっている間 1 つあたりに照らすフレームの数
  restPadMs: number; // 動きの前後のこの時間は止まっているとみなさない
  minReads: number; // 照らすフレームに要る、読めたステッカーの数
  sideReads: number; // 層の側面のマスがこれだけ読めていれば「側面が読めた」
  maxHidden: number; // 1 つの隙間に足す手の数の上限
  targetCost: number; // 終わりの状態（完成）に届かない仮説に足すコスト
  finishDepth: number; // 終わりに届かない仮説に、最後に足してよい手の数
  meet: boolean; // 終わりの状態から時刻を遡る通しもして、同じ照らすフレームでつなぐ
  partialChecks: number; // 測った動きの間（回している途中）にも、回している層のマス以外で照らすフレームの数（動き 1 つあたり）
}

export const DEFAULT_MOTION_DECODE: MotionDecodeOptions = {
  beamWidth: 256,
  idCost: 0.7,
  frameCap: 6,
  altCost: 1.6,
  altCostUnsure: 0.6,
  skipCost: 2.2,
  skipCostUnsure: 1,
  wobbleMoveCost: 1.5,
  hiddenCost: 1,
  unseenCost: 2.5,
  checkFrames: 3,
  restPadMs: 10,
  minReads: 3,
  sideReads: 2,
  maxHidden: 2,
  targetCost: 40,
  finishDepth: 3,
  meet: true,
  partialChecks: 2,
};

// 持ち替え（姿勢 a → b）のコスト: カメラの縦の軸（y）・横の軸（x）のまわりの 90° は軽く、カメラの向きの軸（z）・180°・組み合わせは重い
const ROT_COST = (() => {
  const t = new Float32Array(NUM_ORIENTATIONS * NUM_ORIENTATIONS);
  for (let a = 0; a < NUM_ORIENTATIONS; a++)
    for (let b = 0; b < NUM_ORIENTATIONS; b++) {
      if (a === b) continue;
      const A = ORIENTATIONS[a];
      const B = ORIENTATIONS[b];
      // 相対の回転 B · Aᵀ（カメラフレーム）の対角
      const rel = (i: number, j: number) => B[i * 3] * A[j * 3] + B[i * 3 + 1] * A[j * 3 + 1] + B[i * 3 + 2] * A[j * 3 + 2];
      const tr = rel(0, 0) + rel(1, 1) + rel(2, 2);
      let c = 1.5;
      if (tr === 1) {
        // 90°: 動かない軸
        if (rel(1, 1) === 1) c = 0.5;
        else if (rel(0, 0) === 1) c = 0.7;
        else c = 1.2;
      } else if (tr === -1) c = 1.3; // 180°
      t[a * NUM_ORIENTATIONS + b] = c;
    }
  return t;
})();

// ORIENT_AT[(slot * 9 + cell) * 54 + facelet] = カメラの面 slot のマス cell に facelet が見える姿勢（センター以外は 1 つ）
const ORIENT_AT = (() => {
  const t = new Int8Array(54 * 54).fill(-1);
  for (let o = 0; o < NUM_ORIENTATIONS; o++) for (let slot = 0; slot < 6; slot++) for (let cell = 0; cell < 9; cell++) if (cell !== 4) t[(slot * 9 + cell) * 54 + VIEW[(o * 6 + slot) * 9 + cell]] = o;
  return t;
})();

// カメラの面 a のマスのうち、隣の面 s の層に入るマス（カメラフレームで: 姿勢 0 の VIEW はカメラフレームそのもの）
const SIDE_CELLS: number[][][] = Array.from({ length: 6 }, (_, a) =>
  Array.from({ length: 6 }, (_, s) => {
    if (s === a || s === (a + 3) % 6) return [];
    const out: number[] = [];
    for (let cell = 0; cell < 9; cell++) {
      const g = faceletGeometry(VIEW[a * 9 + cell]);
      const n = NORMAL[s];
      if (g.pos[0] * n[0] + g.pos[1] * n[1] + g.pos[2] * n[2] === 1) out.push(cell);
    }
    return out;
  }),
);

interface Node {
  move: number;
  t0: number;
  t: number;
  orient: number;
  kind: "measured" | "alt" | "inserted";
  motion: number; // 測った動きの番号（足した手は -1）
  prev: Node | null;
}

interface Hyp {
  state: CubeState;
  orient: number; // -1 = まだ決まっていない
  cost: number;
  tail: Node | null;
  check?: number; // 最後に照らしたフレームの食い違いのコスト（前向きと後ろ向きをつなぐとき、そのフレームを 2 回数えない）
  batchSeen?: boolean; // 足している途中の隙間で、側面が読めていた層の手をもう足した
  pos?: Int8Array; // ステッカーの ID → いまある facelet（照らすときに作る）
  ids?: Int16Array; // facelet → ステッカーの ID
}

// skip: 回している途中の層（カメラの面）。その層のマスは照らさない（回している途中のフレームも、ほかのマスは止まっている）
type Event = { kind: "check"; t: number; frame: MotionFrame; skip?: number[] } | { kind: "motion"; t: number; m: LayerMotion; index: number };

// フレームの面 f のマス cell を照らすか（回している途中の層のマスは照らさない）
function usable(fslot: number, cell: number, skip: readonly number[] | undefined): boolean {
  if (!skip) return true;
  for (const s of skip) {
    if (s === fslot) return false;
    if (SIDE_CELLS[fslot][s].includes(cell)) return false;
  }
  return true;
}

export interface MotionDecodeResult {
  moves: (DecodedMove & { motion: number; start: number; end: number })[];
  reachedEnd: boolean;
  cost: number;
  checks: number; // 照らしたフレームの数
  motions: number; // 使った測った動きの数
  stats: { measured: number; alt: number; skipped: number; inserted: number };
}

function lookups(h: Hyp): void {
  if (h.ids) return;
  const ids = stickerIds(h.state);
  const pos = new Int8Array(54);
  for (let f = 0; f < 54; f++) if (ids[f] >= 0) pos[ids[f]] = f;
  h.ids = ids;
  h.pos = pos;
}

// フレームの読みで仮説を照らす: いちばん合う姿勢と、合わないステッカーの数
function scoreFrame(h: Hyp, fr: MotionFrame, skip?: readonly number[]): { orient: number; bad: number; reads: number } {
  lookups(h);
  const votes = new Float32Array(NUM_ORIENTATIONS);
  let reads = 0;
  for (const f of fr.faces) {
    if (f.layer) continue;
    for (let cell = 0; cell < 9; cell++) {
      const id = f.ids[cell];
      if (id < 0 || !usable(f.slot, cell, skip)) continue;
      reads++;
      if (cell === 4) {
        const face = Math.floor(id / 9);
        for (let k = 0; k < NUM_ORIENTATIONS; k++) if (cubeFaceAt(k, f.slot) === face) votes[k] += 0.5;
      } else {
        const k = ORIENT_AT[(f.slot * 9 + cell) * 54 + h.pos![id]];
        if (k >= 0) votes[k] += 1;
      }
    }
  }
  if (!reads) return { orient: h.orient, bad: 0, reads: 0 };
  let best = h.orient >= 0 ? h.orient : 0;
  for (let k = 0; k < NUM_ORIENTATIONS; k++) if (votes[k] > votes[best] + 1e-6) best = k;
  let bad = 0;
  for (const f of fr.faces) {
    if (f.layer) continue;
    for (let cell = 0; cell < 9; cell++) {
      const id = f.ids[cell];
      if (id < 0 || !usable(f.slot, cell, skip)) continue;
      if (cell === 4) {
        if (cubeFaceAt(best, f.slot) !== Math.floor(id / 9)) bad++;
      } else if (h.ids![VIEW[(best * 6 + f.slot) * 9 + cell]] !== id) bad++;
    }
  }
  return { orient: best, bad, reads };
}

// フレームで側面が読めた層（カメラの面）のビット
function sideMask(fr: MotionFrame, o: MotionDecodeOptions, skip?: readonly number[]): number {
  let mask = 0;
  for (let s = 0; s < 6; s++)
    for (const f of fr.faces) {
      const cells = SIDE_CELLS[f.slot][s];
      if (!cells.length) continue;
      let n = 0;
      for (const c of cells) if (f.ids[c] >= 0 && usable(f.slot, c, skip)) n++;
      if (n >= o.sideReads) {
        mask |= 1 << s;
        break;
      }
    }
  return mask;
}

const keyOf = (h: Hyp) => {
  const [a, b] = hashState(h.state);
  return `${a}:${b}:${h.orient}`;
};

function prune(hs: Hyp[], width: number): Hyp[] {
  const by = new Map<string, Hyp>();
  for (const h of hs) {
    const k = keyOf(h);
    const e = by.get(k);
    if (!e || h.cost < e.cost) by.set(k, h);
  }
  return [...by.values()].sort((a, b) => a.cost - b.cost).slice(0, width);
}

// 測った動きの手: カメラの面 slot の層を、法線のまわりに反時計回り quarters 回（1/4 単位）
function moveOf(face: number, quarters: number): number {
  const q = ((quarters % 4) + 4) % 4; // 1 = 反時計回り、2 = 半回転、3 = 時計回り
  return face * 3 + (q === 3 ? 0 : q === 2 ? 1 : 2);
}

// 足した手（測れなかった手）の時刻を詰める: 前の手の回し終わりから、その手が要った所までのフレームで、回す前の状態の方がよく合う
// 最後のフレーム〜回した後の状態の方がよく合う最初のフレーム。層が見えなければ詰まらない（前の手の回し終わり〜要った所のまま）
function narrowInserted(frames: readonly MotionFrame[], list: Node[], start: CubeState, busy: (t: number) => boolean, o: MotionDecodeOptions): void {
  let state: CubeState = start;
  let fi = 0;
  for (let k = 0; k < list.length; k++) {
    const n = list[k];
    const after = applyMove(state, n.move);
    if (n.kind === "inserted") {
      // 前の手の回し終わり〜次の測った手の回し始め（足した場所は、層が見えない間ならどこでも同じコストなので早すぎることがある）
      const lo = k > 0 ? list[k - 1].t : Number.NEGATIVE_INFINITY;
      let hi = Number.POSITIVE_INFINITY;
      for (let j = k + 1; j < list.length; j++)
        if (list[j].kind !== "inserted") {
          hi = list[j].t0;
          break;
        }
      while (fi < frames.length && frames[fi].t <= lo) fi++;
      const hb: Hyp = { state, orient: n.orient, cost: 0, tail: null };
      const ha: Hyp = { state: after, orient: n.orient, cost: 0, tail: null };
      let tb = Number.NaN;
      let ta = Number.NaN;
      for (let j = fi; j < frames.length && frames[j].t <= hi; j++) {
        const fr = frames[j];
        if (busy(fr.t)) continue;
        const b = scoreFrame(hb, fr);
        if (b.reads < o.minReads) continue;
        const a = scoreFrame(ha, fr);
        if (b.bad < a.bad) {
          tb = fr.t;
          ta = Number.NaN;
        } else if (a.bad < b.bad && Number.isNaN(ta)) ta = fr.t;
      }
      if (!Number.isNaN(tb)) n.t0 = tb;
      else if (Number.isFinite(lo)) n.t0 = lo;
      if (!Number.isNaN(ta) && ta > n.t0) n.t = ta;
      else n.t = Math.max(n.t, n.t0);
    }
    state = after;
  }
}

export function decodeMotions(frames: readonly MotionFrame[], motions: readonly LayerMotion[], start: CubeState, target: CubeState | null, opts: Partial<MotionDecodeOptions> = {}, startOrient = -1): MotionDecodeResult {
  const o = { ...DEFAULT_MOTION_DECODE, ...opts };
  // 止まっている間のフレーム（どの動きにもかからない）を、動きの間ごとに数枚だけ照らす
  const busy = (t: number) => motions.some((m) => t >= m.start - o.restPadMs && t <= m.end + o.restPadMs);
  const order = motions.map((m, index) => ({ m, index })).sort((a, b) => a.m.start - b.m.start);
  const events: Event[] = [];
  let mi = 0;
  let group: MotionFrame[] = [];
  const flush = () => {
    if (!group.length) return;
    const parts = Math.min(o.checkFrames, group.length);
    const t0 = group[0].t;
    const t1 = group[group.length - 1].t;
    for (let p = 0; p < parts; p++) {
      const a = t0 + ((t1 - t0) * p) / parts;
      const b = t0 + ((t1 - t0) * (p + 1)) / parts;
      let best: MotionFrame | null = null;
      let bestN = -1;
      for (const f of group) {
        if (f.t < a || (p < parts - 1 ? f.t >= b : f.t > b)) continue;
        const n = f.faces.reduce((s, x) => s + (x.layer ? 0 : x.ids.filter((v) => v >= 0).length), 0);
        if (n > bestN) {
          bestN = n;
          best = f;
        }
      }
      if (best && bestN >= o.minReads) events.push({ kind: "check", t: best.t, frame: best });
    }
    group = [];
  };
  // 回している途中のフレーム: 動きごとに、回している層のマス以外がいちばん多く読めたものを partialChecks 枚まで
  const usableReads = (f: MotionFrame, skip: readonly number[]) => f.faces.reduce((n, x) => n + (x.layer ? 0 : x.ids.filter((v, c) => v >= 0 && usable(x.slot, c, skip)).length), 0);
  const partial: Event[] = [];
  if (o.partialChecks > 0)
    for (const { m } of order) {
      if (m.quarters === 0) continue;
      const inside = frames.filter((f) => f.t > m.start && f.t < m.end);
      const parts = Math.min(o.partialChecks, inside.length);
      for (let p = 0; p < parts; p++) {
        const a = m.start + ((m.end - m.start) * p) / parts;
        const b = m.start + ((m.end - m.start) * (p + 1)) / parts;
        let best: MotionFrame | null = null;
        let bestN = -1;
        let bestSkip: number[] = [];
        for (const f of inside) {
          if (f.t <= a || f.t > b) continue;
          // このフレームで回している層（ほかの動きも重なっていれば全部）
          const skip = motions.filter((x) => x.quarters !== 0 && f.t >= x.start - o.restPadMs && f.t <= x.end + o.restPadMs).map((x) => x.slot);
          const n = usableReads(f, skip);
          if (n > bestN) {
            bestN = n;
            best = f;
            bestSkip = skip;
          }
        }
        if (best && bestN >= o.minReads) partial.push({ kind: "check", t: best.t, frame: best, skip: bestSkip });
      }
    }
  for (const f of frames) {
    while (mi < order.length && order[mi].m.start <= f.t) {
      flush();
      events.push({ kind: "motion", t: order[mi].m.start, m: order[mi].m, index: order[mi].index });
      mi++;
    }
    if (!busy(f.t)) group.push(f);
    else flush();
  }
  flush();
  while (mi < order.length) {
    events.push({ kind: "motion", t: order[mi].m.start, m: order[mi].m, index: order[mi].index });
    mi++;
  }
  // 時刻の順に（同じ時刻なら動きが先）
  if (partial.length) {
    events.push(...partial);
    events.sort((x, y) => x.t - y.t || (x.kind === "motion" ? -1 : 0) - (y.kind === "motion" ? -1 : 0));
  }
  const fwd = runPass(events, start, startOrient, 1, o, true);
  // 終わりの状態（完成）: 前向きの最良に見えなかった手を足して届かせる（finishDepth 手まで）。後ろ向き（終わりの状態から時刻を遡る）の
  // 仮説と同じ照らすフレームで同じ状態・姿勢になる所でもつなぐ（meet）。いちばん安いものにする
  let bestList: Node[] = [];
  let bestCost = Number.POSITIVE_INFINITY;
  let reachedEnd = !target;
  if (!target) {
    const h = fwd.beam[0];
    if (h) {
      bestList = listOf(h.tail);
      bestCost = h.cost;
    }
  } else {
    for (const h of fwd.beam) {
      const f = finish(h, target, fwd.lastT, o);
      if (f && f.cost < bestCost) {
        bestCost = f.cost;
        bestList = listOf(f.tail);
        reachedEnd = true;
      }
    }
    if (o.meet) {
      const back = runPass(events, target, -1, -1, o, true);
      for (let c = 0; c < fwd.snaps.length; c++) {
        const F = fwd.snaps[c];
        const B = back.snaps[c];
        if (!F?.length || !B?.length) continue;
        const byKey = new Map<string, Hyp>();
        for (const b of B) {
          const k = keyOf(b);
          const e = byKey.get(k);
          if (!e || b.cost < e.cost) byKey.set(k, b);
        }
        for (const f of F) {
          const b = byKey.get(keyOf(f));
          if (!b) continue;
          const cost = f.cost + b.cost - (f.check ?? 0);
          if (cost < bestCost - 1e-9) {
            bestCost = cost;
            bestList = [...listOf(f.tail), ...backList(b.tail)];
            reachedEnd = true;
          }
        }
      }
    }
    if (!reachedEnd && fwd.beam[0]) {
      bestList = listOf(fwd.beam[0].tail);
      bestCost = fwd.beam[0].cost + o.targetCost;
    }
  }
  const list = bestList.map((n) => ({ ...n }));
  narrowInserted(frames, list, start, busy, o);
  const stats = { measured: 0, alt: 0, skipped: 0, inserted: 0 };
  for (const n of list) stats[n.kind]++;
  const usedMotions = new Set(list.filter((n) => n.motion >= 0).map((n) => n.motion));
  stats.skipped = motions.filter((m, i) => m.quarters !== 0 && !usedMotions.has(i)).length;
  return {
    moves: list.map((n) => ({ move: n.move, t0: n.t0, t: n.t, orient: n.orient, start: n.t0, end: n.t, motion: n.motion, ...(n.kind !== "measured" ? { inferred: true } : {}) })),
    reachedEnd,
    cost: bestCost,
    checks: fwd.checks,
    motions: usedMotions.size,
    stats,
  };
}

const inverse = (m: number) => Math.floor(m / 3) * 3 + (2 - (m % 3));

// 前向きの道（tail から prev へたどると時刻を遡る）を時刻の順に
function listOf(tail: Node | null): Node[] {
  const out: Node[] = [];
  for (let n = tail; n; n = n.prev) out.push(n);
  return out.reverse();
}
// 後ろ向きの道（tail がいちばん早い手、prev へたどると時刻が進む）を時刻の順に
function backList(tail: Node | null): Node[] {
  const out: Node[] = [];
  for (let n = tail; n; n = n.prev) out.push(n);
  return out;
}

// 終わりに届かない仮説に、見えなかった手を finishDepth 手まで足して届かせる
function finish(h: Hyp, target: CubeState, lastT: number, o: MotionDecodeOptions): Hyp | null {
  if (statesEqual(h.state, target)) return h;
  let layer: Hyp[] = [h];
  for (let d = 0; d < o.finishDepth; d++) {
    const nx: Hyp[] = [];
    for (const x of layer)
      for (let mv = 0; mv < 18; mv++) {
        if (x.tail && x.tail.kind === "inserted" && x !== h && Math.floor(x.tail.move / 3) === Math.floor(mv / 3)) continue;
        const y: Hyp = { state: applyMove(x.state, mv), orient: x.orient, cost: x.cost + o.hiddenCost, tail: { move: mv, t0: lastT, t: lastT, orient: x.orient, kind: "inserted", motion: -1, prev: x.tail } };
        if (statesEqual(y.state, target)) return y;
        nx.push(y);
      }
    layer = nx;
  }
  return null;
}

// 1 回の通し: dir = 1 は始まりの状態から時刻の順に、-1 は終わりの状態から時刻を遡る（手は逆に当て、道は時刻の順に作る）。
// snaps[c] = c 番目の照らすフレーム（時刻の順の番号）を照らした後の仮説（後ろ向きは、そのフレームより後の手まで当てたもの）
function runPass(events: readonly Event[], init: CubeState, initOrient: number, dir: 1 | -1, o: MotionDecodeOptions, snaps: boolean): { beam: Hyp[]; snaps: Hyp[][]; checks: number; lastT: number } {
  const nChecks = events.filter((e) => e.kind === "check").length;
  const out: Hyp[][] = [];
  let beam: Hyp[] = [{ state: new Uint8Array(init), orient: initOrient, cost: 0, tail: null }];
  let lastMask = 0;
  let lastT = dir > 0 ? (events[0]?.t ?? 0) : (events[events.length - 1]?.t ?? 0);
  let checks = 0;
  // 手を当てる（後ろ向きは逆の手を当て、道は時刻の早い方へ伸ばす）
  const step = (h: Hyp, move: number, cost: number, node: Omit<Node, "prev">): Hyp => ({ state: applyMove(h.state, dir > 0 ? move : inverse(move)), orient: h.orient, cost: h.cost + cost, tail: { ...node, prev: h.tail } });
  const insert = (hs: Hyp[], visible: number, ta: number, tb: number, deny?: readonly number[]): Hyp[] => {
    // 見えていなかった層の手を 0〜maxHidden 手足す（姿勢が決まった仮説だけ）。側面が読めていた層は 1 つの隙間に 1 手だけ・重いコスト。
    // deny: 回している途中の層（測った手そのもの）には足さない
    const t0 = Math.min(ta, tb);
    const t1 = Math.max(ta, tb);
    const res: Hyp[] = [...hs];
    let layer = hs;
    for (let d = 0; d < o.maxHidden; d++) {
      const next: Hyp[] = [];
      for (const h of layer) {
        if (h.orient < 0) continue;
        const last = h.tail && h.tail.kind === "inserted" && d > 0 ? Math.floor(h.tail.move / 3) : -1;
        for (let s = 0; s < 6; s++) {
          if (deny?.includes(s)) continue;
          const seen = (visible >> s) & 1;
          if (seen && d > 0 && h.batchSeen) continue;
          const face = cubeFaceAt(h.orient, s);
          if (face === last) continue;
          const c = seen ? o.unseenCost : o.hiddenCost;
          for (let k = 0; k < 3; k++) {
            const y = step(h, face * 3 + k, c, { move: face * 3 + k, t0, t: t1, orient: h.orient, kind: "inserted", motion: -1 });
            y.batchSeen = !!seen || (d > 0 && !!h.batchSeen);
            next.push(y);
          }
        }
      }
      for (const x of next) res.push(x);
      layer = next;
    }
    return res;
  };
  const n = events.length;
  for (let i = 0; i < n; i++) {
    const ev = events[dir > 0 ? i : n - 1 - i];
    if (ev.kind === "check") {
      const fr = ev.frame;
      const mask = sideMask(fr, o, ev.skip);
      // この隙間で足してよい手: 前の照らすフレームとこのフレームの両方で側面が読めた層は「見えていた」
      const visible = mask & lastMask;
      const cand = prune(insert(beam, visible, lastT, fr.t, ev.skip), o.beamWidth * 4);
      for (const h of cand) {
        const r = scoreFrame(h, fr, ev.skip);
        h.check = 0;
        if (!r.reads) continue;
        const c = Math.min(r.bad, o.frameCap) * o.idCost;
        h.cost += c;
        h.check = c;
        if (h.orient >= 0 && r.orient !== h.orient) h.cost += ROT_COST[h.orient * NUM_ORIENTATIONS + r.orient];
        h.orient = r.orient;
      }
      beam = prune(cand, o.beamWidth);
      if (snaps) out[dir > 0 ? checks : nChecks - 1 - checks] = beam;
      lastMask = mask;
      lastT = fr.t;
      checks++;
    } else {
      const m = ev.m;
      const next: Hyp[] = [];
      // 測った動きの前（後ろ向きは後）にも、見えていなかった層の手を足せる
      const tm = dir > 0 ? m.start : m.end;
      const pre = insert(beam, lastMask, lastT, tm);
      for (const h of prune(pre, o.beamWidth * 2)) {
        if (h.orient < 0) {
          next.push(h);
          continue;
        }
        const face = cubeFaceAt(h.orient, m.slot);
        const node = (move: number, kind: Node["kind"]): Omit<Node, "prev"> => ({ move, t0: m.start, t: m.end, orient: h.orient, kind, motion: ev.index });
        if (m.quarters === 0) {
          // 戻した・揺れただけ: 手にしないのが本命。1/4 回転として取るのも候補
          next.push({ ...h, ids: undefined, pos: undefined });
          for (const q of [1, -1]) {
            const mv = moveOf(face, q);
            next.push(step(h, mv, o.wobbleMoveCost, node(mv, "alt")));
          }
          continue;
        }
        const mv = moveOf(face, m.quarters);
        next.push(step(h, mv, 0, node(mv, "measured")));
        for (const q of [1, 2, -1]) {
          if ((((q - m.quarters) % 4) + 4) % 4 === 0) continue;
          const alt = moveOf(face, q);
          next.push(step(h, alt, m.sure ? o.altCost : o.altCostUnsure, node(alt, "alt")));
        }
        next.push({ ...h, cost: h.cost + (m.sure ? o.skipCost : o.skipCostUnsure), ids: undefined, pos: undefined });
      }
      beam = prune(next, o.beamWidth);
      lastT = dir > 0 ? m.end : m.start;
    }
  }
  return { beam, snaps: out, checks, lastT };
}
