// 層の回しの読み（src/track/shape/layerPair.ts）と、それで手の時刻を直す所（pairTimes.ts）。材料は合成のマーカーの四隅（画像は描かない）
import { describe, expect, it } from "vitest";
import { MOVE_NAMES, type Vec3, parseMoves } from "../src/cube/model";
import { type Camera, type MarkerObs, type Pose, expRot, facingCos, mulRR, projectPt } from "../src/track/shape/fit";
import { LayerPair, type PairTurn, pairMove, turnsOf } from "../src/track/shape/layerPair";
import { type ShapeState, type SliceAngles, rotateAxis, solvedShape, stickerCorners, stickerLayer, stickerNormal, turnSlice } from "../src/track/shape/model";
import { pairTimes } from "../src/track/shape/pairTimes";

const cam: Camera = { f: 1100, cx: 640, cy: 360 };
const pose: Pose = { R: mulRR(expRot([0.45, 0, 0]), expRot([0, -0.5, 0])), t: [0.3, -0.2, 16] };
const Q = Math.PI / 2;
const DT = 1000 / 240;

function markers(s: ShapeState, turn: SliceAngles | null): MarkerObs[] {
  const out: MarkerObs[] = [];
  for (let id = 0; id < 54; id++) {
    const X = stickerCorners(s, id, turn);
    const angle = turn ? turn.angle[stickerLayer(s, id, turn.axis) + 1] : 0;
    const n = angle ? rotateAxis(turn!.axis, angle, stickerNormal(s, id)) : stickerNormal(s, id);
    const c: Vec3 = [(X[0][0] + X[2][0]) / 2, (X[0][1] + X[2][1]) / 2, (X[0][2] + X[2][2]) / 2];
    if (facingCos(pose, c, n) < 0.3) continue;
    const corners = X.flatMap((p) => projectPt(cam, pose, p)!);
    out.push({ id, corners, side: Math.hypot(corners[2] - corners[0], corners[3] - corners[1]) });
  }
  return out;
}

// 1 回の動き: 軸・−側と＋側の層を何回 90° 回すか・＋側が遅れて始まる時間。1 回転 180ms、間は 60ms
interface Step {
  axis: 0 | 1 | 2;
  q: [number, number];
  late?: number;
}
function run(steps: Step[], hide: (t: number) => boolean = () => false): PairTurn[] {
  const pair = new LayerPair(cam);
  let s = solvedShape();
  let t = 0;
  const at = (turn: SliceAngles | null) => {
    pair.push(t, hide(t) ? [] : markers(s, turn));
    t += DT;
  };
  const hold = (ms: number) => {
    for (const to = t + ms; t < to; ) at(null);
  };
  hold(300);
  for (const x of steps) {
    const t0 = t;
    const late = x.late ?? 0;
    const u = (from: number) => Math.max(0, Math.min(1, (t - from) / 180));
    while (t < t0 + 180 + late) at({ axis: x.axis, angle: [x.q[0] * Q * u(t0), 0, x.q[1] * Q * u(t0 + late)] });
    if (x.q[0]) s = turnSlice(s, x.axis, -1, -x.q[0]);
    if (x.q[1]) s = turnSlice(s, x.axis, 1, -x.q[1]);
    hold(60);
  }
  hold(300);
  return turnsOf(pair.finish());
}
const names = (T: PairTurn[]) => T.map((e) => MOVE_NAMES[pairMove(e)]);

describe("層の回しの読み", () => {
  it("1 つずつ回した層の面・向き・時刻", () => {
    const T = run([{ axis: 0, q: [0, -1] }, { axis: 1, q: [0, 1] }, { axis: 2, q: [0, -1] }]);
    expect(names(T)).toEqual(["R", "U'", "F"]);
    T.forEach((e, i) => {
      expect(e.seen).toBe(true);
      expect(Math.abs(e.start - (300 + 240 * i))).toBeLessThan(35);
      expect(Math.abs(e.end - (480 + 240 * i))).toBeLessThan(35);
    });
  });
  it("向かい合う 2 層が重なって回っても、別々に読む", () => {
    const T = run([{ axis: 0, q: [-1, -1], late: 60 }, { axis: 1, q: [0, -1] }]);
    expect(names(T)).toEqual(["L'", "R", "U"]);
    expect(T[1].start - T[0].start).toBeGreaterThan(30);
    expect(T[1].start).toBeLessThan(T[0].end);
  });
  it("見えない間に回った層も、番号のあった場所から分かる。時刻は見えたことにしない", () => {
    const T = run([{ axis: 0, q: [0, -1] }, { axis: 1, q: [0, -1] }], (t) => t > 290 && t < 490);
    expect(names(T)).toEqual(["R", "U"]);
    expect(T.map((e) => e.seen)).toEqual([false, true]);
  });
});

describe("手の時刻を直す", () => {
  const turn = (name: string, start: number, end: number, seen = true): PairTurn => {
    const [m] = parseMoves(name);
    const face = Math.floor(m / 3);
    return { axis: [1, 0, 2][face % 3], layer: face < 3 ? 1 : -1, quarters: (m % 3 === 0 ? -1 : 1) * (face < 3 ? 1 : -1), start, mid: (start + end) / 2, end, seen, face };
  };
  const moves = (s: string, at: [number, number][]) => parseMoves(s).map((move, i) => ({ move, start: at[i][0], end: at[i][1] }));

  it("同じ面・同じ向きに見えた時刻へ直し、半回転は 2 つを合わせる", () => {
    const T = [turn("R", 100, 200), turn("U", 210, 280), turn("U", 280, 350), turn("F'", 360, 450)];
    expect(pairTimes(moves("R U2 F'", [[130, 260], [240, 330], [400, 420]]), T)).toEqual([{ start: 100, end: 200, seen: true }, { start: 210, end: 350, seen: true }, { start: 360, end: 450, seen: true }]);
  });
  it("向きの違うもの・途切れて見えたものは使わない", () => {
    expect(pairTimes(moves("R U", [[100, 200], [220, 300]]), [turn("R'", 110, 210), turn("U", 230, 310, false)])).toEqual([null, null]);
  });
  it("見えなかった手は、前後の見えた手と重ならないように縮める", () => {
    const T = [turn("R", 100, 200), turn("F", 300, 400)];
    expect(pairTimes(moves("R U F", [[100, 200], [150, 350], [300, 400]]), T)[1]).toEqual({ start: 200, end: 300, seen: false });
  });
});
