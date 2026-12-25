// タイマーの計測中に、完成したかを決める（DOM もカメラも知らない。tests/stopDetect.test.ts）。追跡の状態には頼らず、フレームの
// 見え方を ID で直接見る（src/track/homeView.ts の solvedView）:
//   A) 見えている面で読めたステッカーが全部「揃ったときの自分の場所」にいて、接し方で確かめられた面のまとまりで SOLVED_MIN 枚以上
//      読めたフレームが、SOLVED_HOLD_MS・SOLVED_HOLD_FRAMES 続いたとき（揃いと食い違うフレームが 1 枚でもあればやり直す。読めた数が
//      足りないだけのフレームは数えずに待つ）。止めた時刻は揃いが見え始めたフレーム
//      揃いの場所にいるのが 1 つの層のステッカーだけなら（上の面と横の 1 段。横の下の段は指の中）、その層が回り残っていても（AUF の前）同じに
//      見えるので、ONE_LAYER_HOLD_MS 続くまで待つ。その間に面が画像の上で回ったら、最後の手はまだだったのでやり直す
//   B) 追跡が揃った状態になり、そのフレームの見え方も揃いと食い違わない（TRACKED_MIN 枚以上が自分の場所にいる。1 面だけでもよい）とき
//      oneFaceMs（?stopone）を渡したときは、見え方が 1 面だけなら、2 面が揃って見えるか、揃いが落ち着いたまま（下の settledAt の区間が
//      切れずに）oneFaceMs たつまで待つ（1 面だけでは、カメラを向いた面・その反対の面を回す前と後が同じに見え、最後の手の前に止まることがあった）
// 止める瞬間が少し遅れても、タイムは精密解析が録画から決める。早く止めない方を優先する
import { solvedView } from "../track/homeView";
import type { SightFrame } from "../track/sight";
import type { StopWhy } from "./storage";

export const SOLVED_MIN = 10;
export const SOLVED_HOLD_MS = 200;
export const SOLVED_HOLD_FRAMES = 2;
export const ONE_LAYER_HOLD_MS = 600; // スマートキューブの 10 本で、最後の D2 の前に 0.34 秒・0.22 秒止まって見えた
export const TRACKED_MIN = 5;
const TRACKED_VIEW_MS = 300; // 追跡の揃いと照らす見え方は、これより古くないもの
// 揃いが落ち着いたフレーム（settledAt）: 揃いと食い違わない見え方が続いた区間の始まりで、1 つの面の SETTLE_FULL 枚以上が揃いの場所に
// いたフレーム（か、SOLVED_MIN 枚以上）。区間は、揃いと食い違う読みが SETTLE_BREAK 個以上あるフレームか、同じ面のステッカーの上が
// 画像の上で SETTLE_TURN_DEG より回ったフレーム（カメラを向いた面を回した: 1 面だけでは面の色は揃って見える。前後に倒す持ち替えでは
// ほとんど回らない）で切る。読めないフレーム（回している層・ぶれ）では切らない
export const SETTLE_FULL = 8;
export const SETTLE_BREAK = 3;
const SETTLE_TURN_READS = 3; // 置き方の変わり目を見る面の読みの数（1〜2 枚の細い面は置き方を読み違える）
const SETTLE_TURN_DEG = 50;
const SETTLE_BREAK_FRAMES = 2; // 揃いと食い違うフレームがこれだけ続いたら切る（持ち替えの途中の 1 枚の読み違いでは切らない）

const upTurn = (a: number, b: number): number => Math.abs(((a - b + 3 * Math.PI) % (2 * Math.PI)) - Math.PI);

export class StopDetector {
  private since = -1; // 揃いが見え始めたフレームの時刻（-1 = 見えていない）
  private frames = 0;
  private last: { t: number; ok: boolean; home: number; faces: number } | null = null;
  private minHome = Infinity; // 揃いが続いた間の、揃いの場所にいたステッカーの最少の数
  private minFaces = Infinity;
  private firm = false; // その間に、1 つの層だけでない揃いの見え方があった
  private ups = new Map<number, number>(); // 揃いが見え始めたときの、面ごとのステッカーの上の画像の上の角度
  why: StopWhy | null = null; // 止めると決めたときの理由（記録の Solve.edges.stop）

  private settle = -1; // 揃いが落ち着いたフレームの時刻（-1 = まだ）
  private turns = new Map<number, number>(); // 落ち着いた区間の、面ごとのステッカーの上の画像の上の角度

  private bad = 0; // 落ち着いた区間の中で、揃いと食い違ったフレームの数（強い揃いのフレームで 0 に戻す）
  private breaks = 0; // 落ち着いた区間を切った回数
  private pending: { t: number; breaks: number } | null = null; // 1 面の見え方で待っている追跡の揃い
  private ready = false; // 待っていた追跡の揃いで止めてよい

  // min・holdMs・full・breakReads・breakFrames: 計測で変えるとき（tests/debug/timerEdges.debug.test.ts の TE_MIN・TE_HOLD・TE_FULL・TE_BREAK・TE_BREAKN）
  // oneFaceMs: 追跡の揃いを 1 面の見え方で待つ長さ（0 = 待たない。本体は 400: src/app/timer.ts の STOP_ONE_MS。TE_ONE）
  constructor(private readonly opts: { min?: number; holdMs?: number; oneLayerMs?: number; full?: number; breakReads?: number; breakFrames?: number; oneFaceMs?: number } = {}) {}

  reset(): void {
    this.since = -1;
    this.frames = 0;
    this.last = null;
    this.why = null;
    this.settle = -1;
    this.firm = false;
    this.ups.clear();
    this.turns.clear();
    this.bad = 0;
    this.breaks = 0;
    this.pending = null;
    this.ready = false;
  }

  // 揃いが落ち着いたフレームの時刻（なければ null）。止めたときのタイムの終わりの候補（timer.ts の finish: ?stopsettle）
  settledAt(): number | null {
    return this.settle >= 0 ? this.settle : null;
  }

  private cut(): void {
    this.settle = -1;
    this.turns.clear();
    this.bad = 0;
    this.breaks++;
  }

  private watchSettle(t: number, v: ReturnType<typeof solvedView>): void {
    if (!v.ok) {
      if (v.read >= (this.opts.breakReads ?? SETTLE_BREAK) && ++this.bad >= (this.opts.breakFrames ?? SETTLE_BREAK_FRAMES)) {
        this.cut();
      }
      return;
    }
    let full = false;
    for (const p of v.placed ?? []) {
      if (p.up !== null && p.n >= SETTLE_TURN_READS) {
        const a0 = this.turns.get(p.face);
        const d = a0 === undefined ? 0 : upTurn(p.up, a0);
        if (d > (SETTLE_TURN_DEG * Math.PI) / 180) this.cut();
      }
      if (p.n >= (this.opts.full ?? SETTLE_FULL)) full = true;
    }
    for (const p of v.placed ?? []) if (p.up !== null && p.n >= SETTLE_TURN_READS) this.turns.set(p.face, p.up);
    if (full || v.home >= SOLVED_MIN) {
      this.bad = 0;
      if (this.settle < 0) this.settle = t;
    }
  }

  // 揃いが見え始めたときから、面が画像の上で回った
  private turned(v: ReturnType<typeof solvedView>): boolean {
    return (v.placed ?? []).some((p) => {
      const a0 = this.ups.get(p.face);
      return p.up !== null && a0 !== undefined && p.n >= SETTLE_TURN_READS && upTurn(p.up, a0) > (SETTLE_TURN_DEG * Math.PI) / 180;
    });
  }

  // 1 フレームの見え方。完成と決めたら止める時刻（揃いが見え始めたフレーム）、まだなら null
  frame(t: number, sight: SightFrame | undefined): number | null {
    if (!sight?.faces.length) return null;
    const v = solvedView(sight);
    if (v.read) this.watchSettle(t, v);
    if (v.read) this.last = { t, ok: v.ok, home: v.home, faces: v.faces };
    const p = this.pending;
    if (p && !this.ready) {
      if (this.breaks !== p.breaks) this.pending = null;
      else if ((v.ok && v.faces >= 2 && v.home >= TRACKED_MIN) || t - p.t >= (this.opts.oneFaceMs ?? 0)) {
        this.ready = true;
        this.why = { how: "tracked", home: v.ok ? v.home : this.last!.home, faces: v.ok ? v.faces : this.last!.faces, oneFace: Math.round(t - p.t) };
      }
    }
    if (!v.ok) {
      this.since = -1;
      this.why = null;
      this.frames = 0;
      return null;
    }
    // 1 つの層しか見えていない間に、その面が回った: 揃いは今から
    if (this.since >= 0 && !this.firm && this.turned(v)) this.since = -1;
    if (v.home < (this.opts.min ?? SOLVED_MIN)) return null;
    if (this.since < 0) {
      this.since = t;
      this.frames = 0;
      this.minHome = this.minFaces = Infinity;
      this.firm = false;
      this.ups.clear();
    }
    if (!v.oneLayer) this.firm = true;
    for (const p of v.placed ?? []) if (p.up !== null && p.n >= SETTLE_TURN_READS && !this.ups.has(p.face)) this.ups.set(p.face, p.up);
    this.frames++;
    this.minHome = Math.min(this.minHome, v.home);
    this.minFaces = Math.min(this.minFaces, v.faces);
    if (this.frames < SOLVED_HOLD_FRAMES || t - this.since < (this.firm ? (this.opts.holdMs ?? SOLVED_HOLD_MS) : (this.opts.oneLayerMs ?? ONE_LAYER_HOLD_MS))) return null;
    this.why = { how: "ids", home: this.minHome, faces: this.minFaces, frames: this.frames, hold: Math.round(t - this.since) };
    return this.since;
  }

  // 追跡が揃った状態になった（t: その観測の時刻）。直近の見え方も揃いと食い違わなければ true。oneFaceMs のときは、見え方が 1 面だけなら
  // 待ち始めて false（止めてよくなったら trackedReady）
  trackedSolved(t: number): boolean {
    const l = this.last;
    const ok = !!l && l.ok && l.home >= TRACKED_MIN && Math.abs(t - l.t) <= TRACKED_VIEW_MS;
    if (!ok) return false;
    if (this.opts.oneFaceMs && l!.faces < 2) {
      if (!this.pending) this.pending = { t, breaks: this.breaks };
      return this.trackedReady();
    }
    this.why = { how: "tracked", home: l!.home, faces: l!.faces };
    return true;
  }

  // 追跡が揃っていない状態になった: 1 面の見え方で待っていた揃いをやめる
  trackedUnsolved(): void {
    this.pending = null;
    this.ready = false;
  }

  // 1 面の見え方で待っていた追跡の揃いで止めてよいか（フレームの見え方ごとに確かめる: timer.ts の onFrame）
  trackedReady(): boolean {
    return this.ready;
  }
}
