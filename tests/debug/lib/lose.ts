// マーカーを読めなくする（小さいシールの見込み。docs/history.md の「読める量はどこまで減ってよいか」）。消した後は当てはめをやり直すこと
//   "v9" = 速く動くほど読めない（1 コマ（240fps）に 9px 動く所で半分。1/4 のシールとほぼ同じ）・"v1000" = 消さない・"u0.7" = 速さに関係なく 7 割残す
// 外れやすさは、マーカーごと・60ms ごとに引く（1 枚ずつばらばらには消さない）
const STEEP = 2.7;
const HOLD_MS = 60;
const FRAME_MS = 4.17;
const SIDE = 55; // 速さは、マーカーの一辺がこの px のときに直して見る
const FAST = 8; // これより速い所を「速い所」と数える

interface LoseFrame {
  t: number;
  markers: { id: number; corners: ArrayLike<number>; side: number }[];
}
export const kept = { all: 1, fast: 1 }; // 最後に残した割合

export function lose<F extends LoseFrame>(frames: F[], mode: string, seed: number): F[] {
  const x = Number(mode.slice(1));
  const mid = (c: ArrayLike<number>) => [(c[0] + c[2] + c[4] + c[6]) / 4, (c[1] + c[3] + c[5] + c[7]) / 4];
  const speed = frames.map((f) => f.markers.map(() => 0));
  const last = new Map<number, { i: number; j: number; p: number[] }>();
  frames.forEach((f, i) =>
    f.markers.forEach((m, j) => {
      const p = mid(m.corners);
      const l = last.get(m.id);
      const dt = l ? f.t - frames[l.i].t : Infinity;
      if (l && dt < HOLD_MS) {
        const v = (Math.hypot(p[0] - l.p[0], p[1] - l.p[1]) / (dt / FRAME_MS)) * (SIDE / m.side);
        speed[i][j] = v;
        speed[l.i][l.j] = Math.max(speed[l.i][l.j], v);
      }
      last.set(m.id, { i, j, p });
    }),
  );
  const draw = (id: number, t: number) => {
    let h = Math.imul(id * 7919 + Math.floor(t / HOLD_MS + id * 0.37) * 104729 + seed * 1299709, 2654435761) >>> 0;
    h = Math.imul(h ^ (h >>> 15), 2246822519) >>> 0;
    h = Math.imul(h ^ (h >>> 13), 3266489917) >>> 0;
    return (((h ^ (h >>> 16)) >>> 0) + 0.5) / 4294967296;
  };
  const n = { all: 0, fast: 0 };
  const k = { all: 0, fast: 0 };
  const out = frames.map((f, i) => ({
    ...f,
    markers: f.markers.filter((m, j) => {
      const u = draw(m.id, f.t);
      const v = speed[i][j];
      const ok = mode[0] === "u" ? u < x : v < x * (u / (1 - u)) ** (1 / STEEP);
      n.all++;
      if (ok) k.all++;
      if (v > FAST) {
        n.fast++;
        if (ok) k.fast++;
      }
      return ok;
    }),
  }));
  kept.all = k.all / Math.max(1, n.all);
  kept.fast = k.fast / Math.max(1, n.fast);
  return out;
}
