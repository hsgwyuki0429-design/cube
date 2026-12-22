// 「見やすい向き」（src/cube/easyView.ts）で、追っているピースが見えている時間の割合と見る場所の動く量を、「手順の向き」と比べる。
//   EV_FILES=a.mp4,b.mp4 npx vitest run -c vitest.debug.config.ts tests/debug/easyView.debug.test.ts --silent=false（EV_SLOW=4: 速さ）
import { test } from "vitest";
import type { Solve } from "../../src/app/storage";
import { EASY_STEP, easyEyes, easyPace, easyPath, facing, trackedPieces } from "../../src/cube/easyView";
import { f2lPlan } from "../../src/cube/f2l";
import { type Mat3, ORIENTATIONS, applyMoves, moveAmount, moveFace, parseMoves, solvedState } from "../../src/cube/model";
import { showAt, solveShow } from "../../src/cube/solveShow";
import { solveStats, statsInputFromSolve } from "../../src/cube/solveStats";
import { statesOf } from "../../src/cube/stages";
import { replayMoves } from "../../src/ui/replayMoves";
import { loadExport } from "./lib/recording";

const RAD = Math.PI / 180;
const mat = ([x, y, z, w]: number[]): Mat3 => [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w), 2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w), 2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)];
test.skipIf(!process.env.EV_FILES)("見やすい向き", () => {
  for (const file of process.env.EV_FILES!.split(",")) {
    const r = loadExport(file)?.solve as unknown as Solve | undefined;
    if (!r?.moves?.length) continue;
    const input = statsInputFromSolve(r);
    const st = solveStats(input);
    const ids = input.moves.map((m) => m.move);
    const start = applyMoves(solvedState(), parseMoves(r.scramble));
    const show = solveShow({ start, moves: replayMoves(r.moves, ids), timeMs: st.end ?? 0, crossFace: st.crossFace, poses: r.motion?.poses ?? r.poses, wide: r.motion?.wide }, (st.phases ?? []).map((p) => p.to));
    const states = statesOf(start, ids);
    const plan = f2lPlan(st.stages, ids.length);
    const cross = st.stages?.cross ?? 0;
    const pace = easyPace(show, Number(process.env.EV_SLOW ?? 4));
    const T0 = performance.now();
    const keys = easyEyes({ show, states, moves: ids, face: st.crossFace, cross, plan, pace });
    const path = easyPath(keys, pace, st.end ?? 0).map(mat);
    const ms = performance.now() - T0;
    // 手順の向き・見やすい向きの、クロスと F2L での見え方（ピースごと: 1 枚でもはっきり見える = 0.2 以上）
    const tally = () => ({ n: 0, all: 0, one: 0, two: 0, deg: 0 });
    const rows = { 手順: [tally(), tally()], 見やすい: [tally(), tally()] };
    const spd: number[] = [];
    path.forEach((m, j) => {
      const { step, active, u } = showAt(show, pace.at(j * EASY_STEP));
      const s = show.steps[Math.max(0, step)];
      const k = step < 0 ? 0 : active ? s.from : s.from + s.moves.length;
      if (j) spd.push(Math.acos(Math.min(1, (m.reduce((q, v, i) => q + v * path[j - 1][i], 0) - 1) / 2)) / RAD / (EASY_STEP / 1000));
      const ps = trackedPieces(states[k], st.crossFace, k, cross, plan[k] ?? null);
      if (!ps.length) return;
      const mv = active && s.moves.length ? ids[s.moves[0]] : -1;
      const turn = mv >= 0 ? { face: moveFace(mv), angle: ([1, 2, -1][moveAmount(mv) - 1] * u * Math.PI) / 2 } : undefined;
      for (const [name, hold, eye] of [["手順", ORIENTATIONS[step < 0 ? s.hold0 : s.hold1], { lat: 30 * RAD, lon: 24 * RAD }], ["見やすい", m, { lat: 0, lon: 0 }]] as const) {
        const t = rows[name][k < cross ? 0 : 1];
        const v = ps.map((p) => p.filter((i) => facing(i, hold as Mat3, eye, turn) > 0.2).length);
        t.n++;
        if (v.every((x) => x >= 1)) t.all++;
        if (v.some((x) => x >= 1)) t.one++;
        if (v.every((x) => x >= 2)) t.two++;
      }
    });
    const pc = (a: number, b: number) => `${((100 * a) / Math.max(1, b)).toFixed(0)}%`;
    spd.sort((a, b) => a - b);
    console.log(
      `== ${file.split("/").pop()} ${((st.end ?? 0) / 1000).toFixed(1)} 秒 → ${(pace.wall(st.end ?? 0) / 1000).toFixed(1)} 秒・計算 ${ms.toFixed(0)}ms・回る速さ 90% ${spd[Math.floor(spd.length * 0.9)]?.toFixed(0)} 最大 ${spd[spd.length - 1]?.toFixed(0)}°/秒\n` +
        Object.entries(rows).map(([n, [c, f]]) => `${n}: クロス 全部 ${pc(c.all, c.n)} | F2L 2 つとも見える ${pc(f.all, f.n)}・どちらか ${pc(f.one, f.n)}・2 つとも 2 色 ${pc(f.two, f.n)}`).join("\n"),
    );
  }
});
