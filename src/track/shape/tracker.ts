// 形の追跡（docs/roadmap.md の「追跡の作り直し」・佑樹さんの設計メモ）: 毎フレーム、そのフレームで読めたもの（ID のマーカー・ID の読めない四角）だけから
// キューブ全体の傾き・場所と、回っている軸・その層の角度を求めて追い続ける。どのステッカーがどこにいるか（形の状態）は、層の角度が 90° の倍数まで
// 進んで止まったときに手として足して決める。前のフレームの答えは探し始めと、同じくらい合う形のどちらを選ぶかにだけ使う。DOM もカメラも知らない
import {
  type Camera,
  DEFAULT_FIT,
  type FitOptions,
  type MarkerObs,
  type Pose,
  type QuadObs,
  type TurnHyp,
  expRot,
  mulRR,
  orthonormal,
  poseFromMarker,
  refineShape,
  rotDiff,
  scanAngle,
  shapeCost,
  turnAngles,
} from "./fit";
import { type ShapeState, type SliceAngles, solvedShape, stickerLayer, turnSlice } from "./model";
import { type SlotEvidence, searchTo, slotEvidence } from "./repair";

export interface ShapeFrame {
  t: number;
  markers: MarkerObs[];
  quads: QuadObs[];
}

// 層を回した手（形の状態に足したもの）
export interface ShapeMove {
  axis: number;
  layer: number; // −1・0・1
  q: number; // 1/4 回転の数（axisQuarter の向き: 軸の正の側から見て時計回りが正）
  start: number; // 回し始め（角度が 0 を出たフレーム）
  end: number; // 回し終わり（角度が 90° の倍数に着いたフレーム）
  inferred?: boolean; // 層の動きは見ていない（形の状態の直しで足した。q = 0 は足した手を取り消した）
}

export interface ShapeOut {
  t: number;
  status: "track" | "coast" | "lost"; // coast = 読めたものが足りず前の形のまま
  pose: Pose | null;
  turn: SliceAngles | null;
  inliers: number;
  outliers: number;
  quadHits: number;
  err: number;
  moves: ShapeMove[]; // このフレームで足した手
  ambiguous: boolean; // 2 番目の形もほとんど同じだけ合った（回したのか全体を回したのか決まらない…）
}

export interface TrackerOptions {
  fit: FitOptions;
  freePenalty: number; // 自由な層 1 つにつき足す（同じだけ合うなら回していない方を選ぶ）
  switchPenalty: number; // 前のフレームと違う層が回っているとしたとき
  scanStep: number; // 回っている層の角度を粗く探す刻み（ラジアン）
  commitTol: number; // 90° の倍数とみなす角度の幅（ラジアン）
  startAngle: number; // 回し始めとみなす角度（ラジアン）
  minInliers: number; // 姿勢を更新するのに要る合ったもの（マーカー 1 枚 = 1、四角 = quadWeight）
  lostMs: number; // これだけ読めなければ見失った
  ambiguousGap: number; // 1 番目と 2 番目の差がこれより小さければ決まらないとみる
  stopRate: number; // 層が止まったとみなす角度の変わり（ラジアン/ms）
  repairFrames: number; // 外れが続いたフレームの数がこれで形の状態を直す
  repairShare: number; // 読めたマーカーのうち外れの割合がこれ以上を「外れ」とみる
  repairDepth: number; // 直すときにさかのぼる手の数
  repairGain: number; // 直した並びが 1 フレームあたりこれだけよく合うときだけ直す
  searchDepth: number; // 置き方から探す回し方の長さの上限（0 = 探さない）
  // ビーム（ShapeBeam）で使う点数: 手 1 つ（回し始め）・回している間の 1 フレームごと・回し始めたのをやめる（回していなかった）
  moveCost: number;
  turnFrameCost: number;
  abandonCost: number;
  sliceCost: number; // 真ん中の層（M・E・S）を回し始めるときに足す（ソルブではまれ。外の層 2 つと全体の回転と見分けにくい）
}
export const DEFAULT_TRACKER: TrackerOptions = {
  fit: DEFAULT_FIT,
  freePenalty: 0.6,
  switchPenalty: 0.8,
  scanStep: Math.PI / 36,
  commitTol: (25 * Math.PI) / 180,
  startAngle: (4 * Math.PI) / 180,
  minInliers: 2,
  lostMs: 400,
  ambiguousGap: 0.5,
  stopRate: 0.004,
  repairFrames: 3,
  repairShare: 0.25,
  repairDepth: 4,
  repairGain: 1.5,
  searchDepth: 4,
  moveCost: 1.5,
  turnFrameCost: 0.05,
  abandonCost: 1,
  sliceCost: 1.5,
};

const emptyOut = (t: number): ShapeOut => ({ t, status: "lost", pose: null, turn: null, inliers: 0, outliers: 0, quadHits: 0, err: 0, moves: [], ambiguous: false });

const HYPS: TurnHyp[] = [0, 1, 2].flatMap((axis) => [-1, 0, 1].map((l) => ({ axis, free: [l] })));
const sameHyp = (a: TurnHyp | null, b: TurnHyp | null) => (!a && !b) || (!!a && !!b && a.axis === b.axis && a.free.join() === b.free.join());
const QUARTER = Math.PI / 2;

export interface Cand {
  hyp: TurnHyp | null;
  th: number[];
  pose: Pose;
  state: ShapeState;
  score: number;
  cost: ReturnType<typeof shapeCost>;
  committed: ShapeMove[];
  seen?: boolean; // 自由な層に合ったマーカーがあった
  trans: number; // ビームの点数: この形に移る分（手を足す・回し始める・やめる）
}

export class ShapeTracker {
  state: ShapeState;
  pose: Pose | null = null;
  hyp: TurnHyp | null = null;
  th: number[] = [];
  private lastSeen = -Infinity;
  private freeSeen = false; // 前のフレームで自由な層に合ったマーカーがあった
  private history: { before: ShapeState; move: ShapeMove }[] = []; // 足した手（直しの土台）
  private log: { move: ShapeMove; prev: ShapeTracker["log"] } | null = null; // 足した手（全部。分けても共有する）
  private recent: { fr: ShapeFrame; pose: Pose }[] = [];
  private badRun = 0;
  repairs = 0;
  private prevPose: { t: number; pose: Pose } | null = null;
  private lastT = Number.NaN;
  private turnStart = Number.NaN; // 今の層が回し始めた時刻
  private prevTh: { t: number; th: number[] } | null = null;
  readonly options: TrackerOptions;
  // 調査用: フレームごとの候補
  debug?: (t: number, cands: { hyp: TurnHyp | null; th: number[]; score: number; inliers: number; outliers: number; quadHits: number; committed: number }[]) => void;

  constructor(
    readonly cam: Camera,
    state: ShapeState = solvedShape(),
    options: Partial<TrackerOptions> = {},
  ) {
    this.state = Int8Array.from(state);
    this.options = { ...DEFAULT_TRACKER, ...options };
  }

  // 見失っているか（次のフレームは 1 枚ずつのマーカーから姿勢を出し直す）
  isLost(t: number): boolean {
    return !this.pose || t - this.lastSeen > this.options.lostMs;
  }

  step(fr: ShapeFrame): ShapeOut {
    if (this.isLost(fr.t)) return this.reacquire(fr);
    const cands = this.candidates(fr);
    cands.sort((a, b) => a.score - b.score);
    const best = cands[0];
    const out = this.take(best ?? null, fr);
    out.ambiguous = !!best && cands.length > 1 && cands[1].score - best.score < this.options.ambiguousGap && !sameHyp(cands[1].hyp, best.hyp);
    return out;
  }

  // 見失った後: 1 枚ずつのマーカーから姿勢を出し直す
  reacquire(fr: ShapeFrame): ShapeOut {
    const out = emptyOut(fr.t);
    this.hyp = null;
    this.th = [];
    const c = this.acquire(fr);
    if (!c) return this.finish(out, fr);
    this.pose = c.pose;
    this.lastSeen = fr.t;
    this.prevPose = null;
    out.status = "track";
    return this.finish(this.fill(out, c), fr);
  }

  // このフレームの形の候補（score = このフレームのずれ + 移る分。greedy の step は score に freePenalty・switchPenalty も足す）
  candidates(fr: ShapeFrame, beam = false): Cand[] {
    const o = this.options;
    const pred = this.predict(fr.t);
    const cands: Cand[] = [];
    // span: 自由な層の角度を th のまわりに ±span 粗く探してから合わせる（0 = 探さない）。fresh: 新しく回し始めた形（自由な層にも残りの層にも
    // 合ったものが要る。続きの形は、層が見えなくなっても角度を持ったまま続ける）
    const add = (hyp: TurnHyp | null, th: number[], state: ShapeState, committed: ShapeMove[], pose0: Pose, span: number, fresh: boolean) => {
      let th0 = th;
      if (hyp && span > 0) th0 = hyp.free.map((_, k) => scanAngle(this.cam, pose0, state, hyp, k, th, fr.markers, fr.quads, th[k], span, o.scanStep, o.fit));
      const r = refineShape(this.cam, pose0, state, hyp, th0, fr.markers, fr.quads, o.fit);
      const turn = turnAngles(hyp, r.th);
      const cost = shapeCost(this.cam, r.pose, state, turn, fr.markers, fr.quads, o.fit);
      let seen = false;
      if (hyp) {
        const inFree = cost.inliers.filter((i) => hyp.free.includes(stickerLayer(state, fr.markers[i].id, hyp.axis))).length;
        const inBody = cost.inliers.length - inFree;
        seen = inFree > 0;
        if (fresh && ((!inFree && !cost.quadHits) || (!inBody && !cost.quadHits))) return;
      }
      let trans: number;
      let score: number;
      if (beam) {
        // ビーム: 手を回し始めたら moveCost、回している間は 1 フレームごとに turnFrameCost、回し始めた層を手にせずに戻したら abandonCost
        if (hyp) trans = fresh ? o.moveCost + (hyp.free.includes(0) ? o.sliceCost : 0) : o.turnFrameCost * hyp.free.length;
        else trans = this.hyp && !committed.length ? o.abandonCost : 0;
        score = cost.cost + trans;
      } else {
        // 前と違う形には switchPenalty（回し終えて 90° の倍数に足した形は前の続きとみる）
        const switched = committed.length ? !!hyp : !sameHyp(hyp, this.hyp);
        trans = (hyp ? o.freePenalty * hyp.free.length : 0) + (switched ? o.switchPenalty : 0);
        score = cost.cost + trans;
      }
      cands.push({ hyp, th: r.th, pose: r.pose, state, score, cost, committed, seen, trans });
    };
    // 1 今の続き（回していなければ回していないまま、回していれば同じ層の続き。層の角度は予測のまわりを広く探し直す: 見えない間に進んだ分）
    add(this.hyp, pred.th, this.state, [], pred.pose, this.hyp ? Math.PI : 0, false);
    if (this.hyp) {
      // 2 回し終えた: 今の角度にいちばん近い 90° の倍数まで足して、回していない形に。層が止まっている（か見えていない）ときだけ
      // （ビームでは止まっていなくても候補にする: 続きと比べて決める）。続けて別の層を回し始めたときのために、足した形から新しく回し始めた形も
      const done = this.commitCandidate(fr.t);
      if (done && (beam || this.slow() || !this.freeSeen)) {
        add(null, [], done.state, done.moves, pred.pose, 0, false);
        for (const h of HYPS) add(h, [0], done.state, done.moves, pred.pose, Math.PI, true);
      }
      // 回していないとしたとき（読み違いで回し始めたと見ていた）
      add(null, [], this.state, [], pred.pose, 0, false);
    }
    // 3 新しく回し始めた（回していないときだけ探す）
    if (!this.hyp) for (const h of HYPS) add(h, [0], this.state, [], pred.pose, Math.PI, true);
    // 合うものが少ない（予測した姿勢から外れた: 速く動かした・持ち替えた）: 1 枚ずつのマーカーから姿勢を出し直した形も（回していないとして）
    const top = cands.reduce<Cand | null>((a, c) => (!a || c.score < a.score ? c : a), null);
    if (fr.markers.length >= 2 && (!top || top.cost.inliers.length < Math.max(o.minInliers, top.cost.outliers.length))) {
      const c = this.acquire(fr);
      const tr = beam ? (this.hyp ? o.abandonCost : 0) : o.switchPenalty;
      if (c) cands.push({ ...c, score: c.cost.cost + tr, trans: tr });
      const done = this.hyp ? this.commitCandidate(fr.t) : null;
      if (done) {
        const d = this.acquire(fr, done.state);
        const tr2 = beam ? 0 : o.switchPenalty;
        if (d) cands.push({ ...d, committed: done.moves, score: d.cost.cost + tr2, trans: tr2 });
      }
    }
    this.debug?.(fr.t, [...cands].sort((a, b) => a.score - b.score).map((c) => ({ hyp: c.hyp, th: c.th, score: c.score, inliers: c.cost.inliers.length, outliers: c.cost.outliers.length, quadHits: c.cost.quadHits, committed: c.committed.length })));
    return cands;
  }

  // 候補が読めたもの（マーカー 1 枚 = 1、四角 = quadWeight）として足りるか
  enough(c: Cand | null): boolean {
    return !!c && c.cost.inliers.length + this.options.fit.quadWeight * c.cost.quadHits >= this.options.minInliers;
  }

  // 候補を採る（足りなければ前の形のまま）
  take(best: Cand | null, fr: ShapeFrame): ShapeOut {
    const o = this.options;
    const out = emptyOut(fr.t);
    if (!best || !this.enough(best)) {
      // 読めたものが足りない: 前の形のまま（姿勢は予測）
      out.status = "coast";
      out.pose = this.pose;
      out.turn = turnAngles(this.hyp, this.th);
      return this.finish(out, fr);
    }
    if (best.committed.length) {
      for (const m of best.committed) {
        this.history.push({ before: this.state, move: m });
        this.log = { move: m, prev: this.log };
      }
      this.state = best.state;
      out.moves = best.committed;
    }
    if (!sameHyp(best.hyp, this.hyp) || best.committed.length) this.turnStart = fr.t;
    const prevHyp = this.hyp;
    const prevTh = [...this.th];
    this.hyp = best.hyp;
    this.th = best.th;
    // 自由な層の角度が回し始めの幅に入っていなければ、まだ回していないとみる（回し始めの時刻を後ろへ）
    if (this.hyp && this.th.every((x) => Math.abs(x) < o.startAngle)) this.turnStart = fr.t;
    this.prevPose = this.pose ? { t: this.lastT, pose: this.pose } : null;
    this.prevTh = this.hyp && sameHyp(prevHyp, this.hyp) && !best.committed.length ? { t: this.lastT, th: prevTh } : null;
    this.freeSeen = !!best.seen;
    this.pose = best.pose;
    this.lastSeen = fr.t;
    out.status = "track";
    this.fill(out, best);
    // 形の状態が合っていない（回していないのに、読めたマーカーの何枚かがいつも外れる）: 直近の手のどこかに見落とした手があったか、
    // 足した手の量・向きが違ったとして、いちばんよく合う並びに直す（読めない区間だけのつじつま合わせ）
    if (o.repairFrames > 0) {
      this.recent.push({ fr, pose: best.pose });
      if (this.recent.length > 3) this.recent.shift();
      const bad = !best.hyp && best.cost.outliers.length >= 2 && best.cost.outliers.length >= o.repairShare * fr.markers.length;
      this.badRun = bad ? this.badRun + 1 : 0;
      if (this.badRun >= o.repairFrames) {
        const fix = this.repair();
        this.badRun = 0;
        if (fix) {
          out.moves = [...out.moves, ...fix];
          for (const m of fix) this.log = { move: m, prev: this.log };
        }
      }
    }
    return this.finish(out, fr);
  }

  // 足した手を全部（古い順）
  allMoves(): ShapeMove[] {
    const out: ShapeMove[] = [];
    for (let l = this.log; l; l = l.prev) out.push(l.move);
    return out.reverse();
  }

  // 同じ形のまま分ける（ビーム）
  clone(): ShapeTracker {
    const c = Object.create(ShapeTracker.prototype) as ShapeTracker;
    Object.assign(c, this);
    c.th = [...this.th];
    c.history = [...this.history];
    c.recent = [...this.recent];
    return c;
  }

  // 直近 repairDepth 手のどこかに手を 1 つ足すか、足した手 1 つを別の量・なしにした並びのうち、直近のフレームにいちばんよく合うもの
  private repair(): ShapeMove[] | null {
    const o = this.options;
    const frames = this.recent.filter((x) => x.fr.markers.length >= 2);
    if (!frames.length) return null;
    const scoreOf = (st: ShapeState) => {
      let c = 0;
      for (const x of frames) {
        const r = refineShape(this.cam, x.pose, st, null, [], x.fr.markers, x.fr.quads, o.fit);
        c += shapeCost(this.cam, r.pose, st, null, x.fr.markers, x.fr.quads, o.fit).cost;
      }
      return c;
    };
    const base = scoreOf(this.state);
    // まず、読めたマーカーがいまどのマスにいるか（置き方）から、最後の形の状態からその置き方に合ういちばん短い回し方を探す
    // （見落とした手が何手か続いていても戻れる）。全部に合う並びがなければ 1 枚ずつ外して（読み違いが 1 枚）
    const ev = this.evidence(frames);
    if (o.searchDepth > 0 && ev.length >= 3) {
      let found = searchTo(this.state, ev, o.searchDepth);
      if (!found)
        for (let k = 0; k < ev.length && !found; k++) found = searchTo(this.state, ev.filter((_, j) => j !== k), o.searchDepth);
      if (found && found.moves.length) {
        const c = scoreOf(found.state);
        if (c <= base - o.repairGain * frames.length) {
          this.state = found.state;
          this.history = [];
          this.repairs++;
          const t = this.lastT;
          return found.moves.map((m) => ({ ...m, start: t, end: t, inferred: true }));
        }
      }
    }
    const n = this.history.length;
    const from = Math.max(0, n - o.repairDepth);
    const replay = (st: ShapeState, i: number) => {
      for (let j = i; j < n; j++) {
        const m = this.history[j].move;
        st = turnSlice(st, m.axis, m.layer, m.q);
      }
      return st;
    };
    let best: { cost: number; state: ShapeState; hist: { before: ShapeState; move: ShapeMove }[]; added: ShapeMove[] } | null = null;
    const t = this.lastT;
    for (let i = from; i <= n; i++) {
      const before = i < n ? this.history[i].before : this.state;
      const at = i < n ? this.history[i].move.start : t;
      // i の前に 1 手足す
      for (let axis = 0; axis < 3; axis++)
        for (let layer = -1; layer <= 1; layer++)
          for (const q of [1, 2, -1]) {
            const mv: ShapeMove = { axis, layer, q, start: at, end: at, inferred: true };
            const st = replay(turnSlice(before, axis, layer, q), i);
            const c = scoreOf(st);
            if (!best || c < best.cost) best = { cost: c, state: st, hist: [], added: [mv] };
          }
      // i の手を別の量・なしに
      if (i < n) {
        const m = this.history[i].move;
        for (const q of [0, 1, 2, -1]) {
          if (q === m.q) continue;
          const st = replay(q ? turnSlice(before, m.axis, m.layer, q) : before, i + 1);
          const c = scoreOf(st);
          const mv: ShapeMove = { ...m, q, inferred: true };
          if (!best || c < best.cost) best = { cost: c, state: st, hist: [], added: q ? [mv] : [] };
        }
      }
    }
    if (!best || best.cost > base - o.repairGain * frames.length) return null;
    this.state = best.state;
    // 直した後の並びは、ここから先の直しの土台にしない（同じ所を何度も入れ替えない）
    this.history = [];
    this.repairs++;
    return best.added.length ? best.added : [{ axis: 0, layer: 0, q: 0, start: t, end: t, inferred: true }];
  }

  // 直近のフレームの置き方をまとめる（同じ ID が別のマスに読めたフレームがあれば入れない）
  private evidence(frames: { fr: ShapeFrame; pose: Pose }[]): SlotEvidence[] {
    const by = new Map<number, SlotEvidence | null>();
    for (const x of frames)
      for (const e of slotEvidence(this.cam, x.pose, x.fr.markers)) {
        const p = by.get(e.id);
        if (p === undefined) by.set(e.id, e);
        else if (p && p.slot !== e.slot) by.set(e.id, null);
      }
    const out = [...by.values()].filter((e): e is SlotEvidence => !!e);
    const slots = new Map<number, number>();
    for (const e of out) slots.set(e.slot, (slots.get(e.slot) ?? 0) + 1);
    return out.filter((e) => slots.get(e.slot) === 1);
  }

  private fill(out: ShapeOut, c: Cand): ShapeOut {
    out.pose = c.pose;
    out.turn = turnAngles(c.hyp, c.th);
    out.inliers = c.cost.inliers.length;
    out.outliers = c.cost.outliers.length;
    out.quadHits = c.cost.quadHits;
    out.err = c.cost.err;
    return out;
  }

  private finish(out: ShapeOut, fr: ShapeFrame): ShapeOut {
    this.lastT = fr.t;
    return out;
  }

  // 自由な層が止まっている（前のフレームからの角度の変わりが小さい）
  private slow(): boolean {
    if (!this.prevTh || this.prevTh.th.length !== this.th.length) return true;
    const dt = this.lastT - this.prevTh.t;
    if (!(dt > 0)) return true;
    return this.th.every((x, k) => Math.abs(x - this.prevTh!.th[k]) / dt < this.options.stopRate);
  }

  // 自由な層の角度を、いちばん近い 90° の倍数に丸めて手にする（幅に入っていなければ null）
  private commitCandidate(t: number): { state: ShapeState; moves: ShapeMove[] } | null {
    if (!this.hyp) return null;
    let state = this.state;
    const moves: ShapeMove[] = [];
    for (let k = 0; k < this.hyp.free.length; k++) {
      const th = this.th[k];
      const n = Math.round(th / QUARTER);
      if (!n || Math.abs(th - n * QUARTER) > this.options.commitTol) return null;
      // 右手の角度 θ = −q·90°（axisQuarter は軸の正の側から見て時計回り）
      const q4 = (((-n) % 4) + 4) % 4;
      if (!q4) continue; // 1 周回した
      const q = q4 === 3 ? -1 : q4;
      state = turnSlice(state, this.hyp.axis, this.hyp.free[k], q);
      moves.push({ axis: this.hyp.axis, layer: this.hyp.free[k], q, start: this.turnStart, end: t });
    }
    return { state, moves };
  }

  // 次のフレームの姿勢と角度の予測（前の 2 フレームの動きをそのまま続ける）
  private predict(t: number): { pose: Pose; th: number[] } {
    const pose = this.pose!;
    let th = [...this.th];
    // 層の角度は、前のフレームでその層が見えていたときだけ動きを続ける（見えない間は止めておき、見えたら広く探し直す）
    if (this.prevTh && this.hyp && this.freeSeen && this.prevTh.th.length === th.length) {
      const dt = this.lastT - this.prevTh.t;
      if (dt > 0 && dt < 100) th = th.map((x, k) => x + ((x - this.prevTh!.th[k]) * (t - this.lastT)) / dt);
    }
    if (!this.prevPose) return { pose, th };
    const dt = this.lastT - this.prevPose.t;
    if (!(dt > 0 && dt < 100)) return { pose, th };
    const k = (t - this.lastT) / dt;
    // 回転の差を回転ベクトルにして k 倍
    const dR = mulRR(pose.R, transpose(this.prevPose.pose.R));
    const w = logRot(dR).map((x) => x * k);
    const R = orthonormal(mulRR(expRot(w), pose.R));
    const tt = pose.t.map((x, i) => x + (x - this.prevPose!.pose.t[i]) * k) as [number, number, number];
    return { pose: { R, t: tt }, th };
  }

  // 見失った後: 1 枚ずつのマーカーから出した姿勢を当てはめ直し、いちばん多くが合うもの
  private acquire(fr: ShapeFrame, state: ShapeState = this.state): Cand | null {
    const o = this.options;
    let best: Cand | null = null;
    for (const m of fr.markers) {
      const p0 = poseFromMarker(this.cam, state, m);
      if (!p0) continue;
      if (best && best.cost.outliers.length === 0) break;
      const r = refineShape(this.cam, p0, state, null, [], fr.markers, fr.quads, o.fit);
      const cost = shapeCost(this.cam, r.pose, state, null, fr.markers, fr.quads, o.fit);
      if (!best || cost.cost < best.cost.cost) best = { hyp: null, th: [], pose: r.pose, state, score: cost.cost, cost, committed: [], trans: 0 };
    }
    if (!best || best.cost.inliers.length < o.minInliers) return null;
    return best;
  }
}

function transpose(R: number[]): number[] {
  return [R[0], R[3], R[6], R[1], R[4], R[7], R[2], R[5], R[8]];
}
function logRot(R: number[]): number[] {
  const cos = Math.min(1, Math.max(-1, (R[0] + R[4] + R[8] - 1) / 2));
  const th = Math.acos(cos);
  if (th < 1e-9) return [0, 0, 0];
  const k = th / (2 * Math.sin(th));
  return [(R[7] - R[5]) * k, (R[2] - R[6]) * k, (R[3] - R[1]) * k];
}
export { rotDiff };

// 形の追跡のビーム: 形の状態・回っている層の違う追跡を width 本まで並べて持ち、フレームごとのずれ（読めたもの全部の打ち切ったずれ）と
// 手・回し始め・やめるの点数の合計がいちばん小さい並びを選ぶ。1 フレームでは決まらない（速い手で回った層が 1〜2 枚にしか写らない）ときも、
// 後のフレームで合う方が勝つ。読み違いが同じ場所で続いても、回した手 1 つより安く済むなら外れのまま
export interface BeamOptions {
  width: number; // 持つ追跡の数
  perParent: number; // 1 本から次のフレームへ残す候補の数
}
export const DEFAULT_BEAM: BeamOptions = { width: 8, perParent: 4 };

const keyOf = (tr: ShapeTracker) => `${tr.state.join(",")}|${tr.hyp ? `${tr.hyp.axis}${tr.hyp.free.join("")}` : "-"}`;

export class ShapeBeam {
  tracks: { tr: ShapeTracker; acc: number; out: ShapeOut }[];
  readonly beam: BeamOptions;
  constructor(cam: Camera, state: ShapeState = solvedShape(), options: Partial<TrackerOptions> = {}, beam: Partial<BeamOptions> = {}) {
    // ビームでは決まった直し（repair）は使わない（並べた追跡で決める）
    const tr = new ShapeTracker(cam, state, { repairFrames: 0, ...options });
    this.tracks = [{ tr, acc: 0, out: emptyOut(-Infinity) }];
    this.beam = { ...DEFAULT_BEAM, ...beam };
  }

  get best(): ShapeTracker {
    return this.tracks[0].tr;
  }

  step(fr: ShapeFrame): ShapeOut {
    const next: { tr: ShapeTracker; acc: number; out: ShapeOut }[] = [];
    for (const { tr, acc } of this.tracks) {
      if (tr.isLost(fr.t)) {
        const c = tr.clone();
        const out = c.reacquire(fr);
        next.push({ tr: c, acc: acc + (out.status === "track" ? out.outliers : 0), out });
        continue;
      }
      const cands = tr.candidates(fr, true).sort((a, b) => a.score - b.score);
      if (!cands.length || !tr.enough(cands[0])) {
        const c = tr.clone();
        next.push({ tr: c, acc, out: c.take(null, fr) });
        continue;
      }
      for (const cd of cands.slice(0, this.beam.perParent)) {
        if (!tr.enough(cd)) continue;
        const c = tr.clone();
        next.push({ tr: c, acc: acc + cd.score, out: c.take(cd, fr) });
      }
    }
    next.sort((a, b) => a.acc - b.acc);
    const seen = new Set<string>();
    this.tracks = [];
    for (const x of next) {
      const k = keyOf(x.tr);
      if (seen.has(k)) continue;
      seen.add(k);
      this.tracks.push(x);
      if (this.tracks.length >= this.beam.width) break;
    }
    // 点数を小さく保つ
    const base = this.tracks[0].acc;
    for (const x of this.tracks) x.acc -= base;
    const out = { ...this.tracks[0].out };
    out.ambiguous = this.tracks.length > 1 && this.tracks[1].acc < this.tracks[0].tr.options.ambiguousGap && keyOf(this.tracks[1].tr) !== keyOf(this.tracks[0].tr);
    return out;
  }

  allMoves(): ShapeMove[] {
    return this.best.allMoves();
  }
}
