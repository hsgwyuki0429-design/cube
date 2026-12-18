// 格子の追跡の読みを足したときの精密解析を、認識をやり直さずに解き直しだけ回して比べる（1 本 7 分 → 1 分ほど）。
// 材料: realVideo の REAL_FRAMES_OUT（精密に処理したフレームの今の認識の結果）と markerDump の書き出し（画像全体の検出と ID なしの四角）。
// 画素のパッチを持たないので、タイムの端を画素で詰める所だけは本体と違う。比べる相手は LR_REF（精密解析の答え: 本当の手順とは限らない）
//   LR_FRAMES=frames.jsonl.gz LR_DUMP=dump.jsonl.gz [LR_REF=答え.json] [LR_MODE=base|lattice|latonly（当てはめの読みだけ）] [LR_GATE='{"rest":true,"outShare":0.25}']
//   [LR_SOLVE=29（この秒より後の手を「ソルブ」として数える）] [LR_SEENAPART=off|'{"minIds":8}'] [LR_SLOTCHECK=off] [LR_LIST=1] [LR_OUT=答え.json] [LR_FILL=0（層の進みを答えの手の層に絞って測り直さない）] npx vitest run -c vitest.debug.config.ts tests/debug/latticeReplay.debug.test.ts --silent=false
import { readFileSync, writeFileSync } from "node:fs";
import { SEEN_APART } from "../../src/track/merge";
import { gunzipSync } from "node:zlib";
import { it } from "vitest";
import { stickerPipelineOf } from "../../src/aruco/design";
import { ARUCO_REFS } from "../../src/aruco/palette";
import { MOVE_NAMES, solvedState } from "../../src/cube/model";
import { ARUCO_OBSERVER } from "../../src/track/observer";
import type { MarkerObs, QuadObs } from "../../src/track/shape/fit";
import { LatticeTracker, type LatticeOut, cameraSlots } from "../../src/track/shape/lattice";
import { type LatticeFrame, buildMotion } from "../../src/track/shape/latticeMotion";
import { type LatticeReadStats, mergeSight } from "../../src/track/shape/latticeRead";
import { REFINE_TIMING } from "../../src/track/timing";
import type { FrameResult } from "../../src/vision/pipeline";
import { type RefineResult, Refiner } from "../../src/vision/refine";

it("格子の読みで解き直しだけ", () => {
  const framesFile = process.env.LR_FRAMES;
  if (!framesFile) return;
  const mode = process.env.LR_MODE ?? "lattice";
  const gate = { rest: false, outShare: 0.25, newFaces: true, needAlign: false, ...JSON.parse(process.env.LR_GATE ?? "{}") } as { rest: boolean; outShare: number; newFaces: boolean; needAlign: boolean };
  const frames = gunzipSync(readFileSync(framesFile))
    .toString("utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l) as { t: number; faces: FrameResult["faces"]; turn?: FrameResult["turn"] });
  // 格子の追跡を全部のフレームに通し、精密に処理したフレームの時刻の結果を取っておく
  const lat = new Map<number, LatticeOut>();
  const latMk = new Map<number, MarkerObs[]>();
  let cam = { f: 1000, cx: 640, cy: 360 };
  if (mode === "lattice" || mode === "latonly") {
    const lines = gunzipSync(readFileSync(process.env.LR_DUMP!)).toString("utf8").split("\n").filter(Boolean);
    const head = JSON.parse(lines[0]) as { width: number; height: number };
    const all = lines.slice(1).map((l) => JSON.parse(l) as { t: number; mk: number[][]; q?: number[][]; pose?: { f: number } });
    const fs = all.flatMap((f) => (f.pose ? [f.pose.f] : [])).sort((a, b) => a - b);
    cam = { f: fs[Math.floor(fs.length / 2)], cx: head.width / 2, cy: head.height / 2 };
    const tr = new LatticeTracker(cam);
    const want = new Set(frames.map((f) => Math.round(f.t * 0.24)));
    for (const f of all) {
      const markers: MarkerObs[] = f.mk.map((m) => ({ id: m[0], side: m[1], corners: m.slice(2, 10) }));
      const quads: QuadObs[] = (f.q ?? []).map((m) => ({ side: m[0], corners: m.slice(1, 9) }));
      const out = tr.step(f.t, markers, quads);
      if (want.has(Math.round(f.t * 0.24))) {
        lat.set(Math.round(f.t * 0.24), out);
        latMk.set(Math.round(f.t * 0.24), markers);
      }
    }
  }
  const stickerCfg = stickerPipelineOf("standard");
  const refiner = new Refiner(null as never, {
    state: Array.from(solvedState()),
    refs: ARUCO_REFS,
    from: 0,
    to: Number.POSITIVE_INFINITY,
    engine: { observer: ARUCO_OBSERVER, timing: { ...REFINE_TIMING }, decoder: { beamWidth: 32, maxMovesPerStep: 3, rotationCost: 1.5 } },
    pipeline: { ...stickerCfg },
    ...(process.env.LR_SEENAPART === "off" ? { seenApart: "off" as const } : process.env.LR_SEENAPART?.startsWith("{") ? { seenApart: { ...SEEN_APART, ...JSON.parse(process.env.LR_SEENAPART) } } : {}),
    ...(process.env.LR_SLOTCHECK === "off" ? { slotCheck: false } : {}),
  });
  const stats: LatticeReadStats = { frames: 0, added: 0, newFaces: 0, rotated: 0, conflicts: 0, skipped: 0 };
  let keep: { o: number; R: number[] } | null = null;
  const motionFrames: LatticeFrame[] = [];
  let ids = 0;
  let noFace = 0;
  for (const f of frames) {
    // latonly: 今の認識の面を使わず、キューブ当てはめの読みだけで面を作る（1 つにまとめたときの試し）
    let r: FrameResult = mode === "latonly" ? { faces: [], quads: [] } : { faces: f.faces, quads: [], ...(f.turn ? { turn: f.turn } : {}) };
    const out = lat.get(Math.round(f.t * 0.24));
    if (out?.sight && out.pose) {
      const snap = cameraSlots(out.pose);
      const sg = new Int16Array(54);
      for (let k = 0; k < 54; k++) sg[k] = out.sight[snap[k]];
      motionFrames.push({ t: f.t, R: out.pose.R, turn: out.turn, sight: sg, ...(process.env.LR_FILL === "0" ? {} : { pose: out.pose, markers: latMk.get(Math.round(f.t * 0.24)) }) });
      stats.frames++;
      const mk = out.inliers + out.outliers;
      if (out.outliers > Math.max(1, gate.outShare * mk) || (gate.rest && out.turn)) stats.skipped++;
      else {
        const m = mergeSight(r, out.sight, out.pose, cam, keep, stats, gate);
        keep = m.keep;
        r = m.result;
      }
    }
    ids += new Set(r.faces.flatMap((x) => (x.ids ?? []).filter((y, k) => y >= 0 && x.valid[k]))).size;
    if (!r.faces.length) noFace++;
    refiner.replay(f.t, r);
  }
  const a = performance.now();
  const res = refiner.result(solvedState());
  const ms = performance.now() - a;
  const solveFrom = Number(process.env.LR_SOLVE ?? 0) * 1000;
  if (process.env.LR_OUT) writeFileSync(process.env.LR_OUT, JSON.stringify(res));
  if (motionFrames.length) {
    const mo = buildMotion(motionFrames, res.moves, solvedState(), undefined, cam);
    const solveIdx = res.moves.map((m, i) => (m.start >= solveFrom ? i : -1)).filter((i) => i >= 0);
    const withCurve = solveIdx.filter((i) => mo.curves.some((c) => c.i === i));
    const full = mo.curves.filter((c) => c.pts[c.pts.length - 1][1] >= 0.8).length;
    process.stdout.write(`見えた通りの 3D: 向き ${mo.poses.length}・層の進みが取れた手 ${withCurve.length}/${solveIdx.length}（ソルブ）・最後まで追えた ${full}/${mo.curves.length}\n`);
    if (process.env.LR_MOTION_OUT) writeFileSync(process.env.LR_MOTION_OUT, JSON.stringify({ motion: mo, moves: res.moves.map((m) => ({ move: m.move, start: m.start, end: m.end })) }));
  }
  const fmt = (r: RefineResult) => {
    const sol = r.moves.filter((m) => m.start >= solveFrom);
    return `${r.moves.length} 手（推定 ${r.moves.filter((m) => m.inferred).length}）・${r.method}・完成 ${r.solved ? "○" : "×"}・ソルブ ${sol.length} 手（推定 ${sol.filter((m) => m.inferred).length}）・開始 ${((r.start ?? Number.NaN) / 1000).toFixed(3)}・終了 ${((r.end ?? Number.NaN) / 1000).toFixed(3)}`;
  };
  const lines = [`## ${framesFile} ${mode} ${JSON.stringify(gate)}`, `読み: ID ${(ids / frames.length).toFixed(2)}/フレーム・面なし ${((100 * noFace) / frames.length).toFixed(1)}%・${JSON.stringify(stats)}`, `答え: ${fmt(res)}・解き直し ${(ms / 1000).toFixed(1)} 秒・スロットがありえず捨てたフレーム ${refiner.slotDropped}`];
  if (process.env.LR_REF) {
    const ref = JSON.parse(readFileSync(process.env.LR_REF, "utf8")) as RefineResult;
    lines.push(`比べる相手: ${fmt(ref)}`);
    const a1 = ref.moves.filter((m) => m.start >= solveFrom).map((m) => MOVE_NAMES[m.move]);
    const b1 = res.moves.filter((m) => m.start >= solveFrom).map((m) => MOVE_NAMES[m.move]);
    // 手順の違い（編集距離）
    const D = Array.from({ length: a1.length + 1 }, (_, i) => Array.from({ length: b1.length + 1 }, (_, j) => (i === 0 ? j : j === 0 ? i : 0)));
    for (let i = 1; i <= a1.length; i++) for (let j = 1; j <= b1.length; j++) D[i][j] = Math.min(D[i - 1][j] + 1, D[i][j - 1] + 1, D[i - 1][j - 1] + (a1[i - 1] === b1[j - 1] ? 0 : 1));
    lines.push(`ソルブの手順の違い（編集距離）: ${D[a1.length][b1.length]}`);
    if (process.env.LR_LIST) lines.push(`時刻つき: ${res.moves.filter((m) => m.start >= solveFrom).map((m) => `${MOVE_NAMES[m.move]}${m.inferred ? "?" : ""}@${(m.start / 1000).toFixed(2)}`).join(" ")}`);
    lines.push(`手順: ${res.moves.filter((m) => m.start >= solveFrom).map((m) => MOVE_NAMES[m.move] + (m.inferred ? "?" : "")).join(" ")}`);
  }
  process.stdout.write(`${lines.join("\n")}\n`);
}, 3_600_000);
