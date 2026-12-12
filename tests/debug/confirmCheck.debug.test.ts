// 1 回目の meet 以外の答え（1 回目の bridge・2 回目）の確定の手を確かめる案（RefineInput.confirmCheck: all・fine）を、今（old）と並べる
// （docs/history.md の「偽の確定の確かめ」）。材料は realVideo の REAL_METHODS=old,old-ccall,old-ccfine の行（refiner.sh か書き出しの realVideo）。
//   CC_ROWS=rows.jsonl（いくつでも: カンマ区切り）[CC_OUT=行.jsonl] PB_TRUTH=… PB_BM=…（bench-2）か FC_TRUTH=フォルダ（実機の書き出し）
//   npx vitest run -c vitest.debug.config.ts tests/debug/confirmCheck.debug.test.ts --silent=false
// 本ごと・方法ごとに: 完成・確定の間違い（まとめた形 / 状態で照らす）・推定・直った間違い（状態で照らす間違いの減り）・推定になった正しい手
// （old の確定で正しい手 − この方法の確定で正しい手）・記録の状態（done / 一部推定 / 速報値: refinerCompare と同じ決め方）・両端の時刻と、old との違い
import { appendFileSync, readFileSync } from "node:fs";
import { it } from "vitest";
import { solvedState, statesEqual } from "../../src/cube/model";
import { alignment, canonical, canonicalWithIndex } from "../../src/track/pieces/decode";
import { loadTruth, truthIndex, wrongByStateIdx } from "./falseConfirm.debug.test";

type Timed = { move: number; start: number; end: number; inferred?: boolean };
type Row = {
  name: string;
  method: string;
  used: string;
  solved: boolean;
  startState: number[] | null;
  timed: Timed[];
  start: number | null;
  end: number | null;
  startUncertain: boolean;
  endUncertain: boolean;
  startMoveInferred?: boolean;
  endMoveInferred?: boolean;
  gapped: boolean;
  stage: string | null;
  inferred: number;
  ms: number;
  confirmChecked?: number;
};

function analysisOf(r: Row): "done" | "partial" | "failed" {
  if (!r.solved || !r.timed.length || r.start === null || r.end === null) {
    const begin = r.timed.length && r.start !== null && !r.startUncertain;
    const finish = r.gapped && r.end !== null && !r.endUncertain;
    return begin || finish ? "partial" : "failed";
  }
  return !r.startUncertain && !r.endUncertain ? "done" : "partial";
}

it("偽の確定の確かめ（confirmCheck）を並べる", () => {
  const files = process.env.CC_ROWS;
  if (!files) return;
  const rows = files
    .split(",")
    .flatMap((f) => readFileSync(f, "utf8").trim().split("\n"))
    .map((l) => JSON.parse(l) as Row);
  const names = [...new Set(rows.map((r) => r.name))];
  const lines: string[] = [];
  for (const name of names) {
    const base = rows.find((r) => r.name === name && r.method === "old");
    if (!base) continue;
    const truth = loadTruth(name, base.startState ?? Array.from(solvedState()));
    for (const r of rows.filter((x) => x.name === name)) {
      const startDiff = !!truth && !!r.startState && !statesEqual(Uint8Array.from(r.startState), truth.start);
      const solved = r.solved && !startDiff;
      let sure = -1;
      let state = -1;
      let fixed = 0;
      let demoted = 0;
      let newInf = 0;
      const sameMoves = r.timed.length === base.timed.length && r.timed.every((m, i) => m.move === base.timed[i].move);
      // 確定で正しい手（状態で照らして）の数。推定にすると、層の動きを見た往復（separateMotions）がまとまって手順が短くなることがあるので、
      // 手の番号ではなく数で比べる: 推定になった正しい手 = old の確定で正しい手 − この方法の確定で正しい手、直った = 状態で照らす間違いの減り
      let okConfirmed = -1;
      let baseOk = -1;
      let baseState = -1;
      if (truth && solved) {
        const ms = r.timed;
        const c = canonicalWithIndex(ms.map((m) => m.move));
        const map = alignment(
          c.map((x) => x.m),
          canonical(truth.moves.map((m) => m.move)),
        );
        sure = c.filter((x, i) => map[i] < 0 && x.idx.every((q) => !ms[q].inferred)).length;
        const tIdx = truthIndex(truth);
        state = wrongByStateIdx(ms, truth.start, tIdx).length;
        okConfirmed = ms.filter((m) => !m.inferred).length - state;
        baseState = wrongByStateIdx(base.timed, truth.start, tIdx).length;
        baseOk = base.timed.filter((m) => !m.inferred).length - baseState;
        fixed = baseState - state;
        demoted = baseOk - okConfirmed;
      }
      if (sameMoves) newInf = r.timed.filter((m, i) => m.inferred && !base.timed[i].inferred).length;
      {
      }
      const out = {
        name,
        method: r.method,
        used: r.used,
        stage: r.stage,
        solved,
        truth: !!truth,
        sure,
        state,
        inferred: r.inferred,
        newInf,
        moves: r.timed.length,
        confirmed: r.timed.filter((m) => !m.inferred).length,
        okConfirmed,
        fixed,
        demoted,
        sameMoves,
        analysis: analysisOf(r),
        start: r.start === null ? null : Math.round(r.start),
        end: r.end === null ? null : Math.round(r.end),
        startUncertain: r.startUncertain,
        endUncertain: r.endUncertain,
        startMoveInferred: !!r.startMoveInferred,
        endMoveInferred: !!r.endMoveInferred,
        edgesSame: r.start === base.start && r.end === base.end && r.startUncertain === base.startUncertain && r.endUncertain === base.endUncertain,
        confirmChecked: r.confirmChecked ?? 0,
        ms: r.ms,
      };
      if (process.env.CC_OUT) appendFileSync(process.env.CC_OUT, `${JSON.stringify(out)}\n`);
      lines.push(
        `${name.padEnd(26)} ${r.method.padEnd(11)} ${(r.stage === "deep" ? "2 回目 " : "") + r.used} ${solved ? "完成" : "未完"} 間違い ${sure}/${state} 手 ${r.timed.length}・推定 ${r.inferred}（直った ${fixed}・推定になった正しい手 ${demoted}${sameMoves ? "" : "・まとまって手順が変わった"}） ${out.analysis} 端 ${out.start}〜${out.end}${r.startUncertain ? " 始め不確か" : ""}${r.endUncertain ? " 終わり不確か" : ""}${out.startMoveInferred ? " 始めの手は推定" : ""}${out.endMoveInferred ? " 終わりの手は推定" : ""}${out.edgesSame ? "" : " ← 端が old と違う"} ${(r.ms / 1000).toFixed(1)}秒`,
      );
    }
  }
  process.stdout.write(`${lines.join("\n")}\n`);
}, 600000);
