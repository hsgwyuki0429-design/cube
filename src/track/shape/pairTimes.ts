// 層の回しの読み（layerPair.ts）で見えた時刻に、答えの手の時刻を直す。手順は変えない。
// 答えの手と見えた層を 90° ごとに分け、同じ面・同じ向きで、並びの順に、時刻がいちばん近くなるように組にする。全部の 90° が見えた手だけ直す
import { type PairTurn, pairMove } from "./layerPair";

interface TimedMove {
  move: number;
  start: number;
  end: number;
}
interface Quarter {
  face: number;
  dir: number; // 0 時計回り・2 反時計回り・1 半回転の片方（どちら向きとも組める）
  t: number;
  i: number;
}
const TOL_MS = 400; // 答えの時刻と見えた時刻がこれより離れていれば組にしない
const HALF_GAP_MS = 400; // 半回転の 2 つの 90° がこれより離れていれば、別の手の取り違えとみる
const FIT_MS = 20; // 見えなかった手を前後の手の間に収めるときの、いちばん短い長さ
const sameAxis = (a: TimedMove, b: TimedMove) => Math.floor(a.move / 3) % 3 === Math.floor(b.move / 3) % 3;

function pairUp(a: Quarter[], b: Quarter[]): [Quarter, Quarter][] {
  const W = b.length + 1;
  const d = new Float64Array((a.length + 1) * W);
  const gain = (x: Quarter, y: Quarter) => {
    const dt = Math.abs(x.t - y.t);
    return dt < TOL_MS && (x.dir === y.dir || x.dir === 1) ? 1 - dt / (TOL_MS * 2) : 0;
  };
  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++) {
      const g = gain(a[i - 1], b[j - 1]);
      d[i * W + j] = Math.max(d[(i - 1) * W + j], d[i * W + j - 1], g ? d[(i - 1) * W + j - 1] + g : 0);
    }
  const out: [Quarter, Quarter][] = [];
  for (let i = a.length, j = b.length; i && j; ) {
    if (d[i * W + j] === d[(i - 1) * W + j]) i--;
    else if (d[i * W + j] === d[i * W + j - 1]) j--;
    else out.push([a[--i], b[--j]]);
  }
  return out;
}

export interface PairTime {
  start: number;
  end: number;
  seen: boolean; // 回っているのが見えた（false = 前後の手に合わせて縮めただけ）
}
/** 手ごとの、直した回し始めと回し終わり（直さない手は null） */
export function pairTimes(moves: readonly TimedMove[], turns: readonly PairTurn[]): (PairTime | null)[] {
  const seen = turns.filter((e) => e.seen && pairMove(e) >= 0);
  const got: PairTurn[][] = moves.map(() => []);
  for (let f = 0; f < 6; f++) {
    const a = moves.flatMap((m, i): Quarter[] => {
      if (Math.floor(m.move / 3) !== f) return [];
      const n = m.move % 3 === 1 ? 2 : 1;
      return Array.from({ length: n }, (_, k) => ({ face: f, dir: m.move % 3, t: m.start + ((m.end - m.start) * (2 * k + 1)) / (2 * n), i }));
    });
    const b = seen.flatMap((e, i): Quarter[] => (e.face === f && Math.abs(e.quarters) === 1 ? [{ face: f, dir: pairMove(e) % 3, t: e.mid, i }] : []));
    for (const [x, y] of pairUp(a, b)) got[x.i].push(seen[y.i]);
  }
  const at = moves.map((m, i): PairTime | null => {
    const e = got[i].sort((x, y) => x.mid - y.mid);
    if (e.length !== (m.move % 3 === 1 ? 2 : 1)) return null;
    if (e.length === 2 && (e[0].quarters !== e[1].quarters || e[1].start - e[0].end > HALF_GAP_MS)) return null;
    return { start: e[0].start, end: Math.max(e[0].start + 1, e[e.length - 1].end), seen: true };
  });
  // 交わる層の順番が逆になった 2 手は、どちらかの取り違え: 答えの時刻から遠い方を使わない
  const mid = (x: { start: number; end: number }) => (x.start + x.end) / 2;
  for (let i = 0; i + 1 < moves.length; i++) {
    const [x, y] = [at[i], at[i + 1]];
    if (!x || !y || sameAxis(moves[i], moves[i + 1]) || mid(x) < mid(y)) continue;
    if (Math.abs(mid(x) - mid(moves[i])) > Math.abs(mid(y) - mid(moves[i + 1]))) at[i] = null;
    else at[i + 1] = null;
  }
  return fitUnseen(moves, at);
}
/** 見えなかった手は、前後の見えた手の間に収める（交わる層は、前の層が回し終わらないと回せない） */
export function fitUnseen(moves: readonly TimedMove[], at: readonly (PairTime | null)[]): (PairTime | null)[] {
  // i から dir の向きに、いちばん近い見えた手。間に交わる層の手がなければ、同時に回せるので使わない
  const near = (i: number, dir: 1 | -1): PairTime | null => {
    let crossed = false;
    for (let j = i + dir; j >= 0 && j < moves.length; j += dir) {
      crossed ||= !sameAxis(moves[j], moves[i]);
      if (crossed && at[j]) return at[j];
    }
    return null;
  };
  return at.map((x, i) => {
    if (x) return x;
    const lo = near(i, -1)?.end ?? Number.NEGATIVE_INFINITY;
    const hi = near(i, 1)?.start ?? Number.POSITIVE_INFINITY;
    if (hi - lo < FIT_MS) return null;
    const start = Math.min(Math.max(moves[i].start, lo), hi - FIT_MS);
    const end = Math.max(Math.min(moves[i].end, hi), start + FIT_MS);
    return start === moves[i].start && end === moves[i].end ? null : { start, end, seen: false };
  });
}
