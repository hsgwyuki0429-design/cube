import { describe, expect, it } from "vitest";
import { Quaternion, Vector3 } from "three";
import { GAP_MS, PoseTrack, cleanPoses } from "../src/ui/poseTrack";

const Y = new Vector3(0, 1, 0);
const yaw = (a: number) => new Quaternion().setFromAxisAngle(Y, a);
const row = (t: number, q: Quaternion) => [t, q.x, q.y, q.z, q.w];
// 向きの y まわりの角度
const angleY = (q: Quaternion) => {
  const v = new Vector3(1, 0, 0).applyQuaternion(q);
  return Math.atan2(-v.z, v.x);
};

describe("poseTrack: 記録した向きをそのままなぞる", () => {
  it("読めた向きはそのまま通る（平均しない）", () => {
    const raw = [0, 100, 200, 300, 400].map((t, i) => row(t, yaw([0, 0.2, 0.1, 0.5, 0.4][i])));
    const tr = new PoseTrack(cleanPoses(raw));
    for (const [t, a] of [[0, 0], [100, 0.2], [200, 0.1], [300, 0.5], [400, 0.4]]) expect(angleY(tr.at(t)!)).toBeCloseTo(a, 6);
  });

  it("等速で回っていれば、間も等速（100ms ごとの折れ線にならない）", () => {
    const raw = Array.from({ length: 11 }, (_, i) => row(i * 100, yaw(i * 0.15)));
    const tr = new PoseTrack(cleanPoses(raw));
    for (let t = 100; t <= 900; t += 7) expect(angleY(tr.at(t)!)).toBeCloseTo((t / 100) * 0.15, 3);
  });

  it("向きの変化の速さが途切れない（サンプルの前後で速さがほぼ同じ）", () => {
    const raw = Array.from({ length: 9 }, (_, i) => row(i * 100, yaw(Math.sin(i * 0.6))));
    const tr = new PoseTrack(cleanPoses(raw));
    for (const t of [200, 300, 400, 500, 600]) {
      const before = angleY(tr.at(t)!) - angleY(tr.at(t - 1)!);
      const after = angleY(tr.at(t + 1)!) - angleY(tr.at(t)!);
      expect(Math.abs(after - before)).toBeLessThan(2e-4);
    }
  });

  it("分からない長い間は行き過ぎずにつなぐ", () => {
    // 速く回っていて、600ms 分からず、止まった向きで見えた
    const raw = [row(0, yaw(0)), row(100, yaw(0.4)), row(200, yaw(0.8)), row(800, yaw(1.0)), row(900, yaw(1.0))];
    const tr = new PoseTrack(cleanPoses(raw));
    expect(800 - 200).toBeGreaterThan(GAP_MS);
    let max = -Infinity;
    for (let t = 200; t <= 800; t += 10) max = Math.max(max, angleY(tr.at(t)!));
    expect(max).toBeLessThan(1.0 + 0.3 + 1e-6);
    expect(angleY(tr.at(500)!)).toBeGreaterThan(0.8);
  });

  it("層を回している間の向きと、読み違いの飛びは捨てる", () => {
    const raw = [0, 100, 200, 300, 400, 500, 600].map((t) => row(t, yaw(0)));
    raw[2] = row(200, yaw(0.5)); // 層に引かれて回ったように読めた（150〜260ms に R を回した）
    raw[5] = row(500, yaw(2.5)); // 読み違い
    const kept = cleanPoses(raw, [{ s: 150, t: 260 }]);
    expect(kept.map((p) => p.t)).toEqual([0, 100, 300, 400, 600]);
    const tr = new PoseTrack(kept);
    expect(Math.abs(angleY(tr.at(200)!))).toBeLessThan(1e-6);
  });
});
