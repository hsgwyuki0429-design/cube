// ライブの 3D を決まった遅れで流す（?livedelay=・設定「ライブの 3D の遅れ」。計測中だけ。DOM も three.js も知らない: tests/liveDelay.test.ts・
// tests/debug/liveSwift.debug.test.ts の LS_SHOW）。いままでに分かったことで「遅れの分だけ前の時刻の状態」を出し続けるので、テンポは変わらず、
// 遅れの間に直った読みは 3D に出ない。見せるのは状態の変わり目から: 2 手まででつながれば層を回し、つながらなければその状態にする
import { applyMove, applyMoves, statesEqual } from "../cube/model";
import type { DecodedMove } from "../track/types";
import { LiveShow, type ShowScene } from "./liveShow";

/** 使う分だけの TrackUpdate（src/track/engine.ts） */
export interface DelayInput {
  moves: readonly Pick<DecodedMove, "move" | "t">[];
  base: { n: number; at: number; state: ArrayLike<number> } | null;
  view: { n: number; state: ArrayLike<number> } | null;
}

const keyOf = (u: DelayInput): string => (u.view ? `v${u.view.n}` : `b${u.base?.n ?? 0}`);

export class DelayLine {
  private cur: DelayInput | null = null;
  private old: { until: number; u: DelayInput }[] = []; // 作り変えの前に出していた手順（until の時刻まではこちら）

  constructor(private readonly start: Uint8Array) {}

  /** now に分かった手順（撮った時刻の軸の ms）。keep: 遅れの長さ（これより前の作り変えは忘れる） */
  push(u: DelayInput, now: number, keep: number): void {
    if (this.cur && keyOf(this.cur) !== keyOf(u)) this.old.push({ until: now, u: this.cur });
    this.cur = u;
    while (this.old.length && this.old[0].until <= now - keep - 1000) this.old.shift();
  }

  /** 時刻 t の状態（いままでに分かったことで） */
  at(t: number): Uint8Array {
    const u = this.old.find((o) => t < o.until)?.u ?? this.cur;
    if (!u) return this.start;
    if (u.view) return Uint8Array.from(u.view.state);
    const from = u.base?.at ?? 0;
    let n = u.moves.length;
    while (n > from && u.moves[n - 1].t > t) n--;
    return applyMoves(u.base ? Uint8Array.from(u.base.state) : this.start, u.moves.slice(from, n).map((m) => m.move));
  }
}

/** a から b への手（2 手まで。なければ null） */
export function pathTo(a: Uint8Array, b: Uint8Array): number[] | null {
  for (let m = 0; m < 18; m++) if (statesEqual(applyMove(a, m), b)) return [m];
  for (let m = 0; m < 18; m++) {
    const x = applyMove(a, m);
    for (let k = 0; k < 18; k++) if (statesEqual(applyMove(x, k), b)) return [m, k];
  }
  return null;
}

/** 3D に出したもの（書き出しに入れて、手元で正解と比べる）。moves = 回して見せた手（t = 回し始めた時刻）・state = その状態に飛んだ */
export interface ShownLog {
  delayMs: number;
  from: number;
  shown: { t: number; moves?: number[]; state?: string }[];
  // 精密解析の途中を出すとき（src/ui/liveBlend.ts）: 見失った・戻った時刻と、前向きの知らせごとの遅れ（届いた時刻 − 読んだ所。ms）
  lost?: { t: number; lost: boolean }[];
  lag?: number[];
}

/** 遅らせた状態を 3D へ。手が溜まったときの決まりは LiveShow と同じ */
export class DelayedShow {
  readonly log: ShownLog;
  private readonly show = new LiveShow();
  private shown: Uint8Array | null = null;
  private moves: number[] = [];
  private jumps = 0;
  private jumpState: number[] = [];

  // from: 流し始めた時刻。それより前の状態には戻さない（もう見せた手を巻き戻さない）
  constructor(
    start: Uint8Array,
    readonly delayMs: number,
    private readonly from: number,
    private readonly line: { push(u: DelayInput, now: number, keep: number): void; at(t: number): Uint8Array } = new DelayLine(start),
  ) {
    this.log = { delayMs, from, shown: [] };
  }

  push(u: DelayInput, now: number): void {
    this.line.push(u, now, this.delayMs);
  }

  apply(s: ShowScene, now: number): void {
    const x = this.line.at(Math.max(this.from, now - this.delayMs));
    if (this.shown && statesEqual(x, this.shown)) return;
    const path = this.shown && pathTo(this.shown, x);
    if (path) {
      this.moves.push(...path);
      this.log.shown.push({ t: Math.round(now), moves: path });
    } else {
      this.log.shown.push({ t: Math.round(now), state: x.join("") });
      this.jumps++;
      this.jumpState = Array.from(x);
      this.moves = [];
    }
    this.shown = x;
    this.show.apply(s, { epoch: 0, setupMoves: [], moves: this.moves, moveSeen: this.moves.map(() => true), base: { n: this.jumps, at: 0, state: this.jumpState } });
  }
}
