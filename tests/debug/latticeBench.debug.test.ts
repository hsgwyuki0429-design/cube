// キューブ当てはめ（LatticeTracker.step）だけの速さと答えを測る。markerDump の書き出しを全部のフレームに通し、1 フレームの時間と、
// 各フレームの結果（姿勢・層・読み・回し終わり）を書き出す。軽くしたときに答えが変わらないかを LB_REF で前の書き出しと比べる
//   LB_DUMP=dump.jsonl.gz [LB_OUT=out.json] [LB_REF=前の out.json] [LB_REPEAT=1] [LB_PROF=1（関数ごとの時間）] [LB_N=フレーム数] npx vitest run -c vitest.debug.config.ts tests/debug/latticeBench.debug.test.ts --silent=false
import { readFileSync, writeFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { it } from "vitest";
import { startProfile, summarize } from "./prof";
import type { MarkerObs, QuadObs } from "../../src/track/shape/fit";
import { type LatticeOut, LatticeTracker } from "../../src/track/shape/lattice";

const r6 = (x: number) => Math.round(x * 1e6) / 1e6;
function brief(o: LatticeOut) {
  return {
    t: o.t,
    s: o.status,
    R: o.pose ? o.pose.R.map(r6) : null,
    p: o.pose ? o.pose.t.map(r6) : null,
    turn: o.turn ? [o.turn.axis, o.turn.layer, r6(o.turn.angle)] : null,
    n: [o.inliers, o.outliers, o.quadHits, o.freeHits],
    sight: o.sight ? Array.from(o.sight).join(",") : null,
    ended: o.ended ? [o.ended.axis, o.ended.layer, o.ended.quarters, o.ended.start, o.ended.end, o.ended.cameraAxis] : null,
  };
}

it("キューブ当てはめの速さ", async () => {
  const file = process.env.LB_DUMP;
  if (!file) return;
  const lines = gunzipSync(readFileSync(file)).toString("utf8").split("\n").filter(Boolean);
  const head = JSON.parse(lines[0]) as { width: number; height: number };
  const all = lines.slice(1).map((l) => JSON.parse(l) as { t: number; mk: number[][]; q?: number[][]; pose?: { f: number } });
  const fs = all.flatMap((f) => (f.pose ? [f.pose.f] : [])).sort((a, b) => a - b);
  const cam = { f: process.env.LB_F ? Number(process.env.LB_F) : fs[Math.floor(fs.length / 2)], cx: head.width / 2, cy: head.height / 2 }; // LB_F: 焦点距離を決める（px）
  console.log(`焦点距離 ${cam.f.toFixed(1)}（書き出しの中央 ${fs[Math.floor(fs.length / 2)]?.toFixed(1)}）`);
  const input = all.slice(0, Number(process.env.LB_N ?? all.length)).map((f) => ({
    t: f.t,
    markers: f.mk.map((m) => ({ id: m[0], side: m[1], corners: m.slice(2, 10) })) as MarkerObs[],
    quads: (f.q ?? []).map((m) => ({ side: m[0], corners: m.slice(1, 9) })) as QuadObs[],
  }));
  const repeat = Number(process.env.LB_REPEAT ?? 1);
  let outs: ReturnType<typeof brief>[] = [];
  const times: number[] = [];
  const stop = process.env.LB_PROF ? await startProfile() : null;
  for (let k = 0; k < repeat; k++) {
    const tr = new LatticeTracker(cam);
    outs = [];
    const t0 = performance.now();
    for (const f of input) outs.push(brief(tr.step(f.t, f.markers, f.quads)));
    if (k === 0) console.log(`状態: ${JSON.stringify(outs.reduce((c: Record<string, number>, o) => ((c[o.s] = (c[o.s] ?? 0) + 1), c), {}))}`);
    times.push(performance.now() - t0);
  }
  if (stop) {
    const p = await stop();
    console.log(summarize(p.nodes, p.interval, input.length * repeat, 25));
  }
  const best = Math.min(...times);
  console.log(`フレーム ${input.length}・1 フレーム ${(best / input.length).toFixed(2)}ms（${repeat} 回の最速。全部 ${times.map((x) => (x / input.length).toFixed(2)).join(" / ")}）`);
  if (process.env.LB_OUT) writeFileSync(process.env.LB_OUT, JSON.stringify(outs));
  if (process.env.LB_REF) {
    const ref = JSON.parse(readFileSync(process.env.LB_REF, "utf8")) as ReturnType<typeof brief>[];
    let diff = 0;
    let first = -1;
    const kinds: Record<string, number> = {};
    for (let i = 0; i < Math.max(ref.length, outs.length); i++) {
      const a = JSON.stringify(ref[i]);
      const b = JSON.stringify(outs[i]);
      if (a === b) continue;
      diff++;
      if (first < 0) first = i;
      for (const key of Object.keys(ref[i] ?? {}) as (keyof ReturnType<typeof brief>)[]) if (JSON.stringify(ref[i]?.[key]) !== JSON.stringify(outs[i]?.[key])) kinds[key] = (kinds[key] ?? 0) + 1;
    }
    console.log(`前と違うフレーム ${diff}/${outs.length}${first >= 0 ? `（最初 ${first} t=${outs[first]?.t}）` : ""} ${JSON.stringify(kinds)}`);
  }
});
