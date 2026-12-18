// 2 層回し（Rw など）・中層回し（M など）が、精密解析の答えと見えた通りの 3D でどう出るかを合成映像で確かめる（佑樹さん 12/18。実物の材料はまだない）。
// 揃った状態から「Rw U M' R」とその逆を回す合成映像（60fps）を作り、格子の追跡あり（lattice）で精密解析に通して、答えの手・時刻と、見えた通りの 3D の
// 材料（向きの変わり方・層の進み）を出す。
//   npx vitest run -c vitest.debug.config.ts tests/debug/wideMoves.debug.test.ts --silent=false   [WM_SEQ="Rw U M' R"] [WM_FPS=60]
import { it } from "vitest";
import { STICKERS, designOf, stickerPipeline } from "../../src/aruco/design";
import { ARUCO_REFS } from "../../src/aruco/palette";
import { MOVE_NAMES, type Vec3, moveIndex, solvedState } from "../../src/cube/model";
import { ARUCO_OBSERVER } from "../../src/track/observer";
import { REFINE_TIMING } from "../../src/track/timing";
import { Refiner } from "../../src/vision/refine";
import { axisTurn, groupLabels, moveQuarters } from "../../src/cube/wideMoves";
import { ORIENTATIONS, mul } from "../../src/cube/model";
import { type LatticeFrame, bodyRotOf } from "../../src/track/shape/latticeMotion";
import { type TurnLayers, applyMoveStickers, renderArucoCube, solvedStickers } from "../arucoCube";
import { loadTestOpenCv } from "../cv";

// "Rw" → R の 2 層、"M" → L の向きの真ん中の層、"E" → D の向き、"S" → F の向き
function parse(name: string): { move: number; layers: TurnLayers; name: string } {
  const suffix = name.replace(/^[A-Za-z]+/, "");
  const base = name.slice(0, name.length - suffix.length);
  if (base.endsWith("w")) return { move: moveIndex(base[0] + suffix), layers: "wide", name };
  const slice: Record<string, string> = { M: "L", E: "D", S: "F" };
  if (slice[base]) return { move: moveIndex(slice[base] + suffix), layers: "slice", name };
  return { move: moveIndex(name), layers: "face", name };
}
const inverse = (n: string) => (n.endsWith("'") ? n.slice(0, -1) : n.endsWith("2") ? n : `${n}'`);

it("2 層回し・中層回しの答えと見えた通りの 3D", async () => {
  const cv = await loadTestOpenCv();
  const seq = (process.env.WM_SEQ ?? "Rw U M' R").split(" ");
  const all = [...seq, ...[...seq].reverse().map(inverse)].map(parse);
  const fps = Number(process.env.WM_FPS ?? 60);
  const refiner = new Refiner(cv, {
    state: Array.from(solvedState()),
    refs: ARUCO_REFS,
    from: 0,
    to: Number.POSITIVE_INFINITY,
    engine: { observer: ARUCO_OBSERVER, timing: { ...REFINE_TIMING }, decoder: { beamWidth: 32, maxMovesPerStep: 3, rotationCost: 1.5 } },
    pipeline: stickerPipeline(STICKERS),
    lattice: true,
  });
  const lead = 600;
  const period = 450;
  const turnMs = 200;
  const EYE: Vec3 = [2.4, 2.6, 5.5];
  let st = solvedStickers();
  let done = 0;
  for (let t = 0; t <= lead + all.length * period + 600; t += 1000 / fps) {
    while (done < all.length && t >= lead + done * period + turnMs) {
      st = applyMoveStickers(st, all[done].move, all[done].layers);
      done++;
    }
    const s = lead + done * period;
    const turning = done < all.length && t >= s;
    const img = renderArucoCube(cv, {
      width: 960,
      height: 720,
      stickers: st,
      orient: 0,
      eye: [EYE[0] + 0.12 * Math.sin(t / 300), EYE[1], EYE[2]],
      turn: turning ? { move: all[done].move, fraction: (t - s) / turnMs, spread: 0.1, layers: all[done].layers } : undefined,
      noise: 2,
      seed: Math.round(t) + 1,
      scheme: "unique54",
      design: designOf(STICKERS.arucoDesign),
    });
    refiner.push(img, t);
  }
  const r = refiner.result(solvedState());
  const lines = [`回した手: ${all.map((m, i) => `${m.name}(${((lead + i * period) / 1000).toFixed(2)}〜${((lead + i * period + turnMs) / 1000).toFixed(2)})`).join(" ")}`];
  lines.push(`答え: ${r.moves.length} 手・完成 ${r.solved ? "○" : "×"}・推定 ${r.moves.filter((m) => m.inferred).length}`);
  lines.push(`答えの手: ${r.moves.map((m) => `${MOVE_NAMES[m.move]}${m.inferred ? "?" : ""}(${(m.start / 1000).toFixed(2)}〜${(m.end / 1000).toFixed(2)})`).join(" ")}`);
  const mo = r.motion;
  if (mo) {
    lines.push(`見えた通りの 3D: 向き ${mo.poses.length}・層の進みが取れた手 ${mo.curves.length}/${r.moves.length}`);
    for (const c of mo.curves) lines.push(`  手 ${c.i}（${MOVE_NAMES[r.moves[c.i].move]}）: ${(c.pts[0][0] / 1000).toFixed(2)}〜${(c.pts[c.pts.length - 1][0] / 1000).toFixed(2)} 秒・最後の進み ${c.pts[c.pts.length - 1][1].toFixed(2)}`);
    // 向きの変わり方: 前の向きから 30° 以上変わった時刻
    let last: number[] | null = null;
    const turns: string[] = [];
    for (const p of mo.poses) {
      const q = p.slice(1);
      if (last) {
        const dot = Math.abs(q[0] * last[0] + q[1] * last[1] + q[2] * last[2] + q[3] * last[3]);
        const ang = (2 * Math.acos(Math.min(1, dot)) * 180) / Math.PI;
        if (ang >= 30) {
          turns.push(`${(p[0] / 1000).toFixed(2)} 秒に ${ang.toFixed(0)}°`);
          last = q;
        }
      } else last = q;
    }
    lines.push(`キューブ全体の向きが 30° 以上変わった所: ${turns.join("・") || "なし"}`);
    // 隣り合う向きの間でいちばん大きく跳んだ所（なめらかなら数度）
    let jump = 0;
    let jt = 0;
    for (let j = 1; j < mo.poses.length; j++) {
      const a = mo.poses[j - 1];
      const b = mo.poses[j];
      const dot = Math.abs(a[1] * b[1] + a[2] * b[2] + a[3] * b[3] + a[4] * b[4]);
      const ang = (2 * Math.acos(Math.min(1, dot)) * 180) / Math.PI;
      if (ang > jump) {
        jump = ang;
        jt = b[0];
      }
    }
    lines.push(`隣り合う向きのいちばん大きな跳び: ${jump.toFixed(1)}°（${(jt / 1000).toFixed(2)} 秒）`);
    const names = r.moves.map((m) => MOVE_NAMES[m.move]);
    lines.push(`1 手にまとめた組: ${JSON.stringify(mo.wide ?? [])} → ${groupLabels(names, mo.wide).filter(Boolean).join(" ")}`);
  }
  // 手ごとの向きと、その手の間にキューブ全体（格子の姿勢）が回った回転
  const log = (refiner as unknown as { latticeReader?: { log: LatticeFrame[] } }).latticeReader?.log;
  if (log) {
    const rot = bodyRotOf(log);
    for (let i = 0; i < r.moves.length; i++) {
      const m = r.moves[i];
      const D = rot(m.start - 80, m.end + 80);
      const th = D ? (Math.acos(Math.min(1, Math.max(-1, (D[0] + D[4] + D[8] - 1) / 2))) * 180) / Math.PI : Number.NaN;
      const w = D && th > 1 ? [D[7] - D[5], D[2] - D[6], D[3] - D[1]].map((v) => v.toFixed(2)).join(",") : "-";
      const prev = i ? r.moves[i - 1].orient : -1;
      const q = moveQuarters(m.move);
      const ok = i ? ORIENTATIONS[m.orient].every((v, k) => v === mul(ORIENTATIONS[prev], axisTurn(q.axis, -q.q))[k]) : false;
      lines.push(`  手 ${i} ${MOVE_NAMES[m.move]} 向き ${prev}→${m.orient}（2 層回しの向き ${ok ? "合う" : "×"}）・全体の回転 ${th.toFixed(0)}° 軸 ${w}`);
    }
  }
  process.stdout.write(`${lines.join("\n")}\n`);
}, 3_600_000);
