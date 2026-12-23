// スクランブル中に見失ったところから戻る（ライブ）: 案内の手順（道筋）が分かっているので、見えたステッカーの ID が道筋のどこの状態と合うかを
// 探す（src/track/engine.ts の EngineOptions.path）。道筋に合う所がなければ、道筋から数手だけ外れた状態を探す。DOM もカメラも知らない
import { type CubeState, VIEW, applyMove, moveFace } from "../cube/model";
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

export class PathFinder {
  private readonly at: { state: CubeState; ids: ArrayLike<number>; done: number }[] = [];
  /** 最後にいた所（何手目まで済んだか） */
  done = 0;

  private readonly len: number;

  constructor(path: GuidePath) {
    this.len = path.moves.length;
    let s: CubeState = Uint8Array.from(path.start);
    const add = (state: CubeState, done: number) => this.at.push({ state, ids: stickerIds(state), done });
    add(s, 0);
    path.moves.forEach((m, i) => {
      // 半回転は、半分だけ回した所も
      if (m % 3 === 1) for (const q of [0, 2]) add(applyMove(s, moveFace(m) * 3 + q), i);
      s = applyMove(s, m);
      add(s, i + 1);
    });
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
      const seen: [number, number][] = [];
      let ok = true;
      for (const f of obs.faces)
        for (let c = 0; c < 9; c++) {
          const id = f.ids?.[c] ?? -1;
          if (id < 0 || (f.idCost?.[c] ?? 1) < MIN_ID_COST) continue;
          const at = VIEW[o * 54 + f.slot * 9 + c];
          if (id % 9 !== 4) seen.push([at, id]);
          else if (at !== id) ok = false;
        }
      if (!ok || seen.length < MIN_IDS) continue;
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
