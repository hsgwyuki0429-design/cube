// 形の追跡（src/track/shape）を markerDump の書き出しに通し、今の精密解析の答え（正解の代わり。本当の手順とは限らない）と比べる。
//   ST_SETS="名前:書き出し.jsonl.gz:答え.json,…" [ST_FROM=秒 ST_TO=秒] [ST_OPT='{"freePenalty":0.6}'] [ST_FIT='{"tol":0.2}']
//   [ST_LOG=ファイル（フレームごとの様子を JSONL で）] [ST_EVERY=1（N フレームに 1 枚だけ使う: 240fps を 60fps にするなら 4）]
//   npx vitest run -c vitest.debug.config.ts tests/debug/shapeTrack.debug.test.ts --silent=false
// 出すもの: 追えたフレームの割合・足した手の数・色の状態が答えと同じだった時間の割合（答えの手の回し終わりから SETTLE ms は数えない）・
// 終わりで揃ったか・1 フレームの時間
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { it } from "vitest";
import { applyMove, moveAmount, moveFace, solvedState, statesEqual } from "../../src/cube/model";
import { DEFAULT_FIT } from "../../src/track/shape/fit";
import { solvedShape, toColorState, turnSlice } from "../../src/track/shape/model";
import { DEFAULT_TRACKER, ShapeBeam, ShapeTracker } from "../../src/track/shape/tracker";
import type { RefineResult } from "../../src/vision/refine";

interface DumpFrame {
  t: number;
  mk: number[][];
  q?: number[][];
  pose?: { f: number };
}
const SETTLE = 300;
const AXIS = ["x", "y", "z"];

it("形の追跡", () => {
  const sets = (process.env.ST_SETS ?? "").split(",").filter(Boolean);
  if (!sets.length) return;
  const from = Number(process.env.ST_FROM ?? 0) * 1000;
  const to = Number(process.env.ST_TO ?? Infinity) * 1000;
  const every = Number(process.env.ST_EVERY ?? 1);
  const opt = JSON.parse(process.env.ST_OPT ?? "{}");
  const fit = { ...DEFAULT_FIT, ...JSON.parse(process.env.ST_FIT ?? "{}") };
  const logFile = process.env.ST_LOG;
  if (logFile) writeFileSync(logFile, "");
  for (const set of sets) {
    const [name, dumpFile, refFile] = set.split(":");
    const lines = gunzipSync(readFileSync(dumpFile)).toString("utf8").split("\n");
    const head = JSON.parse(lines[0]) as { width: number; height: number };
    const frames = lines
      .slice(1)
      .map((l) => JSON.parse(l) as DumpFrame)
      .filter((f, i) => f.t >= Math.max(from, process.env.ST_START ? Number(process.env.ST_START) * 1000 : -Infinity) && f.t <= to && i % every === 0);
    const fs = frames.flatMap((f) => (f.pose ? [f.pose.f] : [])).sort((a, b) => a - b);
    const focal = fs[Math.floor(fs.length / 2)] ?? head.width;
    const cam = { f: focal, cx: head.width / 2, cy: head.height / 2 };
    const ref = refFile ? (JSON.parse(readFileSync(refFile, "utf8")) as RefineResult) : null;
    // ST_START=秒: 答えのその時刻までの手を回した形の状態から始める（それより前のフレームは使わない）
    const startAt = process.env.ST_START ? Number(process.env.ST_START) * 1000 : -Infinity;
    let shape0 = solvedShape();
    if (ref && Number.isFinite(startAt))
      for (const m of ref.moves) {
        if (m.end > startAt) break;
        const f = moveFace(m.move);
        const [axis, layer] = [[1, 1], [0, 1], [2, 1], [1, -1], [0, -1], [2, -1]][f];
        const amt = moveAmount(m.move); // 面の外から見て時計回り 1・2・3
        shape0 = turnSlice(shape0, axis, layer, layer > 0 ? amt : -amt);
      }
    // ST_BEAM='{"width":8,"perParent":4}': 形の追跡を並べて持つ（ShapeBeam）
    const beamOpt = process.env.ST_BEAM ? JSON.parse(process.env.ST_BEAM) : null;
    const beam = beamOpt ? new ShapeBeam(cam, shape0, { ...DEFAULT_TRACKER, repairFrames: 0, ...opt, fit }, beamOpt) : null;
    const single = beam ? null : new ShapeTracker(cam, shape0, { ...DEFAULT_TRACKER, ...opt, fit });
    const cur = () => (beam ? beam.best : single!);
    const tr = single ?? beam!.best;
    // ST_DEBUG=開始,終了（秒）: その間のフレームの候補を出す
    const dbg = process.env.ST_DEBUG?.split(",").map((x) => Number(x) * 1000);
    if (dbg && !beam)
      tr.debug = (t, cs) => {
        if (t < dbg[0] || t > dbg[1]) return;
        const h = (x: (typeof cs)[0]) => (x.hyp ? `${AXIS[x.hyp.axis]}${x.hyp.free.join("")}:${x.th.map((a) => Math.round((a * 180) / Math.PI)).join(",")}` : "none");
        process.stdout.write(`${(t / 1000).toFixed(4)} ${cs.slice(0, 5).map((x) => `${h(x)}${x.committed ? "*" : ""} ${x.score.toFixed(2)} ${x.inliers}/${x.outliers}`).join(" | ")}\n`);
      };
    let tracked = 0;
    let coast = 0;
    let lost = 0;
    let amb = 0;
    const moves: { t0: number; t1: number; name: string }[] = [];
    // 答えの状態の時間軸
    const refStates: { t: number; st: Uint8Array }[] = [];
    if (ref) {
      let st = solvedState();
      refStates.push({ t: -Infinity, st });
      for (const m of ref.moves) {
        st = applyMove(st, m.move);
        refStates.push({ t: m.end, st });
      }
    }
    const refAt = (t: number) => {
      let k = 0;
      while (k + 1 < refStates.length && refStates[k + 1].t <= t) k++;
      return k;
    };
    // 答えなしの物差し: 回していないフレーム（マーカー 4 枚以上）で、形の状態が読めたマーカーを全部（外れ 1 枚まで）説明できた割合
    let still = 0;
    let explained = 0;
    let agree = 0;
    let counted = 0;
    const ms: number[] = [];
    for (const f of frames) {
      const markers = f.mk.map((m) => ({ id: m[0], side: m[1], corners: m.slice(2, 10) }));
      const quads = (f.q ?? []).map((m) => ({ side: m[0], corners: m.slice(1, 9) }));
      const a = performance.now();
      const r = (beam ?? single!).step({ t: f.t, markers, quads });
      if (beam && dbg && f.t >= dbg[0] && f.t <= dbg[1])
        process.stdout.write(
          `${(f.t / 1000).toFixed(4)} ${beam.tracks
            .slice(0, 6)
            .map((x) => `${x.tr.hyp ? `${AXIS[x.tr.hyp.axis]}${x.tr.hyp.free.join("")}:${x.tr.th.map((a) => Math.round((a * 180) / Math.PI)).join(",")}` : "none"}#${x.tr.allMoves().length} ${x.acc.toFixed(2)} ${x.out.inliers}/${x.out.outliers}`)
            .join(" | ")}\n`,
        );
      ms.push(performance.now() - a);
      if (r.status === "track") tracked++;
      else if (r.status === "coast") coast++;
      else lost++;
      if (r.ambiguous) amb++;
      if (r.status === "track" && !r.turn && markers.length >= 4) {
        still++;
        if (r.outliers <= 1) explained++;
      }
      for (const m of r.moves) moves.push({ t0: m.start, t1: m.end, name: `${AXIS[m.axis]}${m.layer}${m.q > 0 ? "+" : ""}${m.q}` });
      if (ref) {
        const k = refAt(f.t);
        // 答えの手を回している間と回し終わってから SETTLE ms は数えない
        const nextStart = ref.moves[k]?.start ?? Infinity;
        const lastEnd = refStates[k].t;
        if (f.t < nextStart && f.t - lastEnd > SETTLE) {
          counted++;
          if (statesEqual(toColorState(cur().state).state, refStates[k].st)) agree++;
        }
      }
      if (logFile)
        appendFileSync(
          logFile,
          `${JSON.stringify({ n: name, t: f.t, s: r.status[0], mk: markers.length, in: r.inliers, out: r.outliers, qh: r.quadHits, err: +r.err.toFixed(2), turn: r.turn ? [r.turn.axis, ...r.turn.angle.map((x) => Math.round((x * 180) / Math.PI))] : null, mv: r.moves.length ? r.moves : undefined, amb: r.ambiguous || undefined })}\n`,
        );
    }
    ms.sort((a, b) => a - b);
    const solved = statesEqual(toColorState(cur().state).state, solvedState());
    if (beam) {
      moves.length = 0;
      for (const m of cur().allMoves()) moves.push({ t0: m.start, t1: m.end, name: `${AXIS[m.axis]}${m.layer}${m.q > 0 ? "+" : ""}${m.q}` });
    }
    process.stdout.write(
      [
        `## ${name}（${frames.length} フレーム・焦点距離 ${focal.toFixed(0)}px）`,
        `追えた ${((100 * tracked) / frames.length).toFixed(1)}%・前のまま ${((100 * coast) / frames.length).toFixed(1)}%・見失った ${((100 * lost) / frames.length).toFixed(1)}%・決まらない ${((100 * amb) / frames.length).toFixed(1)}%`,
        `足した手 ${moves.length}（答え ${ref?.moves.length ?? "-"}）・終わりで揃った ${solved ? "○" : "×"}・答えと同じ状態の時間 ${counted ? ((100 * agree) / counted).toFixed(1) : "-"}%（${counted} フレーム）`,
        `回していないフレームで読めたマーカーを全部説明できた ${still ? ((100 * explained) / still).toFixed(1) : "-"}%（${still} フレーム）`,
        `1 フレーム 中央 ${ms[Math.floor(ms.length / 2)].toFixed(2)}ms・99% ${ms[Math.floor(ms.length * 0.99)].toFixed(2)}ms`,
        `手: ${moves
          .slice(0, 400)
          .map((m) => `${m.name}@${(m.t1 / 1000).toFixed(2)}`)
          .join(" ")}`,
        "",
      ].join("\n"),
    );
  }
}, 3_600_000);
