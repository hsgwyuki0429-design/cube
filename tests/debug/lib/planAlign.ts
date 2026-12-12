// 手の順番が分かっている動画（手順のセット: scripts/real/plans）で、各手の時刻だけを映像の読みから合わせる。
// 精密解析の解き直しは使わない（手の順番は決まっているので、探すのは「どのフレームがどの状態か」だけ）。
//
// しくみ:
// - 状態 S0（始まり）, S1, …, Sn（n 手の後）。フレームごとの確かな読み（startCheck の sureCellsOf: 直接読んだマスで 4 マス以上の面）と、
//   各状態との食い違い（24 姿勢でいちばん合うもの。センターが読めたら姿勢を絞る。1 フレーム cap まで）をコストにする
// - フレームを順に状態へ割り当てる（番号は戻らない・飛ばしてよい）。コストの合計がいちばん小さい割り当て（前向きと後ろ向きの累積の最小）
// - 手 i（S(i-1) → Si）の切り替わりの位置を、合計がいちばん小さい割り当てと同じコスト（+ slack）で置ける範囲として出す。
//   範囲の始め = 前の状態と確かに読めた最後のフレーム（回し始め）、終わり = 後の状態と確かに読めた最初のフレーム（回し終わり）
// - 見えない面だけを回した手・続けて回して間の状態が一度も読めなかった手は、範囲が広くなる（時刻は確かでない: timeUncertain）
// 限界: 時刻は「読みが切り替わったフレーム」で、層が動き出した・止まった瞬間そのものではない（回している途中の層は読めないので、
// 回し始めは少し早め・回し終わりは少し遅めに出る）。読み違いが続くと 1 フレームずれる。
import { type CubeState, VIEW, applyMove } from "../../../src/cube/model";
import { stickerIds } from "../../../src/cube/stickers";
import { type FaceIds, sureCellsOf } from "../../../src/track/startCheck";

export interface AlignOptions {
  cap: number; // 1 フレームの食い違いの上限（読み違いが 1 フレームで割り当てを決めないように）
  slack: number; // いちばん小さい合計からこれ以内なら、切り替わりをそこに置けるとみる（範囲の幅）
  uncertainMs: number; // 範囲がこれより広い手は、時刻が確かでない
  // 始まりの状態の前に「どの状態でもない」区間を置ける（1 フレームのコスト。0 = 置かない）。揃いから撮り始めた動画で、スクランブルを
  // 回している間（案内どおりでなくてもよい）をここに入れ、解く手順だけを合わせる
  junk: number;
}
export const DEFAULT_ALIGN: AlignOptions = { cap: 4, slack: 0, uncertainMs: 400, junk: 0 };

export interface AlignedMove {
  move: number;
  start: number; // 前の状態と確かに読めた最後のフレームの時刻（範囲の始め）
  end: number; // 後の状態と確かに読めた最初のフレームの時刻（範囲の終わり）
  timeUncertain?: boolean; // 範囲が uncertainMs より広い（見えない面の手・間の状態が読めなかった）
  before?: boolean; // 最初の読みより前に回した（範囲の始めがない）
  after?: boolean; // 最後の読みより後に回した
}

export interface AlignResult {
  moves: AlignedMove[];
  frames: number; // 読みのあるフレーム
  cost: number; // いちばん小さい合計
  costPerFrame: number;
  path: Int32Array; // フレームごとの状態の番号（いちばん小さい割り当ての 1 つ。-1 = 始まりの前）
  junkFrames: number; // 始まりの前に入れたフレーム
  times: Float64Array; // 読みのあるフレームの時刻
}

// フレームの読み → 確かなマス（[カメラの facelet, ステッカーの ID]）
export function sureFrames(readings: readonly { t: number; faces: readonly FaceIds[] }[]): { t: number; cells: [number, number][] }[] {
  const out: { t: number; cells: [number, number][] }[] = [];
  for (const r of readings) {
    const m = sureCellsOf(r.faces);
    if (m.size) out.push({ t: r.t, cells: [...m.entries()] });
  }
  return out;
}

export function statesOf(start: CubeState, moves: readonly number[]): Int16Array[] {
  const ids = [stickerIds(start)];
  let s = start;
  for (const m of moves) ids.push(stickerIds((s = applyMove(s, m))));
  return ids;
}

// フレーム × 状態の食い違い（cap まで）
export function frameCosts(frames: readonly { cells: [number, number][] }[], ids: readonly Int16Array[], cap: number): Float32Array {
  const K = ids.length;
  const out = new Float32Array(frames.length * K);
  const center0 = ids[0];
  frames.forEach((fr, j) => {
    // センターは動かないので、読めたセンターに合う姿勢だけ（読み違いで 1 つも残らなければ 24 通り）
    let orients: number[] = [];
    for (let o = 0; o < 24; o++) if (fr.cells.every(([p, x]) => p % 9 !== 4 || center0[VIEW[o * 54 + p]] === x)) orients.push(o);
    if (!orients.length) orients = [...Array(24).keys()];
    for (let k = 0; k < K; k++) {
      const id = ids[k];
      let best = cap;
      for (const o of orients) {
        let bad = 0;
        for (const [p, x] of fr.cells) if (id[VIEW[o * 54 + p]] !== x && ++bad >= best) break;
        if (bad < best) best = bad;
        if (!best) break;
      }
      out[j * K + k] = best;
    }
  });
  return out;
}

export function alignPlan(start: CubeState, moves: readonly number[], readings: readonly { t: number; faces: readonly FaceIds[] }[], opts: Partial<AlignOptions> = {}): AlignResult {
  const o = { ...DEFAULT_ALIGN, ...opts };
  const frames = sureFrames(readings);
  const ids = statesOf(start, moves);
  const J = frames.length;
  const z = o.junk > 0 ? 1 : 0; // 始まりの前の列
  const K = ids.length + z;
  const c0 = frameCosts(frames, ids, o.cap);
  const c = new Float32Array(J * K);
  for (let j = 0; j < J; j++) {
    if (z) c[j * K] = o.junk;
    for (let k = 0; k < ids.length; k++) c[j * K + k + z] = c0[j * ids.length + k];
  }
  // 前向き: F[j][k] = c + min_{k' ≤ k} F[j-1][k']（PF = k についての前からの最小）。後ろ向き: B[j][k] = c + min_{k' ≥ k} B[j+1][k']（SB = 後ろからの最小）
  const PF = new Float32Array(J * K);
  const SB = new Float32Array(J * K);
  for (let j = 0; j < J; j++) {
    let run = Infinity;
    for (let k = 0; k < K; k++) {
      const prev = j ? PF[(j - 1) * K + k] : 0;
      const f = c[j * K + k] + prev;
      run = Math.min(run, f);
      PF[j * K + k] = run;
    }
  }
  for (let j = J - 1; j >= 0; j--) {
    let run = Infinity;
    for (let k = K - 1; k >= 0; k--) {
      const next = j < J - 1 ? SB[(j + 1) * K + k] : 0;
      const b = c[j * K + k] + next;
      run = Math.min(run, b);
      SB[j * K + k] = run;
    }
  }
  const opt = J ? PF[(J - 1) * K + K - 1] : 0;
  // 手 i の切り替わりをフレーム j と j+1 の間に置いたときの合計
  const pf = (j: number, k: number) => (j < 0 ? 0 : PF[j * K + k]);
  const sb = (j: number, k: number) => (j >= J ? 0 : SB[j * K + k]);
  const times = Float64Array.from(frames, (f) => f.t);
  const out: AlignedMove[] = [];
  for (let i = 1; i < ids.length; i++) {
    let lo = Infinity;
    let hi = -Infinity;
    for (let j = -1; j < J; j++) {
      if (pf(j, i - 1 + z) + sb(j + 1, i + z) <= opt + o.slack + 1e-6) {
        lo = Math.min(lo, j);
        hi = Math.max(hi, j);
      }
    }
    const m: AlignedMove = { move: moves[i - 1], start: lo >= 0 ? times[lo] : J ? times[0] : 0, end: hi + 1 < J ? times[hi + 1] : J ? times[J - 1] : 0 };
    if (lo < 0) m.before = true;
    if (hi + 1 >= J) m.after = true;
    if (m.before || m.after || m.end - m.start > o.uncertainMs) m.timeUncertain = true;
    out.push(m);
  }
  // いちばん小さい割り当ての 1 つ（後ろから）
  const path = new Int32Array(J);
  let k = K - 1;
  for (let j = J - 1; j >= 0; j--) {
    // F[j][k] = c + PF[j-1][k] となる k のうち、合計を保つもの
    let best = k;
    for (let kk = k; kk >= 0; kk--) {
      if (PF[j * K + kk] === PF[j * K + k] && c[j * K + kk] + pf(j - 1, kk) === PF[j * K + k]) {
        best = kk;
        break;
      }
    }
    path[j] = best - z;
    k = best;
  }
  const junkFrames = path.filter((x) => x < 0).length;
  return { moves: out, frames: J, cost: opt, costPerFrame: J - junkFrames ? (opt - junkFrames * o.junk) / (J - junkFrames) : 0, path, junkFrames, times };
}

// 手の並びの対応（編集距離の道）。a・b は手の番号。pairs = 同じ手の組、ops = 違う所
export function editAlign(a: readonly number[], b: readonly number[]): { dist: number; pairs: [number, number][] } {
  const n = a.length;
  const m = b.length;
  const d = Array.from({ length: n + 1 }, (_, i) => Int32Array.from({ length: m + 1 }, (_, j) => (i === 0 ? j : j === 0 ? i : 0)));
  for (let i = 1; i <= n; i++) for (let j = 1; j <= m; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  const pairs: [number, number][] = [];
  let i = n;
  let j = m;
  while (i > 0 && j > 0) {
    if (a[i - 1] === b[j - 1] && d[i][j] === d[i - 1][j - 1]) {
      pairs.push([i - 1, j - 1]);
      i--;
      j--;
    } else if (d[i][j] === d[i - 1][j - 1] + 1) {
      i--;
      j--;
    } else if (d[i][j] === d[i - 1][j] + 1) i--;
    else j--;
  }
  return { dist: d[n][m], pairs: pairs.reverse() };
}
