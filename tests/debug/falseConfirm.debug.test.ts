// 偽の確定（間違った手を「確定」と出したもの）の出どころを分ける（docs/history.md の「偽の確定はどこから出るか」。src は変えない）。
// 材料は refiner.sh（REAL_METHODS=old）の rows.jsonl と、同じ走りの観測の書き出し（realVideo の REAL_OBS: 解き直しの設定つき）。
//   FC_DIR=観測のフォルダ（<名前>.obs.json）FC_ROWS=rows.jsonl FC_OUT=手ごとの行.jsonl [FC_ONLY=正規表現] [FC_METHOD=old]
//   正解: PB_TRUTH・PB_BM（bench-2: piecesBench の truthOf）か FC_TRUTH=フォルダ（名前に含まれる <キー>.json: 実機の書き出しの buildTruth）
//   npx vitest run -c vitest.debug.config.ts tests/debug/falseConfirm.debug.test.ts --silent=false
// 確定の間違いは 2 つの物差し（refinerCompare と同じ。完成し、始まりの状態が正解と同じ本だけ）:
//   sure = まとめた形で正解と対応しない確定の手（まとめた 1 手ごと）・state = 状態で照らす（答えの手 1 つごと。往復も数える）
// 1 手ごとに付けるもの:
//   a. how: 答えの方法（meet・bridge・backward・forward-finish・forward・finishDeep。2 回目の答えは deep-…。止めた時刻の解き直しの手は stop）と、
//      meet・bridge なら手がつないだ所のどちら側か（head = 前向き・tail = 後ろ向き・join = またぐ）
//   b. fLost・bLost: その手の ±300ms（Wide: ±1000ms）の観測で、答えを出した段の前向き・後ろ向き（打ち切らずに全部の観測）の最良の
//      仮説の矛盾が LOST_COST（3）以上だったか
//   c. fbAgree: 手の前後の観測で、前向きの最良と後ろ向きの最良が同じ状態か。ansF・ansB: 答えの状態がそれぞれと同じか。
//      fTruth・bTruth: 手の後の観測で、前向き・後ろ向きの最良の状態が正解の手順の途中の状態か（「前向きを選べば直るか」）
//   d. edge: 答えの最初の手の回し始め・最後の手の回し終わりから 1 秒以内か
//   e. truthWeak: 正解の推定の手がその手の ±300ms にあるか（正解が怪しい）
//   roundtrip: state だけで間違い（まとめた形では消える往復）
import { appendFileSync, readFileSync, readdirSync } from "node:fs";
import { it } from "vitest";
import { type CubeState, MOVE_NAMES, OPPOSITE, applyMove, solvedState, statesEqual } from "../../src/cube/model";
import { type Hypothesis, MoveDecoder } from "../../src/track/decoder";
import { DEFAULT_OFFLINE, OfflineForward, type OfflineOptions, reversedObservations } from "../../src/track/offline";
import { alignment, canonical, canonicalWithIndex } from "../../src/track/pieces/decode";
import type { Observation } from "../../src/track/types";
import { DEEP_DECODER } from "../../src/vision/refine";
import { type RawObs, truthOf } from "./piecesBench.debug.test";

const LOST_COST = 3; // offline.ts と同じ
const NEAR = 300;
const WIDE = 1000;
const EDGE = 1000;
const DEEP_BACK_EVALS = 1_500_000; // refine.ts の 2 回目の後ろ向きの量の上限と同じ

type Timed = { move: number; start: number; end: number; inferred?: boolean };
type Row = {
  name: string;
  method: string;
  used: string;
  solved: boolean;
  startState: number[] | null;
  timed: Timed[];
  stage: string | null;
  fallback?: string;
  passes: { first: string; firstJoinT: number | null; deep?: string; deepJoinT?: number | null };
  stopCut: { how: string; dropped: number } | null;
  stop: number[] | null;
  stopUsed?: number[] | null;
};
export type Truth = { start: CubeState; moves: { move: number; start: number; end: number; inferred?: boolean }[] };

const skey = (s: ArrayLike<number>) => String.fromCharCode(...Array.from(s));

// 正解の手順の途中の状態（半回転の途中・反対の面の 2 手の入れ替えも: piecesBench の wrongByState と同じ）→ 位置
export function truthIndex(t: Truth): Map<string, number[]> {
  const idx = new Map<string, number[]>();
  const put = (x: CubeState, i: number) => {
    const k = skey(x);
    const l = idx.get(k);
    if (l) l.push(i);
    else idx.set(k, [i]);
  };
  const S: CubeState[] = [t.start];
  for (const m of t.moves) S.push(applyMove(S[S.length - 1], m.move));
  S.forEach((x, i) => put(x, i));
  t.moves.forEach((m, k) => {
    const f = Math.floor(m.move / 3);
    if (m.move % 3 === 1) {
      put(applyMove(S[k], f * 3), k + 0.5);
      put(applyMove(S[k], f * 3 + 2), k + 0.5);
    }
    const n = t.moves[k + 1];
    if (n && Math.floor(n.move / 3) === OPPOSITE[f]) put(applyMove(S[k], n.move), k + 0.5);
  });
  return idx;
}

// 状態で照らした確定の間違い（wrongByState と同じ判定で、手の番号を返す）
export function wrongByStateIdx(ms: Timed[], start: CubeState, idx: Map<string, number[]>): number[] {
  let s: CubeState = start;
  const out: number[] = [];
  ms.forEach((m, i) => {
    const a = idx.get(skey(s));
    const t = applyMove(s, m.move);
    const b = idx.get(skey(t));
    if (!m.inferred && !(a && b && a.some((x) => b.some((y) => y >= x)))) out.push(i);
    s = t;
  });
  return out;
}

export function loadTruth(name: string, rdStart: number[]): Truth | null {
  const dir = process.env.FC_TRUTH;
  if (dir) {
    const f = readdirSync(dir).find((x) => /^\d+\.json$/.test(x) && name.includes(x.slice(0, -5)));
    if (!f) return null;
    const t = JSON.parse(readFileSync(`${dir}/${f}`, "utf8")) as { startState: number[]; moves: Truth["moves"] };
    return { start: Uint8Array.from(t.startState), moves: t.moves };
  }
  const t = truthOf(name, rdStart);
  return t ? { start: t.start, moves: t.moves as Truth["moves"] } : null;
}

type Snap = { state: CubeState; obsCost: number } | null;

// 答えを出した段と同じ設定で、前向き（全部の観測）と後ろ向き（打ち切らずに全部の観測。2 回目は量の上限まで）の各観測の最良の仮説
function traces(obs: Observation[], start: CubeState, end: CubeState, lastT: number, options: OfflineOptions, deep: boolean): { F: Snap[]; B: Snap[]; bEvals: number } {
  const pre = new OfflineForward(start, options);
  for (const o of obs) pre.feed(o);
  const top = (h: readonly Hypothesis[]): Snap => (h[0] ? { state: h[0].state, obsCost: h[0].obsCost } : null);
  const F = pre.F.map((s) => top(s.hyps));
  const bwd = new MoveDecoder(end, options.decoder);
  bwd.prior = pre.fwd.prior;
  const rev = reversedObservations(obs, lastT);
  const B: Snap[] = new Array(obs.length).fill(null);
  for (let j = 0; j < rev.length; j++) {
    if (deep && bwd.totalExpanded > DEEP_BACK_EVALS) break;
    bwd.observe(rev[j]);
    B[obs.length - 1 - j] = top(bwd.hypotheses());
  }
  return { F, B, bEvals: bwd.totalExpanded };
}

it("偽の確定の出どころを分ける", () => {
  const dir = process.env.FC_DIR;
  if (!dir) return;
  const only = new RegExp(process.env.FC_ONLY ?? ".");
  const want = process.env.FC_METHOD ?? "old";
  const rows = readFileSync(process.env.FC_ROWS!, "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l) as Row)
    .filter((r) => r.method === want && only.test(r.name));
  for (const row of rows) {
    const f = `${dir}/${row.name}.obs.json`;
    let raw: { start: number[]; end: number[] | null; lastT: number; options?: Partial<OfflineOptions>; obs: RawObs[] };
    try {
      raw = JSON.parse(readFileSync(f, "utf8"));
    } catch {
      console.log(`${row.name}: 観測の書き出しがない`);
      continue;
    }
    const truth = loadTruth(row.name, raw.start);
    const startDiff = !!row.startState && !!truth && !statesEqual(Uint8Array.from(row.startState), truth.start);
    const base = { name: row.name, used: row.used, stage: row.stage, fallback: row.fallback ?? "", solved: row.solved, truth: !!truth, startDiff };
    if (!truth || !row.solved || startDiff) {
      appendFileSync(process.env.FC_OUT ?? "/dev/null", `${JSON.stringify({ ...base, video: true, sure: 0, state: 0 })}\n`);
      console.log(`${row.name}: 数えない（${!truth ? "正解なし" : !row.solved ? "完成しない" : "始まりが正解と違う"}）`);
      continue;
    }
    const ms = row.timed;
    const tIdx = truthIndex(truth);
    // まとめた形の間違い: まとめた 1 手 = 答えの手の番号の組
    const c = canonicalWithIndex(ms.map((m) => m.move));
    const map = alignment(
      c.map((x) => x.m),
      canonical(truth.moves.map((m) => m.move)),
    );
    const sure = c.filter((x, i) => map[i] < 0 && x.idx.every((q) => !ms[q].inferred)).map((x) => x.idx);
    const sureSet = new Set(sure.flat());
    const state = wrongByStateIdx(ms, truth.start, tIdx).map((i) => [i]);
    const items = [...sure.map((idx) => ({ measure: "sure", idx })), ...state.map((idx) => ({ measure: "state", idx }))];
    const line0: Record<string, unknown> = { ...base, video: true, sure: sure.length, state: state.length, moves: ms.length, inferred: ms.filter((m) => m.inferred).length };
    console.log(`${row.name}: ${row.stage === "deep" ? "2 回目 " : ""}${row.used}${row.fallback ? `（${row.fallback}）` : ""}・確定の間違い まとめた形 ${sure.length}・状態 ${state.length}`);
    // FC_ALL=1: 間違いのない本も前向き・後ろ向きを通し、確定の手のうち「手を出した側の探索が見失っていた」手を数える（確かめの費用）
    if (!items.length && !process.env.FC_ALL) {
      appendFileSync(process.env.FC_OUT ?? "/dev/null", `${JSON.stringify(line0)}\n`);
      continue;
    }
    // 観測と、答えを出した段の前向き・後ろ向き
    const obs: Observation[] = raw.obs
      .map((o) => ({
        ...o,
        faces: o.faces.map((fc) => ({ slot: fc.slot, cost: Float32Array.from(fc.cost), labels: Int8Array.from(fc.labels), ...(fc.ids ? { ids: Int16Array.from(fc.ids), idCost: Float32Array.from(fc.idCost!) } : {}) })),
      }))
      .filter((o) => o.faces.length);
    const deep = row.stage === "deep";
    const opt0: OfflineOptions = { ...DEFAULT_OFFLINE, backwardMs: 30000, ...raw.options } as OfflineOptions;
    const options: OfflineOptions = deep ? { ...opt0, decoder: { ...opt0.decoder, ...DEEP_DECODER } } : opt0;
    const start = Uint8Array.from(raw.start);
    const end = raw.end ? Uint8Array.from(raw.end) : solvedState();
    const t0 = performance.now();
    const { F, B, bEvals } = traces(obs, start, end, raw.lastT, options, deep);
    const traceMs = Math.round(performance.now() - t0);
    // 答えの状態（始まりは答えの始まりか観測の始まり）
    const aStates: CubeState[] = [row.startState ? Uint8Array.from(row.startState) : start];
    for (const m of ms) aStates.push(applyMove(aStates[aStates.length - 1], m.move));
    const ansAt = (t: number): CubeState[] => {
      let i0 = 0;
      while (i0 < ms.length && ms[i0].end <= t) i0++;
      let i1 = i0;
      while (i1 < ms.length && ms[i1].start <= t) i1++;
      return aStates.slice(i0, i1 + 1);
    };
    const inTruth = (s: CubeState | undefined) => !!s && tIdx.has(skey(s));
    const joinT = deep ? (row.passes.deepJoinT ?? null) : row.passes.firstJoinT;
    const how = row.fallback ? row.fallback : `${deep ? "deep-" : ""}${row.used}`;
    const solveFrom = ms[0].start;
    const solveTo = ms[ms.length - 1].end;
    const stopAt = (row.stopUsed ?? row.stop)?.[0];
    const stopFrom = row.stopCut?.how === "decode" && stopAt !== undefined ? stopAt - 3000 : Infinity; // refine.ts の STOP_TAIL_MS
    const lostIn = (S: Snap[], a: number, b: number) => obs.some((o, k) => o.t >= a && o.t <= b && S[k] !== null && S[k]!.obsCost >= LOST_COST);
    for (const it0 of items) {
      const s = Math.min(...it0.idx.map((q) => ms[q].start));
      const e = Math.max(...it0.idx.map((q) => ms[q].end));
      let kb = -1;
      for (let k = 0; k < obs.length && obs[k].t < s; k++) kb = k;
      let ka = obs.findIndex((o) => o.t > e);
      if (ka < 0) ka = obs.length - 1;
      const side = joinT === null ? "" : e <= joinT ? "head" : s >= joinT ? "tail" : "join";
      const same = (x: Snap, y: Snap) => !!x && !!y && statesEqual(x.state, y.state);
      const fbAgree = (kb < 0 || same(F[kb], B[kb])) && same(F[ka], B[ka]);
      const ansNow = ansAt(obs[ka].t);
      const tw = truth.moves.some((m) => m.inferred && Number.isFinite(m.start) && m.end >= s - NEAR && m.start <= e + NEAR);
      const out = {
        name: row.name,
        measure: it0.measure,
        moves: it0.idx.map((q) => MOVE_NAMES[ms[q].move]).join(" "),
        s: Math.round(s),
        e: Math.round(e),
        how: s >= stopFrom ? "stop" : how,
        side,
        fLost: lostIn(F, s - NEAR, e + NEAR),
        bLost: lostIn(B, s - NEAR, e + NEAR),
        fLostWide: lostIn(F, s - WIDE, e + WIDE),
        bLostWide: lostIn(B, s - WIDE, e + WIDE),
        bKnown: B[ka] !== null,
        fbAgree,
        ansF: !!F[ka] && ansNow.some((x) => statesEqual(x, F[ka]!.state)),
        ansB: !!B[ka] && ansNow.some((x) => statesEqual(x, B[ka]!.state)),
        fTruth: inTruth(F[ka]?.state),
        bTruth: inTruth(B[ka]?.state),
        edge: s < solveFrom + EDGE || e > solveTo - EDGE,
        truthWeak: tw,
        roundtrip: it0.measure === "state" && !it0.idx.some((q) => sureSet.has(q)),
      };
      appendFileSync(process.env.FC_OUT ?? "/dev/null", `${JSON.stringify(out)}\n`);
    }
    // 確定の手ごとの合図: 手を出した側（つないだ所より前 = 前向き、後 = 後ろ向き、またぐ・つないでいない = 両方）の探索が見失っていたか
    const wrongState = new Set(state.flat());
    const own = (q: number, w: number) => {
      const a = ms[q].start;
      const b = ms[q].end;
      const side = joinT === null ? "" : b <= joinT ? "head" : a >= joinT ? "tail" : "join";
      const f = lostIn(F, a - w, b + w);
      const bk = lostIn(B, a - w, b + w);
      return side === "head" ? f : side === "tail" ? bk : f || bk;
    };
    const sig = { near: 0, wide: 0, nearWrong: 0, wideWrong: 0, nearSure: 0, wideSure: 0, differ: 0, differWrong: 0, differSure: 0 };
    // 手の前と後の観測で、前向きの最良と後ろ向きの最良の状態が違う（後ろ向きが届いていない観測は数えない）
    const sameAt = (k: number) => k < 0 || !B[k] || (!!F[k] && statesEqual(F[k]!.state, B[k]!.state));
    const differs = (q: number) => {
      let kb = -1;
      for (let k = 0; k < obs.length && obs[k].t < ms[q].start; k++) kb = k;
      let ka = obs.findIndex((o) => o.t > ms[q].end);
      if (ka < 0) ka = obs.length - 1;
      return !sameAt(kb) || !sameAt(ka);
    };
    let confirmed = 0;
    ms.forEach((m, q) => {
      if (m.inferred) return;
      confirmed++;
      const n = own(q, NEAR);
      const w = own(q, WIDE);
      if (n) sig.near++;
      if (w) sig.wide++;
      if (n && wrongState.has(q)) sig.nearWrong++;
      if (w && wrongState.has(q)) sig.wideWrong++;
      if (n && sureSet.has(q)) sig.nearSure++;
      if (w && sureSet.has(q)) sig.wideSure++;
      if (differs(q)) {
        sig.differ++;
        if (wrongState.has(q)) sig.differWrong++;
        if (sureSet.has(q)) sig.differSure++;
      }
    });
    Object.assign(line0, { confirmed, sig, joinT, how });
    // FC_SERIES=1: 観測ごとの前向き・後ろ向きの最良の矛盾（合図の決め方を python で試す）と、答えの手（[回し始め, 回し終わり, 推定, 状態で間違い, まとめた形で間違い]）
    if (process.env.FC_SERIES) {
      const r1 = (x: Snap) => (x ? Math.round(x.obsCost * 10) / 10 : null);
      Object.assign(line0, {
        series: { t: obs.map((o) => Math.round(o.t)), f: F.map(r1), b: B.map(r1) },
        ans: ms.map((m, q) => [Math.round(m.start), Math.round(m.end), m.inferred ? 1 : 0, wrongState.has(q) ? 1 : 0, sureSet.has(q) ? 1 : 0, differs(q) ? 1 : 0]),
      });
    }
    appendFileSync(process.env.FC_OUT ?? "/dev/null", `${JSON.stringify(line0)}\n`);
    console.log(`  前向き・後ろ向きの跡 ${traceMs}ms（後ろ向き 評価 ${bEvals}・届いた観測 ${B.filter((x) => x).length}/${obs.length}）`);
  }
}, 36000000);
