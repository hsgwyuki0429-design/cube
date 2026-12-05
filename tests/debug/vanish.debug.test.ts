// 1 回目の解き直しの候補（前向き・後ろ向き）から、最後に使われた答え（2 回目に入った本は 2 回目の答え・入らなかった本は 1 回目の答え）の
// 状態が消えた所を観測ごとに調べる（「2 回目をなくし、1 回目の中で区間ごとに幅と深さを決める」決まりを作る材料）。
// 材料は realVideo の書き出し（<名前>.obs.json・<名前>.read.json。deepThin・twoPass と同じ）:
//   VN_DIR=フォルダ VN_ONLY="^IMG_5047_full_1500k_s0$" VN_OUT=rows.jsonl npx vitest run -c vitest.debug.config.ts tests/debug/vanish.debug.test.ts --silent=false
// 1 本につき 1 行の JSON: 1 回目・2 回目の答えの形と時間・量、答えの手（時刻つき）、観測ごとの列 per（下の COLS）。
// 前向き・後ろ向きは本体の 1 回目と同じ設定（後ろ向きは打ち切らずに最後まで）。決まりの「その観測をどの幅で見るか」は、その観測の読みと、
// その前の候補（前向きは 1 つ前の観測の後・後ろ向きは 1 つ後の観測の後）の様子だけで決めるので、候補の様子は観測の前のものを出す
import { appendFileSync, readFileSync, readdirSync } from "node:fs";
import { it } from "vitest";
import { type CubeState, applyMove, solvedState } from "../../src/cube/model";
import { DEFAULT_OFFLINE, OfflineForward, type OfflineOptions, type OfflineResult, type OfflineStats, decodeOffline, reversedObservations } from "../../src/track/offline";
import { type Hypothesis, MoveDecoder } from "../../src/track/decoder";
import { judgeBackwardStart, stableFrames } from "../../src/track/startCheck";
import type { Observation } from "../../src/track/types";
import type { RawObs, Reading } from "./piecesBench.debug.test";

// refine.ts の DEEP_DECODER と同じ（2 回目）
const DEEP_DECODER = { beamWidth: 256, maxMovesPerStep: 4, deepHyps: Number.POSITIVE_INFINITY };

// 観測ごとの列
export const COLS = [
  "t", // 観測の時刻（ms）
  "ids", // 読めた ID（マス）の数
  "faces", // 面の数
  "gap", // 前の観測からの間（ms）
  "refMoves", // 前の観測からこの観測までに、答えで回し終えた手の数
  "turns", // 回している層の手がかりの数（Observation.turns）
  // 前向き: この観測の前の候補（1 つ前の観測の後）の様子と、この観測の後に答えの状態が候補にあるか
  "fN", // 候補の数（前）
  "fNear1", // 一番から 1 以内の候補の数（前）
  "fNear3", // 3 以内（前）
  "fObs", // 一番の候補の、前の観測の矛盾
  "fHas", // この観測の後、答えの状態が候補にあるか（1/0）
  "fRank", // その順位（なければ -1）
  "fGap", // 一番との点差（なければ -1）
  // 後ろ向き（時間を逆に進む: 「前」= 1 つ後の観測の後）
  "bN",
  "bNear1",
  "bNear3",
  "bObs",
  "bHas",
  "bRank",
  "bGap",
] as const;

const key = (s: ArrayLike<number>) => String.fromCharCode(...Array.from(s));

it("1 回目の候補から答えの状態が消えた所", () => {
  const dir = process.env.VN_DIR;
  if (!dir) return;
  const only = new RegExp(process.env.VN_ONLY ?? ".");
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
    const end = raw.end ? Uint8Array.from(raw.end) : solvedState();
    const valid = obs.filter((o) => o.faces.length);
    const N = valid.length;
    const startCheck: OfflineOptions["startCheck"] = (s, until) => judgeBackwardStart(s, start, stableFrames(rd.readings.filter((r) => r.t < until - 100))).ok;
    // 本体と同じ 1 回目（refine.ts の offlineOptions）と 2 回目（DEEP_DECODER・後ろ向き 60 秒）
    const base: OfflineOptions = { decoder: { beamWidth: 32, maxMovesPerStep: 3, rotationCost: 1.5, ...DEFAULT_OFFLINE.decoder }, backwardMs: 30000, startCheck };
    const t0 = performance.now();
    const pre = new OfflineForward(start, base);
    for (const o of valid) pre.feed(o);
    const fwdMs = performance.now() - t0;
    const t1 = performance.now();
    const st1: OfflineStats = { fwdMs: 0, backMs: 0, bridgeMs: 0, finishMs: 0, backStop: 0 };
    const st2: OfflineStats = { fwdMs: 0, backMs: 0, bridgeMs: 0, finishMs: 0, backStop: 0 };
    const first = decodeOffline(obs, start, end, raw.lastT, { ...base, stats: st1 }, pre);
    const firstMs = performance.now() - t1;
    let used: OfflineResult = first;
    let deepMs = 0;
    let deepMethod: string | null = null;
    if (first.method !== "meet" && first.method !== "backward") {
      const t2 = performance.now();
      const deep = decodeOffline(obs, start, end, raw.lastT, { ...base, decoder: { ...base.decoder, ...DEEP_DECODER }, backwardMs: 60000, stats: st2 });
      deepMs = performance.now() - t2;
      deepMethod = deep.method;
      const g = (r: OfflineResult) => r.moves.filter((m) => m.inferred).length;
      if (deep.reachedEnd && (!first.reachedEnd || g(deep) < g(first) || (g(deep) === g(first) && deep.method === "meet"))) used = deep;
    }
    // 答えの状態の列: 観測の時刻にありうる状態（回し終えた手の後〜回し始めた手の後。回している途中はどちらでも）
    const ans = used.moves.map((m) => ({ move: m.move, start: m.t0 ?? m.t, end: m.t }));
    const S: string[] = [];
    let s: CubeState = used.startState ?? start;
    S.push(key(s));
    for (const m of ans) {
      s = applyMove(s, m.move);
      S.push(key(s));
    }
    const cands = (t: number) => {
      let i0 = 0;
      while (i0 < ans.length && ans[i0].end <= t) i0++;
      let i1 = i0;
      while (i1 < ans.length && ans[i1].start <= t) i1++;
      return new Set(S.slice(i0, i1 + 1));
    };
    const where = (hyps: readonly Hypothesis[], t: number): [number, number] => {
      const c = cands(t);
      const i = hyps.findIndex((h) => c.has(key(h.state)));
      return i < 0 ? [-1, -1] : [i, +(hyps[i].cost - hyps[0].cost).toFixed(2)];
    };
    const look = (hyps: readonly Hypothesis[]) => {
      if (!hyps.length) return [0, 0, 0, -1];
      const c0 = hyps[0].cost;
      return [hyps.length, hyps.filter((h) => h.cost <= c0 + 1).length, hyps.filter((h) => h.cost <= c0 + 3).length, +hyps[0].obsCost.toFixed(2)];
    };
    // 後ろ向きを最後まで（本体の 1 回目と同じ設定。打ち切らない）
    const bwd = new MoveDecoder(end, base.decoder);
    bwd.prior = pre.fwd.prior;
    const rev = reversedObservations(valid, raw.lastT);
    const bBefore: (readonly Hypothesis[])[] = new Array(N);
    const bAfter: (readonly Hypothesis[])[] = new Array(N);
    let prevB: readonly Hypothesis[] = bwd.hypotheses();
    for (let j = 0; j < N; j++) {
      const k = N - 1 - j;
      bBefore[k] = prevB;
      bwd.observe(rev[j]);
      bAfter[k] = [...bwd.hypotheses()];
      prevB = bAfter[k];
    }
    const per: number[][] = [];
    let prevF: readonly Hypothesis[] = [];
    for (let k = 0; k < N; k++) {
      const o = valid[k];
      const ids = o.faces.reduce((a, f) => a + (f.ids ? Array.from(f.ids).filter((x) => x >= 0).length : 0), 0);
      const gap = k > 0 ? o.t - valid[k - 1].t : 0;
      const tPrev = k > 0 ? valid[k - 1].t : Number.NEGATIVE_INFINITY;
      const refMoves = ans.filter((m) => m.end > tPrev && m.end <= o.t).length;
      const fA = pre.F[k].hyps;
      const [fRank, fGap] = where(fA, o.t);
      const [bRank, bGap] = where(bAfter[k], o.t);
      per.push([
        Math.round(o.t),
        ids,
        o.faces.length,
        Math.round(gap),
        refMoves,
        o.turns?.length ?? 0,
        ...look(prevF),
        fRank >= 0 ? 1 : 0,
        fRank,
        fGap,
        ...look(bBefore[k]),
        bRank >= 0 ? 1 : 0,
        bRank,
        bGap,
      ]);
      prevF = fA;
    }
    const row = {
      name,
      obs: N,
      first: first.method,
      deep: deepMethod,
      used: used === first ? "first" : "deep",
      reached: used.reachedEnd,
      inferred: used.moves.filter((m) => m.inferred).length,
      fwdMs: Math.round(fwdMs),
      firstMs: Math.round(firstMs),
      deepMs: Math.round(deepMs),
      // 量: 1 回目の後ろ向き・2 回目の前向き・後ろ向きで評価した候補の数、橋渡しで調べた観測の数（ms は段ごと）
      st1: { backEvals: st1.backEvals ?? 0, bridgeSteps: st1.bridgeSteps ?? 0, backMs: Math.round(st1.backMs), bridgeMs: Math.round(st1.bridgeMs), finishMs: Math.round(st1.finishMs) },
      st2: deepMethod ? { fwdEvals: st2.fwdEvals ?? 0, backEvals: st2.backEvals ?? 0, bridgeSteps: st2.bridgeSteps ?? 0, fwdMs: Math.round(st2.fwdMs), backMs: Math.round(st2.backMs), bridgeMs: Math.round(st2.bridgeMs), finishMs: Math.round(st2.finishMs) } : null,
      moves: ans.map((m) => [m.move, Math.round(m.start), Math.round(m.end)]),
      cols: COLS,
      per,
    };
    appendFileSync(process.env.VN_OUT ?? "/dev/null", `${JSON.stringify(row)}\n`);
    console.log(`${name}: ${first.method}${deepMethod ? ` → ${deepMethod}（${row.used}）` : ""}・観測 ${N}・前向き ${row.fwdMs}ms・1 回目 ${row.firstMs}ms・2 回目 ${row.deepMs}ms`);
  }
}, 36000000);
