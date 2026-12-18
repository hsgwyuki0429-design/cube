// 格子の追跡（src/track/shape/lattice.ts）: キューブの状態を持たずに、姿勢・回っている層・角度と、カメラから見たマスの ID が出ること
import { describe, expect, it } from "vitest";
import { VIEW, type Vec3 } from "../src/cube/model";
import { type Camera, type MarkerObs, type Pose, expRot, facingCos, mulRR, projectPt, rotDiff } from "../src/track/shape/fit";
import { LatticeTracker } from "../src/track/shape/lattice";
import { type ShapeState, type SliceAngles, rotateAxis, solvedShape, stickerCorners, stickerLayer, stickerNormal, turnSlice } from "../src/track/shape/model";

const cam: Camera = { f: 1100, cx: 640, cy: 360 };
const pose0: Pose = { R: mulRR(expRot([0.45, 0, 0]), expRot([0, -0.5, 0])), t: [0.3, -0.2, 16] };

function render(s: ShapeState, pose: Pose, turn: SliceAngles | null): MarkerObs[] {
  const out: MarkerObs[] = [];
  for (let id = 0; id < 54; id++) {
    const X = stickerCorners(s, id, turn);
    let n = stickerNormal(s, id);
    if (turn) {
      const th = turn.angle[stickerLayer(s, id, turn.axis) + 1];
      if (th) n = rotateAxis(turn.axis, th, n);
    }
    const c: Vec3 = [(X[0][0] + X[2][0]) / 2, (X[0][1] + X[2][1]) / 2, (X[0][2] + X[2][2]) / 2];
    if (facingCos(pose, c, n) < 0.3) continue;
    const corners = X.flatMap((p) => projectPt(cam, pose, p)!);
    out.push({ id, corners, side: Math.hypot(corners[2] - corners[0], corners[3] - corners[1]) });
  }
  return out;
}

// 読み（カメラから見たマスの ID）が、揃ったキューブのどれかの向きと全部合うか
function matchesSomeOrientation(sight: Int16Array, expected: (f: number) => number): boolean {
  for (let o = 0; o < 24; o++) {
    let ok = true;
    let n = 0;
    for (let c = 0; c < 54 && ok; c++) {
      if (sight[c] < 0) continue;
      n++;
      if (expected(VIEW[o * 54 + c]) !== sight[c]) ok = false;
    }
    if (ok && n > 0) return true;
  }
  return false;
}

describe("格子の追跡", () => {
  it("1 枚目から姿勢が出て、読みが揃ったキューブと合う", () => {
    const tr = new LatticeTracker(cam);
    const out = tr.step(0, render(solvedShape(), pose0, null), []);
    expect(out.status).toBe("track");
    expect(out.outliers).toBe(0);
    expect(matchesSomeOrientation(out.sight!, (f) => f)).toBe(true);
  });
  it("U を 1/4 回すのを 4ms ごとに追い、回し終わりで 1/4 回転と出る（状態は持たない）", () => {
    const tr = new LatticeTracker(cam);
    let s = solvedShape();
    let t = 0;
    for (let k = 0; k < 5; k++) tr.step((t += 4), render(s, pose0, null), []);
    const ends: NonNullable<ReturnType<LatticeTracker["step"]>["ended"]>[] = [];
    // 右手で −90°（axisQuarter の +1 = 上から見て時計回り）
    for (let a = 0; a <= 90; a += 4) {
      const out = tr.step((t += 4), render(s, pose0, { axis: 1, angle: [0, 0, (-a * Math.PI) / 180] }), []);
      if (out.ended) ends.push(out.ended);
    }
    s = turnSlice(s, 1, 1, 1);
    for (let k = 0; k < 6; k++) {
      const out = tr.step((t += 4), render(s, pose0, null), []);
      if (out.ended) ends.push(out.ended);
    }
    expect(ends.length).toBe(1);
    expect(Math.abs(ends[0].quarters)).toBe(1);
    // カメラの上（+y）の軸。層は上の層（姿勢の格子の向きによって +1 か −1）
    expect(Math.abs(ends[0].cameraAxis)).toBe(2);
    const last = tr.step((t += 4), render(s, pose0, null), []);
    expect(last.outliers).toBe(0);
    expect(rotDiff(last.pose!.R, pose0.R) % (Math.PI / 2)).toBeLessThan(0.02);
  });
});
