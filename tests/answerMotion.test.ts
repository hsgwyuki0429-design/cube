// 答えの手順を読めたマーカーに合わせて、傾きと層の進みを求める（src/track/shape/answerMotion.ts）
import { describe, expect, it } from "vitest";
import { type Vec3, applyMoves, isSolved, moveIndex, parseMoves, solvedState, statesEqual } from "../src/cube/model";
import { answerMotion, shapeOf } from "../src/track/shape/answerMotion";
import { type Camera, type MarkerObs, type Pose, expRot, facingCos, mulRR, projectPt } from "../src/track/shape/fit";
import { quatOf } from "../src/track/shape/latticeMotion";
import { ROT24, type ShapeState, type SliceAngles, rotateAxis, stickerCorners, stickerLayer, stickerNormal, toColorState, turnSlice } from "../src/track/shape/model";

const cam: Camera = { f: 1100, cx: 640, cy: 360 };
const tilted = mulRR(expRot([0.45, 0, 0]), expRot([0, -0.5, 0]));
const DOWN = [1, 0, 0, 0, -1, 0, 0, 0, -1]; // キューブ固定（y 上・z 手前）→ 画像処理の向き

function render(s: ShapeState, pose: Pose, turn: SliceAngles | null, least = 0.3): MarkerObs[] {
  const out: MarkerObs[] = [];
  for (let id = 0; id < 54; id++) {
    const X = stickerCorners(s, id, turn);
    let n = stickerNormal(s, id);
    const th = turn ? turn.angle[stickerLayer(s, id, turn.axis) + 1] : 0;
    if (turn && th) n = rotateAxis(turn.axis, th, n);
    const c: Vec3 = [(X[0][0] + X[2][0]) / 2, (X[0][1] + X[2][1]) / 2, (X[0][2] + X[2][2]) / 2];
    if (facingCos(pose, c, n) < least) continue;
    const corners = X.flatMap((p) => projectPt(cam, pose, p)!);
    out.push({ id, corners, side: Math.hypot(corners[2] - corners[0], corners[3] - corners[1]) });
  }
  return out;
}
const AXIS = [1, 0, 2, 1, 0, 2]; // U R F D L B
const SIDE = [1, 1, 1, -1, -1, -1];
const Q = [1, 2, -1];
interface Turn {
  m: string;
  s: number;
  e: number;
}
// turns を回す映像。bodyAt: 体の向き（キューブ固定 → 画像処理の向き）。同時に回るのは反対の面だけ
function film(start: Uint8Array, turns: Turn[], to: number, bodyAt: (t: number) => number[], least?: number) {
  const frames = [];
  for (let t = -300; t <= to; t += 4) {
    let s = shapeOf(start);
    const angle: [number, number, number] = [0, 0, 0];
    let axis = -1;
    for (const x of turns) {
      const f = Math.floor(moveIndex(x.m) / 3);
      const q = SIDE[f] * Q[moveIndex(x.m) % 3];
      if (t >= x.e) s = turnSlice(s, AXIS[f], SIDE[f], q);
      else if (t > x.s) {
        axis = AXIS[f];
        angle[SIDE[f] + 1] = (((t - x.s) / (x.e - x.s)) * -Math.PI * q) / 2;
      }
    }
    const pose: Pose = { R: bodyAt(t), t: [0.3, -0.2, 16] };
    // 追跡の姿勢は、24 通りのどれかに回っている
    frames.push({ t, markers: render(s, pose, axis >= 0 ? { axis, angle } : null, least), pose: { R: mulRR(pose.R, ROT24[7] as number[]), t: pose.t } });
  }
  return frames;
}
const angle = (a: number[], b: number[]) => (2 * Math.acos(Math.min(1, Math.abs(a.reduce((s, v, k) => s + v * b[k], 0)))) * 180) / Math.PI;
const worst = (poses: number[][], bodyAt: (t: number) => number[]) => Math.max(...poses.map(([t, ...q]) => angle(q, quatOf(bodyAt(t).map((v, k) => (k < 3 ? v : -v))))));
const answer = (turns: Turn[], late = 0) => turns.map((x) => ({ move: moveIndex(x.m), start: x.s + late, end: x.e + late }));

describe("answerMotion", () => {
  const start = applyMoves(solvedState(), "R U2 F' L D B2 U' R2 F L'");
  it("色の状態からピースの向きを作る", () => {
    expect(isSolved(start)).toBe(false);
    expect(statesEqual(toColorState(shapeOf(start)).state, start)).toBe(true);
    expect(parseMoves("R").length).toBe(1);
  });
  it("体が傾きながら回した手の、傾きと進みを出す（答えの時刻が 50ms 遅くても）", () => {
    const turns = [{ m: "R", s: 0, e: 90 }, { m: "U'", s: 100, e: 180 }, { m: "F2", s: 260, e: 420 }, { m: "D", s: 430, e: 500 }];
    const body = (t: number) => mulRR(expRot([0, 0.0008 * t, 0]), mulRR(tilted, DOWN));
    const mo = answerMotion(film(start, turns, 900, body), answer(turns, 50), start, cam);
    expect(worst(mo.poses, body)).toBeLessThan(4);
    expect(mo.curves.map((c) => c.i)).toEqual([0, 1, 2, 3]);
    mo.curves.forEach((c, i) => {
      const half = c.pts.find((p) => p[1] >= 0.5)!;
      expect(Math.abs(half[0] - (turns[i].s + turns[i].e) / 2)).toBeLessThan(25);
    });
    expect(mo.wide).toBeUndefined();
  });
  it("カメラを向いた面だけが写っていても、体が回ったことにしない", () => {
    const turns = [{ m: "F", s: 0, e: 100 }, { m: "F'", s: 200, e: 300 }];
    const body = () => DOWN;
    const mo = answerMotion(film(start, turns, 700, body, 0.6), answer(turns), start, cam);
    expect(worst(mo.poses, body)).toBeLessThan(25);
    expect(mo.curves.length).toBe(2);
  });
  it("反対の面を同時に回した 2 手と、中層回し（体が一緒に回る）を分ける", () => {
    const turns = [{ m: "R", s: 0, e: 120 }, { m: "L'", s: 0, e: 120 }];
    const still = () => mulRR(tilted, DOWN);
    const a = answerMotion(film(start, turns, 500, still), answer(turns), start, cam);
    expect(worst(a.poses, still)).toBeLessThan(8);
    expect(a.wide).toBeUndefined();
    // 真ん中の層だけを回した: 外の 2 層は止まって見え、センター（体）が反対に回る
    const u = (t: number) => Math.min(1, Math.max(0, t / 120));
    const spin = (t: number) => mulRR(still(), [...rotX((u(t) * Math.PI) / 2)]);
    const b = answerMotion(film(start, turns, 500, spin), answer(turns), start, cam);
    expect(b.wide).toEqual([{ i: 0, n: 2 }]);
  });
  it("手がなければ空", () => {
    expect(answerMotion([], [], start, cam)).toEqual({ poses: [], curves: [] });
  });
});
function rotX(th: number): number[] {
  return [1, 0, 0, 0, Math.cos(th), -Math.sin(th), 0, Math.sin(th), Math.cos(th)];
}
