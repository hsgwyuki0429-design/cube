// 解き直しに入った観測を、区間ごとに答えの状態と比べる（同じ層の手が 1 手にまとまるわけを調べる。佑樹さん 12/18）。
// 観測ごとに: 時刻・ID の数・答えの状態（その時刻）にいちばん合う向きで何枚合うか・答えの状態から 1〜2 手足した状態でいちばん合うもの。
//   OP_FRAMES=frames.jsonl.gz OP_WIN='36.3-37.1' [OP_ANS=答え.json] npx vitest run -c vitest.debug.config.ts tests/debug/obsProbe.debug.test.ts --silent=false
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { it } from "vitest";
import { stickerPipelineOf } from "../../src/aruco/design";
import { ARUCO_REFS } from "../../src/aruco/palette";
import { type CubeState, MOVE_NAMES, VIEW, applyMove, solvedState } from "../../src/cube/model";
import { stickerIds } from "../../src/cube/stickers";
import { ARUCO_OBSERVER } from "../../src/track/observer";
import { REFINE_TIMING } from "../../src/track/timing";
import type { Observation } from "../../src/track/types";
import type { FrameResult } from "../../src/vision/pipeline";
import { Refiner } from "../../src/vision/refine";

it("観測と答え", () => {
  if (!process.env.OP_FRAMES) return;
  const frames = gunzipSync(readFileSync(process.env.OP_FRAMES))
    .toString("utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l) as { t: number; faces: FrameResult["faces"]; turn?: FrameResult["turn"] });
  const refiner = new Refiner(null as never, {
    state: Array.from(solvedState()),
    refs: ARUCO_REFS,
    from: 0,
    to: Number.POSITIVE_INFINITY,
    engine: { observer: ARUCO_OBSERVER, timing: { ...REFINE_TIMING }, decoder: { beamWidth: 32, maxMovesPerStep: 3, rotationCost: 1.5 } },
    pipeline: { ...stickerPipelineOf("standard") },
  });
  for (const f of frames) refiner.replay(f.t, { faces: f.faces, quads: [], ...(f.turn ? { turn: f.turn } : {}) });
  const res = process.env.OP_ANS ? (JSON.parse(readFileSync(process.env.OP_ANS, "utf8")) as { moves: { move: number; start: number; end: number }[] }) : refiner.result(solvedState());
  const states: CubeState[] = [solvedState()];
  for (const m of res.moves) states.push(applyMove(states[states.length - 1], m.move));
  const obsIds = (o: Observation) => {
    const out: [number, number][] = [];
    for (const f of o.faces) f.ids?.forEach((id, c) => id >= 0 && out.push([f.slot * 9 + c, id]));
    return out;
  };
  const fit = (s: CubeState, ob: [number, number][]) => {
    const ids = stickerIds(s);
    let best = 0;
    for (let o = 0; o < 24; o++) {
      let a = 0;
      for (const [cf, id] of ob) if (ids[VIEW[o * 54 + cf]] === id) a++;
      best = Math.max(best, a);
    }
    return best;
  };
  for (const w of process.env.OP_WIN!.split(",")) {
    const [a, b] = w.split("-").map((x) => Number(x) * 1000);
    process.stdout.write(`\n## ${w}: 答えの手 ${res.moves.filter((m) => m.end > a && m.start < b).map((m) => `${MOVE_NAMES[m.move]}(${(m.start / 1000).toFixed(3)}〜${(m.end / 1000).toFixed(3)})`).join(" ")}\n`);
    for (const o of refiner.engine.observationLog) {
      if (o.t < a || o.t > b) continue;
      const ob = obsIds(o);
      const k = res.moves.filter((m) => m.end <= o.t).length;
      const base = fit(states[k], ob);
      let best = { a: base, seq: "（そのまま）" };
      for (let m1 = 0; m1 < 18; m1++) {
        const s1 = applyMove(states[k], m1);
        const f1 = fit(s1, ob);
        if (f1 > best.a) best = { a: f1, seq: MOVE_NAMES[m1] };
      }
      process.stdout.write(`${(o.tPrevEnd / 1000).toFixed(3)}→${(o.t / 1000).toFixed(3)}: 面 ${o.faces.length}・ID ${ob.length} ｜ 答え ${base}/${ob.length} ｜ 1 手足すと ${best.a}: ${best.seq}${o.turns?.length ? ` ｜ 回転途中 ${JSON.stringify(o.turns)}` : ""}\n`);
    }
  }
}, 3_600_000);
