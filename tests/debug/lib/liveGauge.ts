// ライブの対戦向けの物差し（docs/history.md の「ライブの物差し: 見えている面と進み具合」）。liveMiss.debug.test.ts の LM_GAUGE=1 から使う。
// 全部の状態が合うか（今の「3D の一致」）ではなく、相手の画面で分かることが合っているかを測る:
//   映る面 = カメラに映っている面（その読みに面のある・1 列でないスロット）の 9 マスの色の並びが、本当の状態（読みから決めた姿勢で）と同じものが
//     3D の状態のどこか（24 通りの向きのどれか。本体の 3D は読みに一番合う向きで出す）にある。「状態のまま」は 3D の状態を本当の姿勢で見たとき
//   手前の 3 面 = 本当の姿勢で、カメラフレームの U・R・F（3D で見える 3 面）の 27 マスが同じ（見えていない側のピースも入る）
//   段階 = クロス前・クロス・F2L 1〜3・F2L 済・OLL 済・完成（クロスの面は正解の手順で決める）が同じ（±1 も）。その時点の段階は手順の途中で
//     クロスが崩れるたびに戻るので、進み具合は「到達段階」（3D は 300ms 続いた段階の最大・本当は段階の最大）で比べる。先走り = 3D の方が先に進んでいる
//   節目の遅れ = 本当の状態が段階 k に初めて届いた時刻から、3D の到達段階が k 以上になった時刻まで
//   ピース = 揃った位置・向きにあるピース（20 個のうち）の数の差が 2 以内
// 一致の決まりは liveReplay と同じ（時刻 t の 3D が、t − 300ms〜t の本当の状態のどれかと合えばよい）。
import { crossDone, ollDone } from "../../../src/cube/analysis";
import { slotDone, slotsFor } from "../../../src/cube/f2l";
import { type CubeState, VIEW, isSolved } from "../../../src/cube/model";
import { CORNER_FACELETS, EDGE_FACELETS } from "../../../src/cube/pattern";

export const STAGES = ["クロス前", "クロス", "F2L 1", "F2L 2", "F2L 3", "F2L 済", "OLL 済", "完成"];

export function stageOf(s: CubeState, c: number): number {
  if (isSolved(s)) return 7;
  if (c < 0 || !crossDone(s, c)) return 0;
  const k = slotsFor(c).filter((sl) => slotDone(s, c, sl)).length;
  if (k < 4) return 1 + k;
  return ollDone(s, c) ? 6 : 5;
}

const PIECES = [...EDGE_FACELETS, ...CORNER_FACELETS];
export function solvedPieces(s: CubeState): number {
  let n = 0;
  for (const p of PIECES) if (p.every((i) => s[i] === Math.floor(i / 9))) n++;
  return n;
}

// スロット slots の色の並びが同じマスの数（全部同じなら 9 × スロットの数）
function sameCells(a: CubeState, oa: number, b: CubeState, ob: number, slots: number[]): number {
  let n = 0;
  for (const s of slots) for (let c = 0; c < 9; c++) if (a[VIEW[(oa * 6 + s) * 9 + c]] === b[VIEW[(ob * 6 + s) * 9 + c]]) n++;
  return n;
}

export interface GaugeFrame {
  t: number;
  dt: number;
  shown: CubeState; // 3D に出ていた状態
  truePose: number; // 読みと正解から決めた姿勢（-1 = 分からない）
  camSlots: number[]; // カメラに映っている面のスロット
  truth: CubeState[]; // t − 300ms〜t の本当の状態（候補）
  truthReached: number[]; // その候補までの本当の到達段階（段階の最大）
  solving: boolean; // 推定（ソルブ中）か
}

const HOLD_MS = 300; // 3D の段階はこれだけ続いたら「到達」にする（回している途中にクロスが崩れるのは数えない）
const EYE = [0, 1, 2]; // カメラフレームの U・R・F（3D は少し上・右から見下ろす）

export class LiveGauge {
  readonly T: Record<string, number> = {};
  private stageFirst: number[] = new Array(8).fill(Infinity); // 3D の到達段階が初めて k 以上になった時刻
  private reached = 0; // 3D の到達段階（300ms 続いた段階の最大）
  private hold = { st: -1, since: 0 };
  private pieceDiff = { sum: 0, n: 0 };
  readonly changes: string[] = []; // 3D の段階・本当の段階が変わった所（LM_GAUGE=2 で出す）
  private lastKey = "";
  constructor(private readonly cross: number) {}
  private add(k: string, v: number) {
    this.T[k] = (this.T[k] ?? 0) + v;
  }
  frame(g: GaugeFrame): void {
    const { dt } = g;
    this.add("all", dt);
    // 段階・ピース
    const st = stageOf(g.shown, this.cross);
    if (st !== this.hold.st) this.hold = { st, since: g.t };
    if (g.t - this.hold.since >= HOLD_MS && st > this.reached) this.reached = st;
    for (let k = 0; k <= this.reached; k++) if (this.stageFirst[k] === Infinity) this.stageFirst[k] = g.t;
    if (g.truthReached.includes(this.reached)) this.add("reached", dt);
    if (g.truthReached.some((x) => Math.abs(x - this.reached) <= 1)) this.add("reached1", dt);
    if (this.reached > Math.max(...g.truthReached)) this.add("ahead", dt);
    const ts = g.truth.map((s) => stageOf(s, this.cross));
    const key = `3D ${STAGES[st]} / 本当 ${[...new Set(ts)].map((x) => STAGES[x]).join("|")}`;
    if (key !== this.lastKey) this.changes.push(`${(g.t / 1000).toFixed(2)}s ${key}`);
    this.lastKey = key;
    if (ts.includes(st)) this.add("stage", dt);
    if (ts.some((x) => Math.abs(x - st) <= 1)) this.add("stage1", dt);
    const ps = solvedPieces(g.shown);
    const d = Math.min(...g.truth.map((s) => Math.abs(solvedPieces(s) - ps)));
    if (d <= 2) this.add("pieces2", dt);
    this.pieceDiff.sum += d * dt;
    this.pieceDiff.n += dt;
    if (g.truth.some((s) => s.every((v, i) => v === g.shown[i]))) this.add("full", dt);
    // 面（3D の向きは本体の選び方を真似ず、3D の状態を本当の姿勢で見る。「一番合う向き」は 3D の向きを 24 通りから選べたら）
    if (g.truePose < 0) return;
    this.add("posed", dt);
    const o = g.truePose;
    if (g.truth.some((s) => sameCells(g.shown, o, s, o, EYE) === 27)) this.add("eye3", dt);
    if (g.truth.some((s) => sameCells(g.shown, o, s, o, [2]) === 9)) this.add("eyeF", dt);
    if (!g.camSlots.length) return;
    const n9 = 9 * g.camSlots.length;
    this.add("cam", dt);
    const best = Math.max(...g.truth.map((s) => sameCells(g.shown, o, s, o, g.camSlots)));
    if (best === n9) this.add("camState", dt);
    this.add("camCells", (dt * best) / n9);
    let any = false;
    for (let q = 0; q < 24 && !any; q++) any = g.truth.some((s) => sameCells(g.shown, q, s, o, g.camSlots) === n9);
    if (any) this.add("camAny", dt);
    const full = g.truth.some((s) => s.every((v, i) => v === g.shown[i]));
    if (!full) {
      this.add("camMiss", dt);
      if (any) this.add("camAnyMiss", dt);
    }
  }
  // 節目の遅れ（ms）: 本当の状態が段階 k に初めて届いた時刻 → 3D が初めて k 以上になった時刻。truthFirst[k] は正解の手の回し終わりの時刻
  delays(truthFirst: number[]): (number | null)[] {
    return truthFirst.map((t, k) => (Number.isFinite(t) ? (Number.isFinite(this.stageFirst[k]) ? this.stageFirst[k] - t : null) : null));
  }
  summary(truthFirst: number[]) {
    const p = (k: string, of = "all") => (this.T[of] ? Math.round((1000 * (this.T[k] ?? 0)) / this.T[of]) / 10 : null);
    return {
      full: p("full"),
      cam: p("camAny", "cam"),
      camState: p("camState", "cam"),
      camCells: p("camCells", "cam"),
      camWhenMiss: p("camAnyMiss", "camMiss"),
      eyeF: p("eyeF", "posed"),
      eye3: p("eye3", "posed"),
      reached: p("reached"),
      reached1: p("reached1"),
      ahead: p("ahead"),
      stage: p("stage"),
      stage1: p("stage1"),
      pieces2: p("pieces2"),
      pieceDiff: this.pieceDiff.n ? Math.round((10 * this.pieceDiff.sum) / this.pieceDiff.n) / 10 : null,
      camShare: p("cam"),
      delays: this.delays(truthFirst),
    };
  }
}

// 本当の状態が段階 k に初めて届いた時刻（その手の回し終わり。始まりで既に届いていれば -Infinity）
export function truthStageTimes(S: CubeState[], ends: number[], cross: number): number[] {
  const out = new Array(8).fill(Infinity);
  S.forEach((s, j) => {
    const st = stageOf(s, cross);
    for (let k = 0; k <= st; k++) if (out[k] === Infinity) out[k] = j === 0 ? -Infinity : ends[j - 1];
  });
  return out;
}
