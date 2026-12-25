// 計測中のライブの 3D に、精密解析の前向きの途中の状態を出し、見失ったときだけライブの追跡（8 本の多数決）に切り替える
// （?nativelive=blend・設定「ライブの読み方」。DOM も three.js も知らない: tests/liveBlend.test.ts・
// tests/debug/liveSwift.debug.test.ts の変種 blend。docs/history.md の「ライブを Swift の 240fps で動かす下調べ」）。
// 前向きはふだん多数決より良いが、一度見失うと戻らない。見失いは答えを見ずに、読めたマスとの食い違いで気づく:
// 前向きの一番よい仮説が最近の観測と続けて食い違い（obsCost）、多数決とも違う状態なら、多数決を出す。速い所では前向きも少しの間食い違うが、
// たいてい自分で直すので、早く決めすぎない（2 回だと、外れた多数決を長く見せることがあった。docs/history.md の「見失ったと決めるまでの食い違い」）
import { statesEqual } from "../cube/model";
import type { ForwardShow } from "../vision/refine";
import { type DelayInput, DelayLine } from "./liveDelay";

export interface BlendOptions {
  badCost: number; // 観測がこれ以上食い違えば「合わない」
  windowMs: number; // この間の観測で見る
  bad: number; // 合わない観測がこの数以上で、多数決とも違えば見失ったとする
  sameMs: number; // 多数決と同じ状態がこれだけ続いたら、前向きに戻す
}
export const DEFAULT_BLEND: BlendOptions = { badCost: 1.5, windowMs: 500, bad: 4, sameMs: 200 };

const SLACK_MS = 40; // 前向きの最後のフレームからこれだけは、次が届くまで前向きの状態のまま（細かく行き来しない）

export class LiveBlend {
  private readonly fwd: DelayLine;
  private readonly live: DelayLine;
  private reach = Number.NEGATIVE_INFINITY; // 前向きが読んだ所
  private costs: { t: number; cost: number }[] = [];
  private sameFrom: number | null = null;
  lost = false;
  switches = 0; // 調査用: 切り替えた回数

  constructor(
    start: Uint8Array,
    private readonly keepMs: number,
    private readonly o: BlendOptions = DEFAULT_BLEND,
  ) {
    this.fwd = new DelayLine(start);
    this.live = new DelayLine(start);
  }

  push(u: DelayInput, now: number): void {
    this.live.push(u, now, this.keepMs);
  }

  // state: 解析の始まりの状態（手順はここから）
  pushForward(f: ForwardShow, state: number[]): void {
    this.fwd.push({ moves: f.moves, base: { n: 0, at: 0, state }, view: null }, f.t, this.keepMs);
    this.reach = f.t;
    this.costs.push(...f.costs);
    while (this.costs.length && this.costs[0].t < f.t - this.o.windowMs) this.costs.shift();
    const same = statesEqual(this.fwd.at(f.t), this.live.at(f.t));
    this.sameFrom = same ? (this.sameFrom ?? f.t) : null;
    if (this.lost) {
      if (this.sameFrom === null || f.t - this.sameFrom < this.o.sameMs) return;
      this.lost = false;
      this.switches++;
    } else if (!same && this.costs.filter((c) => c.cost >= this.o.badCost).length >= this.o.bad) {
      this.lost = true;
      this.switches++;
    }
  }

  /** 時刻 t の状態。前向きがまだそこまで読んでいなければ多数決から */
  at(t: number): Uint8Array {
    return !this.lost && this.reach + SLACK_MS >= t ? this.fwd.at(t) : this.live.at(t);
  }
}
