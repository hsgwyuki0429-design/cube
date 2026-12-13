// 手順が決まったテスト動画: 手順のセット（scripts/real/plans）と、手の時刻だけを読みに合わせる道具（tests/debug/lib/planAlign.ts）
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { toCenterMoves } from "../src/cube/algorithms";
import { NORMAL, VIEW, applyMoves, faceletGeometry, invertMoves, isSolved, moveFace, parseMoves, solvedState } from "../src/cube/model";
import { stickerIds } from "../src/cube/stickers";
import { alignPlan, editAlign } from "./debug/lib/planAlign";
import type { Plan } from "./debug/lib/plans";

const S = solvedState();
// クロスが下の持ち方（解き始めの持ち替えの後）での段の揃い（tests/algorithms.test.ts と同じ）
const sideRowKept = (s: Uint8Array, r: number) => [1, 2, 4, 5].every((f) => [0, 1, 2].every((c) => s[f * 9 + r * 3 + c] === f));
const crossKept = (s: Uint8Array) => [1, 3, 5, 7].every((i) => s[27 + i] === 3) && [1, 2, 4, 5].every((f) => s[f * 9 + 7] === f);
const f2lKept = (s: Uint8Array) => sideRowKept(s, 1) && sideRowKept(s, 2) && [...Array(9).keys()].every((i) => s[27 + i] === 3);
const topKept = (s: Uint8Array) => [...s.slice(0, 9)].every((c) => c === 0);
// F2L のスロット（下の段の角と真ん中の段の辺）が揃っている数
const solvedSlots = (s: Uint8Array) =>
  [
    [1, 1],
    [1, -1],
    [-1, 1],
    [-1, -1],
  ].filter(([x, z]) =>
    [...Array(54).keys()].every((f) => {
      const p = faceletGeometry(f).pos;
      return !(p[0] === x && p[2] === z && p[1] <= 0) || s[f] === Math.floor(f / 9);
    }),
  ).length;

describe("手順のセット bench-3", () => {
  const set = JSON.parse(readFileSync(new URL("../scripts/real/plans/bench-3.json", import.meta.url), "utf8")) as { plans: Plan[] };
  it("スクランブルの後に解く手順を回すと揃い、クロス・F2L・OLL が段ごとに揃っていく", () => {
    expect(set.plans.length).toBe(12);
    for (const p of set.plans) {
      const scr = parseMoves(p.scramble);
      const sol = parseMoves(p.solution);
      expect(toCenterMoves(`${p.hold} ${p.steps.map((s) => s.written).join(" ")}`), p.id).toEqual(sol);
      expect(isSolved(applyMoves(applyMoves(S, scr), sol)), p.id).toBe(true);
      expect(sol.length).toBe(p.moves);
      for (let i = 1; i < sol.length; i++) expect(moveFace(sol[i - 1]) !== moveFace(sol[i]), `${p.id} ${i}`).toBe(true);
      // 持ち替えの後の持ち方で、段ごとに（F2L は 1 つごとにスロットが 1 つずつ揃う）
      const body = p.steps.map((s) => s.written);
      const all = toCenterMoves(body.join(" "));
      const start = applyMoves(S, invertMoves(all));
      expect(crossKept(start), p.id).toBe(false);
      let done = "";
      let slots = -1;
      for (const st of p.steps) {
        done = `${done} ${st.written}`.trim();
        const s = applyMoves(start, all.slice(0, toCenterMoves(done).length));
        if (st.name === "クロス") {
          expect(crossKept(s), `${p.id} クロス`).toBe(true);
          slots = solvedSlots(s);
        }
        if (st.name.startsWith("F2L")) {
          expect(crossKept(s)).toBe(true);
          expect(solvedSlots(s), `${p.id} ${st.name}`).toBe(slots + 1);
          slots++;
        }
        if (st.name === "F2L 4") expect(f2lKept(s), `${p.id} F2L`).toBe(true);
        if (st.name === "OLL") expect(f2lKept(s) && topKept(s), `${p.id} OLL`).toBe(true);
      }
      expect(isSolved(applyMoves(start, all)), p.id).toBe(true);
    }
  });
});

// 合成の読み: 決まった時刻に手を回し、回している層のマスは読めない。見えるのはカメラの面 visible だけ
function synth(moves: number[], at: number[], dur: number, visible: number[], fps: number, misread = 0, seed = 1) {
  let a = seed;
  const rand = () => ((a = (a * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
  const states = [stickerIds(S)];
  let s = S;
  for (const m of moves) states.push(stickerIds((s = applyMoves(s, [m]))));
  const o = 0;
  const readings: { t: number; faces: { slot: number; ids: number[]; w: number[] }[] }[] = [];
  const endT = at[at.length - 1] + dur + 500;
  for (let t = 0; t < endT; t += 1000 / fps) {
    let k = 0;
    while (k < moves.length && at[k] + dur <= t) k++;
    const turning = k < moves.length && at[k] <= t;
    const faces = visible.map((slot) => {
      const ids: number[] = [];
      for (let c = 0; c < 9; c++) {
        const f = VIEW[o * 54 + slot * 9 + c];
        const pos = faceletGeometry(f).pos;
        const n = turning ? NORMAL[moveFace(moves[k])] : null;
        const moving = n && pos[0] * n[0] + pos[1] * n[1] + pos[2] * n[2] === 1;
        let id = moving ? -1 : states[k][f];
        if (id >= 0 && rand() < misread) id = (id + 7) % 54;
        ids.push(id);
      }
      return { slot, ids, w: ids.map(() => 1) };
    });
    readings.push({ t, faces });
  }
  return readings;
}

describe("手の時刻を読みに合わせる", () => {
  const moves = parseMoves("R U R' U' F2 D B L'");
  const at = [300, 600, 760, 1200, 1500, 1800, 2100, 2400];
  it("回した層が見える手は、回し始め・回し終わりが 1 フレーム以内", () => {
    const r = alignPlan(S, moves, synth(moves, at, 120, [0, 1, 2], 240));
    expect(r.cost).toBe(0);
    r.moves.forEach((m, i) => {
      expect(Math.abs(m.start - at[i]), `${i} start`).toBeLessThanOrEqual(1000 / 240 + 1e-6);
      expect(Math.abs(m.end - (at[i] + 120)), `${i} end`).toBeLessThanOrEqual(1000 / 240 + 1e-6);
      expect(m.timeUncertain).toBeUndefined();
    });
  });
  it("読み違いが少しあっても 2 フレーム以内", () => {
    const r = alignPlan(S, moves, synth(moves, at, 120, [0, 1, 2], 240, 0.01, 3));
    r.moves.forEach((m, i) => {
      expect(Math.abs(m.start - at[i]), `${i} start`).toBeLessThanOrEqual((2 * 1000) / 240 + 1e-6);
      expect(Math.abs(m.end - (at[i] + 120)), `${i} end`).toBeLessThanOrEqual((2 * 1000) / 240 + 1e-6);
    });
  });
  it("正面しか見えないと、裏の面（B）の手は時刻が確かでない", () => {
    const r = alignPlan(S, moves, synth(moves, at, 120, [2], 60));
    const b = r.moves[6];
    expect(b.timeUncertain).toBe(true);
    // 前後の手で挟まれる
    expect(b.start).toBeGreaterThanOrEqual(at[5] - 1000 / 60);
    expect(b.end).toBeLessThanOrEqual(at[7] + 120 + 1000 / 60);
    expect(r.moves[0].timeUncertain).toBeUndefined();
  });
  it("揃いから撮った動画でも、スクランブルの間を飛ばして解く手順だけを合わせる", () => {
    const scr = parseMoves("F2 L' D B R U'");
    const sol = invertMoves(scr);
    const all = [...scr, ...sol];
    const t = all.map((_, i) => 300 + i * 250 + (i >= scr.length ? 2000 : 0));
    const r = alignPlan(applyMoves(S, scr), sol, synth(all, t, 120, [0, 1, 2], 120), { junk: 1 });
    expect(r.junkFrames).toBeGreaterThan(0);
    r.moves.forEach((m, i) => {
      expect(Math.abs(m.start - t[scr.length + i]), `${i}`).toBeLessThanOrEqual(1000 / 120 + 1e-6);
      expect(Math.abs(m.end - (t[scr.length + i] + 120)), `${i}`).toBeLessThanOrEqual(1000 / 120 + 1e-6);
    });
  });
  it("手の並びの対応", () => {
    const a = parseMoves("R U R' U'");
    const b = parseMoves("R U2 R' U'");
    const e = editAlign(a, b);
    expect(e.dist).toBe(1);
    expect(e.pairs).toEqual([
      [0, 0],
      [2, 2],
      [3, 3],
    ]);
  });
});
