// キューブ当てはめの入力と答えを Float64 のまま並べる書き方（.lat）。Swift の読み（native/highfps の NativeReader.swift が cvframe://localhost/reads で
// 出すもの・native/detect の LatticeFixtures.swift）と、JS と Swift が同じ答えか照らす材料（tests/debug/nativeLattice.debug.test.ts）で同じ形。
// 全部 Float64・リトルエンディアンで、フレームごとに:
//   入力: t, f, cx, cy, マーカーの数, 四角の数, マーカーごとに (id, side, 四隅 8), 四角ごとに (side, 四隅 8)
//   答え: 状態（0 lost・1 track・2 coast）, 姿勢 R 9・t 3（なければ NaN）, 層 (axis, layer, angle)（なければ NaN）, turnStart,
//         inliers, outliers, quadHits, freeHits, 読み 54（なければ全部 NaN）, 回し終わり (axis, layer, quarters, start, end, cameraAxis)（なければ NaN）
// 回し終わりの欄は、本体が使わないので、Swift の読みでは層の回しの読み（layerPair.ts）の決まった答え 1 つに替えて送る:
//   100 + 軸（新しい軸なら +10）, −側・＋側の角度, その答えの t, (−側の面 + 1) × 10 + ＋側の面 + 1, NaN。
// 答えは 0.15 秒ほど後のフレームに付く（1 フレームに 1 つ）
// ID の読めない四角も渡した 2 つ目の当てはめ（見えた通りの 3D だけに使う: RefineInput.latticeQuads）の答えは、すぐ後ろに f = −1・マーカーと
// 四角の数 0 のフレームとして続ける（読むと前のフレームの motion になる）
import type { Vec3 } from "../../cube/model";
import type { Camera, MarkerObs, QuadObs } from "./fit";
import { type LatticeOut, cameraSlots } from "./lattice";
import type { PairStep } from "./layerPair";

export interface LatFrame {
  t: number;
  cam: Camera;
  markers: MarkerObs[];
  quads: QuadObs[];
  out: LatticeOut;
  motion?: LatticeOut; // 2 つ目の当てはめ（四角あり）の答え
  pair?: PairStep; // 層の回しの読み（このフレームより前のもの）
}

export const OUT_LEN = 81;

// motions: 2 つ目の当てはめの答え・pairs: 層の回しの読み（どちらもフレームごと。なければ省く）
export function encodeLat(frames: { t: number; cam: Camera; markers: MarkerObs[]; quads: QuadObs[] }[], outs: LatticeOut[], motions?: (LatticeOut | null)[], pairs?: (PairStep | undefined)[]): Float64Array {
  const v: number[] = [];
  const put = (o: LatticeOut) => {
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
  };
  frames.forEach((fr, i) => {
    v.push(fr.t, fr.cam.f, fr.cam.cx, fr.cam.cy, fr.markers.length, fr.quads.length);
    for (const m of fr.markers) v.push(m.id, m.side, ...m.corners);
    for (const q of fr.quads) v.push(q.side, ...q.corners);
    put(outs[i]);
    const p = pairs?.[i];
    if (p) v.splice(-6, 6, 100 + p.axis + (p.fresh ? 10 : 0), ...p.a, p.t, (p.faces[0] + 1) * 10 + p.faces[1] + 1, Number.NaN);
    const mo = motions?.[i];
    if (mo) {
      v.push(fr.t, -1, fr.cam.cx, fr.cam.cy, 0, 0);
      put(mo);
    }
  });
  return Float64Array.from(v);
}

/**
 * 並んだ読みを画像の上で時計回りに q × 90° 回す（d を書き換える）。Swift の読みはいつも縦持ちの向きなので、横持ちのときに映像と同じ向きへ
 * （src/native/nativeReads.ts）。回すのはマーカーの四隅・画像の真ん中・姿勢・カメラから見たマスの並び・回し終わりのカメラから見た軸。
 * 層の軸と角度はキューブの側なので変わらない。中心は cam の cx・cy（四隅も同じ中心で回し、当てはめとのずれを変えない）
 */
export function turnLat(d: Float64Array, q: number): Float64Array {
  q = ((q % 4) + 4) % 4;
  if (!q) return d;
  // 真ん中からの (x, y)（y は下）を時計回りに
  const rot = (x: number, y: number): [number, number] => (q === 1 ? [-y, x] : q === 2 ? [-x, -y] : [y, -x]);
  let i = 0;
  while (i + 6 <= d.length) {
    const cx = d[i + 2];
    const cy = d[i + 3];
    const [nx, ny] = q === 2 ? [cx, cy] : [cy, cx];
    const nm = d[i + 4];
    const nq = d[i + 5];
    if (i + 6 + nm * 10 + nq * 9 + OUT_LEN > d.length) break; // 途中で切れた読みは decodeLat が知らせる
    d[i + 2] = nx;
    d[i + 3] = ny;
    i += 6;
    const corners = (at: number) => {
      for (let k = at; k < at + 8; k += 2) {
        const [x, y] = rot(d[k] - cx, d[k + 1] - cy);
        d[k] = nx + x;
        d[k + 1] = ny + y;
      }
    };
    for (let k = 0; k < nm; k++, i += 10) corners(i + 2);
    for (let k = 0; k < nq; k++, i += 9) corners(i + 1);
    const o = d.subarray(i, i + OUT_LEN);
    i += OUT_LEN;
    if (Number.isNaN(o[1])) continue;
    const pose = () => ({ R: Array.from(o.subarray(1, 10)), t: Array.from(o.subarray(10, 13)) as Vec3 });
    const before = cameraSlots(pose());
    for (let c = 0; c < 3; c++) [o[1 + c], o[4 + c]] = rot(o[1 + c], o[4 + c]);
    [o[10], o[11]] = rot(o[10], o[11]);
    if (!Number.isNaN(o[21])) {
      const after = cameraSlots(pose());
      const sight = o.slice(21, 75);
      for (let s = 0; s < 54; s++) o[21 + after[s]] = sight[before[s]];
    }
    // カメラから見た軸は 1 = 右・2 = 上・3 = 手前（符号つき）
    const a = Math.abs(o[80]);
    if (a === 1 || a === 2) {
      const [x, y] = rot(a === 1 ? Math.sign(o[80]) : 0, a === 2 ? -Math.sign(o[80]) : 0);
      o[80] = Math.abs(x) > 0.5 ? Math.sign(x) : -2 * Math.sign(y);
    }
  }
  return d;
}

/** 読む。shiftMs: 時刻（t・turnStart・回し終わりの start・end・層の回しの読みの t）に足す（Swift の撮影時刻 → アプリの時間軸） */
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
    let pair: PairStep | undefined;
    if (o[75] >= 100) {
      const fresh = o[75] >= 110;
      pair = { t: o[78] + shiftMs, axis: o[75] - (fresh ? 110 : 100), a: [o[76], o[77]], fresh, faces: [Math.floor(o[79] / 10) - 1, (o[79] % 10) - 1] };
    } else if (!Number.isNaN(o[75])) out.ended = { axis: o[75], layer: o[76], quarters: o[77], start: o[78] + shiftMs, end: o[79] + shiftMs, cameraAxis: o[80] };
    // 2 つ目の当てはめ（四角あり）の答え: 前のフレームのもの
    if (cam.f < 0) {
      if (frames.length) frames[frames.length - 1].motion = out;
      continue;
    }
    frames.push({ t, cam, markers, quads, out, ...(pair ? { pair } : {}) });
  }
  return frames;
}
