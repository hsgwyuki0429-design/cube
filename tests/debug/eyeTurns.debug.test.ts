// 格子の追跡が見た層の回転（回し終えた層: 軸・層・何回 1/4 回転・時刻）を、キューブ固定の手の名前で出す（佑樹さん 12/18「回し方を当てて」）。
// 格子の向きとキューブ固定の向きの対応は、そのフレームの読みと答えの状態がいちばん多く合う向き。答えと並べて出す。
//   ET_DUMP=dumpq.jsonl.gz ET_ANS=答え.json ET_WIN='36.3-37.1,…' npx vitest run -c vitest.debug.config.ts tests/debug/eyeTurns.debug.test.ts --silent=false
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { it } from "vitest";
import { type CubeState, MOVE_NAMES, NORMAL, ORIENTATIONS, apply, applyMove, faceletAt, faceletGeometry, solvedState } from "../../src/cube/model";
import { stickerIds } from "../../src/cube/stickers";
import type { MarkerObs, QuadObs } from "../../src/track/shape/fit";
import { LatticeTracker, cameraSlots } from "../../src/track/shape/lattice";

const TO_LATTICE: Uint8Array[] = ORIENTATIONS.map((Q) =>
  Uint8Array.from({ length: 54 }, (_, f) => {
    const g = faceletGeometry(f);
    return faceletAt(apply(Q, g.pos), apply(Q, g.normal));
  }),
);
const FACES = "URFDLB";

it("格子の追跡が見た層の回転", () => {
  if (!process.env.ET_DUMP) return;
  const lines = gunzipSync(readFileSync(process.env.ET_DUMP)).toString("utf8").split("\n").filter(Boolean);
  const head = JSON.parse(lines[0]) as { width: number; height: number };
  const all = lines.slice(1).map((l) => JSON.parse(l) as { t: number; mk: number[][]; q?: number[][]; pose?: { f: number } });
  const fs = all.flatMap((f) => (f.pose ? [f.pose.f] : [])).sort((a, b) => a - b);
  const cam = { f: fs[Math.floor(fs.length / 2)], cx: head.width / 2, cy: head.height / 2 };
  const ans = JSON.parse(readFileSync(process.env.ET_ANS!, "utf8")) as { moves: { move: number; start: number; end: number }[] };
  const wins = process.env.ET_WIN!.split(",").map((w) => w.split("-").map((x) => Number(x) * 1000));
  const where: Int16Array[] = [];
  let st = solvedState() as CubeState;
  for (let k = 0; k <= ans.moves.length; k++) {
    const w = new Int16Array(54).fill(-1);
    stickerIds(st).forEach((id, f) => id >= 0 && (w[id] = f));
    where.push(w);
    if (k < ans.moves.length) st = applyMove(st, ans.moves[k].move);
  }
  const tr = new LatticeTracker(cam);
  let lastO = -1;
  const events = new Map<number, string[]>();
  for (const f of all) {
    const markers: MarkerObs[] = f.mk.map((m) => ({ id: m[0], side: m[1], corners: m.slice(2, 10) }));
    const quads: QuadObs[] = (f.q ?? []).map((m) => ({ side: m[0], corners: m.slice(1, 9) }));
    const out = tr.step(f.t, markers, quads);
    const wi = wins.findIndex(([a, b]) => f.t >= a - 300 && f.t <= b + 300);
    if (wi < 0 || !out.pose) continue;
    // 格子のマス → ID
    if (out.sight) {
      const snap = cameraSlots(out.pose);
      const sg = new Int16Array(54).fill(-1);
      for (let k = 0; k < 54; k++) sg[snap[k]] = out.sight[k];
      const k = ans.moves.filter((m) => m.end <= f.t).length;
      let bo = -1;
      let bn = 0;
      for (let q = 0; q < 24; q++) {
        let a = 0;
        for (let s = 0; s < 54; s++) if (sg[s] >= 0 && where[k][sg[s]] >= 0 && TO_LATTICE[q][where[k][sg[s]]] === s) a++;
        if (a > bn || (a === bn && q === lastO)) {
          bn = a;
          bo = q;
        }
      }
      if (bn >= 3) lastO = bo;
    }
    if (!out.ended || lastO < 0 || !out.ended.quarters) continue;
    const e = out.ended;
    const Q = ORIENTATIONS[lastO];
    // 格子の軸の向き（+）をキューブ固定に: Q^T · e_axis
    const ax = [Q[e.axis], Q[3 + e.axis], Q[6 + e.axis]];
    let name: string;
    if (e.layer === 0) name = `中層(${FACES[NORMAL.findIndex((n) => n.every((v, i) => v === Math.round(ax[i])))]}軸) ${e.quarters}`;
    else {
      const n = ax.map((v) => Math.round(v * e.layer));
      const face = NORMAL.findIndex((m) => m.every((v, i) => v === n[i]));
      const q = e.quarters * e.layer; // 法線のまわりの 1/4 回転（右手、+ が反時計回り）
      const amt = ((-q % 4) + 4) % 4; // 時計回りの 1/4 回転の数
      name = amt === 0 ? `${FACES[face]}0` : MOVE_NAMES[face * 3 + (amt === 1 ? 0 : amt === 2 ? 1 : 2)];
    }
    const list = events.get(wi) ?? [];
    list.push(`${name}(${(e.start / 1000).toFixed(3)}〜${(e.end / 1000).toFixed(3)})`);
    events.set(wi, list);
  }
  wins.forEach(([a, b], wi) => {
    const am = ans.moves.filter((m) => m.end > a - 300 && m.start < b + 300).map((m) => `${MOVE_NAMES[m.move]}(${(m.start / 1000).toFixed(3)}〜${(m.end / 1000).toFixed(3)})`);
    process.stdout.write(`\n## ${(a / 1000).toFixed(2)}〜${(b / 1000).toFixed(2)} 秒\n答え: ${am.join(" ")}\n格子が見た層: ${(events.get(wi) ?? []).join(" ")}\n`);
  });
}, 600_000);
