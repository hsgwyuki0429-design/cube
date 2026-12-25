// 指で隠れた最後の PLL を覚えた手順でつなぐ（src/track/lastPll.ts・OfflineOptions.knownPll）
import { describe, expect, it } from "vitest";
import { toCenterMoves } from "../src/cube/algorithms";
import { F, R, U, applyMove, applyMoves, invertMoves, isSolved, solvedState, type CubeState } from "../src/cube/model";
import { DEFAULT_OFFLINE, decodeOffline } from "../src/track/offline";
import type { Observation } from "../src/track/types";
import { observe, rng } from "./sim";

const CLEAN = { misread: 0, hidden: 0, mismatchCost: 1.5 };
const UPERM = toCenterMoves("M2 U M U2 M' U M2");

// before の後に last を回して完成。last の間は何も見えない
function record(before: number[], last: number[]): { obs: Observation[]; start: CubeState; end: number } {
  const rnd = rng(3);
  const start = applyMoves(solvedState(), invertMoves([...before, ...last]));
  let state = start;
  const obs: Observation[] = [];
  let t = 0;
  const see = () => {
    obs.push(observe(state, 0, [F, U, R], t, t - 100, rnd, CLEAN));
    t += 100;
  };
  see();
  for (const m of before) {
    state = applyMove(state, m);
    see();
    see();
  }
  state = applyMoves(state, last);
  t += 800;
  for (let i = 0; i < 8; i++) see();
  return { obs, start, end: t };
}

const BEFORE = toCenterMoves("R U R' U' F' L D2 B R2 U L' D F2");

describe("隠れた最後の PLL でつなぐ（knownPll）", () => {
  it("M を使う U パーム（11 手）がまるごと隠れても、完成まで届き、その手は推定になる", () => {
    const { obs, start, end } = record(BEFORE, UPERM);
    const r = decodeOffline(obs, start, solvedState(), end, { ...DEFAULT_OFFLINE, knownPll: true });
    expect(r.knownPll).toBe(true);
    expect(r.reachedEnd).toBe(true);
    expect(isSolved(applyMoves(start, r.moves.map((m) => m.move)))).toBe(true);
    const known = r.moves.slice(-UPERM.length);
    expect(known.every((m) => m.inferred)).toBe(true);
    expect(applyMoves(start, r.moves.slice(0, -UPERM.length).map((m) => m.move))).toEqual(applyMoves(start, BEFORE));
  });

  it("入れなければ、覚えた手順ではつながない", () => {
    const { obs, start, end } = record(BEFORE, UPERM);
    expect(decodeOffline(obs, start, solvedState(), end).knownPll).toBeUndefined();
  });

  it("ふつうにつながるソルブには使わない", () => {
    const { obs, start, end } = record(BEFORE, toCenterMoves("R U"));
    const r = decodeOffline(obs, start, solvedState(), end, { ...DEFAULT_OFFLINE, knownPll: true });
    expect(r.knownPll).toBeUndefined();
    expect(r.method).toBe("meet");
  });
});
