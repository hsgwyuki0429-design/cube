// ID なしの追従の案4（計画メモ）: ID の読めない四角に、前のフレームで同じ場所にあったマーカーの ID を引き継ぐ。
// 当てはめの答えは使わず、画像の上の位置のつながりだけで決める（四角の真ん中が前のマーカーの真ん中から辺の dist 倍以内・辺の長さの比が size 以内）。
// 引き継いだマーカーも次のフレームの「前のマーカー」になるが、続けて引き継げるのは maxAge フレームまで。DOM もカメラも知らない
import type { MarkerObs, QuadObs } from "./fit";

export interface InheritOptions {
  dist: number; // 真ん中のずれ（前のマーカーの辺の長さの倍）
  size: number; // 辺の長さの比の許し（|比 − 1|）
  maxAge: number; // 続けて引き継げるフレームの数
}
export const DEFAULT_INHERIT: InheritOptions = { dist: 0.5, size: 0.3, maxAge: 24 };

interface Held extends MarkerObs {
  age: number; // 0 = 読めた・1〜 = 続けて引き継いだフレームの数
}

const center = (c: number[]): [number, number] => [(c[0] + c[2] + c[4] + c[6]) / 4, (c[1] + c[3] + c[5] + c[7]) / 4];

export class IdInheritor {
  private prev: Held[] = [];
  inherited = 0; // 引き継いだ数（合計）
  constructor(readonly o: InheritOptions = DEFAULT_INHERIT) {}

  reset(): void {
    this.prev = [];
  }

  // 読めたマーカーと読めない四角 → 当てはめに渡すマーカー（引き継いだものを足す）と残りの四角
  step(markers: MarkerObs[], quads: QuadObs[]): { markers: MarkerObs[]; quads: QuadObs[]; inherited: number } {
    const o = this.o;
    const seen = new Set(markers.map((m) => m.id));
    const cand = this.prev.filter((p) => !seen.has(p.id) && p.age < o.maxAge).map((p) => ({ p, c: center(p.corners) }));
    const used = new Set<number>();
    const out: Held[] = markers.map((m) => ({ ...m, age: 0 }));
    const rest: QuadObs[] = [];
    let n = 0;
    for (const q of quads) {
      const cq = center(q.corners);
      let best = -1;
      let bd = Infinity;
      cand.forEach(({ p, c }, k) => {
        if (used.has(k)) return;
        const d = Math.hypot(cq[0] - c[0], cq[1] - c[1]);
        if (d > o.dist * p.side || Math.abs(q.side / p.side - 1) > o.size) return;
        if (d < bd) {
          bd = d;
          best = k;
        }
      });
      if (best < 0) {
        rest.push(q);
        continue;
      }
      used.add(best);
      const p = cand[best].p;
      // 四隅の順: 前のマーカーの四隅にいちばん近い回し方
      let br = 0;
      let be = Infinity;
      for (let r = 0; r < 4; r++) {
        let e = 0;
        for (let k = 0; k < 4; k++) {
          const j = (k + r) % 4;
          e += Math.hypot(q.corners[2 * j] - p.corners[2 * k], q.corners[2 * j + 1] - p.corners[2 * k + 1]);
        }
        if (e < be) {
          be = e;
          br = r;
        }
      }
      const corners: number[] = [];
      for (let k = 0; k < 4; k++) corners.push(q.corners[2 * ((k + br) % 4)], q.corners[2 * ((k + br) % 4) + 1]);
      out.push({ id: p.id, corners, side: q.side, age: p.age + 1 });
      n++;
    }
    this.prev = out;
    this.inherited += n;
    return { markers: out.map(({ age: _a, ...m }) => m), quads: rest, inherited: n };
  }
}
