// スクランブル中に見失ったところから戻る（ライブ）: 案内の手順（道筋）が分かっているので、見えたステッカーの ID が道筋のどこの状態と合うかを
// 探す（src/track/engine.ts の EngineOptions.path）。道筋に合う所がなければ、道筋から数手だけ外れた状態を探す。DOM もカメラも知らない
import { type CubeState, MOVE_SRC, NUM_MOVES, VIEW, applyMove, moveFace } from "../cube/model";
import { stickerIds } from "../cube/stickers";
import { recoverFrom } from "./recover";
import type { Observation } from "./types";

export interface GuidePath {
  start: number[];
  moves: number[];
}
export interface Located {
  state: CubeState;
  orient: number;
  done: number; // 道筋の何手目まで済んだ所か
}

const MIN_IDS = 11; // 読めたステッカー（センター以外）がこれより少なければ決めない
const MIN_ID_COST = 0.9; // 弱い読み・引き継いだ ID は使わない
const NEAR_MOVES = 3; // 道筋からこれだけの手まで外れた状態を探す（案内の戻す手と同じ: src/app/scrambleGuide.ts）

const SLIP_ODD = 2; // 違う面の手・余計な手は、最後にいた所からこれだけ遠いものとして後に回す

const keyOf = (s: CubeState) => String.fromCharCode(...s);
const same54 = (a: CubeState, b: CubeState) => a.every((c, i) => c === b[i]);

function turn(ids: Uint8Array, m: number): Uint8Array {
  const src = MOVE_SRC[m];
  const out = new Uint8Array(54);
  for (let i = 0; i < 54; i++) out[i] = ids[src[i]];
  return out;
}

// 姿勢 o のとき、読めたステッカー（センター以外）の場所と ID。センターが姿勢と合わなければ null
function seenAt(obs: Observation, o: number): [number, number][] | null {
  const seen: [number, number][] = [];
  for (const f of obs.faces)
    for (let c = 0; c < 9; c++) {
      const id = f.ids?.[c] ?? -1;
      if (id < 0 || (f.idCost?.[c] ?? 1) < MIN_ID_COST) continue;
      const at = VIEW[o * 54 + f.slot * 9 + c];
      if (id % 9 !== 4) seen.push([at, id]);
      else if (at !== id) return null;
    }
  return seen;
}

export class PathFinder {
  private readonly at: { state: CubeState; ids: ArrayLike<number>; done: number }[] = [];
  private readonly nexts = new Map<string, number>(); // 道筋の状態 → 次の手（ビット）
  /** 最後にいた所（何手目まで済んだか） */
  done = 0;

  private readonly len: number;
  private readonly start: CubeState;
  private readonly moves: number[];
  private readonly own: number; // 案内そのものの状態の数（この後ろは addSlip で足した道）

  constructor(path: GuidePath) {
    this.len = path.moves.length;
    this.start = Uint8Array.from(path.start);
    this.moves = path.moves;
    this.add(path.moves);
    this.own = this.at.length;
  }

  private add(moves: number[]): void {
    let s = this.start;
    const push = (state: CubeState, done: number) => this.at.push({ state, ids: stickerIds(state), done });
    push(s, 0);
    moves.forEach((m, i) => {
      const f = moveFace(m) * 3;
      // 終わりに着く手は入れない（着いたと早く決めると、インスペクションが早く始まる）
      const last = i === moves.length - 1;
      this.nexts.set(keyOf(s), m % 3 === 1 ? (last ? 0b101 : 0b111) << f : last ? 0 : 1 << m);
      // 半回転は、半分だけ回した所も
      if (m % 3 === 1)
        for (const q of [0, 2]) {
          const half = applyMove(s, f + q);
          push(half, i);
          if (!last) this.nexts.set(keyOf(half), 1 << (f + q));
        }
      s = applyMove(s, m);
      push(s, i + 1);
    });
  }

  /** 状態 state が道筋の上にあるとき、案内が次に回させる手（手のビット。半回転は 90° ずつでもよい）。外れていれば 0 */
  next(state: CubeState): number {
    return this.nexts.get(keyOf(state)) ?? 0;
  }

  /** 案内と違う手を 1 回だけ回した道（違う手にした・飛ばした・余計に回した）のうち、読めたステッカーが全部合う所。最後にいた所に近く、
   *  間違えやすい手（同じ面の違う向き・量、飛ばした）を先に */
  findSlip(obs: Observation, orients: number[]): (Located & { moves: number[] })[] {
    const hits: { orient: number; done: number; far: number; at: number; moves: number[] }[] = [];
    for (const o of orients) {
      const seen = seenAt(obs, o);
      if (!seen || seen.length < MIN_IDS) continue;
      // ids に続き rest を当てながら、合う所を拾う
      const walk = (ids0: Uint8Array, head: number[], rest: number[], doneAt: number, odd: number) => {
        let ids = ids0;
        for (let k = 0; ; k++) {
          if (seen.every(([at, id]) => ids[at] === id)) {
            const done = doneAt + k;
            hits.push({ orient: o, done, far: Math.abs(done - this.done) + odd, at: head.length + k, moves: [...head, ...rest] });
          }
          if (k >= rest.length) return;
          ids = turn(ids, rest[k]);
        }
      };
      let ids: Uint8Array = Uint8Array.from(stickerIds(this.start));
      for (let i = 0; i <= this.len; i++) {
        const head = this.moves.slice(0, i);
        const next = this.moves[i];
        for (let w = 0; w < NUM_MOVES; w++) {
          const t = turn(ids, w);
          const same = next !== undefined && moveFace(w) === moveFace(next);
          if (next !== undefined && w !== next) walk(t, [...head, w], this.moves.slice(i + 1), i + 1, same ? 0 : SLIP_ODD);
          if (!same) walk(t, [...head, w], this.moves.slice(i), i, SLIP_ODD);
        }
        if (next === undefined) break;
        if (i + 1 < this.len) walk(ids, head, this.moves.slice(i + 1), i + 1, 0);
        ids = turn(ids, next);
      }
    }
    hits.sort((a, b) => a.far - b.far);
    const out: (Located & { moves: number[] })[] = [];
    for (const h of hits) {
      const state = h.moves.slice(0, h.at).reduce<CubeState>((s, m) => applyMove(s, m), this.start);
      if (!out.some((x) => x.orient === h.orient && same54(x.state, state))) out.push({ state, orient: h.orient, done: h.done, moves: h.moves });
    }
    return out;
  }

  /** 違う手を回した道に決まったら、その道も戻る先に足す（前に足した道は捨てる） */
  addSlip(moves: number[]): void {
    this.at.length = this.own;
    this.add(moves);
  }

  /** 道筋の上の状態なら、最後にいた所を覚える */
  follow(state: CubeState): boolean {
    let best = -1;
    for (const p of this.at) if (p.state.every((c, i) => c === state[i]) && (best < 0 || Math.abs(p.done - this.done) < Math.abs(best - this.done))) best = p.done;
    if (best >= 0) this.done = best;
    return best >= 0;
  }

  /** 読めたステッカーが全部合う道筋の上の状態（最後にいた所に近い順） */
  find(obs: Observation, orients: number[]): Located[] {
    const out: Located[] = [];
    for (const o of orients) {
      const seen = seenAt(obs, o);
      if (!seen || seen.length < MIN_IDS) continue;
      for (const p of this.at) if (seen.every(([at, id]) => p.ids[at] === id)) out.push({ state: p.state, orient: o, done: p.done });
    }
    // 案内の終わりとその手前が両方合う（最後の手が見えていない側）なら、終わりとは決めない: 決めるとインスペクションが早く始まる
    const before = out.filter((x) => x.done < this.len);
    return (before.length ? before : out).sort((a, b) => Math.abs(a.done - this.done) - Math.abs(b.done - this.done));
  }

  /** 道筋から NEAR_MOVES 手まで外れた状態（いちばん短いものだけ。決め手がなければ空） */
  findNear(obs: Observation, orients: number[]): Located[] {
    let best = Infinity;
    let out: Located[] = [];
    for (const p of this.at) {
      const found = recoverFrom(p.state, obs, orients, { maxLen: Math.min(NEAR_MOVES, best), minIds: MIN_IDS, minIdCost: MIN_ID_COST, cap: 3000 });
      for (const r of found ?? []) {
        if (r.seq.length > best) continue;
        if (r.seq.length < best) {
          best = r.seq.length;
          out = [];
        }
        if (!out.some((x) => x.orient === r.orient && x.state.every((c, i) => c === r.state[i]))) out.push({ state: r.state, orient: r.orient, done: p.done });
      }
    }
    return out.length > 4 ? [] : out;
  }
}
