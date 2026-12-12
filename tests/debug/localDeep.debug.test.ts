// 2 回目の深い解き直しを「1 回目が見失った近くの区間だけ」に絞ったら、同じ答えをもっと速く出せるかを調べる（調査用。本体は変えない）。
// 材料は realVideo の書き出し（<名前>.obs.json・<名前>.read.json。vanish と同じ）:
//   LD_DIR=フォルダ LD_ONLY="^s201953$" LD_BACK="500,1000,2000,4000" npx vitest run -c vitest.debug.config.ts tests/debug/localDeep.debug.test.ts --silent=false
// 1 回目（本体と同じ）の前向きの一番の候補が観測と合わなくなった所（矛盾 LOST 以上が 3 観測続いた最初）から LD_BACK ms 前の観測を始まりにし、
// その時点の前向きの一番の候補の状態から、その後の観測だけで深い解き直し（DEEP_DECODER）をする。前半は 1 回目の前向きの手順。
// 全体の深い解き直しの答えと、手順・推定の手・時間を比べる
import { readFileSync, readdirSync } from "node:fs";
import { it } from "vitest";
import { solvedState } from "../../src/cube/model";
import { DEFAULT_OFFLINE, OfflineForward, type OfflineOptions, type OfflineResult, decodeOffline, reversedObservations, THIN_OFFLINE } from "../../src/track/offline";
import { MoveDecoder } from "../../src/track/decoder";
import { judgeBackwardStart, stableFrames } from "../../src/track/startCheck";
import type { DecodedMove, Observation } from "../../src/track/types";
import type { RawObs, Reading } from "./piecesBench.debug.test";

const DEEP_DECODER = { beamWidth: 256, maxMovesPerStep: 4, deepHyps: Number.POSITIVE_INFINITY };
const LOST = 3;

const fmt = (ms: DecodedMove[]) => ms.map((m) => `${m.move}${m.inferred ? "?" : ""}`).join(" ");

it("深い解き直しを区間だけに", () => {
  const dir = process.env.LD_DIR;
  if (!dir) return;
  const only = new RegExp(process.env.LD_ONLY ?? ".");
  const backs = (process.env.LD_BACK ?? "500,1000,2000,4000").split(",").map(Number);
  const names = readdirSync(dir).filter((f) => f.endsWith(".obs.json")).map((f) => f.slice(0, -9)).filter((n) => only.test(n)).sort();
  for (const name of names) {
    const raw = JSON.parse(readFileSync(`${dir}/${name}.obs.json`, "utf8")) as { start: number[]; end: number[] | null; lastT: number; obs: RawObs[] };
    const rd = JSON.parse(readFileSync(`${dir}/${name}.read.json`, "utf8")) as { start: number[]; readings: Reading[] };
    // LD_DROP=2: 観測を N 個に 1 個だけ残す（読みを薄くして 2 回目に入る本を作る）
    const drop = Number(process.env.LD_DROP ?? 1);
    let nth = 0;
    const obs: Observation[] = raw.obs.filter((o) => !o.faces.length || nth++ % drop === 0).map((o) => ({
      ...o,
      faces: o.faces.map((f) => ({ slot: f.slot, cost: Float32Array.from(f.cost), labels: Int8Array.from(f.labels), ...(f.ids ? { ids: Int16Array.from(f.ids), idCost: Float32Array.from(f.idCost!) } : {}) })),
    }));
    const start = Uint8Array.from(raw.start);
    const end = raw.end ? Uint8Array.from(raw.end) : solvedState();
    const valid = obs.filter((o) => o.faces.length);
    const startCheck: OfflineOptions["startCheck"] = (s, until) => judgeBackwardStart(s, start, stableFrames(rd.readings.filter((r) => r.t < until - 100))).ok;
    // LD_PERSONAL=ファイル: 自分のソルブ（本体の精密解析の engine.personal。書き出しの analysis.input.engine.personal）も手順の知識に
    const personal = process.env.LD_PERSONAL ? JSON.parse(readFileSync(process.env.LD_PERSONAL, "utf8")) : undefined;
    const base: OfflineOptions = { decoder: { beamWidth: 32, maxMovesPerStep: 3, rotationCost: 1.5, ...DEFAULT_OFFLINE.decoder }, backwardMs: 30000, startCheck, ...(personal ? { personal } : {}) };
    const deepOpts: OfflineOptions = { ...base, decoder: { ...base.decoder, ...DEEP_DECODER }, backwardMs: 60000 };
    let t = performance.now();
    const pre = new OfflineForward(start, base);
    for (const o of valid) pre.feed(o);
    const fwdMs = performance.now() - t;
    t = performance.now();
    const first = decodeOffline(obs, start, end, raw.lastT, base, pre);
    const firstMs = performance.now() - t;
    console.log(`${name}: 前向き ${(fwdMs / 1000).toFixed(1)} 秒・1 回目 ${first.method}・推定 ${first.moves.filter((m) => m.inferred).length}・${first.moves.length} 手（${(firstMs / 1000).toFixed(1)} 秒）`);
    console.log(`  1 回目: ${fmt(first.moves)}`);
    // LD_THIN=1: 読めない区間だけ候補を広げる（THIN_OFFLINE）1 回目も
    if (process.env.LD_THIN) {
      const thinOpts: OfflineOptions = { ...base, thin: THIN_OFFLINE };
      t = performance.now();
      const tp = new OfflineForward(start, thinOpts);
      for (const o of valid) tp.feed(o);
      const tfMs = performance.now() - t;
      t = performance.now();
      const th = decodeOffline(obs, start, end, raw.lastT, thinOpts, tp);
      const thMs = performance.now() - t;
      console.log(`  thin: 前向き ${(tfMs / 1000).toFixed(1)} 秒・1 回目 ${th.method}・推定 ${th.moves.filter((m) => m.inferred).length}・${th.moves.length} 手（${(thMs / 1000).toFixed(1)} 秒）・1 回目と${fmt(th.moves) === fmt(first.moves) ? "同じ" : "違う"}`);
      console.log(`  thin: ${fmt(th.moves)}`);
    }
    if (first.method === "meet" || first.method === "backward") {
      console.log("  2 回目に入らない");
      continue;
    }
    t = performance.now();
    const deep = decodeOffline(obs, start, end, raw.lastT, deepOpts);
    const deepMs = performance.now() - t;
    const g = (r: OfflineResult) => r.moves.filter((m) => m.inferred).length;
    console.log(`  全体の深い解き直し ${deep.method}・推定 ${g(deep)}・${deep.moves.length} 手（${(deepMs / 1000).toFixed(1)} 秒）`);
    console.log(`  全体: ${fmt(deep.moves)}`);
    // 前向きが見失った所（一番の候補の矛盾が LOST 以上で 3 観測続いた最初）
    let lostK = -1;
    for (let k = 0; k + 2 < valid.length; k++) {
      if ([0, 1, 2].every((d) => (pre.F[k + d].hyps[0]?.obsCost ?? 99) >= LOST)) {
        lostK = k;
        break;
      }
    }
    // LD_MODE=back: 答えを見ずに決める。1 回目の後ろ向きを終わりから進め、一番の候補の矛盾が LOST 以上で 3 観測続いた所（後ろ向きが見失った所）を
    // 基準にし、そこから LD_BACK ms 前を始まりにする
    if (process.env.LD_MODE === "back") {
      const bwd = new MoveDecoder(end, base.decoder);
      bwd.prior = pre.fwd.prior;
      const rev = reversedObservations(valid, raw.lastT);
      const N = valid.length;
      let run = 0;
      lostK = 0;
      for (let j = 0; j < N; j++) {
        bwd.observe(rev[j]);
        run = (bwd.hypotheses()[0]?.obsCost ?? 99) >= LOST ? run + 1 : 0;
        if (run >= 3) {
          lostK = N - 1 - j + 2; // 続いた 3 観測のうち時刻がいちばん後
          break;
        }
      }
      console.log(`  後ろ向きが見失った所: ${valid[lostK].t}（観測 ${lostK}/${N}）`);
    }
    if (process.env.LD_AT) lostK = valid.findIndex((o) => o.t >= Number(process.env.LD_AT));
    console.log(`  前向きが見失った所: ${lostK < 0 ? "なし" : `${valid[lostK].t}（観測 ${lostK}/${valid.length}）`}`);
    if (lostK < 0) continue;
    for (const back of backs) {
      let k0 = lostK;
      while (k0 > 0 && valid[k0].t > valid[lostK].t - back) k0--;
      const h = pre.F[k0].hyps[0];
      // 前半の手順: 前向きの一番の候補の手順
      const head: DecodedMove[] = [];
      for (let n = h.tail; n; n = n.prev) head.unshift({ move: n.move, t: n.t, t0: n.t0, orient: n.orient, inferred: n.inferred } as DecodedMove);
      const t0 = valid[k0].t;
      const sub = obs.filter((o) => o.t > t0);
      t = performance.now();
      const loc = decodeOffline(sub, h.state, end, raw.lastT, { ...deepOpts, startCheck: () => false });
      const locMs = performance.now() - t;
      const all = [...head, ...loc.moves];
      const same = fmt(all) === fmt(deep.moves);
      const sameMoves = all.map((m) => m.move).join() === deep.moves.map((m) => m.move).join();
      console.log(
        `  ${back}ms 前（${t0}）から: ${loc.method}・推定 ${g(loc)}・計 ${all.length} 手・${(locMs / 1000).toFixed(1)} 秒・全体と${same ? "同じ" : sameMoves ? "手は同じ（推定の印が違う）" : "違う"}`,
      );
      if (!sameMoves) console.log(`    ${fmt(all)}`);
    }
  }
}, 3_600_000);
