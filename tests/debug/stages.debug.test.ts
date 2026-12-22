// 実機の書き出しで、段階の区切り（src/cube/stages.ts）と F2L の区間ごとのペア・リザルト画面の名前になる手順を見る。
//   ST_FILES=a.mp4,b.mp4 npx vitest run -c vitest.debug.config.ts tests/debug/stages.debug.test.ts --silent=false
// ST_ROWS=1: 手ごとに、入っているペア（■）と目立たせるペアも出す
import { test } from "vitest";
import type { Solve } from "../../src/app/storage";
import { f2lPlan, slotDone, slotsFor } from "../../src/cube/f2l";
import { applyMoves, parseMoves, solvedState } from "../../src/cube/model";
import { shownTimes, solveShow } from "../../src/cube/solveShow";
import { solveStats, statsInputFromSolve, timelineBlocks } from "../../src/cube/solveStats";
import { statesOf } from "../../src/cube/stages";
import { replayMoves } from "../../src/ui/replayMoves";
import { loadExport } from "./lib/recording";

const F = "URFDLB";
test.skipIf(!process.env.ST_FILES)("段階の区切り", () => {
  for (const file of process.env.ST_FILES!.split(",")) {
    const r = loadExport(file)?.solve as unknown as Solve | undefined;
    if (!r?.moves?.length) continue;
    const input = statsInputFromSolve(r);
    const st = solveStats(input);
    const ids = input.moves.map((m) => m.move);
    const start = applyMoves(solvedState(), parseMoves(r.scramble));
    const show = solveShow({ start, moves: replayMoves(r.moves, ids), timeMs: st.end ?? 0, crossFace: st.crossFace, poses: r.motion?.poses ?? r.poses, wide: r.motion?.wide }, (st.phases ?? []).map((p) => p.to));
    const at = shownTimes(show, ids.length, st.start ?? 0, st.end ?? 0);
    const timed = { ...input, moves: input.moves.map((m, i) => ({ ...m, ...at[i] })) };
    const raw = timelineBlocks(input, st, 150, "next");
    const algs = (a: number, b: number) => show.parts.filter((p) => p.name && show.steps[p.from].from >= a && show.steps[p.to - 1].from < b).map((p) => p.name).join("・");
    const out = [`== ${file.split("/").pop()}${st.stages?.guessed ? "（OLL の終わりは見込み）" : ""}`];
    timelineBlocks(timed, solveStats(timed), 150, "next").forEach((b, i) =>
      out.push(`${b.name.padEnd(6)} ${b.phase!.from}〜${b.phase!.to} 手 ${(b.ms / 1000).toFixed(2)} 秒（計測のまま ${(raw[i].ms / 1000).toFixed(2)}） ${b.phase!.slot ? b.phase!.slot.map((f) => F[f]).join("") : algs(b.phase!.from, b.phase!.to)}`),
    );
    if (process.env.ST_ROWS) {
      const plan = f2lPlan(st.stages, ids.length);
      const slots = slotsFor(Math.max(0, st.crossFace));
      statesOf(start, ids).forEach((s, k) => out.push(`${k} ${r.moves[k - 1]?.m ?? ""} ${slots.map((x) => (slotDone(s, st.crossFace, x) ? "■" : "□")).join("")} ${plan[k]?.slot.map((f) => F[f]).join("") ?? ""}`));
    }
    console.log(out.join("\n"));
  }
});
