// 深い解き直し（refine.ts の DEEP_DECODER）に入る本を、書き出した観測で調べる・読みが薄い区間だけ候補を広げる設定（OfflineOptions.thin）と比べる。
// 材料は realVideo の書き出し（本体の条件: ソルブだけ・止まったフレームを飛ばす・インスペクションを間引く。piecesBench と同じ <名前>.obs.json・<名前>.read.json）:
//   DT_DIR=フォルダ DT_ONLY="^IMG_5047_full_1500k_s0$" PB_TRUTH=$BENCH/truth PB_BM=$BENCH/bm DT_OUT=rows.jsonl \
//     npx vitest run -c vitest.debug.config.ts tests/debug/deepThin.debug.test.ts --silent=false
//   DT_METHOD=old,thin（old = 今の流れ: 1 回目 → つながらなければ深い 2 回目。thin = 1 回目に OfflineOptions.thin を付ける。既定 old）
//   DT_THIN='{"beamWidth":512}'（thin の設定を上書き: offline.ts の THIN_OFFLINE）・DT_TRACK=1（正解が前向き・後ろ向きの候補に残っているかを観測ごとに調べ、
//   消えた区間を出す。時間は測らない向きの別の通し）・DT_DEEP=0（2 回目を省く: 1 回目だけを比べる）
// 時間を比べるときは 1 本ずつ別のプロセスで、続けて（ほかの重い処理なし）。前向き（fwd）は本体ではソルブ中に進めておく分（止めた後の待ちに
// 入らない）なので別に出す。止めた後の待ちに入るのは 1 回目の後ろ向き・橋渡し・前向きを補う・2 回目の全部（ms = これらの和）
import { appendFileSync, readFileSync, readdirSync } from "node:fs";
import { it } from "vitest";
import { type CubeState, applyMove, solvedState, statesEqual } from "../../src/cube/model";
import { DEFAULT_OFFLINE, OfflineForward, type OfflineOptions, type OfflineResult, type OfflineStats, THIN_OFFLINE, decodeOffline, reversedObservations, thinAt } from "../../src/track/offline";
import { MoveDecoder } from "../../src/track/decoder";
import { judgeBackwardStart, stableFrames } from "../../src/track/startCheck";
import type { Observation } from "../../src/track/types";
import { type RawObs, type Reading, truthOf, wrongByState, wrongSure } from "./piecesBench.debug.test";
import { canonical } from "../../src/track/pieces/decode";

const stats0 = (): OfflineStats => ({ fwdMs: 0, backMs: 0, bridgeMs: 0, finishMs: 0, backStop: 0 });

// 正解の時刻つきの手（T-perm 2 本は時刻がないので、原画質の動画全体の精密解析（PB_BM）の手の時刻を使う: 原画質では正解と同じ手順）
function timedTruth(name: string, rdStart: number[]): { start: CubeState; moves: { move: number; start: number; end: number }[] } | null {
  const t = truthOf(name, rdStart);
  if (!t) return null;
  if (t.moves.every((m) => Number.isFinite(m.start))) return t;
  const bm = process.env.PB_BM;
  const rf = bm && readdirSync(bm).find((f) => f.startsWith(name.slice(0, 8)));
  if (!rf) return t;
  const ref = JSON.parse(readFileSync(`${bm}/${rf}`, "utf8")) as { moves: { move: number; start: number; end: number }[] };
  if (canonical(ref.moves.map((m) => m.move)).join() !== canonical(t.moves.map((m) => m.move)).join()) return t;
  return { start: t.start, moves: ref.moves };
}

const key = (s: ArrayLike<number>) => String.fromCharCode(...Array.from(s));

it("深い解き直しに入る本・読みが薄い区間だけ広げる", () => {
  const dir = process.env.DT_DIR;
  if (!dir) return;
  const only = new RegExp(process.env.DT_ONLY ?? ".");
  const names = readdirSync(dir)
    .filter((f) => f.endsWith(".obs.json"))
    .map((f) => f.slice(0, -9))
    .filter((n) => only.test(n))
    .sort();
  const methods = (process.env.DT_METHOD ?? "old").split(",");
  const thinOver = JSON.parse(process.env.DT_THIN ?? "{}");
  for (const name of names) {
    const raw = JSON.parse(readFileSync(`${dir}/${name}.obs.json`, "utf8")) as { start: number[]; end: number[] | null; lastT: number; obs: RawObs[] };
    const rd = JSON.parse(readFileSync(`${dir}/${name}.read.json`, "utf8")) as { start: number[]; readings: Reading[] };
    const obs: Observation[] = raw.obs.map((o) => ({
      ...o,
      faces: o.faces.map((f) => ({ slot: f.slot, cost: Float32Array.from(f.cost), labels: Int8Array.from(f.labels), ...(f.ids ? { ids: Int16Array.from(f.ids), idCost: Float32Array.from(f.idCost!) } : {}) })),
    }));
    const start = Uint8Array.from(raw.start);
    const end = raw.end ? Uint8Array.from(raw.end) : solvedState();
    const truth = timedTruth(name, rd.start);
    const valid = obs.filter((o) => o.faces.length);
    // 1 フレームに読めた ID（マスの数）: 時刻 → 数
    const reads = rd.readings.map((r) => ({ t: r.t, n: r.faces.reduce((a, f) => a + f.ids.filter((x) => x >= 0).length, 0) }));
    const readsAround = (t0: number, t1: number) => {
      const xs = reads.filter((r) => r.t >= t0 && r.t <= t1);
      return { frames: xs.length, mean: xs.length ? xs.reduce((a, r) => a + r.n, 0) / xs.length : 0, zero: xs.filter((r) => r.n === 0).length };
    };
    const obsIds = (o: Observation) => o.faces.reduce((a, f) => a + (f.ids ? Array.from(f.ids).filter((x) => x >= 0).length : 0), 0);

    for (const method of methods) {
      let rejected = false;
      const startCheck: OfflineOptions["startCheck"] = (s, until) => {
        const ok = judgeBackwardStart(s, start, stableFrames(rd.readings.filter((r) => r.t < until - 100))).ok;
        if (!ok) rejected = true;
        return ok;
      };
      // 本体と同じ（refine.ts の offlineOptions: controller.engineOptions の探索の設定 + DEFAULT_OFFLINE）
      const base: OfflineOptions = { decoder: { beamWidth: 32, maxMovesPerStep: 3, rotationCost: 1.5, ...DEFAULT_OFFLINE.decoder }, backwardMs: 30000, startCheck };
      // DT_FIRST='{"backLostMs":1000,"bridgeSteps":40}': 1 回目（と 2 回目）の打ち切り（RefineInput.cap と同じ）
      const capOver = JSON.parse(process.env.DT_FIRST ?? "{}") as Partial<OfflineOptions>;
      const first: OfflineOptions = { ...(method === "thin" ? { ...base, thin: { ...THIN_OFFLINE, ...thinOver } } : base), ...capOver };
      const s1 = stats0();
      const t0 = performance.now();
      const pre = new OfflineForward(start, first);
      for (const o of valid) pre.feed(o);
      const fwdMs = performance.now() - t0;
      const t1 = performance.now();
      let off: OfflineResult = decodeOffline(obs, start, end, raw.lastT, { ...first, stats: s1 }, pre);
      const firstMethod = off.method;
      const firstMs = performance.now() - t1;
      const s2 = stats0();
      const deepEvals = Number(process.env.DT_DEEP_EVALS ?? 0);
      let deepMs = 0;
      let deepUsed = false;
      let deepMethod = "";
      if (process.env.DT_DEEP !== "0" && off.method !== "meet" && off.method !== "backward") {
        const t2 = performance.now();
        const deep = decodeOffline(obs, start, end, raw.lastT, { ...base, ...capOver, decoder: { ...base.decoder, beamWidth: 256, maxMovesPerStep: 4, deepHyps: Infinity, ...JSON.parse(process.env.DT_DEEP_DEC ?? "{}") }, backwardMs: 60000, ...JSON.parse(process.env.DT_DEEP_OPTS ?? "{}"), stats: s2, ...(rejected ? { deadline: performance.now() + 30000 } : {}), ...(deepEvals ? { maxEvals: deepEvals } : {}) });
        deepMs = performance.now() - t2;
        deepMethod = deep.method + (deep.timedOut ? "(時間切れ)" : "");
        const guessed = (r: OfflineResult) => r.moves.filter((m) => m.inferred).length;
        // DT_DEEP_EVALS: 量の上限（RefineInput.deepEvals）に届いた 2 回目は使わない（refine.ts と同じ）
        if (!(deepEvals && deep.timedOut) && deep.reachedEnd && (!off.reachedEnd || guessed(deep) < guessed(off) || (guessed(deep) === guessed(off) && deep.method === "meet"))) {
          off = deep;
          deepUsed = true;
        }
      }
      const row: Record<string, unknown> = {
        name,
        method,
        obs: valid.length,
        first: firstMethod,
        deep: deepMethod || null,
        deepUsed,
        reached: off.reachedEnd,
        moves: off.moves.length,
        inferred: off.moves.filter((m) => m.inferred).length,
        fwdMs: Math.round(fwdMs),
        // 止めた後の待ちに入る分（1 回目の後ろ向き・橋渡し・補う + 2 回目）
        ms: Math.round(firstMs + deepMs),
        firstMs: Math.round(firstMs),
        s1: { backMs: Math.round(s1.backMs), bridgeMs: Math.round(s1.bridgeMs), finishMs: Math.round(s1.finishMs), backStop: s1.backStop },
        deepMs: Math.round(deepMs),
        s2: { fwdMs: Math.round(s2.fwdMs), backMs: Math.round(s2.backMs), bridgeMs: Math.round(s2.bridgeMs), finishMs: Math.round(s2.finishMs), backStop: s2.backStop },
        // 仕事の量（評価した候補・橋渡しで調べた観測）: 時間ではなく量の打ち切りを決めるため
        work: { fwd: pre.fwd.totalExpanded, back1: s1.backEvals, bridge1: s1.bridgeSteps ?? 0, backLost1: !!s1.backLost, fwd2: s2.fwdEvals, back2: s2.backEvals, bridge2: s2.bridgeSteps ?? 0 },
      };
      if (truth) {
        const want = canonical(truth.moves.map((m) => m.move));
        const got = canonical(off.moves.map((m) => m.move));
        const sameStart = !off.startState || statesEqual(off.startState, truth.start);
        row.same = off.reachedEnd && sameStart && got.join() === want.join();
        row.wrongSure = off.reachedEnd ? wrongSure(off.moves, want).wrong : 0;
        row.wrongByState = off.reachedEnd ? wrongByState(off.moves, truth.moves, off.startState ?? truth.start).wrong : 0;
      }
      appendFileSync(process.env.DT_OUT ?? "/dev/null", `${JSON.stringify(row)}\n`);
      console.log(JSON.stringify(row));

      // DT_TRACK=1: 1 回目の前向き・後ろ向きの候補に正解の状態が残っているか（観測ごと）。消えた区間・どちらも持たない区間
      if (process.env.DT_TRACK && truth && Number.isFinite(truth.moves[0]?.start)) {
        const S: string[] = [key(truth.start)];
        let s: CubeState = truth.start;
        for (const m of truth.moves) {
          s = applyMove(s, m.move);
          S.push(key(s));
        }
        // 時刻 t（観測の時刻）にありうる正解の状態: 回し終えた手の後 〜 回し始めた手の後（回している途中の手はどちらでも）
        const cands = (t: number) => {
          let i0 = 0;
          while (i0 < truth.moves.length && truth.moves[i0].end <= t) i0++;
          let i1 = i0;
          while (i1 < truth.moves.length && truth.moves[i1].start <= t) i1++;
          return new Set(S.slice(Math.max(0, i0 - 1), i1 + 2));
        };
        const has = (hyps: readonly { state: CubeState }[], t: number) => {
          const c = cands(t);
          return hyps.some((h) => c.has(key(h.state)));
        };
        const fwdHas = pre.F.map((f, k) => has(f.hyps, valid[k].t));
        // 観測ごとの候補の詰まり具合: 残した候補の数・いちばん高い候補と最良のコストの差（候補が上限まで詰まっていれば、それより
        // 少し高いだけの候補は落ちている）・最良の観測の矛盾
        const spread = (hs: readonly { cost: number; obsCost: number }[]) => [hs.length, +(hs[hs.length - 1].cost - hs[0].cost).toFixed(2), +hs[0].obsCost.toFixed(2)];
        const fSpread = pre.F.map((f) => spread(f.hyps));
        const bSpread: number[][] = new Array(valid.length);
        // 後ろ向きは本体と同じ設定で、最後まで（止めた所 s1.backStop も出す）
        const bwd = new MoveDecoder(end, first.decoder);
        bwd.prior = pre.fwd.prior;
        const rev = reversedObservations(valid, raw.lastT);
        const bwdHas: boolean[] = new Array(valid.length).fill(false);
        for (let j = 0; j < rev.length; j++) {
          const k = valid.length - 1 - j;
          if (first.thin && first.thin.backward !== false) bwd.setOptions(thinAt(first, rev, j, true, bwd.hypotheses()));
          bwd.observe(rev[j]);
          bwdHas[k] = has(bwd.hypotheses(), valid[k].t);
          bSpread[k] = spread(bwd.hypotheses());
        }
        const runs = (h: boolean[], dirF: boolean) => {
          const out: { from: number; to: number; obs: number; recovered: boolean }[] = [];
          const idx = dirF ? h.map((_, i) => i) : h.map((_, i) => h.length - 1 - i);
          let seen = false;
          let open = -1;
          for (const k of idx) {
            if (h[k]) {
              if (open >= 0) out.push({ from: open, to: k, obs: Math.abs(k - open), recovered: true });
              open = -1;
              seen = true;
            } else if (seen && open < 0) open = k;
          }
          if (open >= 0) out.push({ from: open, to: dirF ? h.length - 1 : 0, obs: Math.abs(open - (dirF ? h.length - 1 : 0)) + 1, recovered: false });
          return out;
        };
        const describe = (r: { from: number; to: number; obs: number; recovered: boolean }) => {
          const ta = valid[r.from].t;
          const tb = valid[r.to].t;
          const lo = Math.min(ta, tb);
          const hi = Math.max(ta, tb);
          const around = readsAround(lo - 500, lo + 500);
          const inside = readsAround(lo, hi);
          const tm = truth.moves.filter((m) => m.end > lo - 300 && m.start < lo + 300).length;
          const k0 = Math.min(r.from, r.to);
          return {
            at: +(ta / 1000).toFixed(2),
            until: +(tb / 1000).toFixed(2),
            sec: +((hi - lo) / 1000).toFixed(2),
            obs: r.obs,
            recovered: r.recovered,
            readsAround: +around.mean.toFixed(1),
            readsInside: +inside.mean.toFixed(1),
            zeroFrac: inside.frames ? +(inside.zero / inside.frames).toFixed(2) : null,
            obsIds: obsIds(valid[k0]),
            movesNear: tm,
            gapMs: Math.round(valid[k0].t - (valid[k0 - 1]?.t ?? valid[k0].t)),
          };
        };
        const fl = runs(fwdHas, true).map(describe);
        const bl = runs(bwdHas, false).map(describe);
        // どちらも持たない観測の区間
        const neither: { at: number; until: number; obs: number }[] = [];
        let a = -1;
        for (let k = 0; k <= valid.length; k++) {
          const no = k < valid.length && !fwdHas[k] && !bwdHas[k];
          if (no && a < 0) a = k;
          if (!no && a >= 0) {
            neither.push({ at: +(valid[a].t / 1000).toFixed(2), until: +(valid[k - 1].t / 1000).toFixed(2), obs: k - a });
            a = -1;
          }
        }
        const tr = { name, method, fwdLost: fl, bwdLost: bl, neither, backStopT: +(valid[s1.backStop]?.t / 1000).toFixed(2), fwdKeep: fwdHas.filter(Boolean).length / valid.length, bwdKeep: bwdHas.filter(Boolean).length / valid.length,
          per: process.env.DT_PER ? valid.map((o, k) => ({ t: Math.round(o.t), ids: obsIds(o), f: fwdHas[k], b: bwdHas[k], fs: fSpread[k], bs: bSpread[k] })) : undefined };
        appendFileSync(process.env.DT_TRACK_OUT ?? "/dev/null", `${JSON.stringify(tr)}\n`);
        console.log(JSON.stringify(tr));
      }
    }
  }
}, 3600000);

