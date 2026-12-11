// タイムの端の棚卸しのまとめ（docs/history.md の「タイムの端」）。realVideo の REAL_EDGES_OUT の行に、正解の端の時刻と記録の状態を足して 1 行ずつ書き出す
// （表は scripts/bench/edgesum.py）。正解は refinerCompare と同じ（truthOf: PB_TRUTH・PB_BM、RC_TIMES_BM と同じ組み方で手の時刻を PB_BM の原画質の
// 精密解析から）。正解のない本（実機の書き出し）は正解の列が空。ET_TRUTH_DIR=フォルダ: 書き出しの名前の先頭（cubevision-日時）の .ref.json
// （scripts/real/cam2-truth.mjs の truth/）があればそれを正解に。ET_START_FIX=IMG_5047=15082,…: 正解の最初の手の回し始めを置き換える（PB_BM の時刻も
// 回し始めが決まらず観測の時刻のままだった本。カメラを向いた面の格子の向きを 1 フレームずつ見て決めた: docs/history.md の「タイムの端」）
//   ET_ROWS=rows.jsonl[,…] ET_OUT=out.jsonl PB_TRUTH=$BENCH/truth PB_BM=$BENCH/bm npx vitest run -c vitest.debug.config.ts tests/debug/edgeTable.debug.test.ts --silent=false
import { appendFileSync, existsSync, readFileSync, readdirSync } from "node:fs";
import { it } from "vitest";
import { type CubeState, applyMove, isSolved, solvedState, statesEqual } from "../../src/cube/model";
import { STOP_AFTER_MS } from "../../src/track/stopCut";
import { truthOf, wrongByState } from "./piecesBench.debug.test";

type Side = { move: string; orient: number; inferred: boolean; exact: boolean; start: number; end: number; t0: number | null; t: number | null; ft: { start: number | null; end: number | null } | null; side: string; sight: { frames: number; withFaces: number; layerFrames: number; layerCells: number; layerRead: number; layerMasked: number; faceFrames: number; faceRead: number } } | null;
type Row = {
  name: string;
  variant: string;
  solved: boolean;
  method: string;
  stage: string | null;
  timed: { move: number; start: number; end: number; inferred?: boolean }[];
  startState: number[] | null;
  start: number | null;
  end: number | null;
  gapped: boolean;
  startUncertain: boolean;
  endUncertain: boolean;
  startMoveInferred: boolean;
  endMoveInferred: boolean;
  edgeInfo: { startByLayer: boolean; endByLayer: boolean; endByLooks: boolean };
  firstObs: number | null;
  live: { startT: number; endT: number; how: string | null } | null;
  stop: number[] | null;
  raw0: { t0?: number; t: number } | null;
  edges: { start: Side; end: Side };
};

type Truth = { start: CubeState; moves: { move: number; start: number; end: number }[] };

function benchTruth(name: string): Truth | null {
  const base = name.slice(0, 8);
  if (!base.startsWith("IMG_")) return null;
  const t = truthOf(name, Array.from(solvedState()));
  if (!t) return null;
  let tm = t.moves;
  const bmDir = process.env.PB_BM;
  // buildTruth の時刻は状態が変わった 1 点（start = end）。1 手だけ違うことがある（truthOf が足した手）ので、半分以上なら組み直す
  if (bmDir && (tm.some((m) => Number.isNaN(m.start)) || tm.filter((m) => m.start === m.end).length * 2 >= tm.length)) {
    const rf = readdirSync(bmDir).find((f) => f.startsWith(base));
    const ref = JSON.parse(readFileSync(`${bmDir}/${rf}`, "utf8")) as { moves: { move: number; start: number; end: number }[] };
    if (tm.some((m) => Number.isNaN(m.start)) && ref.moves.length === tm.length) tm = tm.map((m, i) => ({ ...m, start: ref.moves[i].start, end: ref.moves[i].end }));
    else {
      // refinerCompare の RC_TIMES_BM と同じ: 回し始めがいちばん近い同じ手（±500ms）
      const used = new Set<number>();
      tm = tm.map((m) => {
        let best = -1;
        ref.moves.forEach((b, i) => {
          if (used.has(i) || b.move !== m.move || Math.abs((b.start + b.end) / 2 - m.start) > 500) return;
          if (best < 0 || Math.abs((b.start + b.end) / 2 - m.start) < Math.abs((ref.moves[best].start + ref.moves[best].end) / 2 - m.start)) best = i;
        });
        if (best < 0) return { ...m, start: Number.NaN, end: Number.NaN };
        used.add(best);
        return { ...m, start: ref.moves[best].start, end: ref.moves[best].end };
      });
    }
  }
  return { start: t.start, moves: tm };
}

function realTruth(name: string): Truth | null {
  const dir = process.env.ET_TRUTH_DIR;
  if (!dir || !existsSync(dir)) return null;
  const key = name.match(/cubevision-\d+-\d+/)?.[0];
  const f = key && readdirSync(dir).find((x) => x.startsWith(key) && x.endsWith(".ref.json"));
  if (!f) return null;
  const t = JSON.parse(readFileSync(`${dir}/${f}`, "utf8")) as { startState: number[]; moves: { move: number; start: number; end: number }[] };
  return { start: Uint8Array.from(t.startState), moves: t.moves };
}

it("タイムの端の棚卸し", () => {
  const files = process.env.ET_ROWS?.split(",") ?? [];
  const out = process.env.ET_OUT;
  for (const file of files) {
    const rows = readFileSync(file, "utf8").trim().split("\n").map((l) => JSON.parse(l) as Row);
    for (const r of rows) {
      const t = benchTruth(r.name) ?? realTruth(r.name);
      // 記録の状態（timer.ts の analyzeRecordingInner と同じ。refinerCompare と同じ）
      let analysis: "done" | "partial" | "failed";
      if (!r.solved || !r.timed.length || r.start === null || r.end === null) {
        const begin = r.timed.length && r.start !== null && !r.startUncertain;
        const finish = r.gapped && r.end !== null && !r.endUncertain;
        analysis = begin || finish ? "partial" : "failed";
      } else analysis = r.startUncertain || r.endUncertain ? "partial" : "done";
      // 記録のタイムの端（timer.ts: 決まらない端はリアルタイムの時刻）
      const live = r.live;
      let recStart: number | null = null;
      let recEnd: number | null = null;
      if (analysis !== "failed" && r.start !== null && r.end !== null && live) {
        if (r.solved) {
          recStart = r.startUncertain ? Math.min(live.startT, r.start) : r.start;
          recEnd = r.endUncertain ? Math.max(live.endT, recStart) : r.end;
        } else {
          // 完成しない（timer.ts の analyzeRecordingInner の完成しないとき）
          recStart = r.timed.length && !r.startUncertain ? r.start : live.startT;
          recEnd = r.gapped && !r.endUncertain && r.end > recStart ? r.end : live.endT;
        }
      }
      let truth: { start: number; end: number } | null = null;
      let wrong: number | null = null;
      let startDiff = false;
      if (t && t.moves.length) {
        let tEnd = t.moves.length;
        if (r.stop) {
          let s: CubeState = t.start;
          let last = -1;
          t.moves.forEach((m, i) => {
            s = applyMove(s, m.move);
            if (isSolved(s) && m.end <= r.stop![0] + STOP_AFTER_MS) last = i + 1;
          });
          if (last > 0) tEnd = last;
        }
        const fix = (process.env.ET_START_FIX ?? "").split(",").map((x) => x.split("=")).find(([k]) => k && r.name.startsWith(k));
        truth = { start: fix ? Number(fix[1]) : t.moves[0].start, end: t.moves[tEnd - 1].end };
        startDiff = !!r.startState && !statesEqual(Uint8Array.from(r.startState), t.start);
        if (r.solved && !startDiff) wrong = wrongByState(r.timed.map((m) => ({ move: m.move, inferred: m.inferred, t: m.start })), t.moves, t.start).wrong;
      }
      const err = (a: number | null | undefined, b: number | null | undefined) => (a === null || a === undefined || b === null || b === undefined || Number.isNaN(b) ? null : Math.round(a - b));
      const row = {
        name: r.name,
        variant: r.variant,
        analysis,
        solved: r.solved && !startDiff,
        stage: r.stage,
        inferred: r.timed.filter((m) => m.inferred).length,
        n: r.timed.length,
        startUncertain: r.startUncertain,
        endUncertain: r.endUncertain,
        // 完成しない（timer.ts: 始めが決まれば一部推定）とき、終わりが決まったか（手順の途中で隠れた区間のある答えの終わりだけ）
        endOpen: r.endUncertain || (analysis !== "failed" && !(r.solved && !startDiff) && !(r.gapped && r.end !== null)),
        startMoveInferred: r.startMoveInferred,
        endMoveInferred: r.endMoveInferred,
        beforeWindow: !!r.raw0 && r.firstObs !== null && (r.raw0.t0 ?? r.raw0.t) <= r.firstObs,
        edgeInfo: r.edgeInfo,
        edges: r.edges,
        hasTruth: !!truth,
        wrong,
        startErr: err(r.start, truth?.start),
        endErr: err(r.end, truth?.end),
        timeErr: truth && r.start !== null && r.end !== null ? Math.round(r.end - r.start - (truth.end - truth.start)) : null,
        liveStartErr: err(live?.startT, truth?.start),
        liveEndErr: err(live?.endT, truth?.end),
        liveHow: live?.how ?? null,
        recStartErr: err(recStart, truth?.start),
        recEndErr: err(recEnd, truth?.end),
        recTimeErr: truth && recStart !== null && recEnd !== null ? Math.round(recEnd - recStart - (truth.end - truth.start)) : null,
        // リアルタイムの時刻 − 解析の確かな端（正解のない本でも、確かな端を物差しにして）
        liveVsSureStart: live && r.start !== null && !r.startUncertain && analysis !== "failed" ? Math.round(live.startT - r.start) : null,
        liveVsSureEnd: live && r.end !== null && !r.endUncertain && analysis !== "failed" ? Math.round(live.endT - r.end) : null,
        // 案 A を端の手に直接当てた時刻と、出した端の時刻・正解の差
        ftStartErr: err(r.edges.start?.ft?.start, truth?.start),
        ftEndErr: err(r.edges.end?.ft?.end, truth?.end),
        ftStartVsNow: r.edges.start?.ft?.start != null && r.start !== null ? Math.round(r.edges.start.ft.start - r.start) : null,
        ftEndVsNow: r.edges.end?.ft?.end != null && r.end !== null ? Math.round(r.edges.end.ft.end - r.end) : null,
      };
      if (out) appendFileSync(out, `${JSON.stringify(row)}\n`);
      console.log(`${r.name.padEnd(36)} ${r.variant.padEnd(5)} ${analysis.padEnd(7)} ${r.startUncertain ? "始?" : "  "}${r.endUncertain ? "終?" : "  "} ${r.edges.start?.side ?? "-"}/${r.edges.end?.side ?? "-"} 誤差 始 ${row.startErr ?? "-"} 終 ${row.endErr ?? "-"}・リアルタイム 始 ${row.liveStartErr ?? "-"} 終 ${row.liveEndErr ?? "-"}`);
    }
  }
});
