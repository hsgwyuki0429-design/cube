// 記録の手（Solve.moves）→ 3D のリプレイ（src/cube/solveShow.ts）の手
import type { SolveMove } from "../app/storage";
import { MOVE_NAMES, relativeMove, rotateOrientation } from "../cube/model";
import type { ShowMove } from "../cube/solveShow";

// 手ごとの、カメラから見えていたキューブの向き。以前の記録（o がない）は、持ち方基準の表記 r とキューブ固定の表記 m から、
// 合う向きのうち前の手の向きにいちばん近いもの（同じなら同じ）を選ぶ（表記は自分から見た向きか、カメラから見た向き）
export function replayMoves(moves: SolveMove[], ms: number[]): ShowMove[] {
  // 回し始めがない以前の記録は、回し終わりの 150ms 前から
  let prev: number | null = null;
  return moves.map((m, i) => {
    let o: number | null = m.o ?? null;
    if (o === null) {
      const cands: number[] = [];
      for (let k = 0; k < 24; k++) for (const v of [k, rotateOrientation(k, "y", 2)]) if (MOVE_NAMES[relativeMove(ms[i], v)] === m.r && !cands.includes(k)) cands.push(k);
      o = prev !== null && cands.includes(prev) ? prev : (cands[0] ?? prev);
    }
    prev = o;
    return { move: ms[i], s: m.s ?? m.t - 150, t: m.t, orient: o };
  });
}
