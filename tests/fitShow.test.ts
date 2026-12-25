import { describe, expect, it } from "vitest";
import type { MarkerObs, Pose } from "../src/track/shape/fit";
import { type LatticeTurn, SLOTS, SlotProj, markerKind, projectSlots } from "../src/track/shape/lattice";
import { FitTrail, type LiveFit, LiveFitter, TurnKeeper } from "../src/track/shape/liveFit";
import { expRot, mulRR } from "../src/track/shape/fit";
import { cornersOf, dotsOf, fitBlocks } from "../src/ui/fitShow";

const W = 1280;
const H = 720;
const CAM = { f: 0.85 * W, cx: W / 2, cy: H / 2 };
// 上・右・手前が見える向き（画像は y 下・z 奥）
const POSE: Pose = { R: mulRR(expRot([0.6, 0, 0]), mulRR(expRot([0, 0.7, 0]), [1, 0, 0, 0, -1, 0, 0, 0, -1])), t: [0.4, -0.2, 11] };
const fit = (turn: LatticeTurn | null, t = 0): LiveFit => ({ t, width: W, height: H, f: CAM.f, pose: POSE, turn, held: false });

// 見えているマスのマーカーを、そのまま読めたことにする
function markers(turn: LatticeTurn | null): MarkerObs[] {
  const P = new SlotProj();
  projectSlots(CAM, POSE, turn, P);
  const next = [0, 0, 0];
  const ids = [0, 1, 2].map((k) => Array.from({ length: 54 }, (_, id) => id).filter((id) => markerKind(id) === k));
  return SLOTS.flatMap((sl, s) => {
    if (!P.ok[s]) return [];
    const c = Array.from(P.p.subarray(s * 10 + 2, s * 10 + 10));
    return [{ id: ids[sl.kind][next[sl.kind]++], corners: c, side: Math.hypot(c[2] - c[0], c[3] - c[1]) }];
  });
}
const outlinePts = (f: LiveFit) => fitBlocks(f).flatMap((b) => b.faces.flatMap((x) => x.outline));

describe("映像に重ねるキューブの線", () => {
  it("回っていなければ 1 つの塊で、見えている 3 面とマスの境目 4 本ずつ", () => {
    const b = fitBlocks(fit(null));
    expect(b).toHaveLength(1);
    expect(b[0].faces).toHaveLength(3);
    for (const f of b[0].faces) expect(f.grid).toHaveLength(4);
  });

  it("層が回ると、その層だけ別の塊になって回る", () => {
    const b = fitBlocks(fit({ axis: 1, layer: 1, angle: 0.5 }));
    expect(b.map((x) => x.turning)).toEqual([false, true]); // カメラは上から見ている: 奥の残り → 手前の U
    const still = fitBlocks(fit({ axis: 1, layer: 1, angle: 0 }));
    expect(b[0]).toEqual(still[0]);
    expect(b[1]).not.toEqual(still[1]);
    expect(fitBlocks(fit({ axis: 1, layer: 0, angle: 0.5 })).filter((x) => x.turning)).toHaveLength(1);
  });

  it("ライブのマーカーから当てはめた線が、本当のキューブの線と重なる（回っている層も）", () => {
    const f = new LiveFitter();
    for (let k = 0; k <= 4; k++) {
      const turn = k ? { axis: 1, layer: 1, angle: 0.15 * k } : null;
      const got = f.step(k * 33, W, H, markers(turn), []);
      expect(got).not.toBeNull();
      expect(fitBlocks(got!).filter((b) => b.turning)).toHaveLength(k ? 1 : 0);
      const pts = outlinePts(got!);
      for (const [x, y] of outlinePts(fit(turn))) expect(Math.min(...pts.map((p) => Math.hypot(p[0] - x, p[1] - y)))).toBeLessThan(1);
    }
  });

  it("角の線は辺の一部だけ。点は、読めたマスの真ん中に読めた面の色で出る", () => {
    const c = cornersOf([[0, 0], [10, 0], [10, 10], [0, 10]]);
    expect(c).toHaveLength(4);
    expect(c[0]).toEqual([[0, 2], [0, 0], [2, 0]]);
    const colors = ["U", "R", "F", "D", "L", "B"];
    const ms = markers(null);
    const got = new LiveFitter().step(0, W, H, ms, [])!;
    const dots = dotsOf(got, colors);
    expect(dots).toHaveLength(ms.length * 3);
    ms.forEach((m, i) => {
      const d = dots[i * 3 + 2];
      expect(d.color).toBe(colors[Math.floor(m.id / 9)]);
      const mean = (v: number[]) => v.reduce((a, b) => a + b, 0) / v.length;
      expect(mean(d.quad.map((p) => p[0]))).toBeCloseTo(mean([0, 2, 4, 6].map((k) => m.corners[k])), 6);
    });
    expect(dotsOf(fit(null), colors)).toEqual([]); // 読めたマスが分からなければ点は出さない
  });

  it("映っているフレームの撮影時刻にいちばん近い当てはめを出し、離れていれば出さない", () => {
    const tr = new FitTrail();
    tr.push([fit(null, 0), fit(null, 10), fit(null, 20)]);
    expect(tr.at(12)?.t).toBe(10);
    expect(tr.at(90)?.t).toBe(20);
    expect(tr.at(200)).toBeNull();
    tr.push([fit(null, 1000)]);
    expect(tr.at(20)).toBeNull();
  });
});

describe("回している途中で当てはめから層の回転が消えたとき", () => {
  const D = Math.PI / 180;
  const turn = (deg: number): LatticeTurn => ({ axis: 1, layer: 1, angle: deg * D });
  const same = () => 0; // どちらの形でもマーカーに合う
  // 10ms ごとに 1° ずつ、45° まで回した後
  const upTo45 = () => {
    const k = new TurnKeeper();
    for (let i = 1; i <= 45; i++) k.step(fit(turn(i), i * 10), same);
    return k;
  };

  it("層を半分の速さで回し続け、1/4 回転で止める。読めない間が何秒続いても途切れない", () => {
    const k = upTo45();
    expect(k.step(fit(null, 460), same)!.turn!.angle / D).toBeCloseTo(45.5, 3);
    expect(k.step(fit(null, 650), same)!.turn!.angle / D).toBeCloseTo(55, 3);
    expect(k.step(fit(null, 5000), same)!.turn!.angle / D).toBeCloseTo(90, 3);
  });

  it("途中で 1 コマだけ戻っても、そこまでの速さで続ける", () => {
    const k = upTo45();
    k.step(fit(null, 460), same);
    k.step(fit(turn(47), 470), same);
    expect(k.step(fit(null, 490), same)!.turn!.angle / D).toBeCloseTo(48, 3);
  });

  it("キューブごと回ったことにされたら、残りは動かさず層の回りとして描く", () => {
    const k = upTo45();
    const a = 46 * D;
    const R = mulRR(POSE.R, [Math.cos(a), 0, Math.sin(a), 0, 1, 0, -Math.sin(a), 0, Math.cos(a)]);
    const got = k.step({ ...fit(null, 460), pose: { R, t: POSE.t } }, same)!;
    expect(got.turn!.angle / D).toBeCloseTo(46, 3);
    got.pose.R.forEach((x, i) => expect(x).toBeCloseTo(POSE.R[i], 6));
  });

  it("読めたマーカーがまっすぐの形によく合えば残さない。1 コマだけの見間違いも残さない", () => {
    expect(upTo45().step(fit(null, 460), (f) => (f.turn ? 3 : 0))!.turn).toBeNull();
    const k = new TurnKeeper();
    k.step(fit(null, 0), same);
    k.step(fit(turn(40), 4), same);
    expect(k.step(fit(null, 8), same)!.turn).toBeNull();
  });
});
