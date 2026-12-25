// 手順を 90° ごとに分けて、正解（スマートキューブ・目で読んだ正解）と時刻も含めて突き合わせる（tests/debug/cubeBench.debug.test.ts）。
// D2 と D D・同じ軸の 2 手の順番の違いは間違いに数えない。面ごとに並びの順で、時刻が tol より離れない・向きの同じものを組にする
export interface Quarter {
  face: number;
  dir: number; // 0 = 時計回り・2 = 反時計回り・1 = 180° の半分（どちら向きとも組める）
  t: number; // 回している真ん中（スマートキューブはキューブが知らせた時刻）
  i: number; // もとの手の番号
}
type TimedMove = { move: number; start: number; end: number; cubeT?: number[] };

export function quartersOf(moves: readonly TimedMove[]): Quarter[] {
  return moves.flatMap((m, i) => {
    const n = m.move % 3 === 1 ? 2 : 1;
    return Array.from({ length: n }, (_, k) => {
      const t = m.cubeT ? (m.cubeT[k] ?? m.cubeT[0]) : m.start + ((m.end - m.start) * (2 * k + 1)) / (2 * n);
      return { face: Math.floor(m.move / 3), dir: m.move % 3, t, i };
    });
  });
}

// truth の時刻 + shift と answer の時刻を比べる
export function matchQuarters(truth: readonly Quarter[], answer: readonly Quarter[], shift: number, tol = 500): [Quarter, Quarter][] {
  const pairs: [Quarter, Quarter][] = [];
  for (let f = 0; f < 6; f++) {
    const a = truth.filter((q) => q.face === f);
    const b = answer.filter((q) => q.face === f);
    const d = Array.from({ length: a.length + 1 }, () => new Float64Array(b.length + 1));
    for (let i = 1; i <= a.length; i++)
      for (let j = 1; j <= b.length; j++) {
        const [x, y] = [a[i - 1], b[j - 1]];
        const dt = Math.abs(x.t + shift - y.t);
        const ok = dt < tol && (x.dir === y.dir || x.dir === 1 || y.dir === 1);
        d[i][j] = Math.max(d[i - 1][j], d[i][j - 1], ok ? d[i - 1][j - 1] + 1 - dt / (tol * 10) : -1);
      }
    let i = a.length;
    let j = b.length;
    while (i && j) {
      if (d[i][j] === d[i - 1][j]) i--;
      else if (d[i][j] === d[i][j - 1]) j--;
      else pairs.push([a[--i], b[--j]]);
    }
  }
  return pairs;
}
export const median = (x: readonly number[]): number => (x.length ? [...x].sort((a, b) => a - b)[x.length >> 1] : Number.NaN);

// スマートキューブの正解（tests/debug/smartcubeTruth.debug.test.ts）を、90° ごとの手（回し始め・回し終わりは、キューブが知らせた時刻の前後 HALF_MS）に直す。
// 正解の start・end は「映像の読みが切り替わった範囲」で広いので、時刻まで比べる道具はこちらを使う。スマートキューブの正解でなければそのまま
const HALF_MS = 60;
export function byCubeTime<T extends TimedMove & { cubeMoves?: number[] }>(moves: readonly T[]): T[] {
  if (!moves.every((m) => m.cubeT?.length)) return [...moves];
  return moves
    .flatMap((m) => m.cubeT!.map((t, k) => ({ ...m, move: m.cubeMoves?.[k] ?? m.move, start: t - HALF_MS, end: t + HALF_MS })))
    .sort((a, b) => a.start - b.start);
}
