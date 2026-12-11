// 2 回目の深い解き直しを「1 回目が見失った近くの区間だけ」に絞ったら、同じ答えをもっと速く出せるかを調べる（調査用。本体は変えない）。
// 材料は realVideo の書き出し（<名前>.obs.json・<名前>.read.json。vanish と同じ）:
//   LD_DIR=フォルダ LD_ONLY="^s201953$" LD_BACK="500,1000,2000,4000" npx vitest run -c vitest.debug.config.ts tests/debug/localDeep.debug.test.ts --silent=false
// 1 回目（本体と同じ）の前向きの一番の候補が観測と合わなくなった所（矛盾 LOST 以上が 3 観測続いた最初）から LD_BACK ms 前の観測を始まりにし、
// その時点の前向きの一番の候補の状態から、その後の観測だけで深い解き直し（DEEP_DECODER）をする。前半は 1 回目の前向きの手順。
// 全体の深い解き直しの答えと、手順・推定の手・時間を比べる
import { readFileSync, readdirSync } from "node:fs";
import { it } from "vitest";
import { solvedState } from "../../src/cube/model";
import { DEFAULT_OFFLINE, OfflineForward, type OfflineOptions, type OfflineResult, decodeOffline } from "../../src/track/offline";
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
    const obs: Observation[] = raw.obs.map((o) => ({
      ...o,
      faces: o.faces.map((f) => ({ slot: f.slot, cost: Float32Array.from(f.cost), labels: Int8Array.from(f.labels), ...(f.ids ? { ids: Int16Array.from(f.ids), idCost: Float32Array.from(f.idCost!) } : {}) })),
    }));
    const start = Uint8Array.from(raw.start);
    const end = raw.end ? Uint8Array.from(raw.end) : solvedState();
    const valid = obs.filter((o) => o.faces.length);
    const startCheck: OfflineOptions["startCheck"] = (s, until) => judgeBackwardStart(s, start, stableFrames(rd.readings.filter((r) => r.t < until - 100))).ok;
    const base: OfflineOptions = { decoder: { beamWidth: 32, maxMovesPerStep: 3, rotationCost: 1.5, ...DEFAULT_OFFLINE.decoder }, backwardMs: 30000, startCheck };
    const deepOpts: OfflineOptions = { ...base, decoder: { ...base.decoder, ...DEEP_DECODER }, backwardMs: 60000 };
    const pre = new OfflineForward(start, base);
    for (const o of valid) pre.feed(o);
    let t = performance.now();
    const first = decodeOffline(obs, start, end, raw.lastT, base, pre);
    const firstMs = performance.now() - t;
    t = performance.now();
    const deep = decodeOffline(obs, start, end, raw.lastT, deepOpts);
    const deepMs = performance.now() - t;
    const g = (r: OfflineResult) => r.moves.filter((m) => m.inferred).length;
    console.log(`${name}: 1 回目 ${first.method}（${(firstMs / 1000).toFixed(1)} 秒）・全体の深い解き直し ${deep.method}・推定 ${g(deep)}・${deep.moves.length} 手（${(deepMs / 1000).toFixed(1)} 秒）`);
    console.log(`  全体: ${fmt(deep.moves)}`);
    // 前向きが見失った所（一番の候補の矛盾が LOST 以上で 3 観測続いた最初）
    let lostK = -1;
    for (let k = 0; k + 2 < valid.length; k++) {
      if ([0, 1, 2].every((d) => (pre.F[k + d].hyps[0]?.obsCost ?? 99) >= LOST)) {
        lostK = k;
        break;
      }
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
