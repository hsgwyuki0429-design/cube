// リザルト画面の 3D が見せる向き（src/cube/solveShow.ts の body）を、目で読んだ正解の手順から決めた本当の向きと比べる。
// 正解は /mnt/project-files/truth-eye の *.solve.ref.json。材料は、全部 Swift で読んだ書き出し（読み入り）か、realVideo の答え:
//   BT_VIDEO=書き出し.mp4 BT_TRUTH=正解.json npx vitest run -c vitest.debug.config.ts tests/debug/bodyTruth.debug.test.ts
//   BT_RES=（REAL_REF）BT_FRAMES=（REAL_MOTION_FRAMES）BT_START=（REAL_START_FILE）BT_TRUTH=正解.json …
// BT_BODY='[{},{"hold":0.3}]' で solveShow の設定を並べて比べる。BT_LATE=800: 答えの代わりに、正解の手の一部をこれだけまで遅らせたもの
// （答えが手を見落とした・時刻を間違えた所の代わり。4 通りの平均）を使う。BT_OUT=ファイル で、ずれた区間の表を書き出す。本当の向き = 当てはめの姿勢を、正解の手順の状態と読めた ID で決めた向きに直したもの
import { readFileSync, writeFileSync } from "node:fs";
import { expect, test } from "vitest";
import { type CubeState, MOVE_NAMES, applyMoves, moveIndex, parseMoves, relativeMove, solvedState } from "../../src/cube/model";
import { solveStats } from "../../src/cube/solveStats";
import { BODY_STEP, type BodyOptions, DEFAULT_BODY, solveShow } from "../../src/cube/solveShow";
import { cameraSlots } from "../../src/track/shape/lattice";
import { type LatticeFrame, DEFAULT_MOTION, buildMotion } from "../../src/track/shape/latticeMotion";
import { decodeLat } from "../../src/track/shape/latticeWire";
import { replayMoves } from "../../src/ui/replayMoves";
import { loadExport, loadNativeReads } from "./lib/recording";

type Q = number[];
const read = (f: string) => JSON.parse(readFileSync(f, "utf8"));
const mul = (a: Q, b: Q): Q => [
  a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
  a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
  a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
  a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
];
const ang = (a: Q, b: Q) => (2 * Math.acos(Math.min(1, Math.abs(a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3]))) * 180) / Math.PI;

interface Material {
  start: CubeState;
  moves: any[]; // 記録の手（Solve.moves の形）
  timeMs: number;
  motion: { poses: number[][]; wide?: any };
  frames: LatticeFrame[]; // 時刻は計測開始から
}
// 書き出し（Swift の読み入り）
function fromExport(file: string): Material {
  const exp = loadExport(file) as any;
  const { from, to } = exp.analysis.input;
  const begin = exp.analysis.result.start;
  const frames: LatticeFrame[] = [];
  for (const f of decodeLat(loadNativeReads(file)!, exp.nativeReads.offsetMs)) {
    if (!f.out.sight || !f.out.pose || f.t < from || f.t > to) continue;
    const snap = cameraSlots(f.out.pose);
    frames.push({ t: f.t - begin, R: f.out.pose.R, turn: f.out.turn, sight: Int16Array.from({ length: 54 }, (_, i) => f.out.sight![snap[i]]) });
  }
  return { start: applyMoves(solvedState(), parseMoves(exp.solve.scramble)), moves: exp.solve.moves, timeMs: exp.solve.timeMs, motion: exp.solve.motion, frames };
}
// realVideo の答え（REAL_REF）と当てはめのフレーム（REAL_MOTION_FRAMES）と始まりの状態（REAL_START_FILE）
function fromReal(res: string, fr: string, st: string): Material {
  const r = read(res);
  const begin = r.start;
  const poses: number[][] = [];
  for (const p of r.motion.poses) if (!poses.length || p[0] - begin - poses[poses.length - 1][0] >= 16) poses.push([Math.round(p[0] - begin), ...p.slice(1)]);
  return {
    start: Uint8Array.from(read(st).startState) as CubeState,
    moves: r.moves.map((m: any) => ({ m: MOVE_NAMES[m.move], r: MOVE_NAMES[relativeMove(m.move, m.orient)], s: Math.round(m.start - begin), t: Math.round(m.end - begin), o: m.orient })),
    timeMs: r.end - begin,
    motion: { poses, wide: r.motion.wide },
    frames: read(fr).frames.map((f: any) => ({ ...f, t: f.t - begin, sight: Int16Array.from(f.sight) })),
  };
}

const env = process.env;
const LATE = Number(env.BT_LATE ?? 0);

// 答えの代わり: 正解の手の一部を最大 LATE ms 遅らせたもの（次の違う面の手より後にはしない）
function delay(truth: { move: number; start: number; end: number }[], seed: number) {
  const rnd = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  return truth.map((x, i) => {
    const next = truth.slice(i + 1).find((y) => Math.floor(y.move / 3) !== Math.floor(x.move / 3));
    const d = Math.min(LATE, (next?.start ?? x.end) - x.end - 5);
    return d > 150 && rnd() < 0.7 ? { ...x, start: x.start + d, end: x.end + d } : x;
  });
}

test.skipIf(!env.BT_TRUTH)("見せる向きと本当の向き", () => {
  const m = env.BT_VIDEO ? fromExport(env.BT_VIDEO) : fromReal(env.BT_RES!, env.BT_FRAMES!, env.BT_START!);
  // 正解は最初の手の回し始めで合わせる（どちらも同じ手）
  const T = read(env.BT_TRUTH!).moves as any[];
  const shift = Number(env.BT_SHIFT ?? T[0].start);
  const truth = T.map((x) => ({ move: x.move, start: x.start - shift, end: x.end - shift }));
  const motion = (moves: typeof truth, o = {}) => buildMotion(m.frames, moves, m.start, { ...DEFAULT_MOTION, fill: false, ...o });
  const real = motion(truth).poses;
  const rows: string[] = [];
  const bodies: Partial<BodyOptions>[] = JSON.parse(env.BT_BODY ?? "[{}]");
  const sums = bodies.map(() => ({ long: 0, over: 0, n: 0, p50: 0, p90: 0 }));
  const seeds = LATE ? [1, 2, 3, 4] : [0];
  for (const seed of seeds) {
    let { moves, motion: mo } = m;
    // BT_MOTION='{"centers":true}': 書き出しの向きの代わりに、いまの buildMotion で作り直す
    const remake = JSON.parse(env.BT_MOTION ?? "null");
    const thin = (track: { poses: number[][]; wide?: any }) => {
      let last = -Infinity;
      return { ...track, poses: track.poses.filter((p) => p[0] - last >= 16 && ((last = p[0]), true)) };
    };
    if (!seed && remake) mo = thin(motion(moves.map((x: any) => ({ move: moveIndex(x.m), start: x.s, end: x.t, orient: x.o })), remake));
    if (seed) {
      const late = delay(truth, seed);
      moves = late.map((x) => ({ m: MOVE_NAMES[x.move], r: MOVE_NAMES[x.move], s: x.start, t: x.end, o: m.moves[0].o }));
      mo = { poses: thin(motion(late, remake ?? {})).poses };
    }
    const ids = moves.map((x: any) => moveIndex(x.m));
    const st = solveStats({ startState: m.start, moves: moves.map((x: any, i: number) => ({ move: ids[i], start: x.s, end: x.t, orient: x.o })) });
    bodies.forEach((body, bi) => {
      const show = solveShow(
        { start: m.start, moves: replayMoves(moves, ids), timeMs: m.timeMs, crossFace: st.crossFace, poses: mo.poses, wide: mo.wide },
        (st.phases ?? []).map((p: any) => p.to),
        { ...DEFAULT_BODY, ...body },
      );
      const at = (t: number) => mul(show.tilt!, show.body[Math.min(show.body.length - 1, Math.max(0, Math.round(t / BODY_STEP)))].slice(1));
      let run: { from: number; to: number; max: number } | null = null;
      const errs: number[] = [];
      const flush = () => {
        // 手の境では本当の向きの方も一瞬ずれるので、80ms より長く続いた所だけ数える
        if (run && run.to - run.from >= 80) {
          sums[bi].long += run.to - run.from;
          if (bodies.length === 1) rows.push(`  ${seed ? `${seed}: ` : ""}${run.from.toFixed(0)}-${run.to.toFixed(0)}（${(run.to - run.from).toFixed(0)}ms）最大 ${run.max.toFixed(0)}°`);
        }
        run = null;
      };
      for (const [t, ...q] of real) {
        if (t < 0 || t > m.timeMs) continue;
        const e = ang(at(t), q);
        errs.push(e);
        if (e <= 40) continue;
        if (run && t - run.to > 40) flush();
        run ??= { from: t, to: t, max: 0 };
        run.to = t;
        run.max = Math.max(run.max, e);
      }
      flush();
      errs.sort((a, b) => a - b);
      sums[bi].over += (100 * errs.filter((e) => e > 40).length) / errs.length / seeds.length;
      sums[bi].p50 += errs[errs.length >> 1] / seeds.length;
      sums[bi].p90 += errs[Math.floor(errs.length * 0.9)] / seeds.length;
    });
  }
  bodies.forEach((b, i) => {
    const x = sums[i];
    rows.push(`${JSON.stringify(b)} 40° より違う所が 80ms より長く続いた時間 ${(x.long / 1000 / seeds.length).toFixed(2)} 秒・40° より違うフレーム ${x.over.toFixed(1)}%・ずれの中央 ${x.p50.toFixed(1)}°・9 割 ${x.p90.toFixed(1)}°`);
  });
  if (env.BT_OUT) writeFileSync(env.BT_OUT, `${rows.join("\n")}\n`);
  expect(real.length).toBeGreaterThan(100);
});
