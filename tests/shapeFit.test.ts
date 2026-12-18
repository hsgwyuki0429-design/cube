// 形の追跡の当てはめ（src/track/shape/fit.ts）: 模型から写したマーカーで、姿勢と回している層の角度が戻ること・読み違いが外れになること
import { describe, expect, it } from "vitest";
import type { Vec3 } from "../src/cube/model";
import { type Camera, type MarkerObs, type Pose, type QuadObs, expRot, facingCos, mulRR, poseFromMarker, projectPt, refineShape, rotDiff, scanAngle, shapeCost } from "../src/track/shape/fit";
import { type ShapeState, type SliceAngles, solvedShape, stickerCorners, stickerLayer, stickerNormal, rotateAxis, turnSlice } from "../src/track/shape/model";

const cam: Camera = { f: 1100, cx: 640, cy: 360 };
// 少し上・右から見下ろす（U と F と R が見える）
const pose0: Pose = { R: mulRR(expRot([0.45, 0, 0]), expRot([0, -0.5, 0])), t: [0.3, -0.2, 16] };

function render(s: ShapeState, pose: Pose, turn: SliceAngles | null, noise = 0): MarkerObs[] {
  const out: MarkerObs[] = [];
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5) * 2 * noise;
  for (let id = 0; id < 54; id++) {
    const X = stickerCorners(s, id, turn);
    let n = stickerNormal(s, id);
    if (turn) {
      const th = turn.angle[stickerLayer(s, id, turn.axis) + 1];
      if (th) n = rotateAxis(turn.axis, th, n);
    }
    const c: Vec3 = [(X[0][0] + X[2][0]) / 2, (X[0][1] + X[2][1]) / 2, (X[0][2] + X[2][2]) / 2];
    if (facingCos(pose, c, n) < 0.3) continue;
    const pts = X.map((p) => projectPt(cam, pose, p)!);
    const corners = pts.flatMap((p) => [p[0] + rnd(), p[1] + rnd()]);
    out.push({ id, corners, side: Math.hypot(corners[2] - corners[0], corners[3] - corners[1]) });
  }
  return out;
}

describe("形の当てはめ", () => {
  it("回していないキューブ: 少しずらした姿勢から戻る", () => {
    const s = solvedShape();
    const mk = render(s, pose0, null, 0.5);
    expect(mk.length).toBeGreaterThan(15);
    const start: Pose = { R: mulRR(expRot([0.03, -0.04, 0.02]), pose0.R), t: [0.5, -0.1, 16.5] };
    const { pose } = refineShape(cam, start, s, null, [], mk, []);
    expect(rotDiff(pose.R, pose0.R)).toBeLessThan(0.01);
    expect(shapeCost(cam, pose, s, null, mk, []).outliers.length).toBe(0);
  });
  it("1 枚のマーカーから姿勢が出る", () => {
    const s = turnSlice(solvedShape(), 0, 1, 1);
    const mk = render(s, pose0, null);
    for (const m of mk.slice(0, 5)) {
      const p = poseFromMarker(cam, s, m)!;
      expect(rotDiff(p.R, pose0.R)).toBeLessThan(0.02);
    }
  });
  it("U を回している途中: 層の角度が出て、読み違いの 2 枚は外れになる", () => {
    const s = turnSlice(solvedShape(), 2, 1, 1); // F を回した後
    const turn: SliceAngles = { axis: 1, angle: [0, 0, -0.5] }; // U を 29° 回している途中
    const mk = render(s, pose0, turn, 0.5);
    // 読み違い: 2 枚の ID を入れ替える（同じ場所に続く読み違いの代わり）
    const a = mk.findIndex((m) => stickerLayer(s, m.id, 1) === -1);
    const b = mk.findIndex((m, i) => i !== a && stickerLayer(s, m.id, 1) === -1);
    [mk[a].id, mk[b].id] = [mk[b].id, mk[a].id];
    const hyp = { axis: 1, free: [1] };
    const th0 = [scanAngle(cam, pose0, s, hyp, 0, [0], mk, [], 0, Math.PI, Math.PI / 36)];
    const { pose, th } = refineShape(cam, pose0, s, hyp, th0, mk, []);
    expect(Math.abs(th[0] + 0.5)).toBeLessThan(0.02);
    expect(rotDiff(pose.R, pose0.R)).toBeLessThan(0.01);
    const c = shapeCost(cam, pose, s, { axis: 1, angle: [0, 0, th[0]] }, mk, []);
    expect(c.outliers.sort()).toEqual([a, b].sort());
    // 回していないとしたときは、層のマーカーが外れになるので打ち切ったずれの和が大きい
    const none = refineShape(cam, pose0, s, null, [], mk, []);
    expect(shapeCost(cam, none.pose, s, null, mk, []).cost).toBeGreaterThan(c.cost + 3);
  });
  it("ID の読めない四角だけでも層の角度が決まる（姿勢は ID のマーカーから）", () => {
    const s = solvedShape();
    const turn: SliceAngles = { axis: 0, angle: [0, 0, -0.35] }; // R を 20° 回している途中
    const all = render(s, pose0, turn, 0.3);
    // R の層のマーカーは ID が読めない（四角だけ）
    const mk = all.filter((m) => stickerLayer(s, m.id, 0) !== 1);
    const quads: QuadObs[] = all.filter((m) => stickerLayer(s, m.id, 0) === 1).map((m) => ({ corners: m.corners, side: m.side }));
    expect(quads.length).toBeGreaterThanOrEqual(3);
    const hyp = { axis: 0, free: [1] };
    const th0 = [scanAngle(cam, pose0, s, hyp, 0, [0], mk, quads, 0, 0.7, Math.PI / 90)];
    const { th } = refineShape(cam, pose0, s, hyp, th0, mk, quads);
    expect(Math.abs(th[0] + 0.35)).toBeLessThan(0.03);
  });
});
