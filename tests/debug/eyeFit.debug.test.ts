// 答えが読みと合わない区間で、どんな手の並びなら読みに合うかを総当たりで探す（佑樹さん 12/18「動画を解析して回し方を当てて」）。
// 区間の初めの答えの状態から 0〜3 手（18^3）を足した状態のうち、区間のフレームの読み（今の認識の面: カメラの面 × マス → ID）がいちばん合うものを、
// 50ms ごとに出す。向きは 24 通り全部試す（持ち替えは自由）。
//   EF_FRAMES=frames.jsonl.gz EF_ANS=答え.json EF_WIN='36.55-37.1,…' npx vitest run -c vitest.debug.config.ts tests/debug/eyeFit.debug.test.ts --silent=false
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { it } from "vitest";
import { type CubeState, MOVE_NAMES, VIEW, applyMove, solvedState } from "../../src/cube/model";
import { stickerIds } from "../../src/cube/stickers";
import type { FrameResult } from "../../src/vision/pipeline";

it("読みに合う手を総当たり", () => {
  if (!process.env.EF_FRAMES) return;
  const frames = gunzipSync(readFileSync(process.env.EF_FRAMES))
    .toString("utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l) as { t: number; faces: FrameResult["faces"] });
  const ans = JSON.parse(readFileSync(process.env.EF_ANS!, "utf8")) as { moves: { move: number; start: number; end: number }[]; startState?: number[] };
  const states: CubeState[] = [Uint8Array.from(ans.startState ?? solvedState()) as CubeState];
  for (const m of ans.moves) states.push(applyMove(states[states.length - 1], m.move));
  const obsOf = (f: (typeof frames)[number]) => {
    const o: [number, number][] = []; // [カメラの facelet, ID]
    for (const x of f.faces) x.ids?.forEach((id, c) => id >= 0 && x.valid[c] && o.push([x.slot * 9 + c, id]));
    return o;
  };
  const fit = (s: CubeState, obs: [number, number][]) => {
    const ids = stickerIds(s);
    let best = 0;
    for (let o = 0; o < 24; o++) {
      let a = 0;
      for (const [cf, id] of obs) if (ids[VIEW[o * 54 + cf]] === id) a++;
      if (a > best) best = a;
    }
    return best;
  };
  for (const w of process.env.EF_WIN!.split(",")) {
    const [a, b] = w.split("-").map((x) => Number(x) * 1000);
    const k0 = ans.moves.filter((m) => m.end <= a).length;
    const inWin = ans.moves.map((m, i) => ({ ...m, i })).filter((m) => m.start < b && m.end > a - 200);
    process.stdout.write(`\n## ${w} 秒: 区間の初めは答えの ${k0} 手後。答えの手: ${inWin.map((m) => `${MOVE_NAMES[m.move]}(${(m.start / 1000).toFixed(3)}〜${(m.end / 1000).toFixed(3)})`).join(" ") || "なし"}\n`);
    // 候補: 答えの状態 k0 から 0〜3 手
    const cands: { seq: number[]; s: CubeState }[] = [{ seq: [], s: states[k0] }];
    for (let d = 0; d < 3; d++) {
      const prev = cands.filter((c) => c.seq.length === d);
      for (const c of prev)
        for (let m = 0; m < 18; m++) {
          if (c.seq.length && Math.floor(c.seq[c.seq.length - 1] / 3) === Math.floor(m / 3)) continue;
          cands.push({ seq: [...c.seq, m], s: applyMove(c.s, m) });
        }
    }
    for (let t = a; t < b; t += 50) {
      const fs = frames.filter((f) => f.t >= t && f.t < t + 50).map(obsOf).filter((o) => o.length >= 6);
      if (!fs.length) continue;
      const obs = fs.reduce((x, y) => (y.length > x.length ? y : x)); // いちばん多く読めたフレーム
      const kNow = ans.moves.filter((m) => m.end <= t + 25).length;
      const ansFit = fit(states[kNow], obs);
      const scored = cands.map((c) => ({ seq: c.seq, a: fit(c.s, obs) }));
      const top = Math.max(...scored.map((x) => x.a));
      const best = scored.filter((x) => x.a === top);
      const shortest = Math.min(...best.map((x) => x.seq.length));
      const show = best.filter((x) => x.seq.length === shortest).slice(0, 4).map((x) => x.seq.map((m) => MOVE_NAMES[m]).join(" ") || "（そのまま）");
      process.stdout.write(`${(t / 1000).toFixed(2)}: ID ${obs.length} 枚 ｜ 答えの状態 ${ansFit}/${obs.length} ｜ いちばん合う ${top}/${obs.length}: ${show.join(" / ")}${best.length > 4 ? ` ほか ${best.length - 4}` : ""}\n`);
    }
  }
}, 600_000);
