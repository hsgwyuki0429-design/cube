// 対戦向けの進み具合（クロス前・クロス・F2L 1〜3・F2L 済・OLL 済・完成）を 3D の状態から出す（測る道具。本体では使っていない）。
// 3D の状態だけから段階を出すと、見えていない層（最後の層など）を推定が揃ったと置いたときに先走る（docs/history.md の「ライブの物差し」）。
// そこで段階の部品（クロス・F2L の 4 スロット・OLL の面・完成）ごとに、3D でその部品が揃ってから（少し前を含めて）、その部品のマスを
// カメラで揃った色で見たかを確かめ、見た部品だけで段階を数える（docs/history.md の「進み具合の先走りを見たマスで抑える」）。
import { crossDone, ollDone } from "../../../src/cube/analysis";
import { slotDone, slotFacelets, slotsFor } from "../../../src/cube/f2l";
import { type CubeState, NORMAL, OPPOSITE, VIEW, faceletGeometry, isSolved } from "../../../src/cube/model";

export const STAGES = ["クロス前", "クロス", "F2L 1", "F2L 2", "F2L 3", "F2L 済", "OLL 済", "完成"];

// 3D の状態だけからの段階（c = クロスの面）
export function stageOf(s: CubeState, c: number): number {
  if (isSolved(s)) return 7;
  if (c < 0 || !crossDone(s, c)) return 0;
  const k = slotsFor(c).filter((sl) => slotDone(s, c, sl)).length;
  if (k < 4) return 1 + k;
  return ollDone(s, c) ? 6 : 5;
}

export interface ProgressOptions {
  // 部品ごとに、マスのうち見たと言える割合（これ以上見たら確か）。負なら確かめない（3D の状態のまま）
  cross: number;
  f2l: number;
  oll: number;
  done: number;
  // 部品が揃ってからこれより前に見たマスは数えない（ms。揃う少し前に見えていた分を許す）
  slackMs: number;
}
export const PROGRESS_DEFAULT: ProgressOptions = { cross: -1, f2l: -1, oll: 0.3, done: -1, slackMs: 500 };

interface Part {
  cells: number[];
  done: (s: CubeState) => boolean;
  frac: number;
  since: number; // 3D で揃い続けている始まり（揃っていなければ NaN）
  ok: boolean; // 揃ってから見た
}

const dot = (a: number[], b: number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

export class ProgressTracker {
  private readonly parts: Part[];
  private readonly seenAt = new Float64Array(54).fill(-Infinity); // そのマスを揃った色で最後に見た時刻
  constructor(
    private readonly cross: number,
    opts: Partial<ProgressOptions> = {},
  ) {
    const o = { ...PROGRESS_DEFAULT, ...opts };
    const c = cross;
    const geo = Array.from({ length: 54 }, (_, i) => faceletGeometry(i));
    const mk = (cells: number[], done: (s: CubeState) => boolean, frac: number): Part => ({ cells, done, frac, since: NaN, ok: false });
    const top = c < 0 ? -1 : OPPOSITE[c];
    this.parts =
      c < 0
        ? []
        : [
            mk(geo.flatMap((g, i) => (dot(g.pos, NORMAL[c]) === 1 && g.pos.filter((v) => v !== 0).length === 2 ? [i] : [])), (s) => crossDone(s, c), o.cross),
            ...slotsFor(c).map((sl) => mk(slotFacelets(c, sl), (s) => slotDone(s, c, sl), o.f2l)),
            mk([...Array(9).keys()].map((k) => top * 9 + k), (s) => ollDone(s, c), o.oll),
            mk(geo.flatMap((g, i) => (dot(g.pos, NORMAL[top]) === 1 && Math.floor(i / 9) !== top ? [i] : [])), isSolved, o.done),
          ];
    this.slack = o.slackMs;
  }
  private readonly slack: number;

  // 見えているマス: orient = 3D の向き（姿勢）、faces = カメラの面のスロットと 9 マスの色（読めないマスは -1）
  see(t: number, orient: number, faces: { slot: number; labels: number[] }[]): void {
    if (orient < 0) return;
    for (const f of faces)
      f.labels.forEach((col, cell) => {
        if (col < 0) return;
        const p = VIEW[(orient * 6 + f.slot) * 9 + cell];
        if (col === Math.floor(p / 9)) this.seenAt[p] = t;
      });
  }

  // 時刻 t の 3D の状態 s で出す段階
  stage(t: number, s: CubeState): number {
    if (this.cross < 0) return stageOf(s, this.cross);
    for (const p of this.parts) {
      if (!p.done(s)) {
        p.since = NaN;
        p.ok = false;
        continue;
      }
      if (Number.isNaN(p.since)) p.since = t;
      if (p.ok || p.frac < 0) {
        p.ok = true;
        continue;
      }
      const seen = p.cells.filter((i) => this.seenAt[i] >= p.since - this.slack).length;
      if (seen >= Math.max(1, Math.ceil(p.frac * p.cells.length))) p.ok = true;
    }
    const [cr, s1, s2, s3, s4, oll, done] = this.parts;
    if (done.ok && isSolved(s)) return 7;
    if (!cr.ok) return 0;
    const k = [s1, s2, s3, s4].filter((p) => p.ok).length;
    if (k < 4) return 1 + k;
    return oll.ok ? 6 : 5;
  }
}
