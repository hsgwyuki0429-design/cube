// ライブの手順の物差し（docs/history.md の「ライブの手順と見えている面」）。liveMiss.debug.test.ts の LM_SEQ=1 から使う。
// 画面の「回した手」（PlayScreen の LiveMoves と同じ: 確定した手 moves[0..confirmed) を mergeQuickRepeats → simplifyMoves）を、
// 精密解析の答え（simplifyMoves した手）と並べて比べる。
//   合う = 同じ手で、出た時刻（その手が今の並びで最初に出たフレーム）が本当の回し終わりの −1〜+3 秒
//   量違い = 同じ面の違う量（R と R2）で、時刻は同じ範囲
//   抜け = 本当の手に対応するライブの手がない・余分 = ライブの手に対応する本当の手がない
//   書き換え = 一度出た手が、あとで消えた・別の面の手に変わった（量だけ変わったのは「量の更新」）
//   見えていた手 = 回している間（前後 100ms）のフレームで、その手が動かすステッカーを 2 枚以上直接読めた本当の手
import { MOVE_NAMES, moveFace } from "../../../src/cube/model";
import { mergeQuickRepeats, simplifyMoves } from "../../../src/track/merge";
import type { DecodedMove } from "../../../src/track/types";

export interface SeqTruthMove {
  move: number;
  start: number;
  end: number;
  inferred?: boolean;
}
interface Shown {
  move: number;
  since: number;
}

const EARLY = 1000;
const LATE = 3000;

export class LiveSeq {
  private shown: Shown[] = [];
  rewrites = 0;
  amountUpdates = 0;
  private firstAt = -1;
  push(t: number, moves: DecodedMove[], confirmed: number): void {
    const list = simplifyMoves(mergeQuickRepeats(moves.slice(0, confirmed)));
    let k = 0;
    while (k < list.length && k < this.shown.length && list[k].move === this.shown[k].move) k++;
    const next: Shown[] = this.shown.slice(0, k);
    for (let i = k; i < this.shown.length; i++) {
      const nw = list[i];
      if (nw && moveFace(nw.move) === moveFace(this.shown[i].move)) this.amountUpdates++;
      else if (this.firstAt >= 0) this.rewrites++;
    }
    for (let i = k; i < list.length; i++) next.push({ move: list[i].move, since: t });
    if (this.firstAt < 0 && next.length) this.firstAt = t;
    this.shown = next;
  }
  // truth: 本当の手（精密解析の答え）・visible: 本当の手ごとの「見えていた」・solveFrom: これより前に出たライブの手は「開始前」として別に数える
  summary(truth: SeqTruthMove[], visible: boolean[], solveFrom: number, phaseOf: (t: number) => string = () => "") {
    const T = truth;
    const L = this.shown.filter((s) => s.since >= solveFrom - EARLY);
    const before = this.shown.length - L.length;
    const n = L.length;
    const m = T.length;
    const inWin = (i: number, j: number) => L[i].since >= T[j].end - EARLY && L[i].since <= T[j].end + LATE;
    const sub = (i: number, j: number) => (!inWin(i, j) ? Infinity : L[i].move === T[j].move ? 0 : moveFace(L[i].move) === moveFace(T[j].move) ? 1 : Infinity);
    const D: number[][] = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
    for (let i = 0; i <= n; i++) D[i][0] = i;
    for (let j = 0; j <= m; j++) D[0][j] = j;
    for (let i = 1; i <= n; i++)
      for (let j = 1; j <= m; j++) D[i][j] = Math.min(D[i - 1][j] + 1, D[i][j - 1] + 1, D[i - 1][j - 1] + sub(i - 1, j - 1));
    let i = n;
    let j = m;
    const res = { match: 0, amount: 0, extra: 0, missing: 0, matchVis: 0, nVis: 0, missingVis: 0, lags: [] as number[] };
    const ops: string[] = [];
    const byPhase: Record<string, Record<string, number>> = {};
    const tally = (ph: string, k: string) => ((byPhase[ph] ??= {})[k] = (byPhase[ph][k] ?? 0) + 1);
    while (i > 0 || j > 0) {
      if (i > 0 && j > 0 && D[i][j] === D[i - 1][j - 1] + sub(i - 1, j - 1)) {
        const s = sub(i - 1, j - 1);
        if (s === 0) {
          res.match++;
          tally(phaseOf(T[j - 1].start), T[j - 1].inferred ? "合う(正解が推定の手)" : "合う");
          if (visible[j - 1]) res.matchVis++;
          res.lags.push(L[i - 1].since - T[j - 1].end);
          ops.push(MOVE_NAMES[T[j - 1].move]);
        } else {
          res.amount++;
          tally(phaseOf(T[j - 1].start), "量違い");
          ops.push(`${MOVE_NAMES[L[i - 1].move]}≠${MOVE_NAMES[T[j - 1].move]}`);
        }
        i--;
        j--;
      } else if (i > 0 && D[i][j] === D[i - 1][j] + 1) {
        res.extra++;
        tally(phaseOf(L[i - 1].since - 150), "余分");
        ops.push(`+${MOVE_NAMES[L[i - 1].move]}`);
        i--;
      } else {
        res.missing++;
        tally(phaseOf(T[j - 1].start), T[j - 1].inferred ? "抜け(正解が推定の手)" : "抜け");
        if (visible[j - 1]) res.missingVis++;
        ops.push(`-${MOVE_NAMES[T[j - 1].move]}${visible[j - 1] ? "" : "(見えず)"}`);
        j--;
      }
    }
    ops.reverse();
    res.nVis = visible.filter(Boolean).length;
    res.lags.sort((a, b) => a - b);
    const lagMed = res.lags.length ? res.lags[res.lags.length >> 1] : null;
    return { truth: m, live: n, before, ...res, lagMed, byPhase, rewrites: this.rewrites, amountUpdates: this.amountUpdates, ops: ops.join(" ") };
  }
}

// 本当の手ごとに、回している間（前後 100ms）のフレームでその手が動かすステッカー（moved[j]: ID の集合）を 2 枚以上直接読めたか
export function visibleMoves(truth: SeqTruthMove[], moved: Set<number>[], frames: { t: number; ids: number[] }[]): boolean[] {
  return truth.map((mv, j) => {
    const seen = new Set<number>();
    for (const f of frames) {
      if (f.t < mv.start - 100 || f.t > mv.end + 100) continue;
      for (const id of f.ids) if (moved[j].has(id)) seen.add(id);
    }
    return seen.size >= 2;
  });
}
