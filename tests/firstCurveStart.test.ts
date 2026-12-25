// タイムの始まりを最初の手の層の回転から決める（src/vision/refine.ts の firstCurveStart）
import { describe, expect, it } from "vitest";
import { firstCurveStart, unseenFirstStart } from "../src/vision/refine";

const DT = 1000 / 240;
const T0 = 1000; // 回り始めたフレーム
const ANSWER = T0 + 12 * DT; // 答えの回し始め（50ms 遅い）
const marks = (n: number) => new Array(n).fill(0);

// 1/4 回しを 100ms で回す。pts の先頭は進み 0 に延ばした点（cleanCurve と同じ）
function pts(from = 0.04): number[][] {
  const out = [[T0 - 4, 0]];
  for (let i = 0; i < 24; i++) out.push([T0 + i * DT, Math.min(1, from + i / 24)]);
  return out;
}
const still = (markers = 6, turn: unknown = null) =>
  Array.from({ length: 48 }, (_, i) => {
    const t = T0 + (i - 24) * DT;
    return { t, turn: t >= T0 ? {} : turn, markers: marks(markers) };
  });

describe("firstCurveStart", () => {
  it("止まっていた所から途切れずに見えていれば、止まっていた最後のフレームと回り始めの間", () => {
    expect(firstCurveStart(pts(), ANSWER, still())).toBeCloseTo(T0 - DT / 2, 3);
  });
  it("途中からしか見えていなければ決めない", () => {
    expect(firstCurveStart(pts(0.3), ANSWER, still())).toBeNull();
  });
  it("間が空いていれば決めない", () => {
    const p = pts().filter((x) => x[0] < T0 + 2 * DT || x[0] > T0 + 10 * DT);
    expect(firstCurveStart(p, ANSWER, still())).toBeNull();
  });
  it("前のフレームで何かが回っている・マーカーが少ない・フレームがないなら決めない", () => {
    expect(firstCurveStart(pts(), ANSWER, still(6, {}))).toBeNull();
    expect(firstCurveStart(pts(), ANSWER, still(3))).toBeNull();
    expect(firstCurveStart(pts(), ANSWER, still().filter((f) => f.t >= T0))).toBeNull();
  });
  it("回転が答えの回し始めにつながっていなければ決めない", () => {
    expect(firstCurveStart(pts(), T0 + 400, still())).toBeNull();
    expect(firstCurveStart(undefined, ANSWER, still())).toBeNull();
  });
});

describe("unseenFirstStart", () => {
  const U = { move: 0, start: 1170 };
  const F = { move: 6, start: 1080, exact: true };
  it("見えていない最初の手が交わる次の手の後に置かれていたら、次の手の前へ", () => {
    expect(unseenFirstStart([U, F], 0)).toBe(980);
    expect(unseenFirstStart([U, F], 1000)).toBe(1000); // ソルブの始まりより前にはしない
  });
  it("直さない: 時刻が決まっている・次の手が決まっていない・同じ軸の手・もう十分前", () => {
    expect(unseenFirstStart([{ ...U, exact: true }, F], 0)).toBeNull();
    expect(unseenFirstStart([U, { ...F, exact: false }], 0)).toBeNull();
    expect(unseenFirstStart([U, { ...F, move: 9 }], 0)).toBeNull();
    expect(unseenFirstStart([{ ...U, start: 900 }, F], 0)).toBeNull();
    expect(unseenFirstStart([U], 0)).toBeNull();
  });
});
