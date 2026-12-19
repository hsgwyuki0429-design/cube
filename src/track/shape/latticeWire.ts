// キューブ当てはめの入力と答えを Float64 のまま並べる書き方（.lat）。Swift の読み（native/highfps の NativeReader.swift が cvframe://localhost/reads で
// 出すもの・native/detect の LatticeFixtures.swift）と、JS と Swift が同じ答えか照らす材料（tests/debug/nativeLattice.debug.test.ts）で同じ形。
// 全部 Float64・リトルエンディアンで、フレームごとに:
//   入力: t, f, cx, cy, マーカーの数, 四角の数, マーカーごとに (id, side, 四隅 8), 四角ごとに (side, 四隅 8)
//   答え: 状態（0 lost・1 track・2 coast）, 姿勢 R 9・t 3（なければ NaN）, 層 (axis, layer, angle)（なければ NaN）, turnStart,
//         inliers, outliers, quadHits, freeHits, 読み 54（なければ全部 NaN）, 回し終わり (axis, layer, quarters, start, end, cameraAxis)（なければ NaN）
import type { Vec3 } from "../../cube/model";
import type { Camera, MarkerObs, QuadObs } from "./fit";
import type { LatticeOut } from "./lattice";

export interface LatFrame {
  t: number;
  cam: Camera;
  markers: MarkerObs[];
  quads: QuadObs[];
  out: LatticeOut;
}

export const OUT_LEN = 81;

export function encodeLat(frames: { t: number; cam: Camera; markers: MarkerObs[]; quads: QuadObs[] }[], outs: LatticeOut[]): Float64Array {
  const v: number[] = [];
  frames.forEach((fr, i) => {
    v.push(fr.t, fr.cam.f, fr.cam.cx, fr.cam.cy, fr.markers.length, fr.quads.length);
    for (const m of fr.markers) v.push(m.id, m.side, ...m.corners);
    for (const q of fr.quads) v.push(q.side, ...q.corners);
    const o = outs[i];
    v.push(o.status === "lost" ? 0 : o.status === "track" ? 1 : 2);
    if (o.pose) v.push(...o.pose.R, ...o.pose.t);
    else for (let k = 0; k < 12; k++) v.push(Number.NaN);
    if (o.turn) v.push(o.turn.axis, o.turn.layer, o.turn.angle);
    else v.push(Number.NaN, Number.NaN, Number.NaN);
    v.push(o.turnStart, o.inliers, o.outliers, o.quadHits, o.freeHits);
    if (o.sight) v.push(...o.sight);
    else for (let k = 0; k < 54; k++) v.push(Number.NaN);
    const e = o.ended;
    if (e) v.push(e.axis, e.layer, e.quarters, e.start, e.end, e.cameraAxis);
    else for (let k = 0; k < 6; k++) v.push(Number.NaN);
  });
  return Float64Array.from(v);
}

/** 読む。shiftMs: 時刻（t・turnStart・回し終わりの start・end）に足す（Swift の撮影時刻 → アプリの時間軸） */
export function decodeLat(d: Float64Array, shiftMs = 0): LatFrame[] {
  const frames: LatFrame[] = [];
  let i = 0;
  while (i + 6 <= d.length) {
    const t = d[i] + shiftMs;
    const cam = { f: d[i + 1], cx: d[i + 2], cy: d[i + 3] };
    const nm = d[i + 4];
    const nq = d[i + 5];
    i += 6;
    if (i + nm * 10 + nq * 9 + OUT_LEN > d.length) throw new Error(`読みが途中で切れています（${frames.length} フレーム目）`);
    const markers: MarkerObs[] = [];
    for (let k = 0; k < nm; k++, i += 10) markers.push({ id: d[i], side: d[i + 1], corners: Array.from(d.subarray(i + 2, i + 10)) });
    const quads: QuadObs[] = [];
    for (let k = 0; k < nq; k++, i += 9) quads.push({ side: d[i], corners: Array.from(d.subarray(i + 1, i + 9)) });
    const o = d.subarray(i, i + OUT_LEN);
    i += OUT_LEN;
    const status = o[0] === 0 ? "lost" : o[0] === 1 ? "track" : "coast";
    const pose = Number.isNaN(o[1]) ? null : { R: Array.from(o.subarray(1, 10)), t: Array.from(o.subarray(10, 13)) as Vec3 };
    const turn = Number.isNaN(o[13]) ? null : { axis: o[13], layer: o[14], angle: o[15] };
    const sight = Number.isNaN(o[21]) ? null : Int16Array.from(o.subarray(21, 75));
    const out: LatticeOut = { t, status, pose, turn, turnStart: o[16] + shiftMs, inliers: o[17], outliers: o[18], quadHits: o[19], freeHits: o[20], sight };
    if (!Number.isNaN(o[75])) out.ended = { axis: o[75], layer: o[76], quarters: o[77], start: o[78] + shiftMs, end: o[79] + shiftMs, cameraAxis: o[80] };
    frames.push({ t, cam, markers, quads, out });
  }
  return frames;
}
