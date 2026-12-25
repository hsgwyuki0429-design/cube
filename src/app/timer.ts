// スマートキューブ風のタイマー: スクランブル誘導 → インスペクション → 最初の1手で開始 → 完成で停止。
//
// 時間は「最初の手の回し始め」から「最後の手の回し終わり」まで（フレームの記録から、誤差はフレーム間隔の半分程度）。
// 止めた瞬間はリアルタイムの追跡からの速報値を出し、計測中に録画しておいた全フレームを別の Worker で
// 1枚ずつ解析し直して、数秒〜数十秒後に時間と手順を確定する（リアルタイムでは処理が追いつかないフレームも使う）。
import { fitLog, tiltStore } from "./phoneTilt";
import { cfopSplits } from "../cube/stages";
import { type WideGroup, countMoves } from "../cube/wideMoves";
import { type CubeState, MOVE_NAMES, applyMoves, invertMoves, isSolved, moveFace, movesToString, parseMoves, relativeMove, rotateOrientation, solvedState, statesEqual } from "../cube/model";
import { randomScramble, solveBetween, solveState } from "../cube/solver";
import { STICKERS } from "../aruco/design";
import { StartDetector } from "./startDetect";
import { StopDetector } from "./stopDetect";
import { PadState, onPadEvent, padConnected } from "./ganTimer";
import { markPhase } from "./crashGuard";
import { ScrambleGuide, undoToGuide } from "./scrambleGuide";
import type { TrackUpdate } from "../track/engine";
import type { FrameMessage } from "../vision/protocol";
import { mergeQuickRepeats } from "../track/merge";
import type { LiveStop } from "../track/stopCut";
import type { RefineResult } from "../vision/refine";
import type { MotionTrack } from "../track/shape/latticeMotion";
import { dropClip, keepClip, loadClips } from "./clips";
import { type SolveRecording, controller } from "./controller";
import { settingsStore } from "./settings";
import { type Solve, type StartWhy, loadSolves, saveSolves } from "./storage";
import { createStore } from "./store";
import { LiveReads } from "./liveReads";

export type TimerPhase = "idle" | "preparing" | "scrambling" | "inspection" | "solving" | "done";

export interface TimerState {
  phase: TimerPhase;
  scramble: number[];
  guide: number[]; // スクランブルの案内（揃った状態からならスクランブルそのもの。途中で作り直さない）
  guideDone: number; // guide のうち済んだ手数
  guideHalf: boolean; // 次の手（半回転）を半分だけ回した
  guideFix: number[] | null; // 案内からずれたときに戻す手（空 = ずれていない。null = 近くに戻り道がない）
  guideLost: boolean; // 見失って、見えているマスだけで状態を作り直した（全部の面を見直すまで、戻す手は出せない）
  recomputing: boolean; // 崩れた状態から始めたときの案内を計算中
  inspectionStart: number;
  startT: number;
  startIndex: number;
  liveMoves: number;
  result: Solve | null;
  solves: Solve[];
  message: string | null;
  analysisProgress: number; // 精密解析の進み具合（0..1）
  analysisStartedAt: number; // 精密解析を始めた時刻（残り時間の目安に使う）
}

export const timerStore = createStore<TimerState>({
  phase: "idle",
  scramble: [],
  guide: [],
  guideDone: 0,
  guideHalf: false,
  guideFix: [],
  guideLost: false,
  recomputing: false,
  inspectionStart: 0,
  startT: 0,
  startIndex: 0,
  liveMoves: 0,
  result: null,
  solves: loadSolves(),
  message: null,
  analysisProgress: 0,
  analysisStartedAt: 0,
});

let target: CubeState | null = null;
let guide: ScrambleGuide | null = null;
let onPathMoves = 0; // 最後に案内の道筋の上にいたときの、追跡の手の数（戻り道が見つからないときに、その後の手を逆にたどる）
let readyMoves = 0;
let warned8 = false;
let warned12 = false;
let recording = false;
let replanKey = ""; // スクランブルの案内を作り直した追跡の状態（同じ状態で何度も作り直さない）
const startDetector = new StartDetector(); // インスペクション中に回し始めたか（src/app/startDetect.ts）
// 停止の案（docs/history.md の「止めた瞬間のタイムのずれと 1 面での早すぎる停止」）:
//   止めたときのタイムの終わりを、揃いが落ち着いて見え始めたフレーム（StopDetector.settledAt）にする（既定。?stopsettle=0 でやめる:
//   「止めた瞬間のタイム合わせを既定にした」）
//   追跡の揃いの見え方が 1 面だけなら、2 面が揃って見えるか、揃いが落ち着いたまま STOP_ONE_MS たつまで止めない（既定。?stopone=0 でやめる。
//   ライブの rotBits と組で既定にした: 「ライブの既定を決めた」）
const STOP_Q = typeof location === "undefined" ? new URLSearchParams() : new URLSearchParams(location.search);
const STOP_SETTLE = STOP_Q.get("stopsettle") !== "0";
const STOP_ONE_MS = 400;
const stopDetector = new StopDetector({ oneFaceMs: STOP_Q.get("stopone") === "0" ? 0 : STOP_ONE_MS }); // 計測中に完成したか（src/app/stopDetect.ts）
let startWhy: StartWhy | null = null; // 始めた理由（記録の Solve.edges）
const liveReads = new LiveReads(); // ライブが読んだマス（記録の Solve.liveReads。結果カード）

const POSTROLL_MS = 1200; // 止めた後も録画を続ける時間（最後の手の回し終わりを確かめる）

// 時刻つきの手（キューブ固定の手、そのときの姿勢、回し始め・回し終わり）
interface TimedMove {
  move: number;
  orient: number;
  start: number;
  end: number;
  inferred?: boolean;
}

function liveTimed(u: TrackUpdate, from: number, to = u.moves.length): TimedMove[] {
  const moves = u.moves.slice(from, to).map((m, i) => {
    const tm = u.timings?.[from + i];
    return { ...m, start: tm?.start ?? m.t0 ?? m.t, end: tm?.end ?? m.t };
  });
  return mergeQuickRepeats(moves).map((m) => ({ move: m.move, orient: m.orient, start: m.start, end: Math.max(m.start, m.end), ...(m.inferred ? { inferred: true } : {}) }));
}

const selfView = () => settingsStore.get().viewpoint === "user" && !controller.store.get().demo;
const viewOrient = (o: number) => (selfView() ? rotateOrientation(o, "y", 2) : o);

function setGuide(from: CubeState, moves: number[]): void {
  guide = new ScrambleGuide(from, moves);
  onPathMoves = controller.store.get().track?.moves.length ?? 0;
  timerStore.set({ guide: moves, guideDone: 0, guideHalf: false, guideFix: [], guideLost: false, recomputing: false });
  controller.setGuidePath({ start: Array.from(from), moves });
}

// 次に回す手（案内の表示・デモ）: 戻す手があればその先頭、半回転の途中なら残りの 1/4 回転
export function nextGuideMove(t: TimerState): number | null {
  if (t.guideFix === null) return null;
  if (t.guideFix.length) return t.guideFix[0];
  const m = t.guide[t.guideDone];
  if (m === undefined) return null;
  return t.guideHalf ? moveFace(m) * 3 : m;
}

export async function newScramble(): Promise<void> {
  const cube = controller.store.get().cube;
  if (!cube) {
    timerStore.set({ message: "先にキューブをスキャンしてください。" });
    return;
  }
  // 「揃った状態から開始」の直後も確かめずにすぐスクランブルを出す（2026-11。揃っているかを確かめる段階は待たされたのでやめ、削除した）
  await makeScramble();
}

async function makeScramble(): Promise<void> {
  const track = controller.store.get().track;
  const cube = controller.store.get().cube;
  if (!cube) return;
  timerStore.set({ phase: "preparing", message: null, result: null });
  // ?scramble=…: 決まったスクランブル（偽のカメラの動画で通す E2E: tests/debug/fakeCamVideo.debug.test.ts）
  const fixed = typeof location === "undefined" ? null : new URLSearchParams(location.search).get("scramble");
  const scramble = fixed ? parseMoves(fixed) : await randomScramble();
  target = applyMoves(solvedState(), scramble);
  const current = Uint8Array.from(track?.state ?? cube.state);
  timerStore.set({ phase: "scrambling", scramble });
  if (isSolved(current)) setGuide(current, scramble);
  else {
    timerStore.set({ recomputing: true });
    setGuide(current, await solveBetween(current, target));
  }
}

export function cancelTimer(): void {
  target = null;
  if (recording) controller.cancelAnalysis();
  recording = false;
  timerStore.set({ phase: "idle", guide: [], scramble: [], message: null });
}

function onTrack(u: TrackUpdate): void {
  const s = timerStore.get();
  const state = Uint8Array.from(u.state);
  if (s.phase === "scrambling" && target) {
    if (statesEqual(state, target)) {
      readyMoves = u.moves.length;
      startDetector.reset();
      startWhy = null;
      warned8 = warned12 = false;
      controller.beep(660, 0.15);
      timerStore.set({ phase: "inspection", inspectionStart: performance.now(), guideDone: s.guide.length, guideHalf: false, guideFix: [], guideLost: false, recomputing: false });
      recording = false;
      // 精密解析をここ（スクランブルの状態が分かっている所）から進める。止めたときには大半が終わっている
      controller.startAnalysis({ state, keep: readyMoves, timed: true }).then((ok) => {
        recording = ok && timerStore.get().phase !== "idle";
        if (recording) markPhase("solving");
      });
      return;
    }
    if (!guide || s.recomputing) return;
    const pos = guide.locate(state, s.guideDone);
    let fix = pos.fix;
    if (fix && !fix.length) onPathMoves = u.moves.length;
    // 近くに戻り道がない（追跡がしばらく見失っていた）: 道筋から外れた後に読めた手を逆にたどる。
    // 見えている色に合わせて作り変えた後（手順がつながらない）・たどる手がないときは、いまの状態からスクランブルの状態までを
    // 1 回だけ作り直す（作り変えで状態が飛ぶと、戻し方のないまま案内が止まっていた）
    // 上書きした直後は見えていない面が推測なので、全部の面を見直すまで待つ（推測から作った案内は間違う）
    if (fix === null && u.guessed) {
      timerStore.set({ guideFix: null, guideLost: true });
      return;
    }
    const snapped = !!u.base && u.base.at >= onPathMoves;
    // 読めた手をたどっても道筋に戻らないとき（手の抜け・読み違い）も作り直す（間違った戻し方を出さない）
    if (fix === null && !snapped) fix = undoToGuide(guide, state, u.moves.slice(onPathMoves).map((m) => m.move), s.guideDone);
    if (fix === null) {
      const key = `${u.base?.n ?? 0}:${u.moves.length}`;
      if (replanKey !== key && target) {
        replanKey = key;
        const want = target;
        timerStore.set({ recomputing: true });
        solveBetween(state, want)
          .then((ms) => {
            if (timerStore.get().phase === "scrambling" && target === want) setGuide(state, ms);
          })
          .catch(() => timerStore.set({ recomputing: false }));
      }
      return;
    }
    timerStore.set({ guideDone: pos.done, guideHalf: pos.half, guideFix: fix, guideLost: false });
    return;
  }
  if (s.phase === "inspection") {
    // 回し始めたか: 見え方が ID でスクランブルの状態から確かに変わり、層が動いたのをフレームで見たとき（src/app/startDetect.ts）
    // GAN タイマーをつないでいれば、タイマーから手を離した時に始める（src/app/ganTimer.ts）
    if (padConnected()) return;
    const startT = startDetector.push(u, readyMoves, u.observation.t);
    if (startT === null) return;
    startWhy = startDetector.why;
    beginSolve(startT, u.moves.length);
    return;
  }
  if (s.phase === "solving") {
    timerStore.set({ liveMoves: Math.max(0, u.moves.length - s.startIndex) });
    // タイマーをつないでいれば、タイマーで止めるまで待つ（止めた時刻とタイムはタイマーのもの）。追跡が揃っても、そのフレームの
    // 見え方が ID で揃いと食い違えば止めない（src/app/stopDetect.ts）
    if (u.solved && !padConnected() && stopDetector.trackedSolved(u.observation.t)) finish(u, "tracked");
    else if (!u.solved) stopDetector.trackedUnsolved();
  }
}

function beginSolve(startT: number, liveCount: number): void {
  timerStore.set({ phase: "solving", startT, startIndex: readyMoves, liveMoves: Math.max(0, liveCount - readyMoves) });
  controller.recorder.keepMs = 150000;
  controller.solvingStarted(startT);
  stopDetector.reset();
  controller.beep(990, 0.08);
}

// GAN タイマーの知らせ: 計測が始まったらソルブを始め、止まったらタイマーのタイムで止める。
// 開始の時刻は止めたときに「停止の知らせが届いた時刻 − タイム」で決め直す（Bluetooth の届く遅れを打ち消す）
function onPad(e: { state: PadState; timeMs?: number }, at: number): void {
  const s = timerStore.get();
  if (e.state === PadState.RUNNING && s.phase === "inspection") {
    startWhy = { how: "pad" };
    beginSolve(at, controller.store.get().track?.moves.length ?? readyMoves);
    return;
  }
  if (e.state === PadState.STOPPED && s.phase === "solving" && e.timeMs !== undefined) finish(controller.store.get().track, "pad", undefined, { startT: at - e.timeMs, stopT: at, ms: e.timeMs });
}

// フレームごとの見え方を ID で見る: インスペクション中は回し始めたか（スクランブルの状態から変わったか）、計測中は完成したか。
// 追跡を見失っていても止められる（src/app/stopDetect.ts）
function onFrame(m: FrameMessage): void {
  const phase = timerStore.get().phase;
  if (phase === "inspection") {
    startDetector.frame(m.t, m.sight, target);
    return;
  }
  if (phase !== "solving" || padConnected()) return;
  const at = stopDetector.frame(m.t, m.sight);
  if (at !== null) finish(controller.store.get().track, "look", at);
  // 1 面の見え方で待っていた追跡の揃い（?stopone）
  else if (stopDetector.trackedReady()) finish(controller.store.get().track, "tracked");
}

function splitsOf(start: CubeState, moves: TimedMove[], startT: number): Solve["splits"] {
  const sp = cfopSplits(start, moves.map((m) => m.move));
  return sp?.map((x) => ({ name: x.name, moves: x.index, t: x.index > 0 ? moves[x.index - 1].end - startT : 0 }));
}

// 手順から決まる記録の項目（手・TPS・分割タイム）
// wide: 2 層回し・中層回しの組（中層回しは 1 手に数える）
function solveFields(start: CubeState, moves: TimedMove[], startT: number, timeMs: number, wide?: WideGroup[]): Pick<Solve, "moves" | "tps" | "splits"> {
  return { moves: solveMoves(moves, startT), tps: countMoves(moves.length, wide) / Math.max(0.001, timeMs / 1000), splits: splitsOf(start, moves, startT) };
}

function solveMoves(moves: TimedMove[], startT: number): Solve["moves"] {
  return moves.map((m) => ({
    m: MOVE_NAMES[m.move],
    r: MOVE_NAMES[relativeMove(m.move, viewOrient(m.orient))],
    t: Math.round(m.end - startT),
    s: Math.round(m.start - startT),
    o: m.orient,
    ...(m.inferred ? { inferred: true } : {}),
  }));
}

// 見えた通りの 3D 再生の材料（RefineResult.motion）を記録の形に: 時刻を計測開始から、向きは 16ms ごとに 1 つ（端末に残す量を抑える）
function motionOf(m: MotionTrack, begin: number): NonNullable<Solve["motion"]> {
  const poses: number[][] = [];
  let last = -Infinity;
  for (const p of m.poses) {
    if (p[0] - last < 16) continue;
    last = p[0];
    poses.push([Math.round(p[0] - begin), ...p.slice(1).map((v) => Math.round(v * 1000) / 1000)]);
  }
  return {
    poses,
    curves: m.curves.map((c) => ({ i: c.i, pts: c.pts.map((p) => [Math.round(p[0] - begin), Math.round(p[1] * 1000) / 1000]) })),
    ...(m.wide?.length ? { wide: m.wide.map((g) => ({ i: g.i, n: g.n })) } : {}),
  };
}

// 計測中の向き（controller.poseLog）を 100ms ごとに 1 つ、計測開始からの時刻で
function posesOf(startT: number, endT: number): number[][] {
  const out: number[][] = [];
  let last = -Infinity;
  for (const p of controller.poseLog) {
    if (p.t < startT - 500 || p.t > endT + 500 || p.t - last < 100) continue;
    last = p.t;
    out.push([Math.round(p.t - startT), ...p.q.map((v) => Math.round(v * 1000) / 1000)]);
  }
  return out;
}

// リザルト画面が計算した、この回し方でいちばんよいスマホの角度を記録に残す（src/app/angleTarget.ts）
export const noteBestDown = (id: string, bestDown: number) => updateSolve(id, { bestDown });

function updateSolve(id: string, patch: Partial<Solve>): void {
  const solves = timerStore.get().solves.map((x) => (x.id === id ? { ...x, ...patch } : x));
  saveSolves(solves);
  const result = timerStore.get().result;
  timerStore.set({ solves, result: result?.id === id ? { ...result, ...patch } : result });
}

type StopReason = "tracked" | "look" | "manual" | "pad";

// GAN タイマーで止めた: タイマーの開始・停止の時刻（performance.now()）とタイム
interface PadStop {
  startT: number;
  stopT: number;
  ms: number;
}

function finish(u: TrackUpdate | null, how: StopReason, lookT?: number, pad?: PadStop): void {
  const s0 = timerStore.get();
  // タイマーで止めたときは、開始もタイマーの時刻（停止の時刻 − タイム）にする
  const s = pad ? { ...s0, startT: pad.startT } : s0;
  const startState = target ?? solvedState();
  const endIndex = u?.moves.length ?? s.startIndex;
  const moves = u ? liveTimed(u, s.startIndex) : [];
  const stopT = performance.now();
  const rawEnd = pad ? pad.stopT : how === "tracked" && moves.length ? moves[moves.length - 1].end : how === "look" && lookT !== undefined ? lookT : stopT;
  // 揃いが落ち着いて見え始めたフレーム（回し始めより後のときだけ。?stopsettle=0 で使わない）
  const settled = STOP_SETTLE && (how === "tracked" || how === "look") ? stopDetector.settledAt() : null;
  const endT = settled !== null && settled > s.startT ? settled : rawEnd;
  const timeMs = pad ? pad.ms : Math.max(0, endT - s.startT);
  const inspectionMs = s.startT - s.inspectionStart;
  const penalty: Solve["penalty"] = settingsStore.get().inspection ? (inspectionMs > 17000 ? "DNF" : inspectionMs > 15000 ? "+2" : "") : "";
  const analyze = recording && controller.capturing;
  const reads = liveReads.sum(s.startT, endT);
  const solve: Solve = {
    id: `${Date.now()}`,
    date: Date.now(),
    scramble: movesToString(s.scramble),
    timeMs,
    penalty,
    moves: solveMoves(moves, s.startT),
    tps: timeMs > 0 ? moves.length / (timeMs / 1000) : 0,
    // ソルブ中に見えている色に合わせて作り変えた（手順がつながらない）ときは、分割タイムは精密解析で決める
    splits: how === "tracked" && !(u?.base && u.base.at > s.startIndex) ? splitsOf(startState, moves, s.startT) : undefined,
    tracked: how !== "manual",
    ...(pad ? { pad: { ms: pad.ms } } : {}),
    poses: posesOf(s.startT, endT),
    edges: { ...(startWhy ? { start: startWhy } : {}), stop: how === "look" || how === "tracked" ? { ...(stopDetector.why ?? { how: how === "look" ? "ids" : "tracked" }), ...(endT !== rawEnd ? { settle: Math.round(rawEnd - endT) } : {}) } : { how } },
    ...(reads.frames ? { liveReads: reads } : {}),
    ...(analyze ? { analysis: "pending" as const, provisionalMs: timeMs } : {}),
    stickers: STICKERS.arucoDesign,
    view: selfView() ? "user" : "camera",
    ...(tiltStore.get().down !== null ? { phoneDown: Math.round(tiltStore.get().down!), phoneFit: { ...fitLog } } : {}),
  };
  fitLog.ms = 0;
  const solves = [solve, ...s.solves];
  saveSolves(solves);
  controller.beep(1320, 0.2);
  target = null;
  recording = false;
  timerStore.set({ phase: "done", result: solve, solves, analysisProgress: 0 });
  // 速報値の開始・終了（止めた後のフレームで更新し、精密解析で決めきれなかった端に使う）
  // ライブが揃ったと判断して止めた時刻: 見え方で止めたら揃いが見え始めたフレーム、追跡で止めたらその観測の時刻。精密解析はその前の
  // 最後の揃いで手順を打ち切る（止めた後の手は数えない: src/track/stopCut.ts）。手動・GAN タイマーは渡さない（タイマーの時刻のまま）
  // （at〜until は揃って見えていたフレーム: until は止めると決めたフレーム）
  const hold = stopDetector.why?.hold ?? 0;
  const stop: LiveStop | undefined = how === "look" && lookT !== undefined ? { at: lookT, until: lookT + hold } : how === "tracked" && u ? { at: u.observation.t, until: u.observation.t } : undefined;
  const live: LiveSpan = { id: solve.id, start: startState, startT: s.startT, endT, how, stopT, ...(stop ? { stop } : {}), ...(endT !== rawEnd ? { settled: true } : {}) };
  window.setTimeout(async () => {
    // 速報値を、止めた後のフレーム（最後の手が止まったところ）も使って更新する
    if (how === "tracked") await refreshLive(live, s.startIndex, endIndex);
    // 次のソルブ（とフリーの追跡）のための解析は、この解析が終わってから始める（同じ解析の Worker で取り合うと、確定が数倍遅れた）
    // 解析する録画の範囲は寄せる前の終わりから（?stopsettle でも精密解析の入力は変えない）
    if (analyze) void analyzeRecording(live, how === "manual" || how === "pad" ? stopT : rawEnd);
    else controller.cancelAnalysis();
  }, POSTROLL_MS);
}

interface LiveSpan {
  id: string;
  start: CubeState;
  startT: number;
  endT: number;
  how: StopReason;
  stop?: LiveStop; // ライブが揃ったと判断して止めた時刻（RefineInput.stop）
  stopT: number; // 止めた時刻（止めてから確定するまで: Solve.settleMs）
  cap?: SolveRecording | null; // このソルブの録画（解析の間に次のソルブへ進んでも、動画を残せるように）
  zero?: number; // 記録の手の時刻 0（精密解析で手順を決めたとき。なければ startT）
  settled?: boolean; // タイムの終わりを揃いが落ち着いたフレームに寄せた（?stopsettle。止めた後のフレームで追跡の手の時刻に戻さない）
}

async function refreshLive(live: LiveSpan, from: number, to: number): Promise<void> {
  const u = await controller.vision?.query();
  if (!u || u.moves.length < to) return;
  const moves = liveTimed(u, from, to);
  if (!moves.length || !isSolved(applyMoves(live.start, moves.map((m) => m.move)))) return;
  const cur = timerStore.get().solves.find((x) => x.id === live.id);
  if (!cur || cur.analysis === "done") return;
  // タイマーで止めた: タイムはタイマーのまま。手順だけ止めた後のフレームで更新する
  if (live.how === "pad") {
    updateSolve(live.id, solveFields(live.start, moves, live.startT, cur.timeMs));
    return;
  }
  // 回し始めは、層が動き出したフレームが分かったときだけ更新する（分からない手の開始は前の読みが最後に見えた時刻で、指で隠して
  // いた間が長いとその分だけ前になり、タイムが長くなっていた）
  const first = u.timings?.[from];
  const begin = first?.exact ? Math.max(first.start, live.startT - 600) : live.startT;
  live.startT = begin;
  if (!live.settled) live.endT = moves[moves.length - 1].end;
  const timeMs = Math.max(0, live.endT - begin);
  updateSolve(live.id, { timeMs, provisionalMs: timeMs, ...solveFields(live.start, moves, begin, timeMs) });
}

// 先に出したタイム（Solve.quickTime）を速報値に戻す（解析が完成までつながらず、タイムを解析で決められなかったとき）
function unquick(id: string): Partial<Solve> {
  const cur = timerStore.get().solves.find((x) => x.id === id);
  return cur?.quickTime ? { quickTime: undefined, ...(cur.provisionalMs !== undefined ? { timeMs: cur.provisionalMs } : {}) } : {};
}

async function analyzeRecording(live: LiveSpan, endT: number): Promise<void> {
  // 解析の段階の印を残す（落ちずに終わったら消す。落ちたら次から軽くする: src/app/crashGuard.ts）
  markPhase("finishing");
  try {
    await analyzeRecordingInner(live, endT);
  } finally {
    markPhase(null);
    // 「動画と比べる」で見る動画を残す（src/app/clips.ts）
    if (timerStore.get().solves.some((x) => x.id === live.id)) void keepClip(live.cap ?? null, live.id, live.zero ?? live.startT);
    // 止めてから確定（一部推定・速報値も）するまで（結果カード）
    if (timerStore.get().solves.some((x) => x.id === live.id)) updateSolve(live.id, { settleMs: Math.round(performance.now() - live.stopT) });
  }
}

async function analyzeRecordingInner(live: LiveSpan, endT: number): Promise<void> {
  const { id, start, how } = live;
  const rec = controller.recorder;
  const to = endT + POSTROLL_MS - 100;
  // インスペクションから進めてきた解析に、止めた所までの録画を渡し切り、完成の状態で解き直す
  // 2 回目（深い解き直し。数十秒かかることがある）に入る前の結果で、タイムの両端がフレームから決まっていれば、タイムだけ先に出す
  // （手順は解析が終わるまで速報値。終わったら下でいつも上書きする）。GAN タイマーで止めたときはタイマーのタイムのまま
  const onQuick = (q: RefineResult) => {
    if (how === "pad" || q.start === null || q.end === null || q.startUncertain || q.endUncertain || q.end <= q.start) return;
    if (!q.solved && !q.gapped) return; // 終わりが後ろ向きに追えた最後の手でない
    const cur = timerStore.get().solves.find((x) => x.id === id);
    if (cur?.analysis !== "pending") return;
    updateSolve(id, { timeMs: q.end - q.start, quickTime: true });
  };
  // 既定はオフ（URL の ?quicktime=1 で使う）: 精密解析の調整は 240fps の新しい土台で測り直すまで保留（docs/history.md の「止めた後の解き直し全体を時間で打ち切る・タイムを先に出す」）
  const quickOn = typeof location !== "undefined" && new URLSearchParams(location.search).get("quicktime") === "1";
  let late: MotionTrack | null = null;
  let motionBegin: number | null = null;
  const pending = await controller.endAnalysis(to, solvedState(), (p) => timerStore.set({ analysisProgress: p }), live.stop, { solveId: id, startT: live.startT, endT, how }, quickOn ? onQuick : undefined, (m) => {
    // 3D の材料の残り（手順とタイムを出した後に届く）。手順を記録に入れた後なら、その時刻の始まりに合わせて差し替える
    late = m;
    const cur = timerStore.get().solves.find((x) => x.id === id);
    if (motionBegin !== null && cur) updateSolve(id, { motion: motionOf(m, motionBegin), tps: countMoves(cur.moves.length, m.wide) / Math.max(0.001, cur.timeMs / 1000) });
  });
  live.cap = controller.lastRecording;
  // 調査用（E2E テストが読む）
  const debug: { recording: unknown; result?: RefineResult } = { recording: { frames: rec.frames, dropped: rec.dropped, bitrate: rec.bitrate } };
  (window as unknown as { __cubevisionAnalysis?: unknown }).__cubevisionAnalysis = debug;
  if (!pending) {
    updateSolve(id, { analysis: "failed", ...unquick(id) });
    return;
  }
  let result: RefineResult;
  timerStore.set({ analysisStartedAt: performance.now(), analysisProgress: 0 });
  try {
    result = await pending;
  } catch (e) {
    console.warn("refine failed", e);
    updateSolve(id, { analysis: "failed", ...unquick(id) });
    return;
  }
  markPhase("saving");
  debug.result = result;
  const forcedEnd = (how === "manual" || how === "pad") && result.forced > 0;
  const startSure = !result.startUncertain;
  const endSure = !result.endUncertain && !forcedEnd;
  // 完成までつながらなかった: 手順はリアルタイムのまま。タイムは、解析でフレームから決められた端（最初の手の回し始め・後ろ向きに
  // 追えた最後の手の回し終わり）だけ解析の時刻にして「確定（一部推定）」にする。どちらの端も決められなければ速報値のまま
  if (!result.solved || !result.moves.length || result.start === null || result.end === null) {
    const begin = result.moves.length && result.start !== null && startSure ? result.start : live.startT;
    const finish = result.gapped && result.end !== null && endSure && result.end > begin ? result.end : live.endT;
    if (how === "pad") {
      // タイマーで止めた: タイムはタイマーのもの。手順はリアルタイムのまま（解析では完成までつながらなかった）
      updateSolve(id, { analysis: "partial", ...unquick(id) });
      return;
    }
    if (begin === live.startT && finish === live.endT) {
      updateSolve(id, { analysis: "failed", ...unquick(id) });
      return;
    }
    const cur = timerStore.get().solves.find((x) => x.id === id);
    const timeMs = Math.max(0, finish - begin);
    updateSolve(id, { analysis: "partial", timeMs, quickTime: undefined, ...(cur?.moves.length ? { tps: cur.moves.length / Math.max(0.001, timeMs / 1000) } : {}) });
    return;
  }
  // 時間がかかっても結果は出す: 手順は解析のものにする。タイムの端は、フレームから決められた端は解析の時刻、決められなかった端
  // （最初・最後の手が写っていない・手動で止めて最後に見えない手を足した）はリアルタイムの時刻を使い、「確定（一部推定）」にする。
  // リアルタイムが最初の数手を取りこぼしていた（解析の最初の手より後に始まっていた）ら、解析の最初の手の回し始めを使う
  let begin = startSure ? result.start : Math.min(live.startT, result.start);
  const finish = endSure ? result.end : Math.max(live.endT, begin);
  let timeMs = Math.max(0, finish - begin);
  // タイマーで止めた: タイムはタイマーのもの（WCA と同じ: 手を離してから置くまで）。解析のタイム（最初の手の回し始め〜最後の手の
  // 回し終わり）は比べるために残す: lead = 手を離してから回し始めるまで、tail = 回し終えてから手を置くまで
  let padPatch: Partial<Solve> = {};
  const cur = timerStore.get().solves.find((x) => x.id === id);
  if (how === "pad" && cur?.pad) {
    padPatch = { pad: { ms: cur.pad.ms, ...(startSure && endSure ? { visionMs: Math.round(timeMs), lead: Math.round(result.start - live.startT), tail: Math.round(live.endT - result.end) } : {}) } };
    begin = live.startT;
    timeMs = cur.pad.ms;
  }
  // 始まりの状態が案内と違っていた（スクランブルを間違えて回していた）: 解析は完成から後ろ向きにたどって手順を出している。
  // 記録のスクランブルを、実際の始まりの状態になるものに書き換える（再生・分割タイムが手順と合うように）
  let from = start;
  let scramble: string | undefined;
  if (result.startState) {
    from = Uint8Array.from(result.startState);
    try {
      scramble = movesToString(invertMoves(await solveState(from)));
    } catch (e) {
      console.warn("スクランブルを作り直せませんでした", e);
    }
  }
  const liveEdges: ("start" | "end")[] = how === "pad" ? [] : [...(startSure ? [] : ["start" as const]), ...(endSure ? [] : ["end" as const])];
  // 止めた後の手として外した手の数を、止めた理由に残す（記録の Solve.edges.stop.cut）
  // 最後の手の回し終わりを回し始めと止めた時刻の真ん中にした（近似）ときは、その印と幅も残す（endApprox・approxMs。確定のまま）
  const approx = result.endApproxMs !== undefined && endSure ? { endApprox: true, approxMs: result.endApproxMs } : {};
  const edges = result.stopCut && cur?.edges?.stop ? { edges: { ...cur.edges, stop: { ...cur.edges.stop, cut: result.stopCut.dropped, cutBy: result.stopCut.how, ...approx } } } : {};
  motionBegin = begin;
  live.zero = begin;
  const motion = late ?? result.motion;
  updateSolve(id, {
    analysis: startSure && endSure ? "done" : how === "pad" ? "done" : "partial",
    quickTime: undefined,
    ...(liveEdges.length ? { liveEdges } : {}),
    timeMs,
    ...padPatch,
    ...solveFields(from, result.moves, begin, timeMs, result.motion?.wide),
    ...(motion ? { motion: motionOf(motion, begin) } : {}),
    ...(scramble !== undefined ? { scramble } : {}),
    ...(result.method ? { refineMethod: result.method } : {}),
    ...edges,
    tracked: true,
  });
}

// 動画ファイル（スロー撮影など）の精密解析の結果を記録に足す。scramble: 揃った状態から回したスクランブル（動画の始まりの状態）。
// 最初・最後の手が直接見えていない（時刻をフレームから決められない）・完成にたどり着かないときは足さず、理由を返す
export function addVideoSolve(result: RefineResult, scramble: number[]): { solve: Solve } | { error: string } {
  if (!result.solved || !result.moves.length || result.start === null || result.end === null) return { error: "完成までの手順をつなげられませんでした" };
  if (result.forced > 0) return { error: "最後の手が動画に写っていません（完成させるために見えない手を足しました）" };
  if (result.startUncertain) return { error: "最初の手が動画に写っていません（撮影を始めるのが遅かった・指で隠れていた）ので、タイムを決められません" };
  if (result.endUncertain) return { error: "最後の手が動画に写っていません（指で隠れていた・撮影を止めるのが早かった）ので、タイムを決められません" };
  const start = applyMoves(solvedState(), scramble);
  const begin = result.start;
  const timeMs = Math.max(0, result.end - begin);
  const solve: Solve = {
    id: `${Date.now()}`,
    date: Date.now(),
    scramble: movesToString(scramble),
    timeMs,
    penalty: "",
    ...solveFields(start, result.moves, begin, timeMs, result.motion?.wide),
    ...(result.motion ? { motion: motionOf(result.motion, begin) } : {}),
    tracked: true,
    analysis: "done",
    video: true,
    ...(result.method ? { refineMethod: result.method } : {}),
    stickers: STICKERS.arucoDesign,
  };
  const solves = [solve, ...timerStore.get().solves];
  saveSolves(solves);
  timerStore.set({ solves });
  return { solve };
}

export function stopManually(): void {
  if (timerStore.get().phase !== "solving") return;
  finish(controller.store.get().track, "manual");
}

export function setPenalty(id: string, penalty: Solve["penalty"]): void {
  const solves = timerStore.get().solves.map((s) => (s.id === id ? { ...s, penalty } : s));
  saveSolves(solves);
  const result = timerStore.get().result;
  timerStore.set({ solves, result: result?.id === id ? { ...result, penalty } : result });
}

export function deleteSolve(id: string): void {
  dropClip(id);
  const solves = timerStore.get().solves.filter((s) => s.id !== id);
  saveSolves(solves);
  timerStore.set({ solves, result: timerStore.get().result?.id === id ? null : timerStore.get().result });
}

export function replaceSolves(solves: Solve[]): void {
  saveSolves(solves);
  timerStore.set({ solves });
}

// インスペクションの音（8秒・12秒）
export function inspectionTick(now: number): number {
  const s = timerStore.get();
  if (s.phase !== "inspection") return 0;
  const elapsed = now - s.inspectionStart;
  if (settingsStore.get().inspection) {
    if (elapsed > 8000 && !warned8) {
      warned8 = true;
      controller.beep(700, 0.1);
    }
    if (elapsed > 12000 && !warned12) {
      warned12 = true;
      controller.beep(700, 0.25);
    }
  }
  return elapsed;
}

controller.onTrack(onTrack);
void loadClips();
// スクランブル中は、ライブを前の動き（一番合う手順を回して見せる。見えている色への作り変えはしない）にする
timerStore.subscribe((t) => {
  controller.setLiveSnap(t.phase !== "scrambling" && t.phase !== "preparing");
  if (t.phase !== "scrambling") controller.setGuidePath(null);
  controller.setLivePieces(t.phase === "solving");
  // 止めた後のライブの休みは done の間だけ（「次のソルブ」で離れたら解く: src/app/liveRest.ts）
  controller.liveRest.setPhase(t.phase, performance.now());
});
controller.liveRest.setPhase(timerStore.get().phase, 0);
controller.onFrameResult(onFrame);
// ライブが読んだマス（開始の判定より前に回し始めていた分も数えるので、場面によらず残す: src/app/liveReads.ts）
controller.onFrameResult((m) => liveReads.push(m.t, m.sight));
onPadEvent(onPad);
// 1 秒ごとの処理の様子（src/app/perfLog.ts）の場面: タイマーの場面
controller.perf.phase = () => timerStore.get().phase;
