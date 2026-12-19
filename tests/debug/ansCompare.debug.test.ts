// 2 つの答えのどちらが読みに合うかを、区間ごとに 50ms 刻みで比べる（同じ層の手を分けた・まとめたのどちらが見えた通りかを確かめる。正解なしの目の代わり）。
// 各フレームで、その時刻までに回し終えた手を当てた状態を、読めた ID（カメラの面 × マス）といちばん合う向き（24 通り）で照らす。回している途中（どちらかの答えの手の
// 回し始め〜回し終わり）のフレームは数えない。
//   AC_FRAMES=frames.jsonl.gz AC_A=答えA.json AC_B=答えB.json AC_WIN='37.2-38.1,…'（all = 全部） [AC_BIN=50] [AC_MOVING=1（回している途中も数える）] [AC_EXPORT=書き出し（始まりの状態）] [AC_QUIET=1] npx vitest run -c vitest.debug.config.ts tests/debug/ansCompare.debug.test.ts --silent=false
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { it } from "vitest";
import { type CubeState, MOVE_NAMES, VIEW, applyMove, solvedState } from "../../src/cube/model";
import { stickerIds } from "../../src/cube/stickers";
import type { FrameResult } from "../../src/vision/pipeline";
import { loadExport } from "./lib/recording";

type Ans = { moves: { move: number; start: number; end: number }[]; startState?: number[] };
it("2 つの答えを読みで比べる", () => {
  if (!process.env.AC_FRAMES) return;
  const frames = gunzipSync(readFileSync(process.env.AC_FRAMES))
    .toString("utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l) as { t: number; faces: FrameResult["faces"] });
  const load = (p: string) => JSON.parse(readFileSync(p, "utf8")) as Ans;
  const A = load(process.env.AC_A!);
  const B = load(process.env.AC_B!);
  // AC_EXPORT=書き出し: 始まりの状態を書き出しの精密解析の入力から（答えのファイルに startState がないとき）
  if (process.env.AC_EXPORT) {
    const st = (loadExport(process.env.AC_EXPORT) as any).analysis.input.state as number[];
    for (const x of [A, B]) if (!x.startState?.length) x.startState = Array.from(st);
  }
  const statesOf = (a: Ans) => {
    const s: CubeState[] = [Uint8Array.from(a.startState ?? solvedState()) as CubeState];
    for (const m of a.moves) s.push(applyMove(s[s.length - 1], m.move));
    return s.map((x) => stickerIds(x));
  };
  const SA = statesOf(A);
  const SB = statesOf(B);
  const at = (a: Ans, t: number) => a.moves.filter((m) => m.end <= t).length;
  const moving = (a: Ans, t: number) => !process.env.AC_MOVING && a.moves.some((m) => m.start - 20 <= t && t <= m.end + 20);
  const fit = (ids: Int16Array, o: [number, number][]) => {
    let best = 0;
    for (let q = 0; q < 24; q++) {
      let n = 0;
      for (const [c, id] of o) if (ids[VIEW[q * 54 + c]] === id) n++;
      best = Math.max(best, n);
    }
    return best;
  };
  const out: string[] = [];
  // AC_WIN=all: 読みのある全部の時間
  const win = process.env.AC_WIN === "all" ? `${frames[0].t / 1000}-${frames[frames.length - 1].t / 1000 + 0.001}` : process.env.AC_WIN!;
  const quiet = !!process.env.AC_QUIET;
  for (const w of win.split(",")) {
    const [lo, hi] = w.split("-").map((x) => Number(x) * 1000);
    const names = (a: Ans) => a.moves.filter((m) => m.end >= lo && m.start <= hi).map((m) => `${MOVE_NAMES[m.move]}(${(m.start / 1000).toFixed(2)}〜${(m.end / 1000).toFixed(2)})`).join(" ");
    out.push(quiet ? `## ${w} 秒` : `## ${w} 秒\nA: ${names(A)}\nB: ${names(B)}`);
    let sumA = 0;
    let sumB = 0;
    let tot = 0;
    const bin = Number(process.env.AC_BIN ?? 50);
    for (let b = lo; b < hi; b += bin) {
      let fa = 0;
      let fb = 0;
      let n = 0;
      for (const f of frames) {
        if (f.t < b || f.t >= b + bin || moving(A, f.t) || moving(B, f.t)) continue;
        const o: [number, number][] = [];
        for (const x of f.faces) x.ids?.forEach((id, c) => id >= 0 && x.valid[c] && o.push([x.slot * 9 + c, id]));
        if (o.length < 4) continue;
        fa += fit(SA[at(A, f.t)], o);
        fb += fit(SB[at(B, f.t)], o);
        n += o.length;
      }
      if (!n) continue;
      sumA += fa;
      sumB += fb;
      tot += n;
      if (fa !== fb && !quiet) out.push(`${(b / 1000).toFixed(2)}: ID ${n} ｜ A ${fa} ｜ B ${fb}`);
    }
    out.push(`計: ID ${tot} ｜ A ${sumA} ｜ B ${sumB}`);
  }
  process.stdout.write(`${out.join("\n")}\n`);
}, 3_600_000);
