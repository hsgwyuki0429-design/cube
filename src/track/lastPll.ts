// 最後の PLL が指で隠れて前後がつながらないとき、覚えた手順（PLL + 前後の AUF）でつなぐ（docs/history.md の「隠れた最後の PLL を覚えた手順でつなぐ」）。
//
// 前向きの仮説の状態が「PLL の 1 つを回せば終わりの状態になる」もののうち、その後の観測を手順の途中の状態で一番よく説明するものを選ぶ。
// ふつうの橋渡し（6 手まで）は、M を使う U パーム（センター基準で 11 手）のような手順に届かない。
import { hash53 } from "../cube/hash";
import { PLL, toCenterMoves } from "../cube/algorithms";
import { type CubeState, NUM_ORIENTATIONS, applyMove, cubeFaceAt, inverseMove, statesEqual } from "../cube/model";
import { type Hypothesis, observationCoster } from "./decoder";
import type { Observation } from "./types";

const ROTATION_COST = 1.5; // DEFAULT_DECODER.rotationCost と同じ
const MAX_MS = 6000; // 仮説が合っていた最後の観測から終わりまでがこれより長ければ、PLL 1 つとは見ない
const MAX_CANDIDATES = 48;
const MAX_MEAN_COST = 1.2; // 手順で説明した観測の矛盾の平均の上限（1 マスの矛盾が 1.5）
const LOST_COST = 3; // offline.ts と同じ: 観測の矛盾がこれ以上なら合っていない
const MIN_MOVE_MS = 30; // 1 手（センター基準）がこれより短くなる手順は、速すぎて回せない（M を使う速い U パームで 70ms ほど）
const END_OBS = 3; // 終わりのこの数の観測は、完成の状態と合っていること

export interface LastPll {
  from: Hypothesis; // PLL を回す前の前向きの仮説
  at: number; // その観測の番号
  moves: { move: number; t0: number; t: number; orient: number }[];
  cost: number;
}

// 終わりの状態 → PLL を回す前の状態（ハッシュ）ごとの手順。使うのはたいてい完成の状態だけなので 1 つだけ覚えておく
let cached: { end: CubeState; table: Map<number, { state: CubeState; seqs: number[][] }> } | null = null;
function beforePll(end: CubeState) {
  if (cached && statesEqual(cached.end, end)) return cached.table;
  const table = new Map<number, { state: CubeState; seqs: number[][] }>();
  const algs = PLL.map(toCenterMoves);
  for (let o = 0; o < NUM_ORIENTATIONS; o++) {
    const up = cubeFaceAt(o, 0) * 3;
    const aufs = [[], [up], [up + 1], [up + 2]];
    for (const alg of algs) {
      const turned = alg.map((m) => cubeFaceAt(o, Math.floor(m / 3)) * 3 + (m % 3));
      for (const pre of aufs)
        for (const post of aufs) {
          const seq = [...pre, ...turned, ...post];
          let s: CubeState = end;
          for (let i = seq.length - 1; i >= 0; i--) s = applyMove(s, inverseMove(seq[i]));
          const h = hash53(s);
          const e = table.get(h);
          if (e) e.seqs.push(seq);
          else table.set(h, { state: s, seqs: [seq] });
        }
    }
  }
  cached = { end: Uint8Array.from(end), table };
  return table;
}

// 手順 seq を回しながら、観測 obs を順に説明する一番安い置き方（どの観測の前に何手目まで進んだか・姿勢）
function explain(from: Hypothesis, seq: number[], coster: ((s: Uint8Array, o: number) => number)[], limit: number): { cost: number; step: number[]; orient: number[]; obsCost: number[] } | null {
  const states: CubeState[] = [from.state];
  for (const m of seq) states.push(applyMove(states[states.length - 1], m));
  const K = states.length;
  const O = NUM_ORIENTATIONS;
  let prev = new Float64Array(K * O).fill(Infinity);
  prev[from.orient] = 0;
  const back: Int32Array[] = [];
  const own: Float64Array[] = [];
  for (const cost of coster) {
    const cur = new Float64Array(K * O).fill(Infinity);
    const bk = new Int32Array(K * O).fill(-1);
    const oc = new Float64Array(K * O);
    // same[o]: 同じ姿勢で k 手目までに居る一番安い道（手数込み）・any: 姿勢を問わない一番安い道
    const same = new Float64Array(O).fill(Infinity);
    const sameAt = new Int32Array(O).fill(-1);
    let any = Infinity;
    let anyAt = -1;
    let least = Infinity;
    for (let k = 0; k < K; k++) {
      any += 1;
      for (let o = 0; o < O; o++) {
        const i = k * O + o;
        same[o] += 1;
        if (prev[i] <= same[o]) {
          same[o] = prev[i];
          sameAt[o] = i;
        }
        if (prev[i] <= any) {
          any = prev[i];
          anyAt = i;
        }
      }
      for (let o = 0; o < O; o++) {
        const i = k * O + o;
        const turn = any + ROTATION_COST < same[o];
        const base = turn ? any + ROTATION_COST : same[o];
        if (base >= limit) continue;
        oc[i] = cost(states[k], o);
        cur[i] = base + oc[i];
        bk[i] = turn ? anyAt : sameAt[o];
        if (cur[i] < least) least = cur[i];
      }
    }
    if (least >= limit) return null;
    back.push(bk);
    own.push(oc);
    prev = cur;
  }
  let at = -1;
  for (let i = (K - 1) * O; i < K * O; i++) if (prev[i] < limit && (at < 0 || prev[i] < prev[at])) at = i;
  if (at < 0) return null;
  const cost = prev[at];
  const step: number[] = [];
  const orient: number[] = [];
  const obsCost: number[] = [];
  for (let j = coster.length - 1; j >= 0; j--) {
    step[j] = Math.floor(at / O);
    orient[j] = at % O;
    obsCost[j] = own[j][at];
    at = back[j][at];
  }
  return { cost, step, orient, obsCost };
}

export function lastPll(F: { hyps: Hypothesis[]; offset: number }[], obs: Observation[], end: CubeState): LastPll | null {
  const N = obs.length;
  if (N < END_OBS + 1) return null;
  const table = beforePll(end);
  const fits = (k: number, seq: number[]) => obs[N - END_OBS].t - obs[k].t >= seq.length * MIN_MOVE_MS;
  // 終わりの近くで、PLL を回す前の状態にいる仮説（状態ごとに、読みと合っていた最後の観測の一番安いもの）
  const found = new Map<number, { k: number; h: Hypothesis; cost: number; seqs: number[][] }>();
  for (let k = 0; k < N - END_OBS; k++) {
    if (obs[N - 1].t - obs[k].t > MAX_MS) continue;
    for (const h of F[k].hyps) {
      if (h.obsCost >= LOST_COST) continue;
      const key = hash53(h.state);
      const e = table.get(key);
      if (!e || !statesEqual(e.state, h.state) || statesEqual(h.state, end) || !e.seqs.some((seq) => fits(k, seq))) continue;
      const was = found.get(key);
      const cost = h.cost + F[k].offset;
      if (!was || was.k < k || cost < was.cost) found.set(key, { k, h, cost, seqs: e.seqs });
    }
  }
  const candidates = [...found.values()].sort((a, b) => a.cost - b.cost).slice(0, MAX_CANDIDATES);
  const costers = new Map<number, ReturnType<typeof observationCoster>>();
  const costerAt = (k: number) => {
    let c = costers.get(k);
    if (!c) costers.set(k, (c = observationCoster(obs[k])));
    return c;
  };
  let best: LastPll | null = null;
  for (const { k, h, cost, seqs } of candidates) {
    const rest = Array.from({ length: N - 1 - k }, (_, i) => costerAt(k + 1 + i));
    for (const seq of seqs) {
      if (!fits(k, seq)) continue;
      const e = explain(h, seq, rest, best ? best.cost - cost : Infinity);
      if (!e) continue;
      if (e.obsCost.reduce((a, b) => a + b, 0) > MAX_MEAN_COST * rest.length) continue;
      if (e.obsCost.slice(-END_OBS).some((c, i) => c >= LOST_COST || e.step[rest.length - END_OBS + i] !== seq.length)) continue;
      const moves: LastPll["moves"] = [];
      let done = 0;
      for (let j = 0; j < rest.length; j++) {
        const n = e.step[j] - done;
        const a = obs[k + j].t;
        const b = obs[k + j + 1].t;
        for (let i = 0; i < n; i++) moves.push({ move: seq[done + i], t0: a + ((b - a) * i) / n, t: a + ((b - a) * (i + 1)) / n, orient: e.orient[j] });
        done = e.step[j];
      }
      best = { from: h, at: k, moves, cost: cost + e.cost };
    }
  }
  return best;
}
