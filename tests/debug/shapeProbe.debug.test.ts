// 形の当てはめを 1 フレームずつ全部の探し方で: 答えの状態（SP_AT 秒までの手）で、指定の回り方（SP_HYPS="x-1,z1,none"）ごとに
// 1 枚ずつのマーカーから出した姿勢 × 角度 5° 刻みから当てはめ、いちばん小さいずれと合った数を出す。追跡の候補の出し方のせいか、
// 当てはめそのもので負けるのかを分ける。
//   SP_DUMP=… SP_REF=… SP_AT=32.14 SP_FROM=32.16 SP_TO=32.32 [SP_HYPS=x-1,z1,none] npx vitest run -c vitest.debug.config.ts tests/debug/shapeProbe.debug.test.ts --silent=false
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { it } from "vitest";
import { moveAmount, moveFace } from "../../src/cube/model";
import { DEFAULT_FIT, type MarkerObs, type TurnHyp, poseFromMarker, refineShape, shapeCost, turnAngles } from "../../src/track/shape/fit";
import { solvedShape, stickerLayer, turnSlice } from "../../src/track/shape/model";
import type { RefineResult } from "../../src/vision/refine";

it("形の当てはめの探り", () => {
  if (!process.env.SP_DUMP) return;
  const lines = gunzipSync(readFileSync(process.env.SP_DUMP)).toString("utf8").split("\n").filter(Boolean);
  const head = JSON.parse(lines[0]) as { width: number; height: number };
  const all = lines.slice(1).map((l) => JSON.parse(l) as { t: number; mk: number[][]; pose?: { f: number } });
  const fs = all.flatMap((f) => (f.pose ? [f.pose.f] : [])).sort((a, b) => a - b);
  const cam = { f: fs[Math.floor(fs.length / 2)], cx: head.width / 2, cy: head.height / 2 };
  const ref = JSON.parse(readFileSync(process.env.SP_REF!, "utf8")) as RefineResult;
  const at = Number(process.env.SP_AT) * 1000;
  let s = solvedShape();
  for (const m of ref.moves) {
    if (m.end > at) break;
    const [axis, layer] = [[1, 1], [0, 1], [2, 1], [1, -1], [0, -1], [2, -1]][moveFace(m.move)];
    const amt = moveAmount(m.move);
    s = turnSlice(s, axis, layer, layer > 0 ? amt : -amt);
  }
  const hyps = (process.env.SP_HYPS ?? "x-1,z1,none").split(",").map((h): [string, TurnHyp | null] => [h, h === "none" ? null : { axis: "xyz".indexOf(h[0]), free: [Number(h.slice(1))] }]);
  const from = Number(process.env.SP_FROM) * 1000;
  const to = Number(process.env.SP_TO) * 1000;
  for (const f of all) {
    if (f.t < from || f.t > to) continue;
    const markers: MarkerObs[] = f.mk.map((m) => ({ id: m[0], side: m[1], corners: m.slice(2, 10) }));
    const row: string[] = [];
    for (const [name, hyp] of hyps) {
      let best: { c: number; inl: number; out: number; th: number; inFree: number } | null = null;
      for (const m of markers) {
        const p0 = poseFromMarker(cam, s, m);
        if (!p0) continue;
        for (let a = hyp ? -180 : 0; a <= (hyp ? 175 : 0); a += 5) {
          const r = refineShape(cam, p0, s, hyp, hyp ? [(a * Math.PI) / 180] : [], markers, [], DEFAULT_FIT);
          const c = shapeCost(cam, r.pose, s, turnAngles(hyp, r.th), markers, [], DEFAULT_FIT);
          if (!best || c.cost < best.c) {
            const inFree = hyp ? c.inliers.filter((i) => hyp.free.includes(stickerLayer(s, markers[i].id, hyp.axis))).length : 0;
            best = { c: c.cost, inl: c.inliers.length, out: c.outliers.length, th: hyp ? (r.th[0] * 180) / Math.PI : 0, inFree };
          }
        }
      }
      row.push(best ? `${name} ${best.c.toFixed(2)} ${best.inl}/${best.out} ${best.th.toFixed(0)}° 層${best.inFree}` : `${name} -`);
    }
    process.stdout.write(`${(f.t / 1000).toFixed(4)} ${markers.length} | ${row.join(" | ")}\n`);
  }
}, 3_600_000);
