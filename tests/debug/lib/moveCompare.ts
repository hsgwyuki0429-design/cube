// 手順の比べ方（層の動きの追跡の計測: motionBench・motionCompare）: 同じ面の続く手はまとめ、反対の面の 2 手は並べ替えてから比べる
import { canonicalWithIndex } from "../../../src/track/pieces/decode";

// 手順をまとめた形に（まとめた手は、どれかが推定なら推定）
export function canonicalMoves(ms: { move: number; inferred?: boolean }[]): { move: number; inferred?: boolean }[] {
  return canonicalWithIndex(ms.map((m) => m.move)).map((c) => ({ move: c.m, ...(c.idx.some((i) => ms[i]?.inferred) ? { inferred: true } : {}) }));
}

export function editDistance(a: number[], b: number[]): number {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...new Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length][b.length];
}

// 並べ合わせ（編集距離の道）で、確定の手のうち本当の手と同じでないもの
export function alignWrong(got: { move: number; inferred?: boolean }[], truth: number[]): number {
  const a = got.map((m) => m.move);
  const n = a.length;
  const m = truth.length;
  const d = Array.from({ length: n + 1 }, (_, i) => [i, ...new Array(m).fill(0)]);
  for (let j = 1; j <= m; j++) d[0][j] = j;
  for (let i = 1; i <= n; i++) for (let j = 1; j <= m; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === truth[j - 1] ? 0 : 1));
  let i = n;
  let j = m;
  let wrong = 0;
  while (i > 0 || j > 0) {
    if (i > 0 && j > 0 && d[i][j] === d[i - 1][j - 1] + (a[i - 1] === truth[j - 1] ? 0 : 1)) {
      if (a[i - 1] !== truth[j - 1] && !got[i - 1].inferred) wrong++;
      i--;
      j--;
    } else if (i > 0 && d[i][j] === d[i - 1][j] + 1) {
      if (!got[i - 1].inferred) wrong++;
      i--;
    } else j--;
  }
  return wrong;
}
