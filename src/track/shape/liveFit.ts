// 映像に重ねて描くキューブ（src/ui/fitShow.ts）の元: そのフレームに当てはめたキューブの傾き・場所と、回っている層の角度だけ。
// Swift が 240fps で読んでいる間（タイマーの計測中・?nativelive）は Swift の当てはめを使い（FitShow）、読んでいない間（スクランブル中・Web 版）は
// ライブが検出したマーカーで当てはめる（LiveFitter。描く設定のときだけ Worker で動かす）。追跡・手順には使わない
import { FocalTracker, type PoseFace } from "../../vision/pose";
import { type Camera, type MarkerObs, type Pose, mulRR } from "./fit";
import { type LatticeOut, type LatticeTurn, LatticeTracker, latticeCost } from "./lattice";
import type { LatFrame } from "./latticeWire";

export interface LiveFit {
  t: number;
  width: number; // 当てはめた画像の大きさ（cam と pose はこの画素で）
  height: number;
  f: number; // 焦点距離（画素。真ん中は画像の真ん中）
  pose: Pose;
  turn: LatticeTurn | null;
  held: boolean; // このフレームでは合うマーカーが足りず、前の姿勢のまま
  marks?: MarkerObs[]; // このフレームで読めたマーカー（端末に残す列 fitTape.ts には入れない）
}

// 当てはめ 1 回分の答えから（見失っていれば null）
const fitFrom = (t: number, cam: Camera, out: LatticeOut): LiveFit | null =>
  out.pose && out.status !== "lost"
    ? { t, width: Math.round(cam.cx * 2), height: Math.round(cam.cy * 2), f: cam.f, pose: out.pose, turn: out.turn, held: out.status === "coast" }
    : null;

const HOLD_AFTER = 12; // これだけ（ms）続けて回っていた層だけ残す（1〜2 フレームの見間違いは残さない）
const WORSE = 0.3; // 残した形の、マーカーとのずれの和（latticeCost）がこれより悪ければ残さない
const HOLD_MS = 8000; // ゆっくり回すと、マーカーが読めない間が何秒も続く（1.5 秒では途中で切れた）
const SMALL = Math.PI / 60; // 1/4 回転の倍数からこれ以内なら、残しても消しても同じ形
const NEAR = Math.PI / 12;
const RATE_MS = 600; // 回る速さは直前のこの間から
const SLOWER = 0.5; // 見えない間は、その速さのこの割合で進める（回しながら遅くなる・止まることがある）
const QUARTER = Math.PI / 2;
const wrapQ = (a: number) => a - QUARTER * Math.round(a / QUARTER);

// R の中の、軸のまわりの回り（rotateAxis と同じ向き）と、それを除いた残りの回りの大きさ
function twist(R: number[], axis: number): { angle: number; rest: number } {
  const [c, s] = axis === 0 ? [R[4] + R[8], R[7] - R[5]] : axis === 1 ? [R[0] + R[8], R[2] - R[6]] : [R[0] + R[4], R[3] - R[1]];
  const angle = Math.atan2(s, c);
  const S = mulRR(R, turnR(axis, -angle));
  return { angle, rest: Math.acos(Math.max(-1, Math.min(1, (S[0] + S[4] + S[8] - 1) / 2))) };
}
function turnR(axis: number, a: number): number[] {
  const c = Math.cos(a);
  const s = Math.sin(a);
  return axis === 0 ? [1, 0, 0, 0, c, -s, 0, s, c] : axis === 1 ? [c, 0, s, 0, 1, 0, -s, 0, c] : [c, -s, 0, s, c, 0, 0, 0, 1];
}
const transposed = (R: number[]) => [R[0], R[3], R[6], R[1], R[4], R[7], R[2], R[5], R[8]];

/**
 * 当てはめを順に渡すと、回している途中で層の回転が消えるのを埋めて返す（描くためだけ）。回っている層か残りの層のマーカーが 1 枚も読めなくなると
 * （45° 前後では回っている層の角が張り出して残りの層を隠し、指でも隠れる）、当てはめは「層は回っていない」と答え、線がまっすぐのキューブに跳ぶ:
 * - 傾きはそのまま: 層を直前の半分の速さで回し続け、1/4 回転で止める（そこからは回っていないのと同じ形）
 * - 傾きが層の軸のまわりに跳んだ（残りの層が読めず、キューブごと回ったと見た）: 回りを層の分として描く
 * 残した形が、読めたマーカーに合わなくなったらやめる
 */
export class TurnKeeper {
  private last: LiveFit | null = null; // 最後に返した、回っている層のある当てはめ
  private since = 0; // その層が回り始めた時刻
  private trail: [number, number][] = []; // その層の時刻と角度（直前の RATE_MS）
  private gone = 0; // 当てはめから回転が消えた時刻（0 = 消えていない）
  private whole = false; // 傾きが跳んだ方

  step(fit: LiveFit | null, cost: (f: LiveFit) => number): LiveFit | null {
    if (!fit) return null;
    const p = this.last;
    if (fit.turn) {
      const same = p?.turn!.axis === fit.turn.axis && p.turn!.layer === fit.turn.layer;
      if (!same) this.since = fit.t;
      if (!same || Math.abs(fit.turn.angle - p.turn!.angle) > QUARTER / 2) this.trail = [];
      this.trail = [...this.trail.filter((x) => x[0] > fit.t - RATE_MS), [fit.t, fit.turn.angle]];
      this.gone = 0;
      this.last = fit;
      return fit;
    }
    if (!p) return fit;
    const kept = this.keep(p, fit, cost);
    this.last = kept;
    return kept ?? fit;
  }

  private keep(p: LiveFit, fit: LiveFit, cost: (f: LiveFit) => number): LiveFit | null {
    const { axis, layer, angle } = p.turn!;
    const first = !this.gone;
    if (first) {
      if (p.t - this.since < HOLD_AFTER) return null;
      this.gone = p.t;
    }
    if (fit.t - this.gone > HOLD_MS || Math.abs(wrapQ(angle)) < SMALL) return null;
    const tw = twist(mulRR(transposed(p.pose.R), fit.pose.R), axis);
    if (tw.rest > NEAR) return null;
    if (first) this.whole = Math.abs(tw.angle) > NEAR && Math.abs(wrapQ(tw.angle - angle)) < NEAR;
    else if (!this.whole && Math.abs(tw.angle) > NEAR) return null;
    if (first && !this.whole && Math.abs(tw.angle) > NEAR) return null;
    const kept: LiveFit = this.whole
      ? { ...fit, pose: { R: mulRR(fit.pose.R, turnR(axis, -tw.angle)), t: fit.pose.t }, turn: { axis, layer, angle: tw.angle } }
      : { ...fit, turn: { axis, layer, angle: this.ahead(fit.t) } };
    // 読めたマーカーが、回っているとした形にも同じだけ合うか（まっすぐの方によく合えば、もう回っていない）
    return cost(kept) <= cost(fit) + WORSE ? kept : null;
  }

  // 回転が消える前の速さで進めた角度（次の 1/4 回転の倍数まで）
  private ahead(t: number): number {
    const [t0, a0] = this.trail[0];
    const [t1, a1] = this.trail[this.trail.length - 1];
    const rate = t1 > t0 ? (SLOWER * (a1 - a0)) / (t1 - t0) : 0;
    const to = QUARTER * (rate > 0 ? Math.ceil(a1 / QUARTER) : Math.floor(a1 / QUARTER));
    const a = a1 + rate * (t - t1);
    return rate > 0 ? Math.min(a, to) : Math.max(a, to);
  }
}

/** 当てはめの答えを時刻の順に渡して、描く形にする */
export class FitShow {
  private readonly keeper = new TurnKeeper();
  step(t: number, cam: Camera, out: LatticeOut, markers: MarkerObs[]): LiveFit | null {
    const fit = this.keeper.step(fitFrom(t, cam, out), (f) => latticeCost(cam, f.pose, f.turn, markers, []).cost);
    return fit && { ...fit, marks: markers };
  }
  /** Swift の読み 1 枚から。四角も使った 2 つ目の当てはめ（見えた通りの 3D 用）があればそちら */
  of(fr: LatFrame): LiveFit | null {
    return this.step(fr.t, fr.cam, fr.motion ?? fr.out, fr.markers);
  }
}

const FOCAL_EVERY = 30; // 焦点距離を面から見直す間隔（フレーム。src/track/shape/latticeRead.ts と同じ）

export class LiveFitter {
  private focal = new FocalTracker();
  private tracker: LatticeTracker | null = null;
  private n = 0;
  private readonly show = new FitShow();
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
    return this.show.step(t, tr.cam, tr.step(t, markers, []), markers);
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
