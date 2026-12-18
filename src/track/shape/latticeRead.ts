// 格子の追跡の読みを今の認識の結果（FrameResult）に足す（精密解析の切り替え RefineInput.lattice。佑樹さんの決め 12/18: 3D の当てはめは
// 「読み」にして、手順は今の解き直しで決める）。今の認識が面に置けなかった ID を、格子の追跡が当てたカメラから見たマスに足す。
// 格子の向きのそろえ方（どの面を「正面」と呼ぶか）は今の認識と違うことがあるので、両方にある ID がいちばん多く同じマスになる
// 全体の向き（24 通り）に読みを回してから足す。今の認識と食い違う読みは足さない（今の認識を変えない）
import { ARUCO_REFS } from "../../aruco/palette";
import { QuadDetector } from "../../aruco/quadDetect";
import { ORIENTATIONS, apply, faceletAt, faceletGeometry } from "../../cube/model";
import type { DetectedFace, FrameResult } from "../../vision/pipeline";
import { FocalTracker } from "../../vision/pose";
import { type Camera, type Pose, projectPt } from "./fit";
import { LatticeTracker, type LatticeOut, SLOTS, cameraSlots } from "./lattice";

// PERM[q][c]: カメラから見たマス c を、カメラの座標で全体の向き q だけ回した先
const PERM: Uint8Array[] = ORIENTATIONS.map((Q) =>
  Uint8Array.from({ length: 54 }, (_, c) => {
    const g = faceletGeometry(c);
    return faceletAt(apply(Q, g.pos), apply(Q, g.normal));
  }),
);

export interface LatticeReadStats {
  frames: number;
  added: number; // 足した ID
  newFaces: number; // 足した面
  rotated: number; // 読みを回してそろえたフレーム
  conflicts: number; // 今の認識と食い違って足さなかった ID
}

export class LatticeReader {
  readonly det = new QuadDetector("unique54", { unread: true });
  readonly focal = new FocalTracker();
  readonly cam: Camera;
  readonly tracker: LatticeTracker;
  readonly stats: LatticeReadStats = { frames: 0, added: 0, newFaces: 0, rotated: 0, conflicts: 0 };
  last: LatticeOut | null = null;
  private n = 0;
  constructor(width: number, height: number) {
    this.cam = { f: 0.85 * Math.max(width, height), cx: width / 2, cy: height / 2 };
    this.tracker = new LatticeTracker(this.cam);
  }

  // img: RGBA。r: 今の認識の結果（書き換えたものを返す）
  read(img: { data: Uint8ClampedArray | Uint8Array; width: number; height: number }, t: number, r: FrameResult): FrameResult {
    // 焦点距離は今の認識の面から（30 フレームに 1 回）
    if (this.n++ % 30 === 0 && r.faces.length) {
      this.focal.estimate(r.faces, img.width, img.height);
      this.cam.f = this.focal.focal;
    }
    const markers = this.det.detect(img);
    const quads = this.det.unread.map((u) => ({ corners: u.corners, side: u.side }));
    const out = this.tracker.step(t, markers, quads);
    this.last = out;
    this.stats.frames++;
    if (!out.sight || !out.pose) return r;
    return mergeSight(r, out.sight, out.pose, this.cam, this.stats);
  }
}

export function mergeSight(r: FrameResult, sight: Int16Array, pose: Pose, cam: Camera, stats?: LatticeReadStats): FrameResult {
  // 今の認識の置き方
  const cur = new Map<number, number>();
  for (const f of r.faces) f.ids?.forEach((id, cell) => id >= 0 && f.valid[cell] && cur.set(id, f.slot * 9 + cell));
  let bq = 0;
  let bn = -1;
  for (let q = 0; q < 24; q++) {
    let n = 0;
    for (let c = 0; c < 54; c++) if (sight[c] >= 0 && cur.get(sight[c]) === PERM[q][c]) n++;
    if (n > bn || (n === bn && q === 0)) {
      bn = n;
      bq = q;
    }
  }
  if (bq !== 0 && stats) stats.rotated++;
  const P = PERM[bq];
  const faces: DetectedFace[] = r.faces.map((f) => ({ ...f, ids: f.ids ? [...f.ids] : new Array(9).fill(-1), labs: [...f.labs], valid: [...f.valid], weight: [...f.weight], masked: [...f.masked], spread: [...f.spread] }));
  const at = new Map<number, DetectedFace>(faces.map((f) => [f.slot, f]));
  const camSlots = cameraSlots(pose);
  for (let c = 0; c < 54; c++) {
    const id = sight[c];
    if (id < 0) continue;
    const to = P[c];
    if (cur.has(id)) {
      if (cur.get(id) !== to && stats) stats.conflicts++;
      continue;
    }
    const slot = Math.floor(to / 9);
    const cell = to % 9;
    if (slot > 4) continue; // 背面はカメラの面にない
    let f = at.get(slot);
    if (!f) {
      const H = faceHomography(cam, pose, camSlots, P, slot);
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
  return { ...r, faces };
}

// カメラの面 slot の格子（列・行 0〜3）→ 画像の射影変換。角のマス 4 つの真ん中を写して決める
function faceHomography(cam: Camera, pose: Pose, camSlots: Uint8Array, P: Uint8Array, slot: number): number[] | null {
  // 格子のマス s → カメラのマス P[camSlots[s]]
  const src: number[][] = [];
  const dst: number[][] = [];
  for (const cell of [0, 2, 6, 8]) {
    const target = slot * 9 + cell;
    const s = SLOTS.findIndex((_, k) => P[camSlots[k]] === target);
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
