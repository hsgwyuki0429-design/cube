// ソルブ全部の当てはめたキューブ（liveFit.ts の LiveFit）を、時刻の順に並べた数の列で持つ。録画に線を重ねる（src/ui/ClipVideo.tsx）ために、
// 精密解析の Worker が処理したフレームごとに書き（src/vision/fitFeed.ts）、本体が受けて（src/app/fitTapes.ts）、動画と一緒に端末に残す（src/app/clips.ts）
import type { LiveFit } from "./liveFit";
import type { LatticeTurn } from "./lattice";

const LEN = 20; // 時刻・幅・高さ・焦点距離・R 9・t 3・軸・層・角度・held。幅 0 = 当てはまらなかったフレーム
const NEAR_MS = 400; // 止まっている間は飛ばしたフレームがあるので、これまでは前後の当てはめを使う（見失ったフレームは「なし」と書いてある）
const TURNING = 0.1; // 回っていると見る角度（rad）

type Row = Float32Array | Float64Array;

export function packFit(t: number, fit: LiveFit | null): number[] {
  if (!fit) return [t, ...new Array<number>(LEN - 1).fill(0)];
  const { pose, turn } = fit;
  return [t, fit.width, fit.height, fit.f, ...pose.R, ...pose.t, turn?.axis ?? -1, turn?.layer ?? 0, turn?.angle ?? 0, fit.held ? 1 : 0];
}

function unpack(d: Row, i: number, t: number): LiveFit | null {
  if (!d[i + 1]) return null;
  const n = Array.from(d.subarray(i, i + LEN));
  return {
    t,
    width: n[1],
    height: n[2],
    f: n[3],
    pose: { R: n.slice(4, 13), t: n.slice(13, 16) as LiveFit["pose"]["t"] },
    turn: n[16] < 0 ? null : ({ axis: n[16], layer: n[17], angle: n[18] } as LatticeTurn),
    held: n[19] > 0,
  };
}

export class FitTape {
  // zero: 外から渡す時刻 + zero = 書いてある時刻
  constructor(
    private readonly chunks: Row[] = [],
    private readonly zero = 0,
  ) {}

  /** 時刻の 0 をずらした同じ列（後から足した分も見える） */
  from(zero: number): FitTape {
    return new FitTape(this.chunks, this.zero + zero);
  }

  /** 続きを足す。解析をやり直したときの、もうある時刻の分は足さない */
  push(d: Row): void {
    const last = this.chunks.at(-1);
    const end = last ? last[last.length - LEN] : -Infinity;
    let i = 0;
    while (i < d.length && d[i] <= end) i += LEN;
    if (i < d.length) this.chunks.push(i ? d.slice(i) : d);
  }

  get frames(): number {
    return this.chunks.reduce((a, c) => a + c.length / LEN, 0);
  }

  /** t にいちばん近いフレームの当てはめ */
  at(t: number): LiveFit | null {
    const x = t + this.zero;
    let best: [Row, number] | null = null;
    let gap = NEAR_MS;
    const see = (c: Row | undefined, i: number) => {
      if (!c || i < 0 || i >= c.length) return;
      const d = Math.abs(c[i] - x);
      if (d <= gap) {
        gap = d;
        best = [c, i];
      }
    };
    // x より後に始まる最初のかたまりと、その前のかたまりの中の x の前後
    let k = 0;
    while (k < this.chunks.length && this.chunks[k][0] <= x) k++;
    see(this.chunks[k], 0);
    const c = this.chunks[k - 1];
    if (c) {
      let a = 0;
      let b = c.length / LEN;
      while (b - a > 1) {
        const m = (a + b) >> 1;
        if (c[m * LEN] <= x) a = m;
        else b = m;
      }
      see(c, (a + 1) * LEN);
      see(c, a * LEN);
    }
    if (!best) return null;
    const [row, i] = best as [Row, number];
    return unpack(row, i, row[i] - this.zero);
  }

  /** from〜to のうち、層が回っている時間がいちばん長い span ms の始まり */
  busiest(from: number, to: number, span: number): number {
    const turning: [number, number][] = []; // 時刻と、次のフレームまでの長さ
    let prev: number | null = null;
    for (const c of this.chunks)
      for (let i = 0; i < c.length; i += LEN) {
        const t = c[i] - this.zero;
        if (prev !== null) turning.push([prev, Math.min(50, t - prev)]);
        prev = t >= from && t <= to && c[i + 1] && c[i + 16] >= 0 && Math.abs(c[i + 18]) > TURNING ? t : null;
      }
    let best = from;
    let most = 0;
    for (let s = from; s + span <= to; s += 100) {
      const ms = turning.reduce((a, [t, d]) => (t >= s && t < s + span ? a + d : a), 0);
      if (ms > most) {
        most = ms;
        best = s;
      }
    }
    return best;
  }

  /** from〜to だけを、その時刻のまま 1 つの列に（端末に残す形。new FitTape([…]) で戻す） */
  cut(from: number, to: number): Float32Array {
    const out: number[] = [];
    for (const c of this.chunks)
      for (let i = 0; i < c.length; i += LEN) {
        const t = c[i] - this.zero;
        if (t >= from && t <= to) out.push(t, ...c.subarray(i + 1, i + LEN));
      }
    return Float32Array.from(out);
  }
}
