// レンズの違いだけを調べる: 実物の動画で読んだマーカー（realVideo の REAL_MOTION_FRAMES の書き出し）を、別の焦点距離・距離・ゆがみのカメラで撮ったことにして
// 写し直し、Swift と同じ当てはめ → 精密解析に通す。画素は作らないので、暗さ・ぶれ・小さくて読めないことは入らない（docs/history.md の「カメラの倍率」）
//   LG_FRAMES=motion.json LG_OUT=フォルダ LG_NAME=5669 LG_VARIANTS='[{"label":"near05","lens":0.5,"assume":1,"bend":0}]' npx vitest run -c vitest.debug.config.ts tests/debug/lensGeom.debug.test.ts --silent=false
//   lens: 元の焦点距離の何倍のレンズか（キューブが同じ大きさに写るまで近づける）・assume: 当てはめに渡す焦点距離 ÷ 本当・
//   bend: 真ん中から長辺の半分だけ離れた所の、たる形のゆがみ（0.05 = 5% 内側へ）・minCos: これより寝た面は写らない
import { readFileSync, writeFileSync } from "node:fs";
import { it } from "vitest";
import { ARUCO_REFS } from "../../src/aruco/palette";
import { type Vec3, solvedState } from "../../src/cube/model";
import { ARUCO_OBSERVER } from "../../src/track/observer";
import { type Camera, type MarkerObs, type Pose, facingCos, projectPt } from "../../src/track/shape/fit";
import { type LatticeTurn, LatticeTracker, SLOTS, SWIFT_LATTICE, matchLattice } from "../../src/track/shape/lattice";
import { REFINE_TIMING } from "../../src/track/timing";
import { Refiner } from "../../src/vision/refine";

interface Variant { label: string; lens: number; assume?: number; bend?: number; minCos?: number }
interface Frame { t: number; pose: Pose; turn: LatticeTurn | null; markers: MarkerObs[] }

const spin = (v: Vec3, turn: LatticeTurn): Vec3 => {
  const [a, b] = turn.axis === 0 ? [1, 2] : turn.axis === 1 ? [2, 0] : [0, 1];
  const o = [...v] as Vec3;
  o[a] = Math.cos(turn.angle) * v[a] - Math.sin(turn.angle) * v[b];
  o[b] = Math.sin(turn.angle) * v[a] + Math.cos(turn.angle) * v[b];
  return o;
};

it("レンズの違い", { timeout: 1800000 }, () => {
  const { cam, frames } = JSON.parse(readFileSync(process.env.LG_FRAMES!, "utf8")) as { cam: Camera; frames: Frame[] };
  const half = Math.max(cam.cx, cam.cy);
  for (const v of JSON.parse(process.env.LG_VARIANTS!) as Variant[]) {
    const lens: Camera = { ...cam, f: cam.f * v.lens };
    const fit = new LatticeTracker({ ...cam, f: lens.f * (v.assume ?? 1) }, SWIFT_LATTICE);
    const refiner = new Refiner(null as never, {
      state: Array.from(solvedState()), refs: ARUCO_REFS, from: 0, to: Infinity, lattice: "only",
      engine: { observer: ARUCO_OBSERVER, timing: REFINE_TIMING, decoder: { beamWidth: 32, maxMovesPerStep: 3, rotationCost: 1.5 } },
    });
    const bent = (x: number, y: number): [number, number] => {
      const [dx, dy] = [x - cam.cx, y - cam.cy];
      const k = 1 - (v.bend ?? 0) * ((dx * dx + dy * dy) / (half * half));
      return [cam.cx + dx * k, cam.cy + dy * k];
    };
    let [seen, kept, inliers, lost] = [0, 0, 0, 0];
    for (const f of frames) {
      const pose: Pose = { R: f.pose.R, t: [f.pose.t[0], f.pose.t[1], f.pose.t[2] * v.lens] };
      const at = new Map(matchLattice(cam, f.pose, f.turn, f.markers, []).map((m) => [m.obs, m]));
      const markers: MarkerObs[] = [];
      f.markers.forEach((m, i) => {
        const hit = at.get(i);
        seen++;
        const corners: number[] = [];
        for (let k = 0; k < 4; k++) {
          let [x, y] = [m.corners[2 * k], m.corners[2 * k + 1]];
          if (hit) {
            const place = (p: Vec3) => (hit.free && f.turn ? spin(p, f.turn) : p);
            const s = SLOTS[hit.slot];
            if (k === 0 && facingCos(pose, place(s.c), place(s.n)) < (v.minCos ?? 0.2)) return;
            const X = place(s.corners[0][(k + hit.rot) % 4]);
            const a = projectPt(cam, f.pose, X);
            const b = projectPt(lens, pose, X);
            if (!a || !b) return;
            [x, y] = [b[0] + x - a[0], b[1] + y - a[1]]; // 読みのずれはそのまま
          }
          corners.push(...bent(x, y));
        }
        let side = 0;
        for (let k = 0; k < 4; k++) side += Math.hypot(corners[2 * k] - corners[(2 * k + 2) % 8], corners[2 * k + 1] - corners[(2 * k + 3) % 8]) / 4;
        kept++;
        markers.push({ id: m.id, corners, side });
      });
      const out = fit.step(f.t, markers, []);
      inliers += out.inliers;
      if (out.status !== "track") lost++;
      refiner.fromNative(f.t, markers, out, cam.cx * 2, cam.cy * 2, fit.cam.f);
    }
    const r = refiner.result(solvedState());
    writeFileSync(`${process.env.LG_OUT}/ref-${process.env.LG_NAME}-${v.label}.json`, JSON.stringify({ moves: r.moves, solved: r.solved }));
    console.log(`${process.env.LG_NAME} ${v.label}: 写ったマーカー ${((100 * kept) / seen).toFixed(1)}%・合ったマーカー ${((100 * inliers) / kept).toFixed(1)}%・合わないフレーム ${((100 * lost) / frames.length).toFixed(1)}%・完成 ${r.solved}・推定 ${r.inferred}`);
  }
});
