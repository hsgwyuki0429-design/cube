// 正しい ID を足したのに解き直しが悪くなったとき、どこで・なぜ答えが変わったかを追う（docs/history.md の「正しい ID を足して悪くなった 2 本」）。
// 書き出した観測（realVideo の REAL_OBS。oracle-bound の入れ方ごと）を本体の精密解析の 1 回目と同じ設定で解き直し、正解の手順と比べる。
//   OW_OBS=観測（REAL_OBS）・OW_TRUTH=正解（truth/*.timed.json）・OW_BASE=比べる観測（入れない none の REAL_OBS。省いてよい）
//   npx vitest run -c vitest.debug.config.ts tests/debug/oracleWhy.debug.test.ts --silent=false
// 出すもの:
//   (1) 解き直しの答え（つないだ観測・コスト）と、正解の手順・答えの手順をそれぞれ観測に当てたときのいちばん安いコスト（下の「当て方」）。
//       正解の方が安ければ探索が正しい道を落とした（候補・枝刈り）、高ければ観測が答えの方を選ばせている
//   (2) 観測ごとの、正解の状態が前向き・後ろ向きの候補に残っていたか（順位と最良とのコストの差）。最初に消えた観測
//   (3) OW_BASE があれば、観測が違い始めた所
// 当て方: 手順の状態 S_0..S_n を観測の順に、戻らずに（1 観測 4 手まで）当てる動的計画法。コスト = 手の数 + 手順の知識の上乗せ（並びで決まる）+
//   向きを変えた回数 × 1.5 + 観測ごとの矛盾（デコーダと同じ observationCost）。正解の手の時刻は使わない（時刻のずれに左右されない）。
//   本体のデコーダにある回転途中の形・向きを別に追う（ライブだけ）・1 枚の観測の扱いは入れていないので、だいたいの比べ
import { readFileSync } from "node:fs";
import { it } from "vitest";
import { type CubeState, MOVE_NAMES, applyMove, statesEqual } from "../../src/cube/model";
import { type Hypothesis, MoveDecoder, observationCost } from "../../src/track/decoder";
import { DEFAULT_OFFLINE, OfflineForward, type OfflineOptions, decodeOffline, reversedObservations } from "../../src/track/offline";
import { EMPTY_CONTEXT, movePrior, packContext } from "../../src/track/prior";
import type { Observation } from "../../src/track/types";

type RawObs = { start: number[]; end: number[] | null; lastT: number; options?: Partial<OfflineOptions>; obs: (Omit<Observation, "faces"> & { faces: { slot: number; cost: number[]; labels: number[]; ids?: number[]; idCost?: number[] }[] })[] };
const loadObs = (f: string) => {
  const raw = JSON.parse(readFileSync(f, "utf8")) as RawObs;
  const obs: Observation[] = raw.obs.map((o) => ({
    ...o,
    faces: o.faces.map((fc) => ({ slot: fc.slot, cost: Float32Array.from(fc.cost), labels: Int8Array.from(fc.labels), ...(fc.ids ? { ids: Int16Array.from(fc.ids), idCost: Float32Array.from(fc.idCost!) } : {}) })),
  }));
  return { raw, obs: obs.filter((o) => o.faces.length) };
};
const ROT = 1.5;
const STEP = 4;
const s1 = (t: number) => (t / 1000).toFixed(2);

// 手順の知識の上乗せの合計（並びだけで決まる）
function priorOf(moves: number[]): number {
  const p = movePrior();
  let a = 18;
  let b = 18;
  let c = 18;
  let sum = 0;
  for (const m of moves) {
    sum += p.penalty(a === 18 && b === 18 && c === 18 ? EMPTY_CONTEXT : packContext(a, b, c), m);
    a = b;
    b = c;
    c = m;
  }
  return sum;
}

// 手順を観測に当てる（戻らない・1 観測 STEP 手まで）。返すのは合計と、観測ごとの (j, o, その観測の矛盾)
function align(start: CubeState, moves: number[], obs: Observation[]) {
  const S: CubeState[] = [start];
  for (const m of moves) S.push(applyMove(S[S.length - 1], m));
  const J = S.length;
  const K = obs.length;
  const INF = 1e18;
  let prev = new Float64Array(J * 24).fill(INF);
  for (let o = 0; o < 24; o++) prev[o] = 0; // 観測の前は S_0・向きは自由
  const back: Int32Array[] = [];
  const oc: Float32Array[] = [];
  for (let k = 0; k < K; k++) {
    const c = new Float32Array(J * 24);
    for (let j = 0; j < J; j++) for (let o = 0; o < 24; o++) c[j * 24 + o] = observationCost(S[j], o, obs[k]);
    oc.push(c);
    // 前の観測の (j', 向き) のいちばん安いものと、向きごと
    const bestJ = new Float64Array(J).fill(INF);
    const bestJo = new Int32Array(J);
    for (let j = 0; j < J; j++)
      for (let o = 0; o < 24; o++)
        if (prev[j * 24 + o] < bestJ[j]) {
          bestJ[j] = prev[j * 24 + o];
          bestJo[j] = o;
        }
    const cur = new Float64Array(J * 24).fill(INF);
    const bk = new Int32Array(J * 24).fill(-1);
    for (let j = 0; j < J; j++)
      for (let o = 0; o < 24; o++) {
        let best = INF;
        let arg = -1;
        for (let d = 0; d <= STEP && j - d >= 0; d++) {
          const jp = j - d;
          const same = prev[jp * 24 + o];
          const other = bestJ[jp] + ROT;
          const v = Math.min(same, other) + d;
          if (v < best) {
            best = v;
            arg = jp * 24 + (same <= other ? o : bestJo[jp]);
          }
        }
        if (arg >= 0) {
          cur[j * 24 + o] = best + c[j * 24 + o];
          bk[j * 24 + o] = arg;
        }
      }
    back.push(bk);
    prev = cur;
  }
  // 終わりは S_n（どの向きでも）
  let end = -1;
  let total = INF;
  for (let o = 0; o < 24; o++)
    if (prev[(J - 1) * 24 + o] < total) {
      total = prev[(J - 1) * 24 + o];
      end = (J - 1) * 24 + o;
    }
  const path: { j: number; o: number; c: number }[] = new Array(K);
  let x = end;
  for (let k = K - 1; k >= 0; k--) {
    path[k] = { j: Math.floor(x / 24), o: x % 24, c: oc[k][x] };
    x = back[k][x];
  }
  return { total: total + priorOf(moves), prior: priorOf(moves), path, S };
}

// 候補の中の (状態, 向き) の順位と最良とのコストの差（なければ null）。状態だけ合う（向き違い）も
function rankOf(hyps: readonly Hypothesis[], s: CubeState, o: number): { rank: number; gap: number; orientOnly: boolean } | null {
  const best = hyps[0]?.cost ?? 0;
  let i = hyps.findIndex((h) => h.orient === o && statesEqual(h.state, s));
  if (i >= 0) return { rank: i, gap: hyps[i].cost - best, orientOnly: false };
  i = hyps.findIndex((h) => statesEqual(h.state, s));
  return i >= 0 ? { rank: i, gap: hyps[i].cost - best, orientOnly: true } : null;
}

it("正しい ID を足して悪くなった所を追う", () => {
  const f = process.env.OW_OBS;
  if (!f) return;
  const { raw, obs } = loadObs(f);
  const truth = JSON.parse(readFileSync(process.env.OW_TRUTH!, "utf8")) as { startState: number[]; moves: { move: number; start: number; inferred?: boolean }[] };
  const start = Uint8Array.from(raw.start);
  const end = raw.end ? Uint8Array.from(raw.end) : null;
  const out: string[] = [];
  if (!statesEqual(start, Uint8Array.from(truth.startState))) out.push("注意: 観測の始まりの状態が正解と違う");
  // 本体の精密解析の 1 回目と同じ（Refiner.offlineOptions: DEFAULT_OFFLINE。自分のソルブの手順はなし・後ろ向き 30 秒）
  // REAL_OBS に設定があればそれ（本体の Refiner.offlineOptions。書き出しのエンジンの設定と自分のソルブの手順）。startCheck は使わない
  const options: OfflineOptions = { ...DEFAULT_OFFLINE, backwardMs: 30000, ...raw.options };
  if (!raw.options) out.push("注意: 観測に解き直しの設定がない（DEFAULT_OFFLINE で解き直す。本体と違う答えになることがある）");
  const pre = new OfflineForward(start, options);
  for (const o of obs) pre.feed(o);
  const res = decodeOffline(obs, start, end, raw.lastT, options, pre);
  // OW_ANSWER=答えの手（[[手, 回し始め, 回し終わり, 推定], …]: realVideo の REAL_ORACLE_OUT の answer）を当てる。省けばここで解き直した答え
  // （本体は後ろ向きだけの答えを startCheck で照らすので、ここの答えと本体の答えは違うことがある）
  const given = process.env.OW_ANSWER ? (JSON.parse(readFileSync(process.env.OW_ANSWER, "utf8")) as number[][]) : null;
  const ans = given ? given.map((m) => m[0]) : res.moves.map((m) => m.move);
  if (given) out.push(`当てる答え: OW_ANSWER（${given.length} 手・推定 ${given.filter((m) => m[3]).length}）`);
  out.push(`解き直し: ${res.method}・${res.reachedEnd ? "終わりまで" : "届かない"}・${ans.length} 手（推定 ${res.moves.filter((m) => m.inferred).length}）・コスト ${res.cost.toFixed(1)}・つないだ観測 ${res.meetAt >= 0 ? `${res.meetAt}（${s1(obs[res.meetAt].t)} 秒）` : "-"}`);
  // (1) 当てたコスト
  const T = align(start, truth.moves.map((m) => m.move), obs);
  const A = align(start, ans, obs);
  out.push(`当てたコスト（目安: まとめた手順で当てるので、途中で打ち消し合う手を回した道は高く出る）: 正解 ${T.total.toFixed(1)}（手 ${truth.moves.length}・知識 ${T.prior.toFixed(1)}）・答え ${A.total.toFixed(1)}（手 ${ans.length}・知識 ${A.prior.toFixed(1)}）・差（正解 − 答え）${(T.total - A.total).toFixed(1)}`);
  // 観測ごとの矛盾の差の累積: どこで正解が高くついたか（大きい所 10 個）
  const diffs = obs.map((o, k) => ({ k, t: o.t, d: T.path[k].c - A.path[k].c }));
  const top = [...diffs].sort((a, b) => Math.abs(b.d) - Math.abs(a.d)).slice(0, 12);
  out.push(`観測の矛盾が正解と答えで違う所（正解 − 答え。大きい順）: ${top.map((x) => `${x.k}@${s1(x.t)} ${x.d > 0 ? "+" : ""}${x.d.toFixed(1)}`).join("・")}`);
  const inf = truth.moves.map((m, i) => (m.inferred ? i : -1)).filter((i) => i >= 0);
  // (2) 前向き・後ろ向きの候補に正解の状態が残っていたか
  const bwd = new MoveDecoder(end ?? start, options.decoder);
  bwd.prior = pre.fwd.prior;
  const rev = reversedObservations(obs, raw.lastT);
  const B: (readonly Hypothesis[])[] = new Array(obs.length);
  const Boff: number[] = new Array(obs.length);
  for (let j = 0; j < rev.length; j++) {
    bwd.observe(rev[j]);
    B[obs.length - 1 - j] = [...bwd.hypotheses()];
    Boff[obs.length - 1 - j] = bwd.costOffset;
  }
  // つなぐ所（decodeOffline と同じ計算。後ろ向きは打ち切らずに全部の観測）: いちばん安いつなぎと、正解の状態どうしのいちばん安いつなぎ
  // （正解の状態は当て方の j の前後 2 手まで。向きも同じであること）
  const hk = (h: Hypothesis) => `${h.orient}|${h.state.join("")}`;
  let bestMeet: { k: number; cost: number } | null = null;
  let truthMeet: { k: number; cost: number; j: number } | null = null;
  let truthBoth = 0; // 正解の状態が前向き・後ろ向きの両方にある観測の数
  for (let k = 0; k < obs.length; k++) {
    const fm = new Map<string, Hypothesis>();
    for (const h of pre.F[k].hyps) {
      const kk = hk(h);
      const p = fm.get(kk);
      if (!p || h.cost < p.cost) fm.set(kk, h);
    }
    const jk = T.path[k].j;
    const near = new Set<string>();
    for (let j = Math.max(0, jk - 2); j <= Math.min(T.S.length - 1, jk + 2); j++) near.add(T.S[j].join(""));
    let both = false;
    for (const b of B[k]) {
      const f = fm.get(hk(b));
      if (!f) continue;
      const cost = f.cost + pre.F[k].offset + b.cost + Boff[k] - f.obsCost;
      if (!bestMeet || cost < bestMeet.cost) bestMeet = { k, cost };
      if (near.has(b.state.join(""))) {
        both = true;
        if (!truthMeet || cost < truthMeet.cost) truthMeet = { k, cost, j: jk };
      }
    }
    if (both) truthBoth++;
  }
  out.push(
    `つなぐ所（後ろ向きを打ち切らない）: いちばん安い ${bestMeet ? `観測 ${bestMeet.k}（${s1(obs[bestMeet.k].t)} 秒）コスト ${bestMeet.cost.toFixed(1)}` : "なし"}・正解の状態どうし ${truthMeet ? `観測 ${truthMeet.k}（${s1(obs[truthMeet.k].t)} 秒）コスト ${truthMeet.cost.toFixed(1)}（差 +${(truthMeet.cost - (bestMeet?.cost ?? 0)).toFixed(1)}）` : "なし"}・正解の状態が両方にある観測 ${truthBoth}/${obs.length}`,
  );
  let fLost = -1;
  let bLost = -1;
  const inF: boolean[] = [];
  const inB: boolean[] = [];
  const rows: string[] = [];
  for (let k = 0; k < obs.length; k++) {
    const { j, o } = T.path[k];
    const s = T.S[j];
    const rf = rankOf(pre.F[k].hyps, s, o);
    const rb = rankOf(B[k], s, o);
    inF.push(!!rf);
    inB.push(!!rb);
    if (!rf && fLost < 0) fLost = k;
    if (!rb) bLost = k; // 後ろ向き: 終わりから見て最初に消えた所（いちばん後ろの「なし」）
    const a = A.path[k];
    rows.push(
      `${String(k).padStart(3)} ${s1(obs[k].t)} 正解 j${j}${inf.includes(j - 1) || inf.includes(j) ? "（推定の手の近く）" : ""} o${o} 矛盾 ${T.path[k].c.toFixed(1)}・答え j${a.j} o${a.o} 矛盾 ${a.c.toFixed(1)}・前向き ${rf ? `${rf.rank}位 +${rf.gap.toFixed(1)}${rf.orientOnly ? "（向き違い）" : ""}` : "なし"}・後ろ向き ${rb ? `${rb.rank}位 +${rb.gap.toFixed(1)}${rb.orientOnly ? "（向き違い）" : ""}` : "なし"}${k === res.meetAt ? "  ← つないだ" : ""}`,
    );
  }
  // 消えたまま戻らない所: 前向きはそこから後ずっとない、後ろ向きはそこから前（終わりから見て先）ずっとない
  let fGone = inF.length;
  while (fGone > 0 && !inF[fGone - 1]) fGone--;
  let bGone = -1;
  while (bGone + 1 < inB.length && !inB[bGone + 1]) bGone++;
  const at = (k: number) => (k >= 0 && k < obs.length ? `${k}（${s1(obs[k].t)} 秒）` : "なし");
  out.push(`正解の状態が候補から消えたまま戻らない: 前向き ${fGone < inF.length ? at(fGone) : "戻らない所なし"} から後・後ろ向き ${bGone >= 0 ? at(bGone) : "なし"} から前（観測 ${obs.length}）`);
  out.push(`正解の状態が前向きの候補から最初に消えた観測: ${fLost >= 0 ? `${fLost}（${s1(obs[fLost].t)} 秒）` : "消えない"}・後ろ向きで（終わりから見て）消えた観測: ${bLost >= 0 ? `${bLost}（${s1(obs[bLost].t)} 秒）` : "消えない"}`);
  // (3) 比べる観測と違い始めた所
  if (process.env.OW_BASE) {
    const base = loadObs(process.env.OW_BASE).obs;
    const key = (o: Observation) => `${Math.round(o.t)}|${o.faces.map((fc) => `${fc.slot}:${Array.from(fc.ids ?? []).join(",")}`).join(" ")}`;
    let k = 0;
    while (k < Math.min(base.length, obs.length) && key(base[k]) === key(obs[k])) k++;
    out.push(`比べる観測と違い始めた観測: ${k}（${k < obs.length ? s1(obs[k].t) : "-"} 秒）・観測の数 ${base.length} → ${obs.length}`);
  }
  const from = Number(process.env.OW_FROM ?? 0) * 1000;
  const to = Number(process.env.OW_TO ?? Infinity) * 1000;
  out.push("観測ごと（OW_FROM〜OW_TO 秒）:", ...rows.filter((_, k) => obs[k].t >= from && obs[k].t <= to));
  out.push(`答え: ${res.moves.map((m) => `${MOVE_NAMES[m.move]}${m.inferred ? "?" : ""}@${s1(m.t)}`).join(" ")}`);
  console.log(out.join("\n"));
}, 3600000);
