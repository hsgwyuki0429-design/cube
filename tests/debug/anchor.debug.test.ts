// 「読めた ID で状態が決まっているか」で危ない区間を見つけられるか（src は変えない。2026-12-05）。
// 観測ごとに、状態 S に 1 手（と 2 手まで）足した状態のどれもが、その観測の確かな読み（既定は 1 枚ごとの startCheck の sureCellsOf。
// AN_FRAMES=stable で stableFrames: 前後 2 枚ずつ同じフレーム）と食い違うなら、その観測を「錨」とする（ピース方式の verifyPath の錨と同じ考え。姿勢はフレームごとに 24 通りの
// どれでもよい: 持ち替えで説明できる別の状態は「打ち消せていない」）。錨と錨の間に錨でない観測があれば、その間は「危ない区間」。
// S は 2 通り:
//   fwd: 1 回目の前向き（本体の 1 回目と同じ設定）の、その観測の後の一番の仮説（本体で 1 回目の後にすぐ分かる）
//   ans: 本体の流れの答え（AN_ANS の行: realVideo の REAL_METHODS_OUT。回している途中の手は前後どちらでも合う方）
// 材料は realVideo の書き出し（<名前>.obs.json・<名前>.read.json。vanish と同じ）:
//   AN_DIR=フォルダ AN_ONLY="^IMG_5047_full_1500k_s0$" AN_ANS=rows.jsonl AN_METHOD=old AN_OUT=rows.jsonl \
//     PB_TRUTH=$BENCH/truth PB_BM=$BENCH/bm npx vitest run -c vitest.debug.config.ts tests/debug/anchor.debug.test.ts --silent=false
// 1 本につき 1 行の JSON: 観測ごとの列 per（下の COLS）、答えの確定の間違いの時刻（正解があるとき: refinerCompare と同じ wrongSure・
// wrongByState の、まとめた形の手の回し始め〜回し終わり）、錨を調べた時間。まとめは python（docs/history.md の表）
import { appendFileSync, readFileSync, readdirSync } from "node:fs";
import { it } from "vitest";
import { type CubeState, VIEW, applyMove, solvedState, statesEqual } from "../../src/cube/model";
import { stickerIds } from "../../src/cube/stickers";
import { alignment, canonical, canonicalWithIndex } from "../../src/track/pieces/decode";
import { DEFAULT_OFFLINE, OfflineForward, type OfflineOptions } from "../../src/track/offline";
import { type StableFrame, stableFrames, sureCellsOf } from "../../src/track/startCheck";
import type { Observation } from "../../src/track/types";
import { type RawObs, type Reading, truthOf, wrongByState } from "./piecesBench.debug.test";

// 確かな読みのフレームを観測に割り当てる: 観測の時刻 + LEAD より前の、いちばん新しい観測（確かな読みのフレームは前後 2 枚の真ん中なので、
// 観測（33ms 続いた所で出る）より少し後になる）
const LEAD = 40;
// 食い違いを数える上限（これ以上は同じ）
const CAP = 3;

export const COLS = [
  "t", // 観測の時刻（ms）
  "frames", // 割り当てた確かな読みのフレームの数
  "cells", // そのマスの数の中央
  "fFit", // fwd: S と食い違わないフレームの数
  "fPin1", // fwd: 1 手を足した状態のうち、食い違いがいちばん少ないものの食い違い（マス。合うフレームだけで。CAP まで）
  "fPin2", // fwd: 2 手まで
  "aFit",
  "aPin1",
  "aPin2",
  "us", // fwd の錨を調べた時間（µs）
  "fwdUs", // 前向きのこの観測の時間（µs）
] as const;

const key = (s: ArrayLike<number>) => String.fromCharCode(...Array.from(s));

// 1 手・2 手までの近くの状態（S と同じ状態は除く）
function neighbors(s: CubeState): { one: CubeState[]; two: CubeState[] } {
  const seen = new Set<string>([key(s)]);
  const one: CubeState[] = [];
  const two: CubeState[] = [];
  for (let a = 0; a < 18; a++) {
    const x = applyMove(s, a);
    const k = key(x);
    if (!seen.has(k)) {
      seen.add(k);
      one.push(x);
    }
  }
  for (let a = 0; a < 18; a++) {
    const x = applyMove(s, a);
    for (let b = 0; b < 18; b++) {
      if (Math.floor(a / 3) === Math.floor(b / 3)) continue;
      const y = applyMove(x, b);
      const k = key(y);
      if (seen.has(k)) continue;
      seen.add(k);
      two.push(y);
    }
  }
  return { one, two };
}

// フレームの食い違い: 24 通りの姿勢のうち、いちばん少ない食い違いのマスの数（CAP まで）
function misfit(ids: Int16Array, fr: StableFrame): number {
  let best = CAP;
  for (let o = 0; o < 24 && best > 0; o++) {
    let n = 0;
    for (const [p, x] of fr.cells) if (ids[VIEW[o * 54 + p]] !== x && ++n >= best) break;
    if (n < best) best = n;
  }
  return best;
}

// 状態 S の錨の物差し: 合うフレームの数と、近くの状態の、合うフレームでの食い違いの合計のいちばん少ないもの（1 手・2 手まで）
function pin(s: CubeState, frames: StableFrame[]): { fit: number; pin1: number; pin2: number } {
  if (!frames.length) return { fit: 0, pin1: -1, pin2: -1 };
  const ids = stickerIds(s);
  const fit = frames.filter((fr) => misfit(ids, fr) === 0);
  if (!fit.length) return { fit: 0, pin1: -1, pin2: -1 };
  const nb = neighbors(s);
  const worst = (list: CubeState[], cap: number) => {
    let m = cap;
    for (const x of list) {
      const xi = stickerIds(x);
      let sum = 0;
      for (const fr of fit) if ((sum += misfit(xi, fr)) >= m) break;
      if (sum < m) m = sum;
      if (m === 0) break;
    }
    return m;
  };
  const pin1 = worst(nb.one, CAP);
  const pin2 = pin1 === 0 ? 0 : worst(nb.two, pin1);
  return { fit: fit.length, pin1, pin2: Math.min(pin1, pin2) };
}

type AnsRow = { name: string; method: string; solved: boolean; startState: number[] | null; timed: { move: number; start: number; end: number; inferred?: boolean }[] };

it("錨（読めた ID で状態が決まっている観測）と危ない区間", () => {
  const dir = process.env.AN_DIR;
  if (!dir) return;
  const only = new RegExp(process.env.AN_ONLY ?? ".");
  const ansRows = process.env.AN_ANS
    ? readFileSync(process.env.AN_ANS, "utf8")
        .trim()
        .split("\n")
        .map((l) => JSON.parse(l) as AnsRow)
        .filter((r) => r.method === (process.env.AN_METHOD ?? "old"))
    : [];
  const names = readdirSync(dir)
    .filter((f) => f.endsWith(".obs.json"))
    .map((f) => f.slice(0, -9))
    .filter((n) => only.test(n))
    .sort();
  for (const name of names) {
    const raw = JSON.parse(readFileSync(`${dir}/${name}.obs.json`, "utf8")) as { start: number[]; end: number[] | null; lastT: number; obs: RawObs[] };
    const rd = JSON.parse(readFileSync(`${dir}/${name}.read.json`, "utf8")) as { start: number[]; readings: Reading[] };
    const obs: Observation[] = raw.obs.map((o) => ({
      ...o,
      faces: o.faces.map((f) => ({ slot: f.slot, cost: Float32Array.from(f.cost), labels: Int8Array.from(f.labels), ...(f.ids ? { ids: Int16Array.from(f.ids), idCost: Float32Array.from(f.idCost!) } : {}) })),
    }));
    const start = Uint8Array.from(raw.start);
    const valid = obs.filter((o) => o.faces.length);
    const N = valid.length;
    // 本体と同じ 1 回目の前向き（refine.ts の offlineOptions: vanish と同じ）
    const base: OfflineOptions = { decoder: { beamWidth: 32, maxMovesPerStep: 3, rotationCost: 1.5, ...DEFAULT_OFFLINE.decoder }, backwardMs: 30000 };
    const pre = new OfflineForward(start, base);
    const fwdUs: number[] = [];
    for (const o of valid) {
      const t0 = performance.now();
      pre.feed(o);
      fwdUs.push(Math.round((performance.now() - t0) * 1000));
    }
    // 確かな読みのフレームを観測に。AN_FRAMES=stable: 前後 2 枚ずつ同じ（startCheck）・既定 sure: 1 枚の確かな読みのマス（sureCellsOf。
    // ソルブ中の速い所は 5 枚続かないので、stable だとほとんどの観測にフレームがない）
    const sf: StableFrame[] =
      process.env.AN_FRAMES === "stable"
        ? stableFrames(rd.readings)
        : rd.readings.map((r) => ({ t: r.t, cells: [...sureCellsOf(r.faces)] })).filter((fr) => fr.cells.length > 0);
    const byObs: StableFrame[][] = valid.map(() => []);
    let k = -1;
    for (const fr of sf) {
      while (k + 1 < N && valid[k + 1].t <= fr.t + LEAD) k++;
      if (k >= 0) byObs[k].push(fr);
    }
    // 本体の流れの答え
    const ans = ansRows.find((r) => r.name === name) ?? null;
    const aStart: CubeState = ans?.startState ? Uint8Array.from(ans.startState) : start;
    const aMoves = ans ? ans.timed : [];
    const aStates: CubeState[] = [aStart];
    for (const m of aMoves) aStates.push(applyMove(aStates[aStates.length - 1], m.move));
    // 観測の時刻の答えの状態: 回し終えた手の後（回している途中の手は前後どちらでも、合うフレームの多い方）
    const ansAt = (t: number, frames: StableFrame[]): CubeState => {
      let i0 = 0;
      while (i0 < aMoves.length && aMoves[i0].end <= t) i0++;
      let i1 = i0;
      while (i1 < aMoves.length && aMoves[i1].start <= t) i1++;
      let best = aStates[i0];
      let bestFit = -1;
      for (let i = i0; i <= i1; i++) {
        const ids = stickerIds(aStates[i]);
        const f = frames.filter((fr) => misfit(ids, fr) === 0).length;
        if (f > bestFit) {
          bestFit = f;
          best = aStates[i];
        }
      }
      return best;
    };
    const per: number[][] = [];
    let usSum = 0;
    for (let j = 0; j < N; j++) {
      const frames = byObs[j];
      const t0 = performance.now();
      const f = pin(pre.F[j].hyps[0].state, frames);
      const us = Math.round((performance.now() - t0) * 1000);
      usSum += us;
      const a = ans ? pin(ansAt(valid[j].t, frames), frames) : { fit: 0, pin1: -1, pin2: -1 };
      const cells = frames.map((fr) => fr.cells.length).sort((x, y) => x - y);
      per.push([Math.round(valid[j].t), frames.length, cells.length ? cells[cells.length >> 1] : 0, f.fit, f.pin1, f.pin2, a.fit, a.pin1, a.pin2, us, fwdUs[j]]);
    }
    // 確定の間違い（正解があるとき。refinerCompare と同じ: 完成し、始まりの状態が正解と同じ本だけ）
    let wrongSure: number[][] = [];
    let wrongState: string[] = [];
    let solved = false;
    if (ans) {
      const t = truthOf(name, Array.from(solvedState()));
      if (t) {
        const startDiff = !!ans.startState && !statesEqual(Uint8Array.from(ans.startState), t.start);
        solved = ans.solved && !startDiff;
        if (solved) {
          const ms = ans.timed;
          const c = canonicalWithIndex(ms.map((m) => m.move));
          const map = alignment(
            c.map((x) => x.m),
            canonical(t.moves.map((m) => m.move)),
          );
          wrongSure = c
            .map((x, i) => ({ x, i }))
            .filter(({ x, i }) => map[i] < 0 && x.idx.every((q) => !ms[q].inferred))
            .map(({ x }) => [Math.round(Math.min(...x.idx.map((q) => ms[q].start))), Math.round(Math.max(...x.idx.map((q) => ms[q].end)))]);
          wrongState = wrongByState(
            ms.map((m) => ({ move: m.move, inferred: m.inferred, t: m.start })),
            t.moves,
            t.start,
          ).at;
        }
      }
    }
    const row = {
      name,
      obs: N,
      ans: !!ans,
      solved,
      truth: solved || (ans ? !!truthOf(name, Array.from(solvedState())) : false),
      solveFrom: aMoves.length ? Math.round(aMoves[0].start) : null,
      solveTo: aMoves.length ? Math.round(aMoves[aMoves.length - 1].end) : null,
      moves: aMoves.map((m) => [m.move, Math.round(m.start), Math.round(m.end), m.inferred ? 1 : 0]),
      wrongSure,
      wrongState,
      anchorUsMean: Math.round(usSum / Math.max(1, N)),
      cols: COLS,
      per,
    };
    appendFileSync(process.env.AN_OUT ?? "/dev/null", `${JSON.stringify(row)}\n`);
    const anchors = per.filter((p) => p[3] > 0 && p[5] > 0).length;
    console.log(`${name}: 観測 ${N}・錨（fwd・2 手まで）${anchors}・1 観測 ${row.anchorUsMean}µs・確定の間違い ${wrongSure.length}/${wrongState.length}`);
  }
}, 36000000);
