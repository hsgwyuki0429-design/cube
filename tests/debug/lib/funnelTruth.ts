// 読みの正しさを正解（buildTruth の手順と時刻）と照らす部品（tests/debug/idFunnel.debug.test.ts・markerFirst.debug.test.ts）
// 正しいか（正解の状態: 正解の手順と時刻。回している手の前後どちらかの状態、100ms のずれまで許す）:
//   - 面（ID が 3 つ以上）に入った読み: 正解の状態のどこかの面に、格子の向き 4 通りのどれかで、そのマスにそのステッカーがいるか（面の中の並び）
//   - それ以外（組み立てる前に捨てた・ID の少ない面）: 画像で近く（ステッカー 1.6 枚分）に読めたほかのステッカーの半分以上が、正解の
//     状態でキューブの上でも隣（ステッカーの中心が 1.5 マス以内）にいるか。近くにほかの読みがなければ「分からない」
import { COLDIR, NORMAL, ROWDIR, applyMove } from "../../../src/cube/model";
import { stickerIds } from "../../../src/cube/stickers";
import { CELL_TURN } from "../../../src/track/sight";
import type { RefineResult } from "../../../src/vision/refine";

// facelet の中心（キューブの座標。マスの間隔 1）
const POS: [number, number, number][] = [];
for (let f = 0; f < 54; f++) {
  const face = Math.floor(f / 9);
  const r = Math.floor((f % 9) / 3);
  const c = f % 3;
  POS.push([0, 1, 2].map((k) => NORMAL[face][k] * 1.5 + ROWDIR[face][k] * (r - 1) + COLDIR[face][k] * (c - 1)) as [number, number, number]);
}
const near3 = (a: number, b: number) => Math.hypot(POS[a][0] - POS[b][0], POS[a][1] - POS[b][1], POS[a][2] - POS[b][2]) <= 1.5;

export type TruthTab = { at: Int16Array; where: Int16Array };
// 正解の状態の候補（時刻 t に回している手の前後。100ms のずれまで）: ステッカー → facelet、facelet → ステッカー
export function truthAt(start: Uint8Array, res: Pick<RefineResult, "moves">): (t: number) => TruthTab[] {
  const states: Uint8Array[] = [start];
  for (const m of res.moves) states.push(applyMove(states[states.length - 1], m.move));
  const tabs = states.map((s) => {
    const at = stickerIds(s);
    const where = new Int16Array(54);
    for (let f = 0; f < 54; f++) where[at[f]] = f;
    return { at, where };
  });
  return (t: number) => {
    const out: TruthTab[] = [];
    for (let j = 0; j <= res.moves.length; j++) {
      const began = j === 0 || res.moves[j - 1].start <= t + 100;
      const still = j === res.moves.length || res.moves[j].end >= t - 100;
      if (!began) break;
      if (still) out.push(tabs[j]);
    }
    return out;
  };
}

export type Verdict = "ok" | "bad" | "?";
// 面の中の並び: 正解のどこかの面・向きで、そのマスにそのステッカーがいる数がいちばん多いもの → マスごと
export function faceVerdict(ids: number[], cands: { at: Int16Array }[]): Verdict[] {
  let best: boolean[] | null = null;
  let bn = -1;
  // 回している途中の面は、回している層と残りで前後の状態が混ざるので、マスごとに候補のどれかと合えばよい
  for (let F = 0; F < 6; F++)
    for (let r = 0; r < 4; r++) {
      const ok = ids.map((id, c) => id >= 0 && cands.some((s) => s.at[F * 9 + CELL_TURN[r * 9 + c]] === id));
      const n = ok.filter(Boolean).length;
      if (n > bn) {
        bn = n;
        best = ok;
      }
    }
  return ids.map((id, c) => (id < 0 ? "?" : best![c] ? "ok" : "bad"));
}
// 近くの読みとの隣り合い
export function nearVerdict(id: number, x: number, y: number, pitch: number, others: { id: number; x: number; y: number }[], cands: { where: Int16Array }[]): Verdict {
  const nb = others.filter((o) => o.id !== id && Math.hypot(o.x - x, o.y - y) < 1.6 * pitch);
  if (!nb.length) return "?";
  const good = nb.filter((o) => cands.some((s) => near3(s.where[id], s.where[o.id]))).length;
  return good * 2 >= nb.length ? "ok" : "bad";
}

export function median(xs: number[]): number {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return s[s.length >> 1];
}
