// 格子の追跡の読みを今の認識の結果（FrameResult）に足す（精密解析の切り替え RefineInput.lattice。佑樹さんの決め 12/18: 3D の当てはめは
// 「読み」にして、手順は今の解き直しで決める）。今の認識が面に置けなかった ID を、格子の追跡が当てたカメラから見たマスに足す。
// 格子の向きのそろえ方（どの面を「正面」と呼ぶか）は今の認識と違うことがあるので、両方にある ID がいちばん多く同じマスになる
// 全体の向き（24 通り）に読みを回してから足す。今の認識と食い違う読みは足さない（今の認識を変えない）
import { ARUCO_REFS } from "../../aruco/palette";
import { QuadDetector } from "../../aruco/quadDetect";
import { ORIENTATIONS, apply, faceletAt } from "../../cube/model";
import type { DetectedFace, FrameResult } from "../../vision/pipeline";
import { FocalTracker, type PoseFace } from "../../vision/pose";
import { type Camera, type MarkerObs, type Pose, type QuadObs, projectPt } from "./fit";
import { LatticeTracker, type LatticeOut, SLOTS, cameraSlots } from "./lattice";
import type { LatticeFrame } from "./latticeMotion";

// MAP[o][s]: 格子のマス s を、全体の向き o（ORIENTATIONS）でカメラから見たマス（デコーダのカメラフレームの facelet 番号）にしたもの
const MAP: Uint8Array[] = ORIENTATIONS.map((Q) => Uint8Array.from(SLOTS, (sl) => faceletAt(apply(Q, sl.pos), apply(Q, sl.n))));
// 画像処理の向きの姿勢 → デコーダのカメラフレーム（y 上・z 手前）の回転
const camRot = (R: number[]) => [R[0], R[1], R[2], -R[3], -R[4], -R[5], -R[6], -R[7], -R[8]];
function nearestOrientation(R: number[]): number {
  const M = camRot(R);
  let best = 0;
  let bt = -Infinity;
  ORIENTATIONS.forEach((Q, i) => {
    let tr = 0;
    for (let k = 0; k < 9; k++) tr += Q[k] * M[k];
    if (tr > bt) {
      bt = tr;
      best = i;
    }
  });
  return best;
}
function angleBetween(a: number[], b: number[]): number {
  let tr = 0;
  for (let k = 0; k < 9; k++) tr += a[k] * b[k];
  return Math.acos(Math.max(-1, Math.min(1, (tr - 1) / 2)));
}
// 今の認識と ID でそろえられないフレームで、前にそろえた向きを使い続ける姿勢の変わりの上限
const KEEP_ANGLE = (40 * Math.PI) / 180;

export interface LatticeReadStats {
  frames: number;
  added: number; // 足した ID
  newFaces: number; // 足した面
  rotated: number; // 読みを回してそろえたフレーム
  conflicts: number; // 今の認識と食い違って足さなかった ID
  skipped: number; // 格子に合わないマーカーが多くて足さなかったフレーム
}

export class LatticeReader {
  readonly det = new QuadDetector("unique54", { unread: true });
  readonly focal = new FocalTracker();
  readonly cam: Camera;
  readonly tracker: LatticeTracker;
  readonly stats: LatticeReadStats = { frames: 0, added: 0, newFaces: 0, rotated: 0, conflicts: 0, skipped: 0 };
  last: LatticeOut | null = null;
  lastMarkers: MarkerObs[] = [];
  readonly log: LatticeFrame[] = []; // 見えた通りの 3D 再生の材料（latticeMotion.ts）
  // ID の読めない四角も渡した当てはめ（RefineInput.latticeQuads）: 見えた通りの 3D の材料だけに使う（読みは四角なしの tracker のまま）
  private motion: LatticeTracker | null = null;
  lastMotion: LatticeOut | null = null;
  readonly motionLog: LatticeFrame[] = [];
  private n = 0;
  private lastO: { o: number; R: number[] } | null = null;
  constructor(width: number, height: number) {
    this.cam = { f: 0.85 * Math.max(width, height), cx: width / 2, cy: height / 2 };
    this.tracker = new LatticeTracker(this.cam);
  }

  // img: RGBA。r: 今の認識の結果（書き換えたものを返す）。markers: 今の認識が検出したマーカー（渡せば検出し直さない。ID なしの四角は使わない）
  // focalFaces: r に面がないとき、焦点距離を決める面を作る（精密解析の当てはめだけ: RefineInput.lattice = "only"。30 フレームに 1 回だけ呼ぶ）
  // givenQuads: given と一緒に渡す ID の読めない四角（RefineInput.latticeQuads）
  read(img: { data: Uint8ClampedArray | Uint8Array; width: number; height: number }, t: number, r: FrameResult, given?: MarkerObs[], focalFaces?: () => PoseFace[], givenQuads?: QuadObs[]): FrameResult {
    // 焦点距離は今の認識の面から（30 フレームに 1 回）
    if (this.n++ % 30 === 0) {
      const faces: PoseFace[] = r.faces.length ? r.faces : (focalFaces?.() ?? []);
      if (faces.length) {
        this.focal.estimate(faces, img.width, img.height);
        this.cam.f = this.focal.focal;
      }
    }
    const markers = given ?? this.det.detect(img);
    const quads = given ? (givenQuads ?? []) : this.det.unread.map((u) => ({ corners: u.corners, side: u.side }));
    return this.use(t, r, markers, this.tracker.step(t, markers, quads));
  }

  // 見えた通りの 3D の材料だけの当てはめ（四角も渡す）を 1 フレーム進める。焦点距離は読みの当てはめと同じ（cam を共有）
  stepMotion(t: number, markers: MarkerObs[], quads: QuadObs[]): void {
    this.motion ??= new LatticeTracker(this.cam);
    this.useMotion(t, markers, this.motion.step(t, markers, quads));
  }
  // 2 つ目の当てはめ（四角あり）の答え（Swift が送ったもの・stepMotion）を見えた通りの 3D の材料に
  useMotion(t: number, markers: MarkerObs[], out: LatticeOut): void {
    this.lastMotion = out;
    if (!out.sight || !out.pose) return;
    const snap = cameraSlots(out.pose);
    const sight = new Int16Array(54);
    for (let s = 0; s < 54; s++) sight[s] = out.sight[snap[s]];
    this.motionLog.push({ t, R: out.pose.R, turn: out.turn, sight, pose: out.pose, markers: markers.map((mk) => ({ id: mk.id, corners: mk.corners, side: mk.side })) });
  }

  // 当てはめ済みの結果（out: Swift のキューブ当てはめ native/detect の Lattice.swift が JS と同じ答えで出したもの）を使う。markers: 当てはめに渡したマーカー
  use(t: number, r: FrameResult, markers: MarkerObs[], out: LatticeOut): FrameResult {
    this.last = out;
    this.lastMarkers = markers;
    this.stats.frames++;
    if (!out.sight || !out.pose) return r;
    {
      const snap = cameraSlots(out.pose);
      const sight = new Int16Array(54);
      for (let s = 0; s < 54; s++) sight[s] = out.sight[snap[s]];
      this.log.push({ t, R: out.pose.R, turn: out.turn, sight, pose: out.pose, markers: markers.map((mk) => ({ id: mk.id, corners: mk.corners, side: mk.side })) });
    }
    // 読めたマーカーのうち格子に合わないものが多いフレームは足さない（姿勢か回っている層を取り違えている）
    if (out.outliers > Math.max(1, 0.25 * markers.length)) {
      this.stats.skipped++;
      return r;
    }
    const m = mergeSight(r, out.sight, out.pose, this.cam, this.lastO, this.stats);
    this.lastO = m.keep;
    return m.result;
  }
}

// sight: 格子の追跡がそのフレームで当てた読み（格子のマス s ごとの ID。cameraSlots で並べる前のもの）を pose から作り直す
export interface MergeOptions {
  newFaces: boolean; // 今の認識にない面も足す
  needAlign: boolean; // 今の認識と ID でそろえられたフレームだけ足す
}
export const DEFAULT_MERGE: MergeOptions = { newFaces: true, needAlign: false };

export function mergeSight(r: FrameResult, sightCam: Int16Array, pose: Pose, cam: Camera, keep: { o: number; R: number[] } | null, stats?: LatticeReadStats, mo: MergeOptions = DEFAULT_MERGE): { result: FrameResult; keep: { o: number; R: number[] } | null } {
  // 格子のマスごとの ID（sightCam は cameraSlots の向きで並べたもの）
  const snap = cameraSlots(pose);
  const sight = new Int16Array(54).fill(-1);
  for (let s = 0; s < 54; s++) sight[s] = sightCam[snap[s]];
  // 今の認識の置き方
  const cur = new Map<number, number>();
  for (const f of r.faces) f.ids?.forEach((id, cell) => id >= 0 && f.valid[cell] && cur.set(id, f.slot * 9 + cell));
  // 向き: 今の認識と同じマスになる ID がいちばん多い向き（2 つ以上）。なければ、前にそろえた向き（姿勢があまり変わっていなければ）、
  // それもなければいちばん近い向き
  let bo = -1;
  let bn = 1;
  for (let o = 0; o < 24 && cur.size; o++) {
    let n = 0;
    for (let s = 0; s < 54; s++) if (sight[s] >= 0 && cur.get(sight[s]) === MAP[o][s]) n++;
    if (n > bn || (n === bn && keep && o === keep.o)) {
      bn = n;
      bo = o;
    }
  }
  let next = keep;
  if (bo < 0 && mo.needAlign) return { result: r, keep };
  if (bo >= 0) next = { o: bo, R: pose.R };
  else if (!keep || angleBetween(keep.R, pose.R) > KEEP_ANGLE) next = { o: nearestOrientation(pose.R), R: pose.R };
  const o = next!.o;
  if (o !== nearestOrientation(pose.R) && stats) stats.rotated++;
  const P = MAP[o];
  const faces: DetectedFace[] = r.faces.map((f) => ({ ...f, ids: f.ids ? [...f.ids] : new Array(9).fill(-1), labs: [...f.labs], valid: [...f.valid], weight: [...f.weight], masked: [...f.masked], spread: [...f.spread] }));
  const at = new Map<number, DetectedFace>(faces.map((f) => [f.slot, f]));
  for (let s = 0; s < 54; s++) {
    const id = sight[s];
    if (id < 0) continue;
    const to = P[s];
    if (cur.has(id)) {
      if (cur.get(id) !== to && stats) stats.conflicts++;
      continue;
    }
    const slot = Math.floor(to / 9);
    const cell = to % 9;
    if (slot > 4) continue; // 背面はカメラの面にない
    let f = at.get(slot);
    if (!f && !mo.newFaces) continue;
    if (!f) {
      const H = faceHomography(cam, pose, P, slot);
      if (!H) continue;
      f = { slot, rot: 0, held: true, H, found: 0, labs: Array.from({ length: 9 }, () => [0, 0, 0]), spread: new Array(9).fill(0), valid: new Array(9).fill(false), weight: new Array(9).fill(0), masked: new Array(9).fill(false), ids: new Array(9).fill(-1) } as DetectedFace;
      faces.push(f);
      at.set(slot, f);
      if (stats) stats.newFaces++;
    }
    const ids = f.ids!;
    if (ids[cell] >= 0 || f.valid[cell]) {
      if (stats) stats.conflicts++;
      continue;
    }
    ids[cell] = id;
    f.labs[cell] = [...ARUCO_REFS[Math.floor(id / 9)]] as [number, number, number];
    f.valid[cell] = true;
    f.weight[cell] = 1;
    f.found++;
    if (stats) stats.added++;
  }
  return { result: { ...r, faces }, keep: next };
}

// カメラの面 slot の格子（列・行 0〜3）→ 画像の射影変換。角のマス 4 つの真ん中を写して決める
function faceHomography(cam: Camera, pose: Pose, P: Uint8Array, slot: number): number[] | null {
  // 格子のマス s → カメラのマス P[s]
  const src: number[][] = [];
  const dst: number[][] = [];
  for (const cell of [0, 2, 6, 8]) {
    const target = slot * 9 + cell;
    const s = P.indexOf(target);
    if (s < 0) return null;
    const p = projectPt(cam, pose, SLOTS[s].c);
    if (!p) return null;
    src.push([(cell % 3) + 0.5, Math.floor(cell / 3) + 0.5]);
    dst.push(p);
  }
  const A: number[][] = [];
  const b: number[] = [];
  for (let k = 0; k < 4; k++) {
    const [x, y] = src[k];
    const [u, v] = dst[k];
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]);
    b.push(u);
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y]);
    b.push(v);
  }
  const h = solve8(A, b);
  return h ? [...h, 1] : null;
}

function solve8(A: number[][], b: number[]): number[] | null {
  const n = b.length;
  const M = A.map((r, i) => [...r, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    if (Math.abs(M[p][c]) < 1e-12) return null;
    [M[c], M[p]] = [M[p], M[c]];
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const k = M[r][c] / M[c][c];
      for (let j = c; j <= n; j++) M[r][j] -= k * M[c][j];
    }
  }
  return M.map((r, i) => r[n] / r[i]);
}
