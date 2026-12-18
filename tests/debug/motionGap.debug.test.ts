// 見えた通りの 3D（リザルト画面の再生）が「見えているマーカーを、見えている場所・向き・角度の通りに出す」からどれだけ離れているかを測る
// （佑樹さん 12/18）。材料は latticeReplay の LR_MOTION_OUT（答えの手と時刻・見えた通りの 3D の向きと層の進み）と、今の認識の結果（REAL_FRAMES_OUT）。
// - 向き: ソルブ中の 50ms ごとに、格子の追跡の向きがある割合（ないところは 3D が前後の向きをつなぐ）
// - 層: ソルブ中の手のうち、層の進みが測れた手の割合と、回している時間のうち測れた進みで回せる時間の割合（ほかは決まった速さで回す）
// - マーカー: 回していないフレームで今の認識が読めた ID のうち、3D（その時刻の答えの状態・3D の向きにいちばん近い 24 通りの向き）が同じ
//   カメラのマスに出す割合。向きを 24 通りから選び直したときの割合も並べる（差が向きのずれ、残りが答えの中身・時刻のずれ）
//   MG_MOTION=motion.json MG_FRAMES=frames.jsonl.gz MG_SOLVE=29 [MG_START=答え.json の startState を使うとき] npx vitest run -c vitest.debug.config.ts tests/debug/motionGap.debug.test.ts --silent=false
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { it } from "vitest";
import { type CubeState, ORIENTATIONS, VIEW, applyMove, solvedState } from "../../src/cube/model";
import { stickerIds } from "../../src/cube/stickers";
import type { MotionTrack } from "../../src/track/shape/latticeMotion";
import type { FrameResult } from "../../src/vision/pipeline";

// 四元数 [x, y, z, w] → 行優先の回転行列
function matOf(q: number[]): number[] {
  const [x, y, z, w] = q;
  return [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w), 2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w), 2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)];
}

it("見えた通りの 3D と見えているマーカーのずれ", () => {
  if (!process.env.MG_MOTION) return;
  const { motion, moves } = JSON.parse(readFileSync(process.env.MG_MOTION, "utf8")) as { motion: MotionTrack; moves: { move: number; start: number; end: number }[] };
  const frames = gunzipSync(readFileSync(process.env.MG_FRAMES!))
    .toString("utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l) as { t: number; faces: FrameResult["faces"] });
  const solveFrom = Number(process.env.MG_SOLVE ?? 0) * 1000;
  const solve = moves.map((m, i) => ({ ...m, i })).filter((m) => m.start >= solveFrom);
  const solveEnd = Math.max(...solve.map((m) => m.end));
  // 向き
  let bins = 0;
  let withPose = 0;
  const poseT = motion.poses.map((p) => p[0]);
  for (let b = solveFrom; b < solveEnd; b += 50) {
    bins++;
    if (poseT.some((t) => t >= b && t < b + 50)) withPose++;
  }
  // 層
  const curved = new Set(motion.curves.map((c) => c.i));
  const turnMs = solve.reduce((a, m) => a + Math.max(0, m.end - m.start), 0);
  const curveMs = solve.filter((m) => curved.has(m.i)).reduce((a, m) => a + Math.max(0, m.end - m.start), 0);
  // マーカー
  const states: Int16Array[] = [];
  let st: CubeState = solvedState();
  states.push(stickerIds(st));
  for (const m of moves) {
    st = applyMove(st, m.move);
    states.push(stickerIds(st));
  }
  const orientOf = (q: number[]) => {
    const R = matOf(q);
    let best = 0;
    let bv = -Infinity;
    for (let o = 0; o < 24; o++) {
      const O = ORIENTATIONS[o] as unknown as number[][] | number[];
      const flat = Array.isArray(O[0]) ? (O as number[][]).flat() : (O as number[]);
      let tr = 0;
      for (let k = 0; k < 9; k++) tr += R[k] * flat[k];
      if (tr > bv) {
        bv = tr;
        best = o;
      }
    }
    return { o: best, deg: (Math.acos(Math.max(-1, Math.min(1, (bv - 1) / 2))) * 180) / Math.PI };
  };
  let pi = 0;
  let seenNear = 0;
  let sameNear = 0;
  let seen = 0;
  let same3d = 0;
  let sameBest = 0;
  let framesUsed = 0;
  for (const f of frames) {
    if (f.t < solveFrom || f.t > solveEnd) continue;
    if (moves.some((m) => f.t >= m.start - 20 && f.t <= m.end + 20)) continue;
    while (pi + 1 < motion.poses.length && motion.poses[pi + 1][0] <= f.t) pi++;
    if (!motion.poses.length || Math.abs(motion.poses[pi][0] - f.t) > 100) continue;
    const obs: [number, number][] = [];
    for (const x of f.faces) x.ids?.forEach((id, c) => id >= 0 && x.valid[c] && obs.push([x.slot * 9 + c, id]));
    if (!obs.length) continue;
    framesUsed++;
    const k = moves.filter((m) => m.end <= f.t).length;
    const ids = states[k];
    const { o, deg } = orientOf(motion.poses[pi].slice(1));
    seen += obs.length;
    let hit = 0;
    for (const [c, id] of obs) if (ids[VIEW[o * 54 + c]] === id) hit++;
    same3d += hit;
    // 向きが 24 通りのどれかに近い（25° 以内）フレームだけ: 斜め 45° 近くでは「どの面が正面か」の決め方が今の認識と 3D で分かれる
    if (deg < 25) {
      seenNear += obs.length;
      sameNear += hit;
    }
    let best = 0;
    for (let q = 0; q < 24; q++) {
      let n = 0;
      for (const [c, id] of obs) if (ids[VIEW[q * 54 + c]] === id) n++;
      best = Math.max(best, n);
    }
    sameBest += best;
  }
  const pct = (a: number, b: number) => `${((100 * a) / Math.max(1, b)).toFixed(1)}%`;
  process.stdout.write(
    [
      `向き: ソルブ中の 50ms ごとに格子の追跡の向きがある ${pct(withPose, bins)}（${withPose}/${bins}）`,
      `層: 進みが測れた手 ${solve.filter((m) => curved.has(m.i)).length}/${solve.length}・回している時間のうち ${pct(curveMs, turnMs)}`,
      `マーカー（回していない ${framesUsed} フレーム・ID ${seen}）: 3D の向きのまま同じマス ${pct(same3d, seen)}・向きを選び直すと ${pct(sameBest, seen)}・向きが 24 通りのどれかに 25° 以内のフレームだけ ${pct(sameNear, seenNear)}（ID ${seenNear}）`,
    ].join("\n") + "\n",
  );
}, 3_600_000);
