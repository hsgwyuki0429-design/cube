// スクランブル中に見失ったところから、案内の手順と見えたマスで戻る（src/track/relocate.ts・EngineOptions.path）
import { describe, expect, it } from "vitest";
import { type CubeState, VIEW, applyMove, applyMoves, parseMoves, solvedState, statesEqual } from "../src/cube/model";
import { stickerIds } from "../src/cube/stickers";
import { ARUCO_REFS } from "../src/aruco/palette";
import { TrackerEngine } from "../src/track/engine";
import { PathFinder } from "../src/track/relocate";
import type { Observation } from "../src/track/types";

const moves = parseMoves("R U2 F' L D2 B R' U F2 L' D B2 R2 U' F D' L2 B' U R");
const start = solvedState();
const path = { start: Array.from(start), moves };

function observe(state: CubeState, slots = [2, 0, 1], o = 0, t = 0): Observation {
  const ids = stickerIds(state);
  return {
    t,
    tPrevEnd: Math.max(0, t - 100),
    faces: slots.map((slot) => {
      const fid = Int16Array.from({ length: 9 }, (_, c) => ids[VIEW[o * 54 + slot * 9 + c]]);
      const cost = Float32Array.from({ length: 54 }, (_, k) => (Math.floor(fid[Math.floor(k / 6)] / 9) === k % 6 ? 0 : 1.5));
      return { slot, cost, labels: Int8Array.from(fid, (s) => Math.floor(s / 9)), ids: fid, idCost: new Float32Array(9).fill(1) };
    }),
  };
}

// 残りの 3 面（下・左・背面）が見える姿勢
const opposite = Array.from({ length: 24 }, (_, o) => o).find((o) => [2, 0, 1].every((s) => ![2, 0, 1].some((q) => VIEW[o * 54 + s * 9 + 4] === VIEW[q * 9 + 4])))!;

describe("案内の道筋から戻る所を探す", () => {
  it("道筋の途中・半回転の途中の状態を見つける", () => {
    const f = new PathFinder(path);
    const mid = applyMoves(start, moves.slice(0, 12));
    expect(statesEqual(f.find(observe(mid), [0])[0].state, mid)).toBe(true);
    const half = applyMove(applyMoves(start, moves.slice(0, 8)), parseMoves("F")[0]);
    expect(f.find(observe(half), [0]).some((x) => statesEqual(x.state, half))).toBe(true);
  });
  it("1 枚でも合わない・読めたマスが少ないときは決めない", () => {
    const f = new PathFinder(path);
    const mid = applyMoves(start, moves.slice(0, 12));
    const bad = observe(mid);
    bad.faces[0].ids![0] = (bad.faces[0].ids![0] + 9) % 54;
    expect(f.find(bad, [0])).toEqual([]);
    expect(f.find(observe(mid, [2]), [0])).toEqual([]);
  });
  it("最後の手が見えない側なら、終わったとは決めない", () => {
    const f = new PathFinder({ start: Array.from(start), moves: parseMoves("R U F D") });
    const upper = observe(applyMoves(start, parseMoves("R U F D")), [2, 1, 0]);
    // 下の段を読めなかったことにすると、D の前と後が両方合う
    for (const face of upper.faces) if (face.slot !== 0) for (let c = 6; c < 9; c++) face.ids![c] = -1;
    const r = f.find(upper, [0]);
    expect(r.length).toBeGreaterThan(0);
    expect(r.every((x) => x.done === 3)).toBe(true);
  });
  it("道筋から 2 手外れていても見つける", () => {
    const f = new PathFinder(path);
    const off = applyMoves(applyMoves(start, moves.slice(0, 10)), parseMoves("D' F"));
    expect(f.find(observe(off), [0])).toEqual([]);
    expect(f.findNear(observe(off), [0]).some((x) => statesEqual(x.state, off))).toBe(true);
  });
});

describe("TrackerEngine の path（スクランブル中）", () => {
  const run = (options: object, truth: CubeState, from = 5000, ms = 2000) => {
    const e = new TrackerEngine(start, ARUCO_REFS, { recover: true, ...options });
    for (let t = 100; t <= 500; t += 100) e.observe(observe(start, [2, 0, 1], 0, t));
    let u = e.snapshot();
    for (let t = from; t <= from + ms; t += 100) u = e.observe(observe(truth, [2, 0, 1], 0, t));
    return { e, u };
  };
  it("見えない間に 14 手進んでいても、案内のその場所に戻る（渡さなければ戻らない）", () => {
    const truth = applyMoves(start, moves.slice(0, 14));
    expect(statesEqual(Uint8Array.from(run({}, truth).u.state), truth)).toBe(false);
    const { u } = run({ path }, truth);
    expect(statesEqual(Uint8Array.from(u.state), truth)).toBe(true);
    expect(u.guessed).toBeUndefined();
  });
  it("途中で違う手を回し、そのまま見えない間に進んでいても、いまの状態に戻る", () => {
    // 3 手目の F' を、逆向き・違う面・飛ばした・余計な手つき、にする
    for (const wrong of ["F", "B'", "", "F' D"]) {
      const truth = applyMoves(start, [...moves.slice(0, 2), ...(wrong ? parseMoves(wrong) : []), ...moves.slice(3, 14)]);
      const { e } = run({ path }, truth);
      // 3 面だけでは同じに見える道がいくつかありうるので、残りの面も見せる
      let v = e.snapshot();
      for (let t = 7500; t <= 9500; t += 100) v = e.observe(observe(truth, [2, 0, 1], opposite, t));
      expect(statesEqual(Uint8Array.from(v.state), truth)).toBe(true);
      expect(v.guessed).toBeUndefined();
      expect(v.base).not.toBeNull(); // 案内（src/app/timer.ts）はこれを見て、いまの状態から作り直す
    }
  });
  it("案内と関係ない状態なら見えているマスで上書きし、推測の印を付ける", () => {
    const truth = applyMoves(start, parseMoves("B D2 L' F2 U' R2 B' L2 F D R' B2 U L"));
    const { u, e } = run({ path }, truth);
    for (const slot of [2, 0, 1]) for (let c = 0; c < 9; c++) expect(u.state[VIEW[u.orient * 54 + slot * 9 + c]]).toBe(truth[VIEW[slot * 9 + c]]);
    expect(u.guessed).toBe(true);
    // 残りの面も見せたら、本当の状態になり、印が消える
    let v = u;
    for (let t = 7500; t <= 10000; t += 100) v = e.observe(observe(truth, [2, 0, 1], opposite, t));
    expect(statesEqual(Uint8Array.from(v.state), truth)).toBe(true);
    expect(v.guessed).toBeUndefined();
  });
  it("1 回だけの読み違いでは動かさない", () => {
    const e = new TrackerEngine(start, ARUCO_REFS, { recover: true, path });
    for (let t = 100; t <= 500; t += 100) e.observe(observe(start, [2, 0, 1], 0, t));
    e.observe(observe(applyMoves(start, moves.slice(0, 14)), [2, 0, 1], 0, 600));
    let u = e.snapshot();
    for (let t = 700; t <= 1000; t += 100) u = e.observe(observe(start, [2, 0, 1], 0, t));
    expect(statesEqual(Uint8Array.from(u.state), start)).toBe(true);
    expect(e.relocations).toBe(0);
  });
});
