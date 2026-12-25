// 遅らせて流すライブの 3D（src/ui/liveDelay.ts）をなめらかに見せる。遅れの分だけ先が分かっているのを使う（DOM も three.js の描画も知らない:
// tests/liveAhead.test.ts）。
// - 手: いままでは「その手の後の状態を見た時刻」に回し始めていて、回し終わりがいつも 1 手分（190ms）遅れ、続けて回すと溜まって塗り替えに
//   なった。先を見て、その時刻に回し終わるように回し始める。一瞬だけの読み違い（出てすぐ戻る状態）は、先を見て飛ばす。
//   回し始めた後に違う手だと分かったら、回し切ってから飛ぶのでなく、戻してから正しい手を回す
// - 傾き: 読みの向きは 90° ずれることがある。3D の状態と合い、ありえる速さでつながる並びを先まで見て選び、前後でならす（遅れずに震えが消える）
import { Matrix4, Quaternion } from "three";
import { ORIENTATIONS, VIEW, applyMove, inverseMove, moveAmount, statesEqual } from "../cube/model";
import { stickerIds } from "../cube/stickers";
import { type DelayInput, DelayLine, type ShownLog, pathTo } from "./liveDelay";

/** これより短い遅れでは先が足りないので、いままでの見せ方（DelayedShow）を使う（ms） */
export const AHEAD_MIN_DELAY = 250;

export interface AheadOptions {
  leadMs: number; // 先を見る長さ（遅れの長さから、読みが届くまでの時間を引いたものより短く）
  quarterMs: number; // 1/4 回転を見せる長さ（間があるとき）
  halfMs: number;
  minMs: number; // 続けて回すとき・読みが遅れて届いたときの、1 手のいちばん短い長さ
  blipMs: number; // これより短い間だけ出て、つながらない状態は見せない
}
export const DEFAULT_AHEAD: AheadOptions = { leadMs: 200, quarterMs: 120, halfMs: 170, minMs: 60, blipMs: 60 };
const STEP_MS = 8;

/** いま描く 1 枚: state の上で、move を k（0〜1）まで回した絵。jump = 回さずに変わった */
export interface AheadShow {
  state: Uint8Array;
  turn: { move: number; k: number } | null;
  jump: boolean;
  began: boolean; // この 1 枚で turn を回し始めた
  undo: boolean; // この 1 枚で、回していた turn が違う手だと分かり、戻し始めた
}

export class AheadTurns {
  // at = goal の状態になる時刻・back = 違う手と分かって戻している（進み back から 0 へ）
  private turn: { move: number; from: number; to: number; at: number; goal: Uint8Array; back?: number } | null = null;
  private began = false;
  private next: number[] = []; // 同じ時刻に終わる 2 手の、後の手

  constructor(
    private state: Uint8Array,
    private readonly o: AheadOptions = DEFAULT_AHEAD,
  ) {}

  /** t: 見せる時刻（遅らせた後）・at: いままでに分かったことでの、その時刻の状態 */
  step(t: number, at: (t: number) => Uint8Array): AheadShow {
    const o = this.o;
    let jump = false;
    this.began = false;
    if (this.turn && t >= this.turn.to) this.finish();
    const undo = !!this.turn && this.turn.back === undefined && this.check(t, at);
    if (!this.turn && this.next.length) this.begin(this.next.shift()!, t, t + o.minMs, t);
    if (!this.turn) {
      const now = at(t);
      const late = !statesEqual(now, this.state);
      // これからの変わり目（いま違っていれば、いま）
      const change = late ? { t, x: now } : this.change(t, at);
      if (change) {
        const path = this.path(change, t, at);
        if (!path) {
          if (late) {
            this.state = Uint8Array.from(now);
            jump = true;
          }
        } else if (path.moves.length) {
          const len = path.moves.map((m) => (moveAmount(m) === 2 ? o.halfMs : o.quarterMs));
          const all = len.reduce((a, b) => a + b, 0);
          const room = Math.max(path.t - t, o.minMs * path.moves.length);
          if (path.t - t <= all) {
            this.next = path.moves.slice(1);
            const first = (Math.min(all, room) * len[0]) / all;
            this.begin(path.moves[0], t, t + first, path.t);
          }
        }
      }
    }
    return { state: this.state, turn: this.turn && { move: this.turn.move, k: this.k(t) }, jump, began: this.began, undo };
  }

  private k(t: number): number {
    const { from, to, back } = this.turn!;
    const u = Math.min(1, Math.max(0, (t - from) / (to - from)));
    return back === undefined ? u : back * (1 - u);
  }

  private begin(move: number, from: number, to: number, at: number): void {
    this.turn = { move, from, to, at, goal: applyMove(this.state, move) };
    this.began = true;
  }

  // 回している手が、新しく届いた読みと合わなくなり、そのまま回すより戻した方が近ければ、戻し始める
  private check(t: number, at: (t: number) => Uint8Array): boolean {
    const turn = this.turn!;
    const x = at(Math.max(t, turn.at));
    if (statesEqual(x, turn.goal)) return false;
    // 手の時刻がずれただけなら、そのまま回す
    for (let s = t; s <= t + this.o.leadMs; s += STEP_MS) if (statesEqual(at(s), turn.goal)) return false;
    const far = (s: Uint8Array) => (statesEqual(s, x) ? 0 : (pathTo(s, x)?.length ?? 3));
    if (far(this.state) >= far(turn.goal)) return false;
    const k = this.k(t);
    this.turn = { ...turn, from: t, to: t + Math.max(STEP_MS, k * this.o.minMs), back: k };
    this.next = [];
    return true;
  }

  private finish(): void {
    if (this.turn!.back === undefined) this.state = applyMove(this.state, this.turn!.move);
    this.turn = null;
  }

  private change(t: number, at: (t: number) => Uint8Array): { t: number; x: Uint8Array } | null {
    for (let d = STEP_MS; d <= this.o.leadMs; d += STEP_MS) {
      const x = at(t + d);
      if (!statesEqual(x, this.state)) return { t: t + d, x };
    }
    return null;
  }

  // 変わり目の状態への手。つながらない・すぐ変わる状態なら、先の状態へつながるかを見る（一瞬の読み違いを見せない）
  private path(c: { t: number; x: Uint8Array }, t: number, at: (t: number) => Uint8Array): { moves: number[]; t: number } | null {
    const first = pathTo(this.state, c.x);
    const end = t + this.o.leadMs;
    let until = c.t;
    while (until < end && statesEqual(at(until + STEP_MS), c.x)) until += STEP_MS;
    const brief = until < end && until - c.t < this.o.blipMs;
    if (first && !(brief && first.length > 1)) {
      // すぐ元に戻るなら、回さない
      if (brief && statesEqual(at(until + STEP_MS), this.state)) return { moves: [], t: c.t };
      return { moves: first, t: c.t };
    }
    for (let s = until + STEP_MS; s <= end; s += STEP_MS) {
      const x = at(s);
      if (statesEqual(x, this.state)) return { moves: [], t: s };
      const p = pathTo(this.state, x);
      if (p) return { moves: p, t: s };
    }
    return first ? { moves: first, t: c.t } : null;
  }
}

/** 手の進み（0〜1）→ 回す角度の割合。続けて回しても止まって見えないよう、動き出しと止まりはゆるめるだけにする */
export const flowEase = (k: number): number => 0.45 * k + 0.55 * k * k * (3 - 2 * k);

/** 傾きの読み 1 枚: R = キューブ → カメラの回転（どの面がどれかは仮）・marks = 読めたマス [カメラのマス slot * 9 + cell, ID] */
export interface PoseRead {
  t: number;
  R: number[]; // 行優先 3×3（カメラの格子 → カメラ。m.pose.R）
  marks: [number, number][];
}

export interface TapeOptions {
  sigmaMs: number; // ならす幅
  speed: number; // これより速い（°/ms）動きにコスト
  miss: number; // 読めた ID が 1 つ合わないコスト
  skip: number; // 1 枚を読み違いとして使わないコスト
  back: number; // 何枚前までつなぐか
}
export const DEFAULT_TAPE: TapeOptions = { sigmaMs: 40, speed: 0.5, miss: 1, skip: 0.5, back: 16 };

const QUATS = ORIENTATIONS.map((m) => quatOf(m));
// 向き a・b の間の回転の番号ごとに、24 通りの角度を引けるように: rel[a * 24 + b] = QUATS[a] · QUATS[b]⁻¹ の番号
const REL = (() => {
  const out = new Uint8Array(576);
  for (let a = 0; a < 24; a++)
    for (let b = 0; b < 24; b++) {
      const r = QUATS[a].clone().multiply(QUATS[b].clone().invert());
      out[a * 24 + b] = QUATS.findIndex((q) => Math.abs(q.dot(r)) > 0.999);
    }
  return out;
})();

function quatOf(m: readonly number[]): Quaternion {
  return new Quaternion().setFromRotationMatrix(new Matrix4().set(m[0], m[1], m[2], 0, m[3], m[4], m[5], 0, m[6], m[7], m[8], 0, 0, 0, 0, 1));
}

interface Node {
  t: number;
  q: Quaternion; // R だけ（向きの番号を掛ける前）
  cost: Float64Array; // 向き 24 通りの、ここまでの一番安いコスト
  from: Int32Array; // その前の枚（何枚前か * 24 + 向き。-1 = 始まり）
}

/**
 * 傾き。面が 1〜2 つしか見えないと、読みの向きは 90° ずれることが多く（実機で 1 割）、カメラを向いた面を回している間は体が回ったと読む。
 * 読めた ID が 3D の状態と合い、ありえる速さでつながる並びを、先まで見て選ぶ。残りは前後でならす
 */
export class PoseTape {
  private nodes: Node[] = [];

  constructor(private readonly o: TapeOptions = DEFAULT_TAPE) {}

  reset(): void {
    this.nodes = [];
  }

  /** ids: その時刻の 3D の状態で、各マス（facelet 番号の順）にある ID */
  push(r: PoseRead, ids: ArrayLike<number>): void {
    const { o, nodes } = this;
    const q = quatOf(r.R);
    const emit = new Float64Array(24);
    let best = 0;
    for (let k = 0; k < 24; k++) {
      for (const [cell, id] of r.marks) if (ids[VIEW[k * 54 + cell]] === id) emit[k]++;
      best = Math.max(best, emit[k]);
    }
    for (let k = 0; k < 24; k++) emit[k] = Math.min(4, best - emit[k]) * o.miss;
    const cost = new Float64Array(24).fill(Infinity);
    const from = new Int32Array(24).fill(-1);
    if (!nodes.length) cost.set(emit);
    const turn = new Float64Array(24);
    for (let back = 1; back <= Math.min(o.back, nodes.length); back++) {
      const p = nodes[nodes.length - back];
      const dt = Math.max(8, r.t - p.t);
      const d = p.q.clone().invert().multiply(q);
      // p.q · A と q · B の角度 = |tr(A⁻¹ d B)| → d · (B A⁻¹) の角度
      for (let k = 0; k < 24; k++) {
        const w = Math.min(1, Math.abs(d.x * -QUATS[k].x + d.y * -QUATS[k].y + d.z * -QUATS[k].z + d.w * QUATS[k].w));
        const deg = (2 * Math.acos(w) * 180) / Math.PI;
        const over = Math.max(0, deg - 4) / (o.speed * dt + 4);
        turn[k] = Math.min(12, 0.3 * over + (over > 1 ? 3 * (over - 1) : 0));
      }
      const skip = (back - 1) * o.skip;
      for (let b = 0; b < 24; b++)
        for (let a = 0; a < 24; a++) {
          const c = p.cost[a] + skip + turn[REL[b * 24 + a]] + emit[b];
          if (c < cost[b]) {
            cost[b] = c;
            from[b] = (back - 1) * 24 + a;
          }
        }
    }
    const low = Math.min(...cost);
    // コストは差だけ使う（前の枚との差は残す）
    if (low > 1e6) for (const n of nodes) n.cost.forEach((c, i) => (n.cost[i] = c - low));
    nodes.push({ t: r.t, q, cost, from });
    if (nodes.length > 150) nodes.shift();
  }

  /** いちばんよい並び（新しい順に、since の少し前まで） */
  private line(since: number): { t: number; q: Quaternion }[] {
    const { nodes, o } = this;
    let i = -1;
    let k = 0;
    let best = Infinity;
    for (let j = nodes.length - 1; j >= Math.max(0, nodes.length - o.back); j--) {
      const skip = (nodes.length - 1 - j) * o.skip;
      nodes[j].cost.forEach((c, a) => {
        if (c + skip < best) [best, i, k] = [c + skip, j, a];
      });
    }
    const out: { t: number; q: Quaternion }[] = [];
    while (i >= 0) {
      const n = nodes[i];
      out.push({ t: n.t, q: n.q.clone().multiply(QUATS[k]) });
      if (n.t < since || n.from[k] < 0) break;
      const f = n.from[k];
      i -= Math.floor(f / 24) + 1;
      k = f % 24;
    }
    return out.reverse();
  }

  /** 時刻 t の傾き（前後の読みでならす）。読みがなければ null */
  at(t: number): Quaternion | null {
    const s = this.o.sigmaMs;
    const line = this.line(t - 3 * s);
    if (!line.length) return null;
    // 読みの間をつないで等間隔に並べ、重みを付けて平均する
    let j = 0;
    const sum = [0, 0, 0, 0];
    let ref: Quaternion | null = null;
    for (let u = t - 2.5 * s; u <= t + 2.5 * s; u += s / 4) {
      while (j < line.length - 1 && line[j + 1].t < u) j++;
      const [a, b] = [line[j], line[j + 1]];
      const q = !b || u <= a.t ? a.q : a.q.clone().slerp(b.q, (u - a.t) / (b.t - a.t));
      ref ??= q;
      const g = Math.exp(-((u - t) ** 2) / (2 * s * s)) * (q.dot(ref) < 0 ? -1 : 1);
      [q.x, q.y, q.z, q.w].forEach((v, i) => (sum[i] += v * g));
    }
    return new Quaternion(sum[0], sum[1], sum[2], sum[3]).normalize();
  }
}

const POSE_WAIT = 180; // 傾きは、見せる時刻よりこれだけ先の読みまで使う（読みの向きは、その時刻の状態が分かってから決める）
const POSE_GAP = 700; // これより長く読みがなければ、傾きは決まらない
const SPIN = 0.9; // 見せる向きの速さの上限（°/ms）: 向きの読み違いが残っても、跳ばずに回って見える

/** 遅らせた 3D の、1 枚ごとの絵（手と傾き）。DelayedShow と同じものを受け取る */
export class AheadShowing {
  readonly log: ShownLog;
  private readonly turns: AheadTurns;
  private readonly tape = new PoseTape();
  private wait: PoseRead[] = [];
  private poseAt = Number.NEGATIVE_INFINITY; // 使った読みのいちばん新しい時刻
  private q: Quaternion | null = null;

  // from: 流し始めた時刻。それより前の状態には戻さない（もう見せた手を巻き戻さない）
  constructor(
    start: Uint8Array,
    readonly delayMs: number,
    private readonly from: number,
    private readonly line: { push(u: DelayInput, now: number, keep: number): void; at(t: number): Uint8Array } = new DelayLine(start),
  ) {
    this.turns = new AheadTurns(start);
    this.log = { delayMs, from, shown: [{ t: Math.round(from), state: start.join("") }] };
  }

  push(u: DelayInput, now: number): void {
    this.line.push(u, now, this.delayMs);
  }

  pushPose(r: PoseRead): void {
    this.wait.push(r);
  }

  /** now に描くもの。q = 傾き（shownQ から。決まらなければ null） */
  frame(now: number, dtMs: number, shownQ: Quaternion): AheadShow & { q: Quaternion | null } {
    const t = now - this.delayMs;
    while (this.wait.length && this.wait[0].t <= t + POSE_WAIT) {
      const r = this.wait.shift()!;
      this.tape.push(r, stickerIds(this.line.at(r.t)));
      this.poseAt = r.t;
    }
    const show = this.turns.step(Math.max(this.from, t), (x) => this.line.at(Math.max(this.from, x)));
    if (show.jump) this.log.shown.push({ t: Math.round(now), state: show.state.join("") });
    if (show.began) this.log.shown.push({ t: Math.round(now), moves: [show.turn!.move] });
    if (show.undo) this.log.shown.push({ t: Math.round(now), moves: [inverseMove(show.turn!.move)] });
    const target = t - this.poseAt < POSE_GAP ? this.tape.at(t) : null;
    if (!target) return { ...show, q: (this.q = null) };
    this.q ??= shownQ.clone();
    const deg = (this.q.angleTo(target) * 180) / Math.PI;
    this.q.slerp(target, deg > SPIN * dtMs ? (SPIN * dtMs) / deg : 1);
    return { ...show, q: this.q };
  }
}
