// 層の動きの追跡（src/track/motion）を、書き出したフレームの読みで測る（描き直さない・認識し直さない）。
//   合成: layerMeasure.debug.test.ts の FRAMES_OUT で書き出した synth-*.json（本当の手と時刻がある）
//   npx vitest run -c vitest.debug.config.ts tests/debug/motionBench.debug.test.ts --silent=false
//   MB_DIR=フォルダ（synth-*.json）・MB_FILES=ファイル,…・MB_SEG='{"gapMs":60}'（区切り方の設定）・MB_VERBOSE=1（外れた手の角度の並び）
//   MB_DEC='{"beamWidth":512}'（つじつま合わせの設定）
// 区切り: 手ごとに、同じ層の動きが見つかったか・量と向きが当たったか・回し始めと回し終わりの誤差。手に重ならない余計な動きの数
// つじつま合わせ（decodeMotions）: 手順が本当の手順と同じか（編集距離）・推定にした手の数・完成に届いたか
// 実物: MB_REAL=フレームの読み（realVideo の REAL_SHAPES）,…・MB_REF=realVideo の REAL_METHODS_OUT（方法 old の答えと比べる。名前は REAL_NAME = ファイル名の数字）
//   始まり・終わりは揃った状態（REAL_END=solved の材料）
import { readdirSync, readFileSync } from "node:fs";
import { it } from "vitest";
import { MOVE_NAMES, NORMAL, type Vec3, applyMoves, moveAmount, moveFace, solvedState } from "../../src/cube/model";
import { decodeMotions } from "../../src/track/motion/decode";
import { segmentMotions } from "../../src/track/motion/segment";
import type { LayerMotion, MotionFrame } from "../../src/track/motion/types";
import { alignWrong, canonicalMoves, editDistance } from "./lib/moveCompare";
import { type SynthScene, SYNTH_VIEWS, camBasis, dotv, eyeAt, moveVisibility, synthScene, toCam } from "./lib/synthSolve";

interface Dump {
  seed: number;
  view: string;
  speed: "real" | "fast" | "normal";
  fps: number;
  moves: number[];
  timing: { start: number; dur: number }[];
  scene?: SynthScene;
  frames: MotionFrame[];
}

it("層の動きの追跡を測る（実物）", () => {
  if (!process.env.MB_REAL) return;
  const refs = process.env.MB_REF ? readFileSync(process.env.MB_REF, "utf8").trim().split("\n").map((l) => JSON.parse(l) as { name: string; method: string; timed: { move: number; start: number; end: number; inferred?: boolean }[] }) : [];
  const segOpt = JSON.parse(process.env.MB_SEG ?? "{}");
  const decOpt = JSON.parse(process.env.MB_DEC ?? "{}");
  for (const file of process.env.MB_REAL.split(",")) {
    const d = JSON.parse(readFileSync(file, "utf8")) as { start: number[]; frames: MotionFrame[] };
    const gaps = d.frames.slice(1).map((f, i) => f.t - d.frames[i].t).sort((a, b) => a - b);
    const motions = segmentMotions(d.frames, segOpt, gaps[gaps.length >> 1]);
    const t0 = performance.now();
    const r = decodeMotions(d.frames, motions, Uint8Array.from(d.start), solvedState(), decOpt);
    const ms = performance.now() - t0;
    const name = /(\d{4})/.exec(file.split("/").pop() ?? "")?.[1] ?? file;
    const ref = refs.find((x) => x.name === name && x.method === "old");
    let cmp = "";
    if (ref) {
      const a = canonicalMoves(r.moves);
      const b = canonicalMoves(ref.timed);
      cmp = `・old との差 ${editDistance(a.map((m) => m.move), b.map((m) => m.move))}（old ${ref.timed.length} 手・推定 ${ref.timed.filter((m) => m.inferred).length}）`;
    }
    process.stdout.write(`${name}: 動き ${motions.filter((m) => m.quarters).length}（面の向き ${motions.filter((m) => m.by === "spin").length}）・手 ${r.moves.length}・推定 ${r.moves.filter((m) => m.inferred).length}・完成 ${r.reachedEnd ? "○" : "×"}・${ms.toFixed(0)}ms${cmp}・${JSON.stringify(r.stats)}\n`);
    if (process.env.MB_VERBOSE && ref) {
      // 時刻の順に並べて見比べる（old の手と、こちらの手）
      const rows = [...r.moves.map((m) => ({ t: m.start, s: `      ${MOVE_NAMES[m.move]}${m.inferred ? "?" : ""} ${m.start.toFixed(0)}-${m.end.toFixed(0)}` })), ...ref.timed.map((m) => ({ t: m.start, s: `old ${MOVE_NAMES[m.move]}${m.inferred ? "?" : ""} ${m.start.toFixed(0)}-${m.end.toFixed(0)}` }))].sort((x, y) => x.t - y.t);
      const from = Number(process.env.MB_FROM ?? 0);
      const to = Number(process.env.MB_TO ?? 1e9);
      for (const x of rows) if (x.t >= from && x.t <= to) process.stdout.write(`  ${x.s}\n`);
    }
  }
});

it("層の動きの追跡を測る", () => {
  if (!process.env.MB_DIR && !process.env.MB_FILES) return;
  const files = process.env.MB_FILES ? process.env.MB_FILES.split(",") : readdirSync(process.env.MB_DIR!).filter((f) => f.startsWith("synth-") && f.endsWith(".json")).map((f) => `${process.env.MB_DIR}/${f}`);
  const segOpt = JSON.parse(process.env.MB_SEG ?? "{}");
  const tot = { moves: 0, found: 0, ok: 0, sure: 0, sureWrong: 0, spurious: 0, startAbs: [] as number[], endAbs: [] as number[] };
  const byVis = new Map<string, { n: number; ok: number }>();
  const decOpt = JSON.parse(process.env.MB_DEC ?? "{}");
  const dec = { scenes: 0, exact: 0, dist: 0, moves: 0, inferred: 0, wrongSure: 0, reached: 0, ms: 0 };
  for (const file of files) {
    const d = JSON.parse(readFileSync(file, "utf8")) as Dump;
    const sc = d.scene ?? synthScene(d.seed, { speed: d.speed, moves: d.moves.length, views: SYNTH_VIEWS.filter((v) => v.name === d.view) });
    const motions = segmentMotions(d.frames, segOpt, 1000 / d.fps);
    const used = new Set<LayerMotion>();
    let ok = 0;
    const lines: string[] = [];
    d.moves.forEach((move, i) => {
      const { start, dur } = d.timing[i];
      const cam = camBasis(eyeAt(sc, start + dur / 2));
      const n = toCam(cam, NORMAL[moveFace(move)] as Vec3);
      const vis = moveVisibility(cam, move, 0.3);
      const over = motions.filter((m) => m.last >= start - 15 && m.first <= start + dur + 15 && dotv(m.normal, n) > 0.8);
      over.forEach((m) => used.add(m));
      const best = [...over].sort((a, b) => b.frames - a.frames)[0];
      const qTrue = [-1, 2, 1][moveAmount(move) - 1];
      const good = !!best && (((best.quarters - qTrue) % 4) + 4) % 4 === 0;
      tot.moves++;
      if (best) tot.found++;
      if (good) {
        tot.ok++;
        ok++;
        tot.startAbs.push(Math.abs(best.start - start));
        tot.endAbs.push(Math.abs(best.end - (start + dur)));
      }
      if (best?.sure) {
        tot.sure++;
        if (!good) tot.sureWrong++;
      }
      const v = byVis.get(vis) ?? { n: 0, ok: 0 };
      v.n++;
      if (good) v.ok++;
      byVis.set(vis, v);
      if (!good || process.env.MB_VERBOSE === "2")
        lines.push(`  ${i} ${MOVE_NAMES[move]} ${vis} ${best ? `q ${best.quarters}/${qTrue} sure ${best.sure} frames ${best.frames} out ${best.outliers} path ${best.path.map((p) => p[1].toFixed(0)).join(" ")}` : "なし"}`);
    });
    const spurious = motions.filter((m) => !used.has(m) && m.quarters !== 0);
    tot.spurious += spurious.length;
    // つじつま合わせ: 揃った状態から本当の手順の後の状態まで
    const t0 = performance.now();
    const r = decodeMotions(d.frames, motions, solvedState(), applyMoves(solvedState(), d.moves), decOpt);
    const ms = performance.now() - t0;
    // 同じ面の続く手はまとめ、反対の面の 2 手は並べ替えて比べる（D D = D2・U2 D = D U2）
    const can = canonicalMoves(r.moves);
    const truth = canonicalMoves(d.moves.map((move) => ({ move })));
    const dist = editDistance(can.map((m) => m.move), truth.map((m) => m.move));
    // 確定（推定でない）の手が本当の手順のどこにも合わない数（並べ合わせで外れた確定の手）
    const wrongSure = alignWrong(can, truth.map((m) => m.move));
    dec.scenes++;
    dec.moves += d.moves.length;
    dec.dist += dist;
    if (dist === 0) dec.exact++;
    dec.inferred += r.moves.filter((m) => m.inferred).length;
    dec.wrongSure += wrongSure;
    if (r.reachedEnd) dec.reached++;
    dec.ms += ms;
    process.stdout.write(`${file.split("/").pop()}: 動き ${ok}/${d.moves.length} 余計 ${spurious.length}｜手順 差 ${dist}・推定 ${r.moves.filter((m) => m.inferred).length}・確定の外れ ${wrongSure}・完成 ${r.reachedEnd ? "○" : "×"}・${ms.toFixed(0)}ms\n`);
    if (process.env.MB_VERBOSE && dist) {
      process.stdout.write(`  本当 ${d.moves.map((m) => MOVE_NAMES[m]).join(" ")}\n`);
      process.stdout.write(`  答え ${r.moves.map((m) => MOVE_NAMES[m.move] + (m.inferred ? "?" : "")).join(" ")}\n`);
    }
    if (process.env.MB_VERBOSE) for (const l of lines) process.stdout.write(`${l}\n`);
  }
  const med = (v: number[]) => (v.length ? [...v].sort((a, b) => a - b)[Math.floor(v.length / 2)].toFixed(1) : "-");
  const p90 = (v: number[]) => (v.length ? [...v].sort((a, b) => a - b)[Math.floor(v.length * 0.9)].toFixed(1) : "-");
  process.stdout.write(`\n手 ${tot.moves}・動きが見つかった ${tot.found}・量と向きが当たった ${tot.ok}・確かとした ${tot.sure}（うち外れ ${tot.sureWrong}）・余計な動き ${tot.spurious}\n`);
  process.stdout.write(`回し始めの誤差 中央 ${med(tot.startAbs)}ms・90% ${p90(tot.startAbs)}ms／回し終わり 中央 ${med(tot.endAbs)}ms・90% ${p90(tot.endAbs)}ms\n`);
  for (const [k, v] of byVis) process.stdout.write(`  ${k}: ${v.ok}/${v.n}\n`);
  process.stdout.write(`つじつま合わせ: ${dec.scenes} 場面・手順が全部同じ ${dec.exact}・差の合計 ${dec.dist}/${dec.moves} 手・推定 ${dec.inferred}・確定の外れ ${dec.wrongSure}・完成 ${dec.reached}・1 場面 ${(dec.ms / Math.max(1, dec.scenes)).toFixed(0)}ms\n`);
});
