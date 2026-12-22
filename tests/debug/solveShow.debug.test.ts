// 見せる動き（src/cube/solveShow.ts）を実機の書き出しで見る: 手順のまとまり・正面・持ち替えの数・計測した時刻からのずれ
//   SHOW_FILES=/path/a.mp4,/path/b.mp4 npx vitest run -c vitest.debug.config.ts tests/debug/solveShow.debug.test.ts --silent=false
import { test } from "vitest";
import type { Solve } from "../../src/app/storage";
import { applyMoves, moveIndex, parseMoves, solvedState } from "../../src/cube/model";
import { holdName, solveShow } from "../../src/cube/solveShow";
import { solveStats, statsInputFromSolve } from "../../src/cube/solveStats";
import { replayMoves } from "../../src/ui/replayMoves";
import { loadExport } from "./lib/recording";

test("見せる動き", () => {
  for (const file of (process.env.SHOW_FILES ?? "").split(",").filter(Boolean)) {
    const s = loadExport(file)?.solve as unknown as Solve | undefined;
    if (!s?.moves?.length) continue;
    const ids = s.moves.map((m) => moveIndex(m.m));
    const moves = replayMoves(s.moves, ids);
    const stats = solveStats(statsInputFromSolve(s));
    const show = solveShow({ start: applyMoves(solvedState(), parseMoves(s.scramble)), moves, timeMs: s.timeMs, crossFace: stats.crossFace, poses: s.motion?.poses ?? s.poses, wide: s.motion?.wide }, (stats.phases ?? []).map((p) => p.to));
    const err = show.steps.filter((x) => x.moves.length === 1).map((x) => Math.abs((x.t0 + x.t1) / 2 - (moves[x.moves[0]].s + moves[x.moves[0]].t) / 2)).sort((a, b) => a - b);
    console.log(`${file.split("/").pop()}: ${ids.length} 手・持ち替え ${show.steps.filter((x) => !x.moves.length).length}・時刻のずれ 中央 ${err[err.length >> 1].toFixed(0)} 9 割 ${err[Math.floor(err.length * 0.9)].toFixed(0)}ms`);
    for (const p of show.parts) {
      const a = show.steps.slice(p.from, p.to);
      console.log(`  ${(a[0].t0 / 1000).toFixed(2)} ${holdName(a[a.length - 1].hold1)} ${p.name && `[${p.name}] `}${a.map((x) => (x.moves.length ? x.label : `(${x.label})`)).join(" ")}`);
    }
  }
});
