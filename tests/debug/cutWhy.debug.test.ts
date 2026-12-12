// 精密解析の 1 回目の前向きで、正しい道（正解の手順）が候補から切られたのはなぜか: 切られた観測で、正しい道と勝った道の点数を項目ごとに比べる。
// 材料は realVideo の書き出し（REAL_OBS = 本体の精密解析が作った観測と、本体の 1 回目の設定・自分のソルブ）と正解（REAL_APP_TRUTH・buildTruth の
// { startState, moves }。元の画質のアプリの答えなど）:
//   CW_OBS=x.obs.json CW_TRUTH=x.app.json [CW_OUT=rows.jsonl] npx vitest run -c vitest.debug.config.ts tests/debug/cutWhy.debug.test.ts --silent=false
// 前向きは本体と同じ OfflineForward（Refiner.offlineOptions の decoder と personal をそのまま）。
// 「正しい道の点数」= 正解の手順の並びを、観測ごとに何手ずつ進めるか・どの姿勢で見るかだけを選んだ一番安い道（デコーダと同じ点数の付け方:
// 手 1・手順の知識・持ち替え・回転途中の形・観測の矛盾（色と ID））。勝った道も同じ決め方で、その道の手順の並びから点数を出す。
// 正しい道の点数がビームの最後（128 番目）より安いのに候補にないなら、点数ではなく探し方（深く探す仮説の数・2 手で説明できたら深くしない・
// 姿勢の候補）で落ちている
import { appendFileSync, readFileSync } from "node:fs";
import { it } from "vitest";
import { type CubeState, MOVE_NAMES, MOVE_SRC, NUM_ORIENTATIONS, VIEW, cubeFaceAt, moveFace } from "../../src/cube/model";
import { stickerIdAt } from "../../src/cube/stickers";
import { EMPTY_CONTEXT, shiftContext } from "../../src/track/prior";
import { DEFAULT_OFFLINE, OfflineForward, type OfflineOptions } from "../../src/track/offline";
import { turnConsistent } from "../../src/track/decoder";
import type { DecodedMove, Observation } from "../../src/track/types";
import type { RawObs } from "./piecesBench.debug.test";

const AXIS_OF_FACE = [1, 0, 2, 1, 0, 2];
const key = (s: ArrayLike<number>) => String.fromCharCode(...Array.from(s));
const apply = (s: CubeState, m: number) => {
  const p = MOVE_SRC[m];
  const d = new Uint8Array(54);
  for (let i = 0; i < 54; i++) d[i] = s[p[i]];
  return d;
};
const names = (ms: number[]) => ms.map((m) => MOVE_NAMES[m]).join(" ");

// 観測の矛盾を色と ID に分ける（decoder.ts の evalCost と同じ計算。alts は書き出しにない）
function obsParts(state: Uint8Array, o: number, obs: Observation, why = true): { color: number; id: number; bad: string[] } {
  let color = 0;
  let id = 0;
  const bad: string[] = [];
  for (const f of obs.faces) {
    for (let cell = 0; cell < 9; cell++) {
      const fl = VIEW[(o * 6 + f.slot) * 9 + cell];
      const c = f.cost[cell * 6 + state[fl]];
      color += c;
      if (why && c >= 0.5) bad.push(`色 s${f.slot}c${cell}:${c.toFixed(1)}`);
      const x = f.ids?.[cell] ?? -1;
      if (x >= 0 && state[fl] === Math.floor(x / 9) && stickerIdAt(state, fl) !== x) {
        id += f.idCost![cell];
        if (why && f.idCost![cell] >= 0.3) bad.push(`ID s${f.slot}c${cell}:${f.idCost![cell].toFixed(1)}`);
      }
    }
  }
  return { color, id, bad };
}

interface Parts {
  moves: number;
  prior: number;
  rot: number;
  turn: number;
  color: number;
  id: number;
}
const ZERO = (): Parts => ({ moves: 0, prior: 0, rot: 0, turn: 0, color: 0, id: 0 });
const sum = (p: Parts) => p.moves + p.prior + p.rot + p.turn + p.color + p.id;
const fmt = (p: Parts) => `計 ${sum(p).toFixed(2)}（手 ${p.moves.toFixed(1)}・知識 ${p.prior.toFixed(2)}・持ち替え ${p.rot.toFixed(1)}・回転途中 ${p.turn.toFixed(1)}・色 ${p.color.toFixed(2)}・ID ${p.id.toFixed(2)}）`;

function turnPen(turns: NonNullable<Observation["turns"]>, orient: number, moves: number[], turnCost: number, turnAxisCost: number): number {
  const want = new Map<number, number | null>();
  for (const h of turns) {
    const a = AXIS_OF_FACE[cubeFaceAt(orient, h.slot)];
    const prev = want.get(a);
    want.set(a, h.quarters === null || prev === null ? null : ((prev ?? 0) + h.quarters) % 4);
  }
  const net = [0, 0, 0];
  const has = [0, 0, 0];
  for (const m of moves) {
    const a = AXIS_OF_FACE[moveFace(m)];
    net[a] = (net[a] + 4 - ((m % 3) + 1)) % 4;
    has[a] = 1;
  }
  let c = 0;
  for (const [a, q] of want) {
    if (q === null) c += has[a] ? 0 : turnAxisCost;
    else if (!turnConsistent(q, net[a])) c += turnCost;
  }
  return c;
}

function tailMoves(h: { tail: unknown }): DecodedMove[] {
  const out: DecodedMove[] = [];
  for (let n = h.tail as { move: number; t0: number; t: number; orient: number; prev: unknown } | null; n; n = n.prev as typeof n) out.push({ move: n.move, t0: n.t0, t: n.t, orient: n.orient });
  return out.reverse();
}

type Node = { move: number; t0: number; t: number; orient: number; prev: Node | null; len: number };
type Hyp = { state: Uint8Array; orient: number; cost: number; obsCost: number; tail: Node | null };

it("正しい道が切られたわけ", () => {
  const obsFile = process.env.CW_OBS;
  const truthFile = process.env.CW_TRUTH;
  if (!obsFile || !truthFile) return;
  const raw = JSON.parse(readFileSync(obsFile, "utf8")) as { start: number[]; lastT: number; options: OfflineOptions; obs: RawObs[] };
  const truth = JSON.parse(readFileSync(truthFile, "utf8")) as { startState: number[]; moves: DecodedMove[] };
  const obs: Observation[] = raw.obs
    .map((o) => ({
      ...o,
      faces: o.faces.map((f) => ({ slot: f.slot, cost: Float32Array.from(f.cost), labels: Int8Array.from(f.labels), ...(f.ids ? { ids: Int16Array.from(f.ids), idCost: Float32Array.from(f.idCost!) } : {}) })),
    }))
    .filter((o) => o.faces.length);
  const start = Uint8Array.from(raw.start);
  // CW_DEC='{"deepenAbove":-1}' など: 前向きのデコーダの設定を変えて、正しい道が残るかを見る
  const options: OfflineOptions = { ...raw.options, decoder: { ...DEFAULT_OFFLINE.decoder, ...raw.options.decoder, ...JSON.parse(process.env.CW_DEC ?? "{}") } };
  const out: string[] = [];
  out.push(`${obsFile}: 観測 ${obs.length}・設定 ${JSON.stringify(options.decoder)}・自分のソルブ ${options.personal?.length ?? 0}`);
  if (key(truth.startState) !== key(start)) out.push("  注意: 正解の始まりの状態が観測の始まりと違う");
  const pre = new OfflineForward(start, options);
  const tf = performance.now();
  for (const o of obs) pre.feed(o);
  out.push(`  前向き ${Math.round(performance.now() - tf)}ms・評価した候補 ${pre.fwd.totalExpanded}`);
  const dec = pre.fwd;
  const { moveCost, rotationCost, maxMovesPerStep, turnCost, turnAxisCost } = dec.options;
  const pw = dec.options.priorWeight > 0 && dec.prior ? dec.options.priorWeight : 0;
  // 書き出しの手は start・end（RefineResult）、デコーダの手は t0・t
  const tm: DecodedMove[] = (truth.moves as (DecodedMove & { start?: number; end?: number })[]).map((m) => ({ ...m, t0: m.start ?? m.t0, t: m.end ?? m.t }));
  const seq = tm.map((m) => m.move);
  const S: string[] = [key(start)];
  const SS: Uint8Array[] = [start];
  for (const m of seq) {
    SS.push(apply(SS[SS.length - 1], m));
    S.push(key(SS[SS.length - 1]));
  }
  const Sidx = new Map<string, number>();
  S.forEach((x, k) => Sidx.set(x, k));
  const LAG = Number(process.env.CW_LAG ?? 6); // 正解より遅れていてよい手の数（後の観測で追いつける）
  const kRange = (t: number): [number, number] => {
    let a = 0;
    while (a < tm.length && tm[a].t <= t) a++;
    let b = a;
    while (b < tm.length && (tm[b].t0 ?? tm[b].t) <= t) b++;
    return [a, b];
  };
  const abs = (i: number, h: Hyp) => h.cost + pre.F[i].offset;
  const hypsAt = (i: number) => pre.F[i].hyps as unknown as Hyp[];
  // 観測 i の候補で正解の状態を持つ一番安い仮説
  const truthHyp = (i: number): { h: Hyp; k: number; rank: number } | null => {
    const [a, b] = kRange(obs[i].t);
    const hs = hypsAt(i);
    for (let r = 0; r < hs.length; r++) {
      const k = Sidx.get(key(hs[r].state));
      if (k !== undefined && k >= a - LAG && k <= b + 1) return { h: hs[r], k, rank: r };
    }
    return null;
  };
  const ctxOf = (tail: Node | null) => {
    const recent: number[] = [];
    for (let n = tail; n && recent.length < 3; n = n.prev) recent.push(n.move);
    let c = EMPTY_CONTEXT;
    for (let k = recent.length - 1; k >= 0; k--) c = shiftContext(c, recent[k]);
    return c;
  };
  // 親 parent から手 moves・姿勢 o で観測 i を説明したときの増え方
  const stepParts = (parent: Hyp, moves: number[], o: number, i: number, state: Uint8Array) => {
    const p = ZERO();
    p.moves = moves.length * moveCost;
    let c = ctxOf(parent.tail);
    for (const m of moves) {
      if (pw) p.prior += pw * dec.prior!.penalty(c, m);
      c = shiftContext(c, m);
    }
    p.rot = o === parent.orient ? 0 : rotationCost;
    p.turn = obs[i].turns?.length ? turnPen(obs[i].turns!, parent.orient, moves, turnCost, turnAxisCost) : 0;
    const oc = obsParts(state, o, obs[i]);
    p.color = oc.color;
    p.id = oc.id;
    return { p, bad: oc.bad };
  };
  // 候補 h（観測 i）の親（観測 i-1 の候補）と、この観測で足した手
  const parentOf = (i: number, h: Hyp): { parent: Hyp; moves: number[]; parts: Parts; bad: string[] } | null => {
    if (i === 0) return null;
    const prev = hypsAt(i - 1);
    const steps: number[] = [];
    let n: Node | null = h.tail;
    for (let d = 0; d <= maxMovesPerStep + 2; d++) {
      for (const q of prev) {
        if (q.tail !== n) continue;
        let st: Uint8Array = q.state;
        const mv = steps.slice().reverse();
        for (const m of mv) st = apply(st, m);
        if (key(st) !== key(h.state)) continue;
        const { p, bad } = stepParts(q, mv, h.orient, i, h.state);
        if (Math.abs(abs(i - 1, q) + sum(p) - abs(i, h)) < 1e-3) return { parent: q, moves: mv, parts: p, bad };
      }
      if (!n) break;
      steps.push(n.move);
      n = n.prev;
    }
    return null;
  };
  // 正解の仮説 q（観測 i-1）から、正解の手を 0〜maxMovesPerStep 進めて観測 i を説明する一番安い子
  const truthChild = (i: number, q: Hyp, k: number) => {
    let best: { cost: number; d: number; o: number; parts: Parts; bad: string[] } | null = null;
    for (let d = 0; d <= Math.min(maxMovesPerStep, seq.length - k); d++)
      for (let o = 0; o < NUM_ORIENTATIONS; o++) {
        const { p, bad } = stepParts(q, seq.slice(k, k + d), o, i, SS[k + d]);
        const c = abs(i - 1, q) + sum(p);
        if (!best || c < best.cost) best = { cost: c, d, o, parts: p, bad };
      }
    return best!;
  };
  const inBeam = obs.map((_, i) => truthHyp(i) !== null);
  const goneMs = Number(process.env.CW_GONE_MS ?? 2000);
  const drops: number[] = [];
  for (let i = 1; i < obs.length; i++) {
    if (!inBeam[i - 1] || inBeam[i]) continue;
    let j = i;
    while (j < obs.length && !inBeam[j]) j++;
    if (j >= obs.length || obs[j].t - obs[i].t >= goneMs) drops.push(i);
  }
  out.push(`  正しい状態が候補にない観測 ${inBeam.filter((x) => !x).length}/${obs.length}・2 秒以上戻らなかった所 ${drops.map((d) => `${d}（t=${Math.round(obs[d].t)}）`).join("・") || "なし"}`);
  const W = Number(process.env.CW_BACK ?? 12); // 切られる前に遡って帳簿を出す観測の数
  const rows: unknown[] = [];
  for (const d of drops) {
    out.push(`  ── 切られた観測 ${d}（t=${Math.round(obs[d].t)}）`);
    // 帳簿: 切られる前 W 観測の、正解の仮説の点数（一番との差）と、その観測で増えた分の内訳（正解 / 一番）
    const tot = { truth: ZERO(), best: ZERO() };
    // 観測の矛盾の差（正解 − 一番）を分ける: 時刻どおりの正解の状態が読みと合う（fitOk）/ 合わない（fitBad）、回している途中（mid）/ 止まっている（still）、
    // 候補の正解が時刻より遅れている（lag）
    const cls = { fitOk: 0, fitBad: 0, mid: 0, still: 0, lag: 0 };
    for (let i = Math.max(1, d - W); i <= d; i++) {
      const hs = hypsAt(i);
      const b = hs[0];
      const bp = parentOf(i, b);
      const th = truthHyp(i);
      const cut = abs(i, hs[hs.length - 1]) - abs(i, b);
      let tline: string;
      let tParts: Parts | null = null;
      if (th) {
        const tp = parentOf(i, th.h);
        tParts = tp?.parts ?? null;
        tline = `正解 順位 ${th.rank}（+${(abs(i, th.h) - abs(i, b)).toFixed(2)}）${tp ? ` ${names(tp.moves) || "-"} ${partsShort(tp.parts)}${tp.bad.length ? ` [${tp.bad.join(" ")}]` : ""}` : " 親?"}`;
      } else {
        // 落ちた: 前の観測の正解の仮説から一番安い子
        const pt = truthHyp(i - 1);
        if (pt) {
          const c = truthChild(i, pt.h, pt.k);
          tParts = c.parts;
          tline = `正解 **落ちた**（一番安い子 +${(c.cost - abs(i, b)).toFixed(2)}・最後は +${cut.toFixed(2)}）${names(seq.slice(pt.k, pt.k + c.d)) || "-"} ${partsShort(c.parts)}${c.bad.length ? ` [${c.bad.join(" ")}]` : ""}${c.cost <= abs(i, hs[hs.length - 1]) + 1e-6 ? " **点数では残るはず**" : ""}`;
        } else tline = "正解なし";
      }
      if (tParts) for (const x of Object.keys(tot.truth) as (keyof Parts)[]) tot.truth[x] += tParts[x];
      {
        const dObs = (tParts ? tParts.color + tParts.id : 0) - (bp ? bp.parts.color + bp.parts.id : 0);
        const [ka2, kb2] = kRange(obs[i].t);
        let fitC = Infinity;
        for (let k = ka2; k <= kb2; k++) for (let oo = 0; oo < NUM_ORIENTATIONS; oo++) { const r = obsParts(SS[k], oo, obs[i], false); fitC = Math.min(fitC, r.color + r.id); }
        const mid = tm.some((m) => (m.t0 ?? m.t) < obs[i].t && obs[i].t < m.t);
        const lag = th ? th.k < ka2 : (truthHyp(i - 1)?.k ?? 99) < ka2;
        if (fitC < 0.5) cls.fitOk += dObs; else cls.fitBad += dObs;
        if (mid) cls.mid += dObs; else cls.still += dObs;
        if (lag) cls.lag += dObs;
      }
      if (bp) for (const x of Object.keys(tot.best) as (keyof Parts)[]) tot.best[x] += bp.parts[x];
      const o = obs[i];
      const nid = o.faces.reduce((s2, x) => s2 + (x.ids ? Array.from(x.ids).filter((v) => v >= 0).length : 0), 0);
      const [ka, kb] = kRange(o.t);
      // 正解の時刻どおりの状態（回し終えた〜回し始めた手の後）の矛盾: 一番合う k と姿勢
      let fit = { c: Infinity, k: -1, bad: [] as string[] };
      for (let k = ka; k <= kb; k++)
        for (let oo = 0; oo < NUM_ORIENTATIONS; oo++) {
          const r = obsParts(SS[k], oo, o);
          if (r.color + r.id < fit.c) fit = { c: r.color + r.id, k, bad: r.bad };
        }
      out.push(
        `    ${i} t=${Math.round(o.t)} 間${Math.round(o.t - obs[i - 1].t)} 面${o.faces.length} ID${nid}${o.turns?.length ? " 回転途中" : ""} 正解の手 ${ka}〜${kb}${th ? `（候補は ${th.k}）` : ""}・時刻どおりの状態の矛盾 ${fit.c.toFixed(1)}（k${fit.k}${fit.bad.length ? ` ${fit.bad.join(" ")}` : ""}） | ${tline} | 一番 ${bp ? `${names(bp.moves) || "-"} ${partsShort(bp.parts)}${bp.bad.length ? ` [${bp.bad.join(" ")}]` : ""}` : "親?"}`,
      );
    }
    out.push(`    合計（観測 ${Math.max(1, d - W)}〜${d}）: 正解 ${fmt(tot.truth)} / 一番 ${fmt(tot.best)}`);
    out.push(`    観測の矛盾の差（正解 − 一番）の内訳: 時刻どおりの正解は読みと合う ${cls.fitOk.toFixed(1)}・合わない ${cls.fitBad.toFixed(1)} / 回している途中 ${cls.mid.toFixed(1)}・止まっている ${cls.still.toFixed(1)} / 候補の正解が遅れている ${cls.lag.toFixed(1)}`);
    // 勝った道: 少し先の一番が持つ手順（正解と同じ状態だった最後の所から）
    const ahead = Math.min(obs.length - 1, d + Number(process.env.CW_AHEAD ?? 10));
    const win = hypsAt(ahead)[0];
    const wl = tailMoves(win).map((m) => m.move);
    let kc = 0;
    let jc = 0;
    {
      let st: CubeState = start;
      for (let j = 0; j < wl.length; j++) {
        st = apply(st, wl[j]);
        const k = Sidx.get(key(st));
        if (k !== undefined) {
          kc = k;
          jc = j + 1;
        }
      }
    }
    const [, kb] = kRange(obs[ahead].t);
    out.push(`    観測 ${ahead} の一番: 正解と同じ状態だった最後 = 正解の手 ${kc}。その後 正解 ${names(seq.slice(kc, kb))} / 一番 ${names(wl.slice(jc))}`);
    rows.push({ file: obsFile, drop: d, t: obs[d].t, truth: tot.truth, best: tot.best, cls, truthMoves: names(seq.slice(kc, kb)), winMoves: names(wl.slice(jc)) });
  }
  console.log(out.join("\n"));
  if (process.env.CW_OUT) for (const r of rows) appendFileSync(process.env.CW_OUT, `${JSON.stringify(r)}\n`);
}, 3600000);

const partsShort = (p: Parts) => `手${p.moves}${p.prior ? `+知${p.prior.toFixed(1)}` : ""}${p.rot ? `+持${p.rot}` : ""}${p.turn ? `+途${p.turn.toFixed(1)}` : ""}${p.color ? `+色${p.color.toFixed(1)}` : ""}${p.id ? `+ID${p.id.toFixed(1)}` : ""}`;
