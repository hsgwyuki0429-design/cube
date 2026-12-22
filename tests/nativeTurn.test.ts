// ネイティブのカメラを横持ちで使う: Swift の読み（いつも縦持ちの向き）を映像と同じ向きに回す（turnLat）と、初めからその向きで読んだのと
// 同じ面・同じマスになるか
import { describe, expect, it } from "vitest";
import { turnOf } from "../src/native/nativeCamera";
import { STICKERS as DESIGN } from "../src/aruco/design";
import { type Pose, facingCos, projectPt } from "../src/track/shape/fit";
import { LatticeTracker } from "../src/track/shape/lattice";
import { decodeLat, encodeLat, turnLat } from "../src/track/shape/latticeWire";
import { NativeLive } from "../src/track/shape/nativeLive";
import { EXPECT_ROT } from "../src/track/pieces/model";
import { sightFrame } from "../src/track/sight";
import { solvedShape, stickerCorners, stickerNormal, turnSlice } from "../src/track/shape/model";

const F = 1000;
// 画像の真ん中のまわりに時計回りに q × 90°（y は下）
const rot = (q: number, x: number, y: number): [number, number] => (q === 1 ? [-y, x] : q === 2 ? [-x, -y] : q === 3 ? [y, -x] : [x, y]);
const camOf = (q: number) => (q % 2 ? { f: F, cx: 640, cy: 360 } : { f: F, cx: 360, cy: 640 });
const turned = (p: Pose, q: number): Pose => {
  const R = [...p.R];
  for (let c = 0; c < 3; c++) [R[c], R[3 + c]] = rot(q, p.R[c], p.R[3 + c]);
  const [x, y] = rot(q, p.t[0], p.t[1]);
  return { R, t: [x, y, p.t[2]] };
};
const eul = (a: number, b: number, c: number): number[] => {
  const [ca, sa, cb, sb, cc, sc] = [Math.cos(a), Math.sin(a), Math.cos(b), Math.sin(b), Math.cos(c), Math.sin(c)];
  return [cc * cb, cc * sb * sa - sc * ca, cc * sb * ca + sc * sa, sc * cb, sc * sb * sa + cc * ca, sc * sb * ca - cc * sa, -sb, cb * sa, cb * ca];
};

// 縦持ちで撮った並び: 途中で R を回した形（1 層だけ違うマス）。q だけ回した映像としても作れる
function shoot(q: number) {
  const cam = camOf(q);
  const tr = new LatticeTracker({ ...cam });
  const shapes = [solvedShape(), turnSlice(solvedShape(), 0, 1, 1)];
  const frames = Array.from({ length: 40 }, (_, i) => {
    const pose = turned({ R: eul(2.5 + i * 0.004, 0.5 - i * 0.003, 0.15), t: [0.4, -0.7, 15] }, q);
    const s = shapes[i < 20 ? 0 : 1];
    const markers = Array.from({ length: 54 }, (_, id) => id).flatMap((id) => {
      const X = stickerCorners(s, id);
      const mid = X.reduce((a, p) => [a[0] + p[0] / 4, a[1] + p[1] / 4, a[2] + p[2] / 4], [0, 0, 0]) as [number, number, number];
      if (facingCos(pose, mid, stickerNormal(s, id)) < 0.25) return [];
      const c = X.flatMap((p) => projectPt(cam, pose, p)!);
      return [{ id, side: Math.hypot(c[2] - c[0], c[3] - c[1]), corners: c }];
    });
    return { t: 1000 + i * 20, cam, markers, quads: [] };
  });
  return { frames, outs: frames.map((f) => tr.step(f.t, f.markers, [])) };
}

describe("ネイティブのカメラの向き", () => {
  it("端末の持ち方 → フレームの回し方", () => {
    expect([0, 90, -90, 270, 180].map(turnOf)).toEqual([1, 0, 2, 2, 3]);
    expect(DESIGN.stickers).toBe("unique54");
  });
  for (const q of [1, 2, 3])
    it(`縦持ちの読みを ${q * 90}° 回すと、その向きで読んだのと同じ`, () => {
      const a = shoot(0);
      const b = shoot(q);
      const got = decodeLat(turnLat(encodeLat(a.frames, a.outs), q));
      expect(got.length).toBe(40);
      let sights = 0;
      got.forEach((g, i) => {
        const w = b.outs[i];
        expect(g.cam).toEqual(b.frames[i].cam);
        g.markers.forEach((m, k) => m.corners.forEach((v, j) => expect(v).toBeCloseTo(b.frames[i].markers[k].corners[j], 6)));
        expect(g.out.status).toBe(w.status);
        if (w.sight) {
          sights++;
          expect(Array.from(g.out.sight!)).toEqual(Array.from(w.sight));
          g.out.pose!.R.forEach((v, k) => expect(v).toBeCloseTo(w.pose!.R[k], 2));
        }
      });
      expect(sights).toBeGreaterThan(30);
      // ライブの読み（面・マス・ID）も同じ
      const faces = (fr: ReturnType<typeof decodeLat>) => new NativeLive(15).read(fr).map((f) => [f.width, f.height, f.result.faces.map((x) => [x.slot, x.ids])]);
      expect(faces(got)).toEqual(faces(decodeLat(encodeLat(b.frames, b.outs))));
    });
  it("ライブの読みにマーカーの向きが付く（開始の判定・ソルブ中の状態の推定が使う）", () => {
    const { frames, outs } = shoot(0);
    let ids = 0;
    for (const f of new NativeLive(0).read(decodeLat(encodeLat(frames.slice(0, 20), outs.slice(0, 20))))) {
      for (const face of sightFrame(f.t, f.result).faces) {
        // 揃った状態なので、1 つの面のステッカーはどれも決まった向きから同じだけ回って見える（センターは除く）
        const rel = new Set<number>();
        face.ids.forEach((id, c) => {
          if (id < 0) return;
          ids++;
          expect(face.rot[c]).toBeGreaterThanOrEqual(0);
          if (id % 9 !== 4) rel.add((face.rot[c] - EXPECT_ROT[id * 54 + id] + 4) & 3);
        });
        expect(rel.size).toBeLessThanOrEqual(1);
      }
    }
    expect(ids).toBeGreaterThan(100);
  });
  it("4 回回すと元に戻る（回し終わりのカメラから見た軸も）", () => {
    const a = shoot(0);
    a.outs[5] = { ...a.outs[5], ended: { axis: 0, layer: 1, quarters: 1, start: 1, end: 2, cameraAxis: 2 } };
    const d = encodeLat(a.frames, a.outs);
    const axis = (x: Float64Array) => decodeLat(x)[5].out.ended!.cameraAxis;
    // 上 → 右 → 下 → 左 → 上
    const seen = [1, 2, 3, 4].map(() => axis(turnLat(d, 1)));
    expect(seen).toEqual([1, -2, -1, 2]);
    const back = decodeLat(d);
    decodeLat(encodeLat(a.frames, a.outs)).forEach((w, i) => {
      expect(Array.from(back[i].out.sight ?? [])).toEqual(Array.from(w.out.sight ?? []));
      back[i].markers.forEach((m, k) => m.corners.forEach((v, j) => expect(v).toBeCloseTo(w.markers[k].corners[j], 6)));
    });
  });
});
