// 形の当てはめの確かめ: 答え（今の精密解析）の状態をそのまま使って、回していない間のフレームの姿勢を当てはめ、読めたマーカーのうち
// 合うもの・外れるものの数と、置き方（slotEvidence）が答えの状態と食い違う数を 1 秒ごとに出す。追跡の判断のせいか、当てはめそのもの
// （か答え）のせいかを分ける。
//   SD_DUMP=書き出し.jsonl.gz SD_REF=答え.json [SD_SETTLE=300] npx vitest run -c vitest.debug.config.ts tests/debug/shapeDiag.debug.test.ts --silent=false
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { it } from "vitest";
import { moveAmount, moveFace } from "../../src/cube/model";
import { DEFAULT_FIT, type MarkerObs, poseFromMarker, refineShape, shapeCost, turnAngles } from "../../src/track/shape/fit";
import { type ShapeState, solvedShape, stickerLayer, turnSlice } from "../../src/track/shape/model";
import { evidenceMisses, slotEvidence } from "../../src/track/shape/repair";
import type { RefineResult } from "../../src/vision/refine";

it("形の当てはめの確かめ", () => {
  const dumpFile = process.env.SD_DUMP;
  if (!dumpFile) return;
  const settle = Number(process.env.SD_SETTLE ?? 300);
  const lines = gunzipSync(readFileSync(dumpFile)).toString("utf8").split("\n").filter(Boolean);
  const head = JSON.parse(lines[0]) as { width: number; height: number };
  const frames = lines.slice(1).map((l) => JSON.parse(l) as { t: number; mk: number[][]; f?: [number, boolean, number[]][]; pose?: { f: number } });
  const fs = frames.flatMap((f) => (f.pose ? [f.pose.f] : [])).sort((a, b) => a - b);
  const cam = { f: fs[Math.floor(fs.length / 2)], cx: head.width / 2, cy: head.height / 2 };
  const ref = JSON.parse(readFileSync(process.env.SD_REF!, "utf8")) as RefineResult;
  const states: { t0: number; t1: number; st: ShapeState }[] = [];
  let st = solvedShape();
  let prevEnd = -Infinity;
  for (const m of ref.moves) {
    states.push({ t0: prevEnd + settle, t1: m.start, st });
    const [axis, layer] = [[1, 1], [0, 1], [2, 1], [1, -1], [0, -1], [2, -1]][moveFace(m.move)];
    const amt = moveAmount(m.move);
    st = turnSlice(st, axis, layer, layer > 0 ? amt : -amt);
    prevEnd = m.end;
  }
  states.push({ t0: prevEnd + settle, t1: Infinity, st });
  const sec = new Map<number, { n: number; mk: number; inl: number; out: number; bad: number; miss: number; ev: number; nofit: number; placed: number }>();
  const outIds = new Map<string, number>();
  let k = 0;
  for (const f of frames) {
    while (k < states.length && states[k].t1 <= f.t) k++;
    if (k >= states.length || f.t < states[k].t0) continue;
    const s = states[k].st;
    const markers: MarkerObs[] = f.mk.map((m) => ({ id: m[0], side: m[1], corners: m.slice(2, 10) }));
    const b = Math.floor(f.t / 1000);
    const row = sec.get(b) ?? { n: 0, mk: 0, inl: 0, out: 0, bad: 0, miss: 0, ev: 0, nofit: 0, placed: 0 };
    sec.set(b, row);
    row.n++;
    row.mk += markers.length;
    row.placed += new Set((f.f ?? []).flatMap((x) => x[2].filter((y) => y >= 0))).size;
    let best: { pose: ReturnType<typeof refineShape>["pose"]; cost: ReturnType<typeof shapeCost> } | null = null;
    for (const m of markers) {
      const p0 = poseFromMarker(cam, s, m);
      if (!p0) continue;
      const r = refineShape(cam, p0, s, null, [], markers, [], DEFAULT_FIT);
      const c = shapeCost(cam, r.pose, s, null, markers, [], DEFAULT_FIT);
      if (!best || c.cost < best.cost.cost) best = { pose: r.pose, cost: c };
      if (c.outliers.length === 0) break;
    }
    if (!best || best.cost.inliers.length < 2) {
      row.nofit++;
      continue;
    }
    for (const i of best.cost.outliers) {
      const key = `${b}:${markers[i].id}`;
      outIds.set(key, (outIds.get(key) ?? 0) + 1);
    }
    row.inl += best.cost.inliers.length;
    row.out += best.cost.outliers.length;
    if (best.cost.outliers.length >= 2) row.bad++;
    const ev = slotEvidence(cam, best.pose, markers);
    row.ev += ev.length;
    row.miss += evidenceMisses(s, ev);
  }
  const tot = [...sec.entries()].filter(([b]) => b >= Number(process.env.SD_FROM ?? 0) && b < Number(process.env.SD_TO ?? 1e9)).reduce((a, [, r]) => ({ n: a.n + r.n, ev: a.ev + r.ev, miss: a.miss + r.miss, placed: a.placed + r.placed, mk: a.mk + r.mk }), { n: 0, ev: 0, miss: 0, placed: 0, mk: 0 });
  process.stdout.write(`合計（SD_FROM〜SD_TO 秒）: ${tot.n} フレーム・ID の読めたマーカー ${(tot.mk / tot.n).toFixed(2)}・置き方 ${(tot.ev / tot.n).toFixed(2)}（答えと食い違い ${(tot.miss / tot.n).toFixed(2)}）・今の認識が面に置いた ${(tot.placed / tot.n).toFixed(2)}\n`);
  process.stdout.write("秒 フレーム マーカー 合う 外れ 外れ2枚以上% 当てはまらない% 置き方 食い違い 今の認識が面に置いた\n");
  for (const [b, r] of [...sec.entries()].sort((x, y) => x[0] - y[0]))
    process.stdout.write(
      `${b} ${r.n} ${(r.mk / r.n).toFixed(1)} ${(r.inl / r.n).toFixed(1)} ${(r.out / r.n).toFixed(2)} ${((100 * r.bad) / r.n).toFixed(0)} ${((100 * r.nofit) / r.n).toFixed(0)} ${(r.ev / r.n).toFixed(1)} ${(r.miss / r.n).toFixed(2)} ${(r.placed / r.n).toFixed(1)}\n`,
    );
  // 回している間（答えの手の回し始め〜回し終わり）: 答えの手の層だけが回っているとして当てはめ（角度は 10° 刻みから）、合ったマーカーの数と、
  // 今の認識が面に置いた ID の数を比べる
  if (process.env.SD_TURN) {
    const lo = Number(process.env.SD_FROM ?? 0) * 1000;
    const hi = Number(process.env.SD_TO ?? 1e9) * 1000;
    let n = 0;
    let inl = 0;
    let mkn = 0;
    let placed = 0;
    let inFree = 0;
    let noFit = 0;
    let st2 = solvedShape();
    let j = 0;
    const moves = ref.moves;
    for (const f of frames) {
      while (j < moves.length && moves[j].end <= f.t) {
        const [axis, layer] = [[1, 1], [0, 1], [2, 1], [1, -1], [0, -1], [2, -1]][moveFace(moves[j].move)];
        const amt = moveAmount(moves[j].move);
        st2 = turnSlice(st2, axis, layer, layer > 0 ? amt : -amt);
        j++;
      }
      if (f.t < lo || f.t > hi || j >= moves.length || f.t < moves[j].start) continue;
      const [axis, layer] = [[1, 1], [0, 1], [2, 1], [1, -1], [0, -1], [2, -1]][moveFace(moves[j].move)];
      const hyp = { axis, free: [layer] };
      const markers: MarkerObs[] = f.mk.map((m) => ({ id: m[0], side: m[1], corners: m.slice(2, 10) }));
      n++;
      mkn += markers.length;
      placed += new Set((f.f ?? []).flatMap((x) => x[2].filter((y) => y >= 0))).size;
      let best: { cost: number; inl: number; fr: number } | null = null;
      for (const m of markers.slice(0, 6)) {
        const p0 = poseFromMarker(cam, st2, m);
        if (!p0) continue;
        for (let a = -180; a < 180; a += 10) {
          const r = refineShape(cam, p0, st2, hyp, [(a * Math.PI) / 180], markers, [], DEFAULT_FIT);
          const c = shapeCost(cam, r.pose, st2, turnAngles(hyp, r.th), markers, [], DEFAULT_FIT);
          if (!best || c.cost < best.cost) best = { cost: c.cost, inl: c.inliers.length, fr: c.inliers.filter((i) => stickerLayer(st2, markers[i].id, axis) === layer).length };
        }
      }
      if (!best || best.inl < 2) {
        noFit++;
        continue;
      }
      inl += best.inl;
      inFree += best.fr;
    }
    process.stdout.write(
      `回している間（${n} フレーム）: ID の読めたマーカー ${(mkn / n).toFixed(2)}・答えの層だけ回して合った ${(inl / n).toFixed(2)}（うち回っている層 ${(inFree / n).toFixed(2)}）・合わない ${((100 * noFit) / n).toFixed(1)}%・今の認識が面に置いた ${(placed / n).toFixed(2)}\n`,
    );
  }
  const per = new Map<number, string[]>();
  for (const [key, n] of [...outIds.entries()].sort((a, b) => b[1] - a[1])) {
    const [b, id] = key.split(":").map(Number);
    const r = sec.get(b)!;
    if (n < r.n * 0.3) continue;
    per.set(b, [...(per.get(b) ?? []), `${id}(${Math.round((100 * n) / r.n)}%)`]);
  }
  for (const [b, ids] of [...per.entries()].sort((x, y) => x[0] - y[0])) process.stdout.write(`外れ ${b}s: ${ids.join(" ")}\n`);
}, 3_600_000);
