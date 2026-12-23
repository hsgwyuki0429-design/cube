import { describe, expect, it } from "vitest";
import { SHOW_ALGS } from "../src/cube/algNames";
import { toCenterMoves } from "../src/cube/algorithms";
import { f2lDone } from "../src/cube/analysis";
import { type Mat3, ORIENTATIONS, absoluteMove, applyMoves, cubeFaceAt, invertMoves, mul, parseMoves, rotateOrientation, solvedState } from "../src/cube/model";
import { pllName } from "../src/cube/pll";
import { BODY_STEP, showAt, solveShow, spreadTimes } from "../src/cube/solveShow";
import { quatOf } from "../src/track/shape/latticeMotion";
describe("覚えた手順の表", () => {
  for (const [name, text] of SHOW_ALGS) it(`${name} ${text}`, () => {
    const s = applyMoves(solvedState(), invertMoves(toCenterMoves(text)));
    expect(f2lDone(s, 3)).toBe(true);
    if (name.endsWith("-perm")) expect(`${pllName(s, 3)}-perm`).toBe(name);
  });
});

// 白を下・赤を前に持った向き
const HOLD = ORIENTATIONS.findIndex((_, o) => cubeFaceAt(o, 3) === 0 && cubeFaceAt(o, 2) === 1);
const make = (alg: string, orient: (i: number) => number, gap = 120) => {
  const moves = parseMoves(alg).map((m, i) => ({ move: absoluteMove(m, HOLD), s: i * gap, t: i * gap + 100, orient: orient(i) }));
  return solveShow({ start: applyMoves(solvedState(), invertMoves(moves.map((m) => m.move))), moves, timeMs: moves[moves.length - 1].t, crossFace: 0 });
};
const TPERM = "R U R' U' R' F R2 U' R' U' R U R' F'";

describe("見せる動き", () => {
  it("向きの読みがところどころ違っても、手順の間は正面が変わらない", () => {
    const show = make(TPERM, (i) => (i % 4 === 1 ? 6 : i % 4 === 3 ? 10 : HOLD));
    expect(show.steps.map((s) => s.label).join(" ")).toBe(TPERM);
    expect(show.steps.every((s) => s.hold0 === HOLD && s.hold1 === HOLD)).toBe(true);
    expect(show.parts.map((p) => p.name)).toEqual(["T-perm"]);
  });
  it("2 層回し・中層回しは覚えた手順の名前で出し、手の列はそのまま", () => {
    const text = "M2 U M U2 M' U M2";
    const ids = toCenterMoves(text);
    const start = applyMoves(solvedState(), invertMoves(ids));
    const show = solveShow({ start, moves: ids.map((move, i) => ({ move, s: i * 100, t: i * 100 + 90, orient: 0 })), timeMs: ids.length * 100, crossFace: 3 });
    expect(show.steps.map((s) => s.label).join(" ")).toBe(text);
    expect(show.steps.flatMap((s) => s.moves)).toEqual(ids.map((_, i) => i));
  });
  it("動きは重ならず、計測の範囲に収まる", () => {
    // 時刻が全部重なった読み
    const moves = parseMoves(TPERM).map((m) => ({ move: absoluteMove(m, HOLD), s: 1000, t: 1400, orient: HOLD }));
    const show = solveShow({ start: applyMoves(solvedState(), invertMoves(moves.map((m) => m.move))), moves, timeMs: 2500, crossFace: 0 });
    for (let i = 1; i < show.steps.length; i++) expect(show.steps[i].t0).toBeGreaterThanOrEqual(show.steps[i - 1].t1 - 1e-6);
    expect(show.steps[0].t0).toBeGreaterThanOrEqual(0);
    expect(show.steps[show.steps.length - 1].t1).toBeLessThanOrEqual(2500 + 1e-6);
    expect(showAt(show, 2500).step).toBe(show.steps.length - 1);
  });
  it("混んだ所は前後に同じだけ広がり、遅れが溜まらない", () => {
    expect(spreadTimes([500, 500, 500], [1, 1, 1], [100, 100, 100], 0, 2000)).toEqual([400, 500, 600]);
    expect(spreadTimes([500, 500, 900], [1, 1, 1], [100, 100, 100], 0, 2000)).toEqual([450, 550, 900]);
  });
  it("動画と比べるときは、速い手順でも計測した時刻から離れない", () => {
    // 1 手 70ms の T-perm が終わりまで続く
    const alg = parseMoves(TPERM);
    const moves = alg.map((m, i) => ({ move: absoluteMove(m, HOLD), s: 1000 + i * 70, t: 1070 + i * 70, orient: HOLD }));
    const off = (tight: boolean) => {
      const show = solveShow({ start: applyMoves(solvedState(), invertMoves(moves.map((m) => m.move))), moves, timeMs: 1000 + alg.length * 70, crossFace: 0, tight });
      return Math.max(...show.steps.filter((x) => x.moves.length).map((x) => Math.abs(x.t1 - moves[x.moves[x.moves.length - 1]].t)));
    };
    expect(off(false)).toBeGreaterThan(150);
    expect(off(true)).toBeLessThan(60);
  });
  // 上から 25° 見下ろしたカメラで見た向き（tilt: 上の面を手前に倒す・yaw: 上から見て時計回りに回す（度））。16ms ごと
  const seen = (tilt: (t: number) => number, yaw: (t: number) => number = () => 0) => {
    const out: number[][] = [];
    for (let t = -300; t <= 2900; t += 16) {
      const [a, b] = [((25 + tilt(t)) * Math.PI) / 180, (-yaw(t) * Math.PI) / 180];
      const X = [1, 0, 0, 0, Math.cos(a), -Math.sin(a), 0, Math.sin(a), Math.cos(a)] as unknown as Mat3;
      const Y = [Math.cos(b), 0, Math.sin(b), 0, 1, 0, -Math.sin(b), 0, Math.cos(b)] as unknown as Mat3;
      out.push([t, ...quatOf(mul(X, mul(Y, ORIENTATIONS[HOLD])))]);
    }
    return out;
  };
  // R U を回して止まり、2 秒から R' U'。戻り値は時刻 t の、持ち方 HOLD から回った角度（度）
  const bodyWith = (poses: number[][]) => {
    const moves = parseMoves("R U R' U'").map((m, i) => ({ move: absoluteMove(m, HOLD), s: i < 2 ? i * 150 : 1700 + i * 150, t: (i < 2 ? i * 150 : 1700 + i * 150) + 120, orient: HOLD }));
    const show = solveShow({ start: applyMoves(solvedState(), invertMoves(moves.map((m) => m.move))), moves, timeMs: 2600, crossFace: 0, poses });
    const h = quatOf(ORIENTATIONS[HOLD]);
    const at = (t: number) => (2 * Math.acos(Math.min(1, Math.abs(show.body[Math.round(t / BODY_STEP)].slice(1).reduce((s, v, i) => s + v * h[i], 0)))) * 180) / Math.PI;
    return { show, at, max: (a: number, b: number) => Math.max(...show.body.filter((p) => p[0] >= a && p[0] <= b).map((p) => at(p[0]))) };
  };
  it("見せる向きは読みのとおりに傾き、いつもの見下ろす角度は引く", () => {
    const b = bodyWith(seen((t) => (t > 1000 && t < 1500 ? 50 : 0)));
    expect(b.at(1240)).toBeGreaterThan(48);
    expect(b.at(1240)).toBeLessThan(52);
    expect(b.max(0, 800)).toBeLessThan(1);
    expect(b.max(1700, 2600)).toBeLessThan(1);
  });
  it("引いた傾きを戻すと、読んだ向き（カメラと同じ角度）になる", () => {
    const poses = seen(() => 0);
    const { show } = bodyWith(poses);
    const [ax, ay, az, aw] = show.tilt!;
    const [bx, by, bz, bw] = show.body[50].slice(1);
    const q = [aw * bx + ax * bw + ay * bz - az * by, aw * by - ax * bz + ay * bw + az * bx, aw * bz + ax * by - ay * bx + az * bw, aw * bw - ax * bx - ay * by - az * bz];
    expect(Math.abs(q.reduce((s, v, i) => s + v * poses[50][i + 1], 0))).toBeGreaterThan(0.9999);
  });
  it("途中まで回して戻した持ち替えも、読みの角度のまま", () => {
    const b = bodyWith(seen(() => 0, (t) => 40 * Math.max(0, 1 - Math.abs(t - 1100) / 400)));
    expect(b.at(1100)).toBeGreaterThan(33);
    expect(b.at(900)).toBeGreaterThan(17);
    expect(b.at(900)).toBeLessThan(23);
  });
  it("90° ずれた向きの読みは、キューブ全体の回転にしない", () => {
    expect(bodyWith(seen(() => 0, (t) => (t > 1000 && t < 1300 ? 90 : 0))).max(0, 2600)).toBeLessThan(3);
    // 答えが手を見落とした所は、次の手まで長く続く
    expect(bodyWith(seen(() => 0, (t) => (t > 800 && t < 1700 ? 90 : 0))).max(0, 2600)).toBeLessThan(3);
  });
  it("指で弾いた層の回転を全体の回転と読んだ所は、回さない", () => {
    // U（150〜270ms）の間だけ 60ms で 90° 回り、止まると元の向きの読みに戻る
    expect(bodyWith(seen(() => 0, (t) => (t > 180 && t < 240 ? (t - 180) * 1.5 : 0))).max(0, 2600)).toBeLessThan(8);
  });
  it("クロスの面が横を向く持ち方では、覚えた手順に当てはめない", () => {
    // 白を下にしたまま、横倒しで見れば T-perm になる手を回した
    const side = rotateOrientation(HOLD, "z");
    const moves = parseMoves(TPERM).map((m, i) => ({ move: absoluteMove(m, side), s: i * 120, t: i * 120 + 100, orient: HOLD }));
    const show = solveShow({ start: solvedState(), moves, timeMs: 1700, crossFace: 0 });
    expect(show.steps.every((s) => s.hold1 !== side)).toBe(true);
  });
});
