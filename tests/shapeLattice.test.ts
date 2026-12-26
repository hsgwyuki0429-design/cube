// 格子の追跡（src/track/shape/lattice.ts）: キューブの状態を持たずに、姿勢・回っている層・角度と、カメラから見たマスの ID が出ること
import { describe, expect, it } from "vitest";
import { VIEW, type Vec3, moveIndex, solvedState } from "../src/cube/model";
import { type Camera, type MarkerObs, type Pose, expRot, facingCos, mulRR, projectPt, rotDiff } from "../src/track/shape/fit";
import { LatticeTracker, cameraSlots } from "../src/track/shape/lattice";
import { DEFAULT_MOTION, type LatticeFrame, buildMotion, cleanCurve, curveEase } from "../src/track/shape/latticeMotion";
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
  it("90° 近くまで回った層の読みは、turnedSight では回した先のマスに入る（既定では回す前のマス）", () => {
    const after = turnSlice(solvedShape(), 1, 1, 1);
    const sightAt = (o: Partial<ConstructorParameters<typeof LatticeTracker>[1]>) => {
      const tr = new LatticeTracker(cam, o);
      let t = 0;
      let out = tr.step(t, render(solvedShape(), pose0, null), []);
      for (let a = 0; a <= 82; a += 4) out = tr.step((t += 4), render(solvedShape(), pose0, { axis: 1, angle: [0, 0, (-a * Math.PI) / 180] }), []);
      expect(out.turn).not.toBeNull();
      return out.sight!;
    };
    const same = (a: Int16Array, b: Int16Array) => a.every((id, s) => id < 0 || b[s] < 0 || id === b[s]);
    const at = (s: ShapeState) => new LatticeTracker(cam).step(0, render(s, pose0, null), []).sight!;
    expect(same(sightAt({ turnedSight: true }), at(after))).toBe(true);
    expect(same(sightAt({ turnedSight: true }), at(solvedShape()))).toBe(false);
    expect(same(sightAt({}), at(solvedShape()))).toBe(true);
  });
  it("カメラを向いた面だけが写っていて速く回ったら、holdBody では体はそのまま・その層を回したと見る（既定では体が回る）", () => {
    // ほぼ正面から 1 つの面（格子の z の負の側）だけを写す
    const pose: Pose = { R: expRot([0.04, 0.03, 0]), t: [0, 0, 14] };
    const run = (o: Partial<ConstructorParameters<typeof LatticeTracker>[1]>) => {
      const tr = new LatticeTracker(cam, o);
      let t = 0;
      let first = null as ReturnType<LatticeTracker["step"]> | null;
      for (let k = 0; k < 5; k++) first = tr.step((t += 4), render(solvedShape(), pose, null), []);
      const ends: NonNullable<ReturnType<LatticeTracker["step"]>["ended"]>[] = [];
      // 40ms で 90°（2.25°/ms。持ち替えは 0.8°/ms まで）
      for (let a = 9; a <= 90; a += 9) {
        const out = tr.step((t += 4), render(solvedShape(), pose, { axis: 2, angle: [(a * Math.PI) / 180, 0, 0] }), []);
        expect(out.inliers).toBeGreaterThanOrEqual(4);
        if (out.ended) ends.push(out.ended);
      }
      const s = turnSlice(solvedShape(), 2, -1, 1);
      let last = null as ReturnType<LatticeTracker["step"]> | null;
      for (let k = 0; k < 6; k++) {
        last = tr.step((t += 4), render(s, pose, null), []);
        if (last.ended) ends.push(last.ended);
      }
      return { ends, body: rotDiff(last!.pose!.R, first!.pose!.R) };
    };
    const held = run({ holdBody: 0.6 });
    expect(held.ends.length).toBe(1);
    expect(Math.abs(held.ends[0].quarters)).toBe(1);
    expect(held.body).toBeLessThan(0.1);
    const free = run({});
    expect(free.ends.length).toBe(0);
    expect(free.body).toBeGreaterThan(1.2);
  });
});

describe("見えた通りの 3D の層の進み（cleanCurve・curveEase）", () => {
  it("山より後を捨て、0 で始まり 1 で終わる減らない曲線にする", () => {
    const c = cleanCurve([
      [0, 0.3],
      [4, 0.02],
      [8, 0.2],
      [12, 0.5],
      [16, 0.45],
      [20, 0.8],
      [24, 0.9],
      [28, 0.1],
      [32, 0.3],
    ])!;
    expect(c[0]).toEqual([4, 0]);
    expect(c[c.length - 1][1]).toBe(1);
    expect(c[c.length - 1][0]).toBeGreaterThan(24);
    for (let j = 1; j < c.length; j++) expect(c[j][1]).toBeGreaterThanOrEqual(c[j - 1][1]);
    expect(c.length).toBe(7);
  });
  it("回し始めが写っていなければ前に延ばす・山が 0.5 未満なら使わない", () => {
    const c = cleanCurve([
      [100, 0.3],
      [104, 0.5],
      [108, 0.7],
      [112, 1],
    ])!;
    expect(c[0][1]).toBe(0);
    expect(c[0][0]).toBeCloseTo(94, 0);
    expect(cleanCurve([[0, 0], [4, 0.2], [8, 0.4]])).toBeNull();
  });
  it("curveEase は時間の割合で曲線をなぞる", () => {
    const e = curveEase([
      [0, 0],
      [10, 0.8],
      [20, 1],
    ]);
    expect(e(0)).toBe(0);
    expect(e(0.25)).toBeCloseTo(0.4);
    expect(e(0.75)).toBeCloseTo(0.9);
    expect(e(1)).toBe(1);
  });
});

describe("見えた通りの 3D: 層の回転を見つけられなかった手を、その手の層に絞って測り直す（fill）", () => {
  it("U を回している間、格子の追跡が層の回転を出さなくても、答えの手 U の層の角度を測って曲線にする", () => {
    const tr = new LatticeTracker(cam);
    const still = tr.step(0, render(solvedShape(), pose0, null), []);
    const snap = cameraSlots(still.pose!);
    const sight = new Int16Array(54);
    for (let k = 0; k < 54; k++) sight[k] = still.sight![snap[k]];
    const frames: LatticeFrame[] = [];
    // 0〜100ms 止まって、100〜280ms で U を 1/4（右手で −90°）、その後止まる。追跡の層の回転は出さない（turn: null）
    for (let t = 0; t <= 400; t += 8) {
      const u = Math.min(1, Math.max(0, (t - 100) / 180));
      const turn: SliceAngles | null = u > 0 && u < 1 ? { axis: 1, angle: [0, 0, (-u * Math.PI) / 2] } : null;
      frames.push({ t, R: still.pose!.R, turn: null, sight, pose: still.pose!, markers: render(solvedShape(), pose0, turn) });
    }
    const moves = [{ move: moveIndex("U"), start: 100, end: 280 }];
    const without = buildMotion(frames, moves, solvedState());
    expect(without.curves.length).toBe(0);
    const mo = buildMotion(frames, moves, solvedState(), undefined, cam);
    expect(mo.curves.length).toBe(1);
    const c = mo.curves[0].pts;
    // 回し始め・回し終わりが 1 フレーム（8ms）程度のずれで出る
    expect(Math.abs(c[0][0] - 100)).toBeLessThan(25);
    expect(Math.abs(c[c.length - 1][0] - 280)).toBeLessThan(25);
    // 真ん中で半分くらい
    expect(Math.abs(curveEase(c)(0.5) - 0.5)).toBeLessThan(0.1);
  });
});

describe("見えた通りの 3D: 当てはめが見た層の回転を答えの手の進みにする", () => {
  it("U の層が回っているフレームの角度から曲線を作り、面がカメラを向いた度合い（facing）も返す", () => {
    const tr = new LatticeTracker(cam);
    const still = tr.step(0, render(solvedShape(), pose0, null), []);
    const snap = cameraSlots(still.pose!);
    const sight = new Int16Array(54);
    for (let k = 0; k < 54; k++) sight[k] = still.sight![snap[k]];
    const frames: LatticeFrame[] = [];
    for (let t = 0; t <= 400; t += 4) {
      const u = Math.min(1, Math.max(0, (t - 100) / 80));
      frames.push({ t, R: still.pose!.R, turn: u > 0 && u < 1 ? { axis: 2, layer: -1, angle: (u * Math.PI) / 2 } : null, sight }); // 格子では U が z の負の側
    }
    // 答えの時刻はずれている（回し終わりが 60ms 遅い）
    const facing = new Map<number, number>();
    const mo = buildMotion(frames, [{ move: moveIndex("U"), start: 110, end: 240 }], solvedState(), { ...DEFAULT_MOTION, fill: false, facing });
    expect(mo.curves.length).toBe(1);
    const c = mo.curves[0].pts;
    expect(Math.abs(c[0][0] - 100)).toBeLessThan(10);
    expect(Math.abs(c[c.length - 1][0] - 180)).toBeLessThan(10);
    // この姿勢で写っているのは D・L・B（ID 27〜53）で、U はカメラの反対を向いている（カメラ向きの成分が負）
    expect(facing.get(0)!).toBeLessThan(-0.2);
    expect(facing.get(0)!).toBeGreaterThan(-1);
  });
  it("最後の手だけ、回し終わりの後 lastPad まで層の回転を見る（答えの回し終わりが早すぎるときのタイムの終わり）", () => {
    const tr = new LatticeTracker(cam);
    const still = tr.step(0, render(solvedShape(), pose0, null), []);
    const snap = cameraSlots(still.pose!);
    const sight = new Int16Array(54);
    for (let k = 0; k < 54; k++) sight[k] = still.sight![snap[k]];
    const frames: LatticeFrame[] = [];
    for (let t = 0; t <= 600; t += 4) {
      const u = Math.min(1, Math.max(0, (t - 300) / 80));
      frames.push({ t, R: still.pose!.R, turn: u > 0 && u < 1 ? { axis: 2, layer: -1, angle: (u * Math.PI) / 2 } : null, sight });
    }
    // 答えでは U が 150〜250ms（本当は 300〜380ms に回した）
    const moves = [{ move: moveIndex("R"), start: 20, end: 60 }, { move: moveIndex("U"), start: 150, end: 250 }];
    const near = buildMotion(frames, moves, solvedState(), { ...DEFAULT_MOTION, fill: false });
    expect(near.curves.find((c) => c.i === 1)).toBeUndefined();
    const far = buildMotion(frames, moves, solvedState(), { ...DEFAULT_MOTION, fill: false, lastPad: 300 });
    const c = far.curves.find((x) => x.i === 1)!.pts;
    expect(Math.abs(c[c.length - 1][0] - 380)).toBeLessThan(10);
    expect(c[c.length - 1][1]).toBeGreaterThan(0.8);
  });
});
