// 解き直しの時間の上限（後ろ向き BACKWARD_MS 30 秒・深い後ろ向き DEEP_BACKWARD_MS 60 秒・橋渡し BRIDGE_MS 10 秒）を、量（観測の数・
// 評価した子の数・橋渡しで突き合わせた観測の数）に置き換えられるかを見積もるための計測。書き出した観測（realVideo.debug.test.ts の REAL_OBS）を、
// 本体の 1 回目（DEFAULT_OFFLINE）と 2 回目（深い解き直し: refine.ts の DEEP_DECODER）の設定で解き直し、段ごとに
//   前向き・後ろ向き: 進めた観測の数・評価した子の数（MoveDecoder.lastExpanded の合計）・時間
//   橋渡し: 突き合わせた観測の数（bridge の scan が 1 観測ごとに呼ぶ tick の数）・時間
//   前向きを補う: 試した深さの数
// を数える。後ろ向きは「何 ms でどこまで（観測・評価の数）」の列も出す（今の時間の上限がどの量に当たるか）。src は変えない（数えるのは
// MoveDecoder.prototype.observe を包むのと tick・onSearch だけ）。
//   OBS_FILE=obs.json[,obs2.json…] npx vitest run -c vitest.debug.config.ts tests/debug/searchCount.debug.test.ts --silent=false
//   OBS_MODES=first,deep（既定は両方）・OBS_BACK=ミリ秒（後ろ向きの時間の上限を変える。既定は本体と同じ 30000・60000）・
//   OBS_COUNT_OUT=ファイル（1 行の JSON を足す）
// 注意: 本体の Refiner と違い、後ろ向きだけの答えの照らし（startCheck）と自分のソルブ（personal）は渡さない（方法が本体と違えばそう出す）
import { appendFileSync, readFileSync } from "node:fs";
import { it } from "vitest";
import { MoveDecoder } from "../../src/track/decoder";
import { DEFAULT_OFFLINE, OfflineForward, decodeOffline } from "../../src/track/offline";
import type { Observation } from "../../src/track/types";

type RawObs = Omit<Observation, "faces"> & { faces: { slot: number; cost: number[]; labels: number[]; ids?: number[]; idCost?: number[] }[] };

// refine.ts と同じ値（src を読み込むと Worker 側の依存が増えるので写す。変わったら合わせる）
const BACKWARD_MS = 30000;
const DEEP_DECODER = { beamWidth: 256, maxMovesPerStep: 4, deepHyps: Number.POSITIVE_INFINITY };
const DEEP_BACKWARD_MS = 60000;
const LOST_COST = 3; // offline.ts と同じ（見失い）

type Phase = "f" | "b" | "bridge" | "finish";
const counter = { phase: "f" as Phase, evals: { f: 0, b: 0, bridge: 0, finish: 0 }, steps: { f: 0, b: 0, bridge: 0, finish: 0 } };
const orig = MoveDecoder.prototype.observe;
MoveDecoder.prototype.observe = function (this: MoveDecoder, ...args: Parameters<MoveDecoder["observe"]>) {
  const r = orig.apply(this, args);
  counter.evals[counter.phase] += this.lastExpanded;
  return r;
} as MoveDecoder["observe"];

it("解き直しの段ごとの量", () => {
  const files = process.env.OBS_FILE?.split(",");
  if (!files) return;
  const modes = (process.env.OBS_MODES ?? "first,deep").split(",");
  for (const file of files) {
    const raw = JSON.parse(readFileSync(file, "utf8")) as { start: number[]; end: number[] | null; lastT: number; obs: RawObs[] };
    const obs: Observation[] = raw.obs.map((o) => ({
      ...o,
      faces: o.faces.map((f) => ({ slot: f.slot, cost: Float32Array.from(f.cost), labels: Int8Array.from(f.labels), ...(f.ids ? { ids: Int16Array.from(f.ids), idCost: Float32Array.from(f.idCost!) } : {}) })),
    }));
    const start = Uint8Array.from(raw.start);
    const end = raw.end ? Uint8Array.from(raw.end) : null;
    const valid = obs.filter((o) => o.faces.length).length;
    for (const mode of modes) {
      const base = { beamWidth: 32, maxMovesPerStep: 3, rotationCost: 1.5, ...DEFAULT_OFFLINE.decoder };
      const decoder = mode === "deep" ? { ...base, ...DEEP_DECODER } : base;
      const backwardMs = Number(process.env.OBS_BACK ?? (mode === "deep" ? DEEP_BACKWARD_MS : BACKWARD_MS));
      counter.evals = { f: 0, b: 0, bridge: 0, finish: 0 };
      counter.steps = { f: 0, b: 0, bridge: 0, finish: 0 };
      const ms = { f: 0, b: 0, bridge: 0, finish: 0 };
      // 後ろ向きの列: [経過 ms, 進めた観測, 評価の合計]（1 秒ごと）
      const series: [number, number, number][] = [];
      let lastMark = 0;
      // 後ろ向きが見失っている（最良の仮説の観測の矛盾が LOST_COST 以上）のが続いた長さ。つなぐ所（meetT）が新しく決まったとき、
      // それまでにいちばん長く見失っていた長さを残す（「見失いが M 観測続いたら後ろ向きをやめる」にしたら、取りこぼすつなぎがあるか）
      let lostRun = 0;
      let lostMax = 0;
      let lastMeet: number | null = null;
      const meets: { t: number; step: number; lostMaxBefore: number }[] = [];
      const lostRuns: number[] = [];
      let phaseT = performance.now();
      const enter = (p: Phase) => {
        const now = performance.now();
        ms[counter.phase] += now - phaseT;
        phaseT = now;
        counter.phase = p;
      };
      counter.phase = "f";
      const t0 = performance.now();
      const options = { decoder, bridge: true, backwardMs };
      const pre = new OfflineForward(start, options);
      for (const o of obs.filter((x) => x.faces.length)) {
        pre.feed(o);
        counter.steps.f++;
      }
      enter("b");
      const tb = performance.now();
      const res = decodeOffline(obs, start, end, raw.lastT, {
        ...options,
        tick: () => {
          counter.steps[counter.phase]++;
          if (counter.phase === "b") {
            const e = performance.now() - tb;
            if (e - lastMark >= 1000) {
              lastMark = e;
              series.push([Math.round(e), counter.steps.b, counter.evals.b]);
            }
          }
        },
        onSearch: (ev) => {
          if (ev.dir === "bridge") enter("bridge");
          else if (ev.dir === "finish") enter("finish");
          else if (ev.dir === "b") {
            const lost = (ev.hyps[0]?.obsCost ?? Number.POSITIVE_INFINITY) >= LOST_COST;
            if (lost) lostRun++;
            else {
              if (lostRun) lostRuns.push(lostRun);
              lostRun = 0;
            }
            lostMax = Math.max(lostMax, lostRun);
            if (ev.meetT != null && ev.meetT !== lastMeet) {
              meets.push({ t: ev.meetT, step: counter.steps.b, lostMaxBefore: lostMax });
              lastMeet = ev.meetT;
            }
          }
        },
      }, pre);
      if (lostRun) lostRuns.push(lostRun);
      enter("f");
      const total = performance.now() - t0;
      const row = {
        file: file.split("/").pop(),
        mode,
        observations: valid,
        method: res.method,
        reachedEnd: res.reachedEnd,
        timedOut: !!res.timedOut,
        backwardMs,
        ms: Object.fromEntries(Object.entries(ms).map(([k, v]) => [k, Math.round(v)])),
        steps: counter.steps,
        evals: counter.evals,
        totalMs: Math.round(total),
        series,
        meets,
        lostRuns,
      };
      const kps = (k: Phase) => (ms[k] > 0 ? Math.round(counter.evals[k] / (ms[k] / 1000)) : 0);
      console.log(
        `${row.file} ${mode}: 観測 ${valid}・${res.method}${res.reachedEnd ? "" : "（届かない）"}${res.timedOut ? "・時間切れ" : ""}\n` +
          `  前向き ${counter.steps.f} 観測・評価 ${counter.evals.f}・${row.ms.f}ms（${kps("f")}/秒）\n` +
          `  後ろ向き ${counter.steps.b} 観測・評価 ${counter.evals.b}・${row.ms.b}ms（${kps("b")}/秒）\n` +
          `  橋渡し ${counter.steps.bridge} 観測・${row.ms.bridge}ms・前向きを補う ${counter.steps.finish} 段・${row.ms.finish}ms\n` +
          `  後ろ向きの列（ms・観測・評価）: ${series.map((s) => s.join("/")).join(" ")}\n` +
          `  つなぐ所が決まった（観測・それまでの見失いの最長）: ${meets.map((m) => `${m.step}/${m.lostMaxBefore}`).join(" ") || "なし"}・見失いの続いた長さ ${lostRuns.join(" ") || "なし"}`,
      );
      if (process.env.OBS_COUNT_OUT) appendFileSync(process.env.OBS_COUNT_OUT, `${JSON.stringify(row)}\n`);
    }
  }
}, 36000000);
