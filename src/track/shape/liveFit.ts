// 映像に重ねて描くキューブ（src/ui/fitShow.ts）の元: そのフレームに当てはめたキューブの傾き・場所と、回っている層の角度だけ。
// Swift が 240fps で読んでいる間（タイマーの計測中・?nativelive）は Swift の当てはめをそのまま使い（fitOf）、読んでいない間（スクランブル中・Web 版）は
// ライブが検出したマーカーで当てはめる（LiveFitter。描く設定のときだけ Worker で動かす）。追跡・手順には使わない
import { FocalTracker, type PoseFace } from "../../vision/pose";
import type { Camera, MarkerObs, Pose } from "./fit";
import { type LatticeOut, type LatticeTurn, LatticeTracker } from "./lattice";
import type { LatFrame } from "./latticeWire";

export interface LiveFit {
  t: number;
  width: number; // 当てはめた画像の大きさ（cam と pose はこの画素で）
  height: number;
  f: number; // 焦点距離（画素。真ん中は画像の真ん中）
  pose: Pose;
  turn: LatticeTurn | null;
  held: boolean; // このフレームでは合うマーカーが足りず、前の姿勢のまま
}

/** 当てはめ 1 回分の答えから（見失っていれば null） */
export const fitFrom = (t: number, cam: Camera, out: LatticeOut): LiveFit | null =>
  out.pose && out.status !== "lost"
    ? { t, width: Math.round(cam.cx * 2), height: Math.round(cam.cy * 2), f: cam.f, pose: out.pose, turn: out.turn, held: out.status === "coast" }
    : null;

/** Swift の読み 1 枚から。四角も使った 2 つ目の当てはめ（見えた通りの 3D 用）があればそちら */
export const fitOf = (fr: LatFrame): LiveFit | null => fitFrom(fr.t, fr.cam, fr.motion ?? fr.out);

const FOCAL_EVERY = 30; // 焦点距離を面から見直す間隔（フレーム。src/track/shape/latticeRead.ts と同じ）

export class LiveFitter {
  private focal = new FocalTracker();
  private tracker: LatticeTracker | null = null;
  private n = 0;
  step(t: number, width: number, height: number, markers: MarkerObs[], faces: PoseFace[]): LiveFit | null {
    let tr = this.tracker;
    if (!tr || tr.cam.cx * 2 !== width || tr.cam.cy * 2 !== height) {
      tr = this.tracker = new LatticeTracker({ f: 0.85 * Math.max(width, height), cx: width / 2, cy: height / 2 });
      this.n = 0;
    }
    if (faces.length && this.n++ % FOCAL_EVERY === 0) {
      this.focal.estimate(faces, width, height);
      tr.cam.f = this.focal.focal;
    }
    return fitFrom(t, tr.cam, tr.step(t, markers, []));
  }
}

const KEEP_MS = 400; // 取っておく当てはめ
const NEAR_MS = 100; // 映っているフレームからこれより離れた当てはめは描かない

/** 届いた当てはめを少し取っておき、映っているフレームの撮影時刻にいちばん近いものを出す */
export class FitTrail {
  private fits: LiveFit[] = [];
  push(fits: LiveFit[]): void {
    this.fits.push(...fits);
    const last = this.fits.at(-1)?.t ?? 0;
    this.fits = this.fits.filter((f) => f.t > last - KEEP_MS && f.t <= last);
  }
  at(t: number): LiveFit | null {
    let best: LiveFit | null = null;
    for (const f of this.fits) if (!best || Math.abs(f.t - t) < Math.abs(best.t - t)) best = f;
    return best && Math.abs(best.t - t) <= NEAR_MS ? best : null;
  }
  clear(): void {
    this.fits = [];
  }
}
