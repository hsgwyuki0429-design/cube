// ライブの 3D の表示の手当て（?livefix=1。既定はオフ: docs/history.md の「ライブの手順と見えている面」）。DOM も three.js も知らない。
//
// 3D に出ている状態が、いま直接読めたステッカーの ID（FrameMessage.sight の面のうち 1 列でない面・マーカーを直接読んだマス）と 2 枚以上
// 食い違うフレームが FIX_FRAMES 枚続いたら、その状態に 1〜2 手足して、読みと食い違わず MIN_READS 枚以上合う状態を探す。1 つに決まれば
// 3D をその状態に塗り替える（追跡の状態・手順は変えない。表示だけ。回している手・待っている手があるときは食い違いが FIX_BUSY_MS 続いてから）。3D が次に変わる（追跡の更新で手が足された・作り変えた）ときは
// 手当ての前の状態に戻してから追跡の見せ方（liveShow.ts）に渡し、追跡の状態が変わらなければ手当てを続ける。
// 色ではなく ID で比べる（色だけでは同じ色のステッカーの入れ替わりを見分けられず、効かなかった）。
import { VIEW, applyMove, moveFace, statesEqual, type CubeState } from "../cube/model";
import { stickerIds } from "../cube/stickers";
import type { SightFace } from "../track/sight";
import type { ShowScene } from "./liveShow";

export const FIX_FRAMES = 2; // 食い違うフレームがこれだけ続いたら手当てする
// 回している・待っている手があるときは、食い違いがこれだけ続いてから（回して見せている途中の手を切らない。追跡の手が遅れているときだけ）。
// 0 にすると手当ての回数が 1 ソルブ 1〜5 → 18〜30 回に増え、映る面は 8 本の平均でさらに +0.3 だが 1 本は −3.4（docs/history.md）
export const FIX_BUSY_MS = 400;
export const FIX_DEPTH = 2; // 足す手の数の上限
const MIN_READS = 4; // 手当てした状態が読みと合う枚数の下限
const BAD = 2; // これだけ食い違えば「食い違う」

export interface FixScene extends ShowScene {
  getState(): ArrayLike<number>;
  turning(): boolean;
  pending(): number[]; // 回している手と待っている手
}

// 状態が直接読めた ID と食い違う数（一番合う姿勢で）と、読めた数
export function contradictions(state: ArrayLike<number>, faces: readonly SightFace[]): { bad: number; n: number } {
  const P = stickerIds(Uint8Array.from(state) as CubeState);
  let bad = Infinity;
  let n = 0;
  for (let o = 0; o < 24 && bad > 0; o++) {
    let b = 0;
    n = 0;
    for (const f of faces) {
      if (f.held) continue;
      for (let c = 0; c < 9; c++) {
        const id = f.ids[c];
        if (id < 0 || f.rot[c] < 0) continue;
        n++;
        if (P[VIEW[(o * 6 + f.slot) * 9 + c]] !== id) b++;
      }
    }
    bad = Math.min(bad, b);
  }
  return { bad: n ? bad : 0, n };
}

// state に 1〜depth 手足して読みと食い違わない状態（1 つに決まらなければ null）
export function fixByMoves(state: ArrayLike<number>, faces: readonly SightFace[], depth = FIX_DEPTH): Uint8Array | null {
  const found = new Map<string, Uint8Array>();
  const tryState = (x: Uint8Array) => {
    const c = contradictions(x, faces);
    if (c.bad === 0 && c.n >= MIN_READS) found.set(x.join(","), x);
  };
  const s0 = Uint8Array.from(state) as CubeState;
  for (let m = 0; m < 18; m++) tryState(Uint8Array.from(applyMove(s0, m)));
  if (!found.size && depth >= 2)
    for (let a = 0; a < 18; a++) {
      const x1 = applyMove(s0, a);
      for (let b = 0; b < 18; b++) if (moveFace(a) !== moveFace(b)) tryState(Uint8Array.from(applyMove(x1, b)));
    }
  return found.size === 1 ? [...found.values()][0] : null;
}

export class LiveFix {
  private streak = 0;
  private since = -1; // 食い違いが続き始めた時刻
  private fix: { from: Uint8Array; state: Uint8Array } | null = null;
  count = 0; // 手当てした回数

  // 毎フレーム（読みが届いたとき）
  frame(s: FixScene, faces: readonly SightFace[] | undefined, now: number, busyMs = FIX_BUSY_MS): void {
    if (!faces?.length) return;
    if (this.fix && (s.turning() || s.waiting() > 0 || !statesEqual(Uint8Array.from(s.getState()) as CubeState, this.fix.state))) this.fix = null;
    const cur = s.getState();
    const c = contradictions(cur, faces);
    if (c.bad >= BAD) {
      if (!this.streak++) this.since = now;
    } else if (c.n > 0) this.streak = 0;
    const busy = s.turning() || s.waiting() > 0;
    if (this.streak < FIX_FRAMES || (busy && now - this.since < busyMs)) return;
    const next = fixByMoves(cur, faces);
    if (!next) return;
    // 手当ての前の状態は、回している手・待っている手を回し終えた状態（追跡の見せ方はそこまで出したつもりでいる）
    let from: Uint8Array = this.fix?.from ?? (Uint8Array.from(cur) as Uint8Array);
    if (!this.fix) for (const m of s.pending()) from = Uint8Array.from(applyMove(from as CubeState, m));
    this.fix = { from, state: next };
    this.streak = 0;
    this.count++;
    s.setState(next);
  }

  // 追跡の見せ方（LiveShow.apply）の前後に呼ぶ: 手当ての前の状態に戻して渡し、追跡の状態が変わらなければ手当てを続ける
  wrap(s: FixScene, apply: () => void): void {
    const f = this.fix;
    if (f) s.setState(f.from);
    apply();
    if (!f) return;
    // 追跡が手当てと同じ状態に追いついた（足された手を回し終えると手当ての状態になる）: 回して見せ直さずに、そのまま手当ての状態にする
    let after = Uint8Array.from(s.getState()) as CubeState;
    for (const m of s.pending()) after = applyMove(after, m);
    if (statesEqual(after, f.state)) {
      s.setState(f.state);
      this.fix = null;
    } else if (!s.turning() && s.waiting() === 0 && statesEqual(Uint8Array.from(s.getState()) as CubeState, f.from)) s.setState(f.state);
    else this.fix = null;
  }

  reset(): void {
    this.fix = null;
    this.streak = 0;
  }
}
