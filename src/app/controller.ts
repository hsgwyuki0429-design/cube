// アプリの中枢: カメラ → 認識 Worker → スキャン／追跡 の流れをまとめる。UI はこのストアを購読するだけ。
import { LIVE_TRACKED_ORIENT } from "../track/orient";
import type { FramePath } from "../vision/frameGate";
import { Matrix4, Quaternion } from "three";
import { type Mat3, ORIENTATIONS, mul } from "../cube/model";
import { F, isSolved, solvedState } from "../cube/model";
import { setupMovesFor } from "../cube/solver";
import { FaceCapture, type ScanResult, type ScanStep, type ScannedFace, assembleScan, scanSteps } from "../scan/scan";
import { analyzeState, type StateProblem } from "../cube/pattern";
import type { GuidePath } from "../track/relocate";
import type { EngineOptions, TrackUpdate } from "../track/engine";
import { type CameraInfo, CameraSource, cameraErrorMessage, listCameras } from "../vision/camera";
import { type CameraPace, type NativeStream, discardNative, nativeRecStart, nativeRecStop, startNativeStream, useNativeCamera } from "../native/nativeCamera";
import { type NativeReads, ReadsCollector, answerMotionOn, jsRecOn, latticeQuadsOn, nativeLiveGap, nativeLiveMode, nativeLiveOn, nativeLiveTeam, nativeReadOn, startNativeReads } from "../native/nativeReads";
import { type NativeReadStats, isNative } from "../native/highFps";
import { type CamLookName, addTrialRow, camLook, camLookNow, camTrial, readScore } from "./camLook";
import { lensFocalOf, nativeCameraNote, requestedFacing } from "./cameraPick";
import { type Lab, NAMED_COLORS } from "../vision/color";
import type { PipelineConfig } from "../vision/pipeline";
import type { FrameMessage, LiveRead, StreamPartial } from "../vision/protocol";
import type { LiveStop } from "../track/stopCut";
import type { ForwardShow, RefineInput, RefineResult } from "../vision/refine";
import type { ShownLog } from "../ui/liveDelay";
import type { MotionTrack } from "../track/shape/latticeMotion";
import { FrameRecorder, type RecorderInfo, type Recording } from "../vision/recorder";
import type { VideoFileInfo } from "../vision/videoFile";
import { RefineClient, VisionClient } from "../vision/visionClient";
import { ARUCO_OBSERVER, LIVE_OBSERVER } from "../track/observer";
import { REFINE_TIMING } from "../track/timing";
import { ARUCO_NAMES, ARUCO_REFS } from "../aruco/palette";
import { type Settings, facingOf, settingsStore } from "./settings";
import { TurnSound } from "./turnSound";
import { STICKERS, designOf, stickerPipeline } from "../aruco/design";
import { pausePlacement, placementNow, placementPaused } from "../aruco/placed";
import { BUILD } from "./version";
import { createStore } from "./store";
import { markPhase } from "./crashGuard";
import { PerfLog, summarizePerf } from "./perfLog";
import { parseSolveLoad } from "./solveLoad";
import { LiveRest } from "./liveRest";
import { FitShow, FitTrail, type LiveFit } from "../track/shape/liveFit";
import { decodeLat } from "../track/shape/latticeWire";
import { beginFits } from "./fitTapes";
import { beginShow } from "./stopShow";

// 画面: プレイ・データ（グラフと履歴）・1 回の記録（リザルト画面と同じ）・解析（スロー動画・ArUco の画面）・設定（使い方も）
export type Screen = "play" | "data" | "solve" | "analyze" | "settings";
// 解析の画面のタブ
export type AnalyzeTab = "timer-video" | "free-video" | "aruco" | "bench";

// aruco.html（移動するだけのページ）や #aruco で開かれたら ArUco の画面から始める。古い Service Worker が
// aruco.html への移動に本体の index.html を返したときも、URL を見て ArUco の画面を開く
const openedAruco = () => typeof location !== "undefined" && (/aruco\.html$/.test(location.pathname) || location.hash === "#aruco");
// 測るモード（src/app/bench.ts）: #bench か ?bench=run で開く
const openedBench = () => typeof location !== "undefined" && (location.hash === "#bench" || new URLSearchParams(location.search).get("bench") === "run");
export type Panel = "free" | "timer";

export interface CubeSetup {
  state: number[]; // 追跡開始時の状態（キューブ固定フレーム）
  refs: Lab[];
  names: string[];
  display: string[]; // 面ごとの表示色
  setupMoves: number[] | null; // 3D 表示用（完成 → state）
  epoch: number; // 追跡をやり直すたびに増える
}

export interface ScanUi {
  steps: ScanStep[];
  step: number;
  captured: ScannedFace[];
  progress: number;
  reason?: string;
  covered?: boolean[]; // 正面の各マスについて、読みがそろったか（隠れているマスを画面に示す）
  result?: ScanResult;
  edited?: number[]; // 手で直した状態
  problems?: StateProblem[];
}

export interface AppState {
  screen: Screen;
  analyzeTab: AnalyzeTab;
  solveId: string | null; // データの画面から開いている記録
  panel: Panel;
  camera: "off" | "starting" | "on" | "error";
  cameraError: string | null;
  cameraInfo: CameraInfo | null;
  mirror: boolean; // プレビューを鏡像にする（インカメラ。背面カメラ・デモはしない: facingOf）
  cameras: { id: string; label: string }[];
  vision: "loading" | "ready" | "error"; // error: 画像認識（OpenCV）を読み込めなかった
  visionLoadMs: number;
  demo: boolean;
  scan: ScanUi | null;
  cube: CubeSetup | null;
  track: TrackUpdate | null;
  baseMoves: number; // 「手順をクリア」した位置
  stats: { camFps: number; procFps: number; procMs: number; faces: number };
  // ソルブ中から進めている精密解析（録画からの遅れ。null = 動いていない）
  analysis: { behindMs: number; frames: number } | null;
  toast: string | null;
  cameraNote: string | null; // 240fps のカメラが動いていない知らせ（ネイティブ版だけ: src/app/cameraPick.ts）
}

// 面ごとの表示色（標準の 6 色）
export const displayColors = (names: string[]): string[] => names.map((n) => NAMED_COLORS.find((c) => c.id === n)?.display ?? "#888");

// 動画ファイルを解析するフレームの間隔の上限（実際の時間で）。240fps のスロー撮影は 2 枚に 1 枚
export const VIDEO_MAX_FPS = 120;

// 止めた後の解析で、進み具合も段階も届かないままこれだけたったら止まったとみなしてやり直す。知らせの間がいちばん開くのは
// 手順の解き直し（隠れた区間の橋渡し 10 秒まで: src/track/offline.ts の BRIDGE_MS）
const STALL_MS = 30000;
// 回し始めの時刻（リアルタイムの判定）のこれだけ前から、解析は全部のフレームを処理する（最初の手の回し始めは 350ms 前まで遡って探す）
const SOLVE_LEAD_MS = 500;
// 止めた後の残りの解析の間は、ライブの認識を止めて精密解析を先に終わらせる（src/app/liveRest.ts。休んでいる間に回した手は、再開したときに
// 見えている色への作り変えで追いつく）。休むのは解析が終わるまで（時間では切らない。以前は 20 秒で切っていて、実機で vframe のとき、ライブが
// 戻った後の精密解析が 1 秒 49 枚 → 4.5 枚に落ち、止めた後の待ちが 38.7 秒になった）か、「次のソルブ」で done から離れるまで。0.5 秒に 1 枚
// だけ認識するのも試したが、CPU 2 つに絞った E2E で止めた後の精密解析が 1 秒 19 → 14 枚に落ち、待ちが 21.0 → 27.9 秒に延びた
// （docs/history.md の「ライブ 2.5」）

// 追跡の探索と観測器の設定（ライブと精密解析で共通の部分）
const searchOptions = (s: Settings) => ({ beamWidth: s.beamWidth, maxMovesPerStep: s.maxMovesPerStep, rotationCost: s.rotationCost });
// ?stableframes=8: 同じ読みが何枚続いたら観測にするか（省けば時間から。240fps では 4 枚: src/track/observer.ts の MAX_STABLE_FRAMES）
const STABLE_FRAMES = /^[1-9]$/.exec(typeof location === "undefined" ? "" : (new URLSearchParams(location.search).get("stableframes") ?? ""));
const observerOptions = (s: Settings) => ({ stableMs: s.stableMs, ...ARUCO_OBSERVER, ...(STABLE_FRAMES ? { stableFrames: Number(STABLE_FRAMES[0]) } : {}) });

// 精密解析の検出の Worker の数を URL で決める（?refinepool=0・1・2。比べるとき。省略時はコア数から: src/vision/detectPool.ts の poolSize）。
// ?pieces=1: ステッカーの動きの方程式で先に解き直す（RefineInput.pieces。表の AND 版。?pieces=v1 は最初の版。比べるとき。既定は使わない）
// ?thin=0: 読みが薄い観測だけ候補を広げるのをやめる（前の通り）。?thin=1: 広げ方を THIN_OFFLINE に（比べるとき）。既定は "light"
// （RefineInput.thin。既定も入力に書く: 書き出しの解き直しが、この既定より前の書き出しと見分けられるように）
// ?deepms=30: 2 回目（深い解き直し）の探す所を 30 秒で打ち切り、橋渡し・見えなかった手を足して完成させる（RefineInput.deepMs。比べるとき。
// 既定は上限なし: どの上限でも実機 001936 の完成を失った。docs/history.md の「2 回目に時間の上限」）
// ?bridgeenough=0: 1 回目の橋渡しが少ない手で完成までつながっても 2 回目に入る（RefineInput.bridgeEnough = false。前の通り。比べるとき）
// ?knownpll=0: 指で隠れた最後の PLL を覚えた手順でつながない（RefineInput.knownPll = false。前の通り。比べるとき）
// ?confirmcheck=0: bridge と 2 回目の答えの確定の手を推定にする確かめをしない（RefineInput.confirmCheck = off。前の通り。比べるとき）。
// 既定の all も入力に書く（書き出しの解き直しが、この設定より前の書き出しと見分けられるように: realVideo）
// ?meetlost=0: 1 回目の meet の後ろ向きが観測と合わない所の前後を推定にする確かめをしない（RefineInput.meetLost = off。前の通り。比べるとき）。
// 既定（MEET_LOST）も入力に書く（confirmCheck と同じ理由）
// ?deepalways=16: 1 回目の解き直しで、2 手で説明できても上位 16 仮説は 3〜4 手まで探す（RefineInput.firstDeepAlways。比べるとき。既定は 0 =
// 前の通り）。既定の値も入力に書く（confirmCheck と同じ理由）
// ?seenapart=0: 同じ面の 2 手の間の状態を観測がはっきり見ていても 1 手にまとめる（RefineInput.seenApart = off。前の通り。比べるとき）
// ?slotcheck=0: スロットがありえないフレームも精密解析に通す（RefineInput.slotCheck = false。前の通り。比べるとき）
// キューブ当てはめ（src/track/shape/lattice.ts）: 既定は "only"（面を組まず、検出と当てはめだけで読む。見えた通りの 3D 再生の材料
// RefineResult.motion も作る。スロー 2 本で推定の手が減り 1 フレーム 3 割軽い → docs/history.md の「当てはめだけで読む」）。
// ?lattice=one: 今の認識に当てはめの読みを足す（前の既定）・?lattice=0: 使わない・?lattice=1: 画像全体を別に検出する（ID なしの四角も使う）。
// 既定も入力に書く（書き出しを通し直すとき、古い書き出しは前の通り）
// ?layerredo=0: 見えた通りの 3D で、見えている層だけが速く 90° 回ったのを「その層を回した」と決め直さない（RefineInput.layerRedo。前の通り）
// ?pairtiming=0: 手の時刻を層の回しの読みで直さない（RefineInput.pairTiming）
// ?turnmoves=0: 1 手か 2 手かを、層の回しの読みとの突き合わせで決めない（RefineInput.turnMoves）
// ?curvetiming=0: 手の時刻を当てはめが見た層の回り方で直さない（RefineInput.curveTiming）
// ?sameapart=0: 高い fps でも、同じ面に同じ向きで続けた 2 手をまとめる（RefineInput.sameApart。前の通り）
// ?latquads=1: ID の読めない四角もキューブ当てはめに渡す（RefineInput.latticeQuads。Swift の読みも）
function refinePool(): Pick<RefineInput, "parallel" | "pieces" | "thin" | "deepMs" | "confirmCheck" | "meetLost" | "firstDeepAlways" | "lattice" | "seenApart" | "slotCheck" | "rich" | "layerRedo" | "latticeQuads" | "sameApart" | "bridgeEnough" | "turnMoves" | "knownPll"> {
  const q = typeof location === "undefined" ? null : new URLSearchParams(location.search);
  const v = q?.get("refinepool") ?? null;
  const p = q?.get("pieces");
  return {
    ...(v === null || !/^\d+$/.test(v) ? {} : { parallel: Number(v) }),
    ...(p === "1" || p === "and" ? { pieces: "and" as const } : p === "v1" ? { pieces: "v1" as const } : {}),
    thin: q?.get("thin") === "1" ? true : q?.get("thin") === "0" ? false : ("light" as const),
    ...(/^\d+(\.\d+)?$/.test(q?.get("deepms") ?? "") ? { deepMs: Number(q!.get("deepms")) * 1000 } : {}),
    ...(q?.get("bridgeenough") === "0" ? { bridgeEnough: false as const } : {}),
    ...(q?.get("knownpll") === "0" ? { knownPll: false as const } : {}),
    confirmCheck: q?.get("confirmcheck") === "0" ? "off" : "all",
    meetLost: q?.get("meetlost") === "0" ? "off" : { ms: 1000, run: 1, highFpsMs: 300 }, // refine.ts の MEET_LOST と同じ（本体のバンドルに refine.ts を入れない）
    firstDeepAlways: /^\d+$/.test(q?.get("deepalways") ?? "") ? Number(q!.get("deepalways")) : 0, // 0 は refine.ts の FIRST_DEEP_ALWAYS と同じ
    lattice: q?.get("lattice") === "0" ? false : q?.get("lattice") === "1" ? true : q?.get("lattice") === "one" ? ("one" as const) : ("only" as const),
    seenApart: q?.get("seenapart") === "0" ? "off" : { minIds: 6, misses: 1, margin: 3, minObs: 2, minFaces: 2 }, // merge.ts の SEEN_APART と同じ（既定も入力に書く: meetLost と同じ理由）
    slotCheck: q?.get("slotcheck") !== "0", // 既定も入力に書く（書き出しを手元で通し直すとき、書いていない古い書き出しは前の通りにするため）
    rich: q?.get("rich") !== "0", // 同じ理由で既定も入力に書く
    ...(q?.get("layerredo") === "0" ? { layerRedo: false } : {}),
    ...(latticeQuadsOn() ? { latticeQuads: true } : latticeQuadsOn(true) ? {} : { latticeQuads: false }),
    ...(q?.get("sameapart") === "0" ? { sameApart: "off" as const } : {}),
    ...(q?.get("curvetiming") === "0" ? { curveTiming: false } : {}),
    ...(q?.get("pairtiming") === "0" ? { pairTiming: false } : {}),
    ...(q?.get("turnmoves") === "0" ? { turnMoves: false } : {}),
    ...(answerMotionOn() ? {} : { answerMotion: false }),
  };
}

// ?livefeed=1: ソルブ中は精密解析がライブの読みを使う（RefineInput.liveFeed。試すとき）。回し始めから LIVE_FEED_HEAD_MS は録画を読む。
// ?livefeed=2: 録画の読みが LIVE_FEED_LAG_MS より遅れていなければ録画も読み、同じ時刻のライブの読みを足す（遅れていればライブの読みだけ）
// ?livefeed=3: ライブが読んだフレーム（面があるもの）は録画を読まずにその読みとマーカー（キューブ当てはめも続ける）を使い、ライブが読まなかった・
// 何も見えなかったフレームだけ録画を読む（RefineInput.liveFeed の share）
const LIVE_FEED_Q = typeof location === "undefined" ? null : new URLSearchParams(location.search).get("livefeed");
const LIVE_FEED = LIVE_FEED_Q === "1" || LIVE_FEED_Q === "2" || LIVE_FEED_Q === "3";
const LIVE_FEED_HEAD_MS = 1500;
const LIVE_FEED_LAG_MS = 1500;

// 録画に足すフレームの向きを Worker で直すか（?turnrec=0 で、メインスレッドの canvas に描く前の形）
const TURN_AWAY = typeof location === "undefined" || new URLSearchParams(location.search).get("turnrec") !== "0";

// ?solveload=…: ソルブ中の重さの配り方（src/app/solveLoad.ts）
export const SOLVE_LOAD = parseSolveLoad(typeof location === "undefined" ? "" : (new URLSearchParams(location.search).get("solveload") ?? ""));

// ?livepieces=0: ソルブ中のライブの状態の推定を使わない（今までの追跡のまま。比べるとき）
const LIVE_PIECES = typeof location === "undefined" || new URLSearchParams(location.search).get("livepieces") !== "0";
// ?liveresync=1: 推定の中の作り変え（案 1: LiveStateOptions.resyncN）・?livemix=1: 今までの追跡を裏で並べて読みによく合う方を出す（案 2:
// EngineOptions.piecesMix）。どちらも比べるとき（docs/history.md の「ライブの外れの内訳」）
const LIVE_Q = typeof location === "undefined" ? new URLSearchParams() : new URLSearchParams(location.search);
const LIVE_RESYNC = LIVE_Q.get("liveresync") === "1";
const LIVE_MIX = LIVE_Q.get("livemix") === "1";
// ?liverot=0: 1 面だけ見えている間、センターのマーカーの回り方と合わない持ち替えにコストを足すのをやめる（既定は足す: LiveStateOptions.rotBits 8。
// 比べるとき: docs/history.md の「1 面だけの見分け」「ライブの既定を決めた」）
const LIVE_ROT_OFF = LIVE_Q.get("liverot") === "0";
// ?livefix=1: ライブの 3D が直接読めた ID と食い違い続けたら、1〜2 手足して読みに合う状態に塗り替える（表示だけ: src/ui/liveFix.ts。
// 試すとき: docs/history.md の「ライブの手順と見えている面」）
export const LIVE_FIX = LIVE_Q.get("livefix") === "1";
// ?unslotted=1: 面の割り当てで捨てたフレームの面も、スロットなしの見え方としてソルブ中の推定に渡す（試し。既定では渡さない:
// 35 通りの 3D の一致は 76.7 → 77.2% だが、停止の判定が 35 通り中 2 通りで 50〜100ms 動いた。docs/history.md の「読めた ID はどこで捨てられているか」）
// ?livegrid=1: ライブの認識を前の通り「格子で読めたら検出を省く」に（既定は毎フレーム直前の範囲で検出して格子で読む: arucoGridTrack）
const LIVE_GRID = typeof location !== "undefined" && new URLSearchParams(location.search).get("livegrid") === "1";
// ?livejump=1: 面の割り当ての入れ替わりを前の通り認識の中で（Worker ごとに）見る（既定は撮った順に主の Worker の追跡で: arucoSlotJump "ordered"）
const LIVE_JUMP_OLD = typeof location !== "undefined" && new URLSearchParams(location.search).get("livejump") === "1";
const UNSLOTTED = typeof location !== "undefined" && new URLSearchParams(location.search).get("unslotted") === "1";

// 前向きの途中を 3D に出すとき、Swift の読みを解析の Worker へ渡す間隔（ふだんは 250ms ごと）
const FORWARD_FEED_MS = 40;
// 当てはめを映像に重ねて描く間、Swift の読みを問い合わせる間隔（ms）。ふだんの 50ms だと、映っているフレームの当てはめが届くのが遅れて線がずれる
const FIT_POLL_MS = 16;
// Swift の読みからライブの結果がこれだけ出なければ、カメラのフレームを読む形に戻す
const LIVE_READ_STALL_MS = 1000;
/** iPhone が直接映す映像の、撮ってから映すまでの長さ（ms）。Swift の読みが届いて線を描くのに間に合う長さ（熱いときの届くまで 90% 点 60〜80ms） */
export const PREVIEW_DELAY_MS = 90;
// 線を描いてから画面に出るまで（ms）
const LINE_LEAD_MS = 16;
// カメラと読みが休んでいる間（リザルトの再生など）に問い合わせる間隔（ms）
const REST_POLL_MS = 200;

// 枠なしのシールを Web 版で読む（src/aruco/bareRead.ts）。iPhone アプリは Swift がそのまま読む
const webBare = (): PipelineConfig["bare"] =>
  !isNative() && designOf(STICKERS.arucoDesign).bare ? { url: new URL(`cube-read.wasm?v=${BUILD.sha}`, document.baseURI).href } : undefined;

class Controller {
  readonly store = createStore<AppState>({
    screen: openedAruco() || openedBench() ? "analyze" : "play",
    analyzeTab: openedAruco() ? "aruco" : openedBench() ? "bench" : "timer-video",
    solveId: null,
    panel: "timer",
    camera: "off",
    cameraError: null,
    cameraInfo: null,
    mirror: true,
    cameras: [],
    vision: "loading",
    visionLoadMs: 0,
    demo: false,
    scan: null,
    cube: null,
    track: null,
    baseMoves: 0,
    stats: { camFps: 0, procFps: 0, procMs: 0, faces: 0 },
    analysis: null,
    toast: null,
    cameraNote: null,
  });
  readonly camera = new CameraSource();
  /** ネイティブ版の背面カメラ（src/native/nativeCamera.ts。null なら WebView のカメラ） */
  native: NativeStream | null = null;
  /** ライブも Swift の読みで回す（?nativelive=1・設定。ネイティブのカメラの間ずっと読む。精密解析も同じ読みを使う） */
  private liveReads: NativeReads | null = null;
  private liveReadsOff: (() => void) | null = null;
  private liveReadAt = 0; // ライブの Worker が Swift の読みを最後に返した時刻
  private stopNative(): void {
    this.liveReadsOff?.();
    this.liveReadsOff = null;
    if (this.liveReads) {
      void this.liveReads.stop();
      this.watchFits(null, this.liveReads);
      this.liveReads = null;
      this.vision?.setTrackingOptions(this.liveEngineOptions()); // 8 本の多数決をやめる
    }
    this.native?.stop();
    this.native = null;
  }
  // ネイティブのカメラを始めたら、Swift の読みをライブの Worker へ（休んでいる間は渡さない。カメラのフレームは渡さなくなる）
  private async startLiveReads(native: NativeStream): Promise<void> {
    if (!nativeLiveOn()) return;
    const reads = await startNativeReads(native);
    if (!reads) return;
    if (this.native !== native) {
      void reads.stop();
      return;
    }
    this.liveReads = reads;
    this.watchFits(reads);
    this.vision?.setTrackingOptions(this.liveEngineOptions());
    const gap = nativeLiveGap();
    const all = nativeLiveTeam();
    this.liveReadAt = performance.now();
    this.liveReadsOff = reads.subscribe((d) => {
      if (!this.liveRest.resting) this.vision?.submitNative(d, reads.offsetMs(), gap, all);
    });
  }

  // ネイティブのカメラの働き方。止めて、録画と読みを受け取り終えてからだけ落とす（計測の 240fps の読みには触らない）
  /** カメラの映像を iPhone が直接映しているか（src/ui/nativeView.ts が決める） */
  preview = false;
  private closing = 0; // 止めたソルブの録画・読みの残りを受け取っている数
  private pace: CameraPace = "full";
  private look: CamLookName = "auto"; // カメラの撮り方（src/app/camLook.ts）
  private syncPace(): void {
    const free = this.liveRest.stopped && !this.session && !this.closing;
    // 記録を取っていない間（スクランブル中など）は、撮る速さを半分にして、3D 再生の材料の当てはめも休む（続けて解くと熱で遅くなる）
    const recording = !!this.session || !!this.closing;
    const pace: CameraPace = recording ? "full" : !free ? "ready" : this.liveRest.resting ? "rest" : "idle";
    if (pace !== this.pace && this.pace === "rest") this.liveReadAt = performance.now(); // 読みが戻るまで待つ
    this.pace = pace;
    // 映像は iPhone が直接映し、ライブも Swift の読みで回り、JS の録画も撮っていない間は、JS へ渡す映像を使う所がないので少なく渡す
    const reading = !!this.liveReads && performance.now() - this.liveReadAt < LIVE_READ_STALL_MS;
    this.native?.setPace(pace, this.preview && reading && !this.recorder.recording, recording || this.fitOn);
    // 撮り方は記録を取り始める前に決めて、途中では替えない（明るさが落ち着くまで少しかかる）。ライトは記録を取っている間だけ
    if (!recording) this.look = camLookNow();
    const { maxShutter, bias, torch } = camLook(this.look);
    this.native?.setLook({ maxShutter, bias, torch: recording ? torch : 0 });
    this.liveReads?.setPoll(pace === "rest" ? REST_POLL_MS : this.fitOn ? FIT_POLL_MS : undefined);
  }

  // ---- 映像に重ねて描く、当てはめたキューブ（src/ui/CameraView.tsx。?debug か設定の「読み取りを表示」のときだけ） ----
  // Swift が読んでいる間はその当てはめから、映っているフレームの撮影時刻に合うものを出す。読んでいない間はライブの Worker が当てはめる（FrameMessage.fit）
  private fitOn = false;
  private fitReads: NativeReads | null = null;
  private fitOff: (() => void) | null = null;
  private readonly fits = new FitTrail();
  /** Swift の当てはめが届いた（描き直す） */
  onFits: (() => void) | null = null;
  // reads: 使う Swift の読み。null は終わり（was: 終わった読み。ほかの読みに替わっていれば何もしない）
  private watchFits(reads: NativeReads | null, was?: NativeReads | null): void {
    if (!reads && was !== undefined && was !== this.fitReads) return;
    this.fitReads = reads;
    this.syncFits();
  }
  private syncFits(): void {
    this.fitOff?.();
    this.fitOff = null;
    this.fits.clear();
    const reads = this.fitReads;
    reads?.setPoll(this.fitOn ? FIT_POLL_MS : undefined);
    this.vision?.setLiveFit(this.fitOn && !reads);
    if (!reads || !this.fitOn) return;
    const show = new FitShow();
    this.fitOff = reads.subscribe((d) => {
      if (this.liveRest.resting) return;
      this.fits.push(decodeLat(d, reads.offsetMs()).map((f) => show.of(f)).filter((f) => f !== null));
      this.onFits?.();
    });
  }
  /** 線が映像のフレームごとに替わる（Swift の当てはめを描いている） */
  get fitFollowsVideo(): boolean {
    return this.fitOff !== null;
  }
  /** 今映っているフレームに重ねるキューブ（描かない・見失っているときは null） */
  fitNow(): LiveFit | null {
    if (!this.fitOn || this.liveRest.resting) return null;
    if (!this.fitReads) return this.latestFrame?.fit ?? null;
    // iPhone が直接映しているときは、決まった遅れの分だけ前に撮ったフレームが映っている
    const host = this.preview ? (this.native?.hostNow() ?? null) : null;
    if (host !== null) return this.fits.at(host + LINE_LEAD_MS - PREVIEW_DELAY_MS + this.fitReads.offsetMs());
    const pts = this.native?.ptsAt(this.lastCamT + 1) ?? null;
    return pts === null ? null : this.fits.at(pts * 1000 + this.fitReads.offsetMs());
  }

  vision: VisionClient | null = null;
  readonly recorder = new FrameRecorder(); // タイマー計測中の録画（ソルブ後の精密解析用）
  readonly perf = new PerfLog(); // 1 秒ごとの処理の様子（調査用: 書き出しに入れる）
  lastRecording: SolveRecording | null = null; // 直近のソルブの録画（開発用の書き出し）
  onCaptureSettled?: (cap: SolveRecording) => void; // 直近のソルブの解析が終わった（結果か失敗が入った: src/app/devCapture.ts）
  readonly refiner = new RefineClient();
  // 動画ファイルの解析（ソルブ中から進める解析と別の Worker。並べて動かしても追跡を止めない）
  private readonly videoRefiner = new RefineClient();
  private capture = new FaceCapture();
  private frameListeners = new Set<(m: FrameMessage) => void>();
  /** 計測中に遅らせて流した 3D の記録（直近のソルブ。書き出しに入れる） */
  liveShown: ShownLog | null = null;
  /** 精密解析の前向きの途中（?nativelive=blend）。state = 解析の始まりの状態 */
  onForward: ((show: ForwardShow, state: number[]) => void) | null = null;
  private trackListeners = new Set<(u: TrackUpdate) => void>();
  latestFrame: FrameMessage | null = null;
  synthetic: import("../synthetic/syntheticCube").SyntheticCube | null = null;
  private statsTimer = 0;
  private toastTimer = 0;
  private epoch = 0;
  private preScanTrack: TrackUpdate | null = null;
  private stalled = 0;
  private lastRetry = -Infinity;
  private session: AnalysisSession | null = null;
  readonly liveRest = new LiveRest();
  lastCamT = 0; // 最後に届いたカメラのフレームの撮影時刻（画面の図の遅れを測る: perfLog の drawLag） // 止めた後の残りの解析の間（ライブの認識を休む）
  private snapLive = true; // ライブの作り変えを使うか（タイマーのスクランブル中は使わない）
  private guidePath: GuidePath | null = null; // スクランブル中の案内の手順（見失ったときに戻る先: src/track/relocate.ts）
  private piecesLive = false; // ソルブ中のライブの状態の推定を使うか（タイマーの計測中だけ）
  private solvingNow = false; // タイマーの計測中

  // ソルブ中の重さの配り方（ライブ 2.5。URL で切り替えて実機で比べる: SOLVE_LOAD）。補助の Worker を休ませるか
  private helperRest(): boolean {
    return this.solvingNow && SOLVE_LOAD.helper === "off";
  }

  // 精密解析をソルブ中にどれだけ動かすか（SOLVE_LOAD.refine）: pause = 録画を渡さない（止めたらまとめて渡す）・duty = Worker が
  // 処理していた時間の割合をこれまでにする（同じフレームを遅れて処理する）
  private applySolveLoad(): void {
    const session = this.session;
    if (!session || !session.timed || session.id < 0) return;
    const r = SOLVE_LOAD.refine;
    if (r.startsWith("duty")) this.refiner.setDuty(session.id, this.solvingNow ? Number(r.slice(4)) / 100 : 1);
  }

  // ライブの作り変え（見えている色に合わせる）を使うか。タイマーのスクランブル中は、前のライブ（一番合う手順を回して見せる）にする
  setLiveSnap(on: boolean): void {
    if (this.snapLive === on) return;
    this.snapLive = on;
    this.vision?.setTrackingOptions(this.liveEngineOptions());
  }

  // スクランブル中の案内の手順を追跡に渡す（null = 案内していない）
  setGuidePath(path: GuidePath | null): void {
    if (this.guidePath === path) return;
    this.guidePath = path;
    this.vision?.setTrackingOptions(this.liveEngineOptions());
  }

  // ソルブ中のライブの状態の推定（src/track/liveState.ts。ライブ 2 の後半）: タイマーの計測中だけ使う。スクランブル中・インスペクション・
  // 開始の判定は今までの追跡のまま。切り替えた時点の一番合う状態と手順から推定し、止めたらその状態と手順を今までの追跡に戻す
  setLivePieces(on: boolean): void {
    this.solvingNow = on;
    this.applySolveLoad();
    on &&= LIVE_PIECES;
    if (this.piecesLive === on) return;
    this.piecesLive = on;
    this.vision?.setTrackingOptions(this.liveEngineOptions());
  }

  init(): void {
    if (this.vision) return;
    this.vision = new VisionClient();
    this.refiner.onPhase = (phase) => markPhase(phase);
    this.applySettings(settingsStore.get());
    settingsStore.subscribe((s) => this.applySettings(s));
    this.vision.ready
      .then(({ opencv, ms }) => this.store.set({ vision: opencv ? "ready" : "error", visionLoadMs: ms }))
      .catch(() => this.store.set({ vision: "error" }));
    this.vision.onResult((m) => {
      this.perf.drawLag(this.lastCamT - m.t);
      const a = performance.now();
      this.onFrame(m);
      this.perf.addMs("msgMs", performance.now() - a);
    });
    this.vision.onBareFailed = () => this.toast("枠なしのシールの読みを読み込めませんでした。電波のある所で、開き直してください。", 8000);
    this.vision.onShow = (track) => this.store.set({ track });
    this.refiner.onForward = (id, show) => {
      if (this.session?.id === id && this.session.input) this.onForward?.(show, this.session.input.state);
    };
    const perf = this.perf;
    this.vision.onStat = (k) => perf.count(k);
    this.vision.videoFrames = SOLVE_LOAD.vframe;
    this.recorder.videoFrames = SOLVE_LOAD.vframe;
    this.recorder.turn = () => this.vision?.frameTurn ?? 0;
    this.recorder.turnAway = TURN_AWAY;
    perf.rests = this.liveRest.spans;
    this.recorder.onQueue = (n) => perf.queue(n);
    perf.workers = async () => {
      const [lv, refine] = await Promise.all([this.vision?.perf() ?? Promise.resolve({ live: null, helper: null }), this.refiner.perf()]);
      return { live: lv.live, helper: lv.helper, refine };
    };
    perf.start();
    this.camera.onFrame((t) => {
      const a = performance.now();
      this.lastCamT = t;
      perf.count("cam");
      // 止めた後の残りの解析の間は、ライブの認識を休む（1 秒に何枚も作る画像でメモリの山が高くなり、iPhone で落ちる元になる。
      // 休んでいる間に回した手は、再開したときに見えている色への作り変えで追いつく）
      // 録画の圧縮が詰まっている間は、認識の補助の Worker を休ませる（CPU を圧縮に回す。録画を間引くと精密解析が悪くなる）
      const resting = this.liveRest.resting;
      if (this.vision) this.vision.useHelper = !this.recorder.congested(t) && !this.helperRest() && !resting;
      // ライブも Swift の読みで回すときは、カメラのフレームはライブの Worker に渡さない（startLiveReads）。
      // Swift の読みからライブの結果が出ていない間は、今まで通りカメラのフレームを読む
      if (resting) this.liveReadAt = a;
      if (this.liveReads && a - this.liveReadAt < LIVE_READ_STALL_MS) {
        /* Swift の読みが行く */
      } else if (!resting) this.vision?.submit(this.camera.video, t);
      else perf.count("rest");
      if (this.recorder.recording) {
        const b = performance.now();
        const before = this.recorder.dropped;
        this.recorder.add(this.camera.video, t);
        perf.addMs("recMs", performance.now() - b);
        perf.count(this.recorder.dropped > before ? "recDropped" : "rec");
      }
      perf.addMs("mainMs", performance.now() - a);
    });
    this.camera.onEnded(() => this.onCameraLost());
    this.liveRest.onChange(() => this.syncPace());
    this.statsTimer = window.setInterval(() => {
      this.syncPace();
      const v = this.vision;
      // カメラは「オン」なのに映像が来ない（Windows のカメラ設定・他のアプリ・USB の接触など）
      if (this.store.get().camera === "on" && !this.store.get().demo && this.camera.fps === 0) {
        if (++this.stalled === 6) this.toast("カメラの映像が届いていません。他のアプリがカメラを使っていないか確認してください。", 8000);
      } else this.stalled = 0;
      this.store.set({
        // ネイティブのカメラは決まった速さで撮る（JS に渡す枚数は減らしている）
        stats: { camFps: this.camera.fps && this.native ? Math.round(this.native.fps) : this.camera.fps, procFps: v?.procFps ?? 0, procMs: v?.lastProcMs ?? 0, faces: this.latestFrame?.faces.length ?? 0 },
      });
    }, 500);
    // 以前カメラを許可していれば自動で開始。ArUco の画面から始めたときは、メインを開くまで待つ（動画の解析が遅くなるので）
    navigator.permissions
      ?.query({ name: "camera" as PermissionName })
      .then((p) => {
        if (p.state !== "granted") return;
        const start = () => {
          if (this.store.get().camera === "off" && !this.store.get().demo) this.startCamera();
        };
        if (this.store.get().screen === "play") return start();
        const off = this.store.subscribe((st) => {
          if (st.screen !== "play") return;
          off();
          start();
        });
      })
      .catch(() => undefined);
  }

  // シールの大きさ（src/aruco/design.ts の chosenSticker）を選び直した: 認識の設定に入れる
  applyStickers(): void {
    this.applySettings(settingsStore.get());
  }

  /**
   * シールの貼った位置を覚える（src/ui/PlaceLearn.tsx）間の、直していない Swift の読み。前に覚えた位置を外してカメラを始め直す。
   * 使い終えたら end（覚えた位置を使って始め直す）。解析中・読みを受け取れないときは null
   */
  async rawReads(): Promise<{ reads: Pick<NativeReads, "subscribe" | "offsetMs">; end: () => void } | null> {
    if (this.session || this.closing || this.liveRest.resting) return null;
    if (webBare()) return this.webRawReads();
    pausePlacement(true);
    await this.startCamera();
    const native = this.native;
    let own: NativeReads | null = null;
    if (native && !nativeLiveOn()) own = await startNativeReads(native);
    // ライブの読みはカメラの後から始まる（startLiveReads）
    for (let k = 0; native && nativeLiveOn() && !this.liveReads && k < 80; k++) await new Promise((r) => setTimeout(r, 100));
    const reads = own ?? this.liveReads;
    const end = () => {
      pausePlacement(false);
      if (own) void own.stop();
      this.applyStickers();
      if (this.store.get().camera === "on") void this.startCamera();
    };
    if (reads && this.native === native) return { reads, end };
    end();
    return null;
  }

  // Web 版の枠なしのシール: ライブの Worker の読みを、覚える間の読みに替える（PipelineConfig.bare の learn）
  private async webRawReads(): Promise<{ reads: Pick<NativeReads, "subscribe" | "offsetMs">; end: () => void } | null> {
    if (this.store.get().camera !== "on") await this.startCamera();
    const v = this.vision;
    if (!v || this.store.get().camera !== "on") return null;
    pausePlacement(true);
    this.applyStickers();
    return {
      reads: { subscribe: (fn) => ((v.onBareReads = fn), () => (v.onBareReads = null)), offsetMs: () => 0 },
      end: () => {
        pausePlacement(false);
        this.applyStickers();
      },
    };
  }

  private applySettings(s: Settings): void {
    if (!this.vision) return;
    this.vision.workWidth = s.workWidth;
    this.vision.setConfig(this.liveConfig());
    this.vision.setTrackingOptions(this.liveEngineOptions(s));
    const fitOn = s.debug || s.showReadings;
    if (fitOn !== this.fitOn) {
      this.fitOn = fitOn;
      this.syncFits();
    }
  }

  // 認識の設定（ステッカーの符号・マーカーの配置は STICKERS だけ: 1 枚に 1 個）。ライブも直前の
  // マーカーの周りだけで検出する（arucoRegion）。ライブ・精密解析・スキャン・開始と停止の判定はどれもこの設定の認識の結果を使う
  pipelineConfig(): Partial<PipelineConfig> {
    return { ...stickerPipeline(), bare: webBare(), placement: placementNow(), arucoRegion: true, arucoTrack: true, lensFocal: lensFocalOf(this.camera.info) };
  }

  // ライブの認識: 面の格子で追う（arucoGrid。src/vision/arucoFrame.ts の liveMarkers）。回転途中の形（arucoTurn）は使わない。
  // ライブは 1 秒 10 枚前後しか処理できず、回している途中を 3 枚以上続けて捉えることがほとんどないので手がかりにならず、
  // 1 フレームの 3 割ほど（合成の 30fps で 50 → 32ms）を使っていた（精密解析では使う）
  // 色で補う（arucoColorFill）も使わない: 実物の動画（T-perm 2 回）で、色で補ったマスの読み違い（白を赤など）が続いて作り変えが
  // 起き、手順は正しいのに 3D の状態が揃わなかった。合成の 10 手でも手順の正しさは同じで、1 フレーム 17 → 11ms
  liveConfig(): Partial<PipelineConfig> {
    // arucoUnslotted（?unslotted=1 のときだけ）: 面の割り当てで捨てたフレームの面も、スロットなしの見え方としてソルブ中の状態の推定に渡す
    // arucoGridTrack: false（毎フレーム直前の範囲で検出し、組み立てた面を格子で読む）: 格子で読めたら検出を省くと、新しく見えた面と回し終えた層の
    // マスを読み落とした（実機の書き出し 8 本で精密解析が読めたマスの 23% → 11%・同じマスで違う ID 557 → 220、1 フレームの時間はほぼ同じ）
    // arucoSlotJump "ordered": 面の割り当ての入れ替わりは撮った順に主の Worker で見る（8 本でライブの 3D 65.9 → 69.3%）
    const bare = webBare();
    return { ...this.pipelineConfig(), bare: bare && { ...bare, learn: placementPaused() }, arucoTurn: false, arucoGrid: true, arucoGridTrack: LIVE_GRID, arucoSlotJump: LIVE_JUMP_OLD ? true : "ordered", arucoColorFill: false, arucoUnslotted: UNSLOTTED };
  }

  // ライブの追跡: 見えているキューブに従う。手順の知識（PLL など）は使わない（精密解析では使う）。
  // 3D は確定した手（有力な仮説がすべて同じ手で一致）だけ回す。有力とみなすコスト差は 1.0（2.5 だと、止めた後も最後の 1〜2 手が
  // 確定しないことが多かった。合成の 10 手で、確定した手だけの正しさ 速い 15/20 → 18/20・普通 15/20 → 18/20・持ち替え 9/12 → 12/12。
  // 残りは写らない面の手で、写らない手は回さない）
  liveEngineOptions(s: Settings = settingsStore.get()): Partial<EngineOptions> {
    return {
      // trackedOrient・orient: キューブ全体の向きを手とは別に追い、傾けただけで面の割り当てが入れ替わったのを手で説明しない（src/track/orient.ts）
      decoder: { ...searchOptions(s), priorWeight: 0, confirmMargin: 1, deepHyps: 4, bridgeDepth: 5, trackedOrient: LIVE_TRACKED_ORIENT },
      orient: true,
      observer: { ...observerOptions(s), ...LIVE_OBSERVER },
      // 見え方とはっきり合わなければ、見えている色に合う状態にその場で作り変え、そこから追跡をやり直す（src/track/snap.ts）。
      // スクランブル中は使わない（setLiveSnap。手順を追って案内するので、見えていない面の分からない作り変えは道筋を乱す）
      snapToView: this.snapLive,
      // 見失ったら、見失う前の確かな状態から後で読めたステッカーが全部合う手順を探して戻る（src/track/recover.ts）
      recover: true,
      // スクランブル中は案内の手順のどこかに戻る。どこにも合わなければ見えているマスで上書きする
      path: this.guidePath,
      // ソルブ中は状態を表の AND で推定する（setLivePieces。false の間もセンターの向きを見ておく）
      ...(LIVE_PIECES ? { pieces: this.piecesLive && (LIVE_RESYNC || LIVE_ROT_OFF) ? { ...(LIVE_RESYNC ? { resyncN: 3 } : {}), ...(LIVE_ROT_OFF ? { rotBits: 0 } : {}) } : this.piecesLive } : {}),
      ...(LIVE_PIECES && LIVE_MIX ? { piecesMix: true } : {}),
      // 8 本の多数決（?nativelive=team）: Swift の読みでライブを回しているときだけ
      liveTeam: !!this.liveReads && nativeLiveTeam(),
    };
  }

  // 精密解析の追跡: 手順の知識も手がかりにする
  engineOptions(s: Settings = settingsStore.get()): Partial<EngineOptions> {
    return {
      decoder: searchOptions(s),
      observer: observerOptions(s),
      timing: REFINE_TIMING,
    };
  }

  toast(message: string, ms = 3500): void {
    this.store.set({ toast: message });
    clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => this.store.set({ toast: null }), ms);
  }

  onFrameResult(cb: (m: FrameMessage) => void): () => void {
    this.frameListeners.add(cb);
    return () => this.frameListeners.delete(cb);
  }

  onTrack(cb: (u: TrackUpdate) => void): () => void {
    this.trackListeners.add(cb);
    return () => this.trackListeners.delete(cb);
  }

  // ---- カメラ ----

  async refreshCameras(): Promise<void> {
    const list = await listCameras();
    this.store.set({ cameras: list.map((d, i) => ({ id: d.deviceId, label: d.label || `カメラ ${i + 1}` })) });
  }

  async startCamera(): Promise<void> {
    this.init();
    this.stopDemo();
    const s = settingsStore.get();
    this.store.set({ camera: "starting", cameraError: null });
    try {
      const asked = requestedFacing(s, this.store.get().cameras);
      let info: CameraInfo;
      let zoom = s.cameraZoom;
      this.stopNative();
      // ネイティブ版の背面カメラ: ネイティブが 240fps で持ち、間引いた映像をここへ（src/native/nativeCamera.ts）。だめなら WebView のカメラ
      const openNative = () =>
        startNativeStream(zoom)
          .catch(async (e) => {
            if (zoom === 1) throw e;
            // その倍率で開けない端末: 1 倍に戻す（WebView の 60fps にはしない）
            const n = await startNativeStream(1);
            this.toast(`${zoom} 倍では撮れませんでした。1 倍で撮ります（${errorText(e)}）`);
            settingsStore.set({ cameraZoom: (zoom = 1) });
            return n;
          })
          .catch((e) => {
            this.toast(`ネイティブのカメラを使えませんでした（${errorText(e)}）`);
            return null;
          });
      const openWeb = () => this.camera.start({ deviceId: s.cameraId || undefined, facingMode: s.facingMode, height: s.resolution, frameRate: s.cameraFps });
      let native: NativeStream | null = asked && useNativeCamera(asked) ? await openNative() : null;
      let web: CameraInfo | null = null;
      if (!native) {
        web = await openWeb();
        // 選んだカメラの向きが分からないまま開いた: 背面だったら閉じてネイティブで開き直す（同じカメラを同時には使えない）
        if (!asked && useNativeCamera(facingOf(web, s.facingMode))) {
          this.camera.stop();
          native = await openNative();
          if (!native) web = await openWeb();
        }
      }
      if (native) {
        this.native = native;
        void this.startLiveReads(native);
        info = { ...(await this.camera.attach(native.stream)), facingMode: "environment", label: `ネイティブ ${Math.round(native.fps)}fps${native.lens && native.lens.zoom !== 1 ? `・${native.lens.zoom} 倍` : ""}`, lens: native.lens };
        this.camera.info = info;
      } else {
        info = web!;
      }
      // カメラの向きから、鏡像と持ち方基準の表記の向きを決める（インカメラ: 鏡像・自分から見た向き。背面: そのまま・カメラから見た向き）
      const facing = facingOf(info, s.facingMode);
      const cameraNote = nativeCameraNote({ app: isNative(), facing, running: !!native, wanted: useNativeCamera(facing), readOn: nativeReadOn() });
      this.store.set({ camera: "on", cameraInfo: info, mirror: facing === "user", cameraNote });
      settingsStore.set({ viewpoint: facing === "user" ? "user" : "camera", cameraFacing: s.cameraId ? { id: s.cameraId, facing } : null });
      this.vision?.setConfig(this.liveConfig()); // レンズの焦点距離
      this.refreshCameras();
      // 開いている間に倍率を選び直した
      if (native && settingsStore.get().cameraZoom !== zoom) return this.startCamera();
    } catch (e) {
      // 指定したカメラが無くなっていたら既定のカメラで再試行
      if (s.cameraId) {
        settingsStore.set({ cameraId: "" });
        return this.startCamera();
      }
      this.store.set({ camera: "error", cameraError: cameraErrorMessage(e) });
    }
  }

  // 映像が途中で止まった: 一度だけ自動でつなぎ直し、だめなら理由を出す
  private async onCameraLost(): Promise<void> {
    if (this.store.get().demo || this.store.get().camera !== "on") return;
    this.camera.stop();
    this.stopNative();
    const retry = performance.now() - this.lastRetry > 10000;
    this.lastRetry = performance.now();
    this.store.set({ camera: "error", cameraError: "カメラの映像が止まりました。他のアプリ（Zoom・Teams など）がカメラを使い始めたか、カメラが外れた可能性があります。" });
    if (retry) {
      await new Promise((r) => setTimeout(r, 800));
      if (this.store.get().camera === "error" && !this.store.get().demo) await this.startCamera();
    }
  }

  stopCamera(): void {
    this.cancelAnalysis();
    this.camera.stop();
    this.stopNative();
    this.store.set({ camera: "off", cameraNote: null });
  }

  // ---- デモ（合成カメラ） ----

  async startDemo(options: { autoplay?: boolean; seed?: number; script?: import("../synthetic/demo").DemoOptions } = {}): Promise<void> {
    this.init();
    const { SyntheticCube } = await import("../synthetic/syntheticCube");
    this.camera.stop();
    this.stopNative();
    this.synthetic?.stop();
    const syn = new SyntheticCube({ aruco: STICKERS.stickers, design: STICKERS.arucoDesign });
    this.synthetic = syn;
    syn.setView("front", 0);
    const info = await this.camera.attach(syn.stream());
    this.store.set({ demo: true, camera: "on", cameraNote: null, cameraInfo: { ...info, label: "デモ（合成カメラ）" }, cameraError: null });
    this.applySettings(settingsStore.get());
    if (options.autoplay !== false) {
      const { runDemo } = await import("../synthetic/demo");
      runDemo(this, syn, options.seed, options.script);
    }
  }

  stopDemo(): void {
    if (!this.synthetic) return;
    this.synthetic.stop();
    this.synthetic = null;
    this.camera.stop();
    this.stopNative();
    this.store.set({ demo: false, camera: "off" });
    this.applySettings(settingsStore.get());
  }

  // ---- スキャン ----

  beginScan(): void {
    this.init();
    this.cancelAnalysis();
    this.preScanTrack = this.store.get().track;
    this.vision?.stopTracking();
    this.capture.reset();
    this.store.set({ scan: { steps: scanSteps(), step: 0, captured: [], progress: 0 }, track: null });
  }

  cancelScan(): void {
    this.store.set({ scan: null });
    const cube = this.store.get().cube;
    if (!cube) return;
    // スキャン前に追跡していた最新の状態から再開する
    const last = this.preScanTrack;
    if (last) this.startTrackingFrom(Uint8Array.from(last.state));
    else this.restartTracking(cube.state, cube.refs);
  }

  retakeFace(step: number): void {
    const scan = this.store.get().scan;
    if (!scan) return;
    this.capture.reset();
    this.store.set({ scan: { ...scan, step, captured: scan.captured.slice(0, step), result: undefined, edited: undefined, progress: 0 } });
  }

  private onScanFrame(m: FrameMessage): void {
    const scan = this.store.get().scan;
    if (!scan || scan.result) return;
    const front = m.faces.find((f) => f.slot === F);
    const reading = front ? { labs: front.labs, valid: front.valid.map((v, i) => v && !front.masked[i]) } : null;
    const p = this.capture.push(reading, scan.captured.map((c) => c.labs[4]));
    if (!p.labs) {
      const coveredChanged = (p.covered ?? []).join() !== (scan.covered ?? []).join();
      if (Math.abs(p.progress - scan.progress) > 0.05 || p.reason !== scan.reason || coveredChanged) this.store.set({ scan: { ...scan, progress: p.progress, reason: p.reason, covered: p.covered } });
      return;
    }
    const captured = [...scan.captured, { face: scan.steps[scan.step].face, labs: p.labs }];
    if (captured.length < 6) {
      this.store.set({ scan: { ...scan, captured, step: scan.step + 1, progress: 0, reason: undefined, covered: undefined } });
      this.beep(880, 0.08);
      return;
    }
    this.beep(1320, 0.12);
    try {
      const result = assembleScan(captured);
      this.store.set({ scan: { ...scan, captured, step: 6, progress: 1, result, edited: Array.from(result.state), problems: result.problems } });
    } catch (e) {
      this.toast(String(e));
      this.retakeFace(0);
    }
  }

  editScanCell(facelet: number): void {
    const scan = this.store.get().scan;
    if (!scan?.edited || facelet % 9 === 4) return;
    const edited = [...scan.edited];
    edited[facelet] = (edited[facelet] + 1) % 6;
    this.store.set({ scan: { ...scan, edited, problems: analyzeState(Uint8Array.from(edited)).problems } });
  }

  confirmScan(): void {
    const scan = this.store.get().scan;
    if (!scan?.result || !scan.edited) return;
    const state = Uint8Array.from(scan.edited);
    if (analyzeState(state).problems.length) {
      this.toast("このままでは追跡を始められません。色を直すか、もう一度スキャンしてください。");
      return;
    }
    this.store.set({ scan: null });
    this.startTrackingFrom(state);
  }

  // 完成状態から始める（色はマーカーの ID で決まるので、スキャンしなくてよい）
  startFromSolved(): void {
    this.startTrackingFrom(solvedState());
  }

  // ---- 追跡 ----

  // 色はマーカーの代表色（src/aruco/palette.ts）
  private startTrackingFrom(state: Uint8Array): void {
    this.epoch++;
    const refs = ARUCO_REFS;
    const cube: CubeSetup = {
      state: Array.from(state),
      refs,
      names: ARUCO_NAMES,
      display: displayColors(ARUCO_NAMES),
      setupMoves: isSolved(state) ? [] : null,
      epoch: this.epoch,
    };
    this.store.set({ cube, track: null, baseMoves: 0, scan: null });
    this.restartTracking(cube.state, refs);
    if (!cube.setupMoves) {
      const epoch = this.epoch;
      setupMovesFor(state)
        .then((moves) => {
          const cur = this.store.get().cube;
          if (cur && cur.epoch === epoch) this.store.set({ cube: { ...cur, setupMoves: moves } });
        })
        .catch((e) => {
          console.error("setupMovesFor failed", e);
          this.toast("3D 表示用の手順を計算できませんでした");
        });
    }
  }

  // ライブは見えているキューブに従い、精密解析の結果で過去の手を書き換えない。精密解析はタイマーの計測（インスペクションから）だけ
  private restartTracking(state: number[], refs: Lab[]): void {
    this.cancelAnalysis();
    this.vision?.startTracking(state, refs, this.liveEngineOptions());
  }

  // ---- ソルブ中から進める精密解析 ----
  //
  // 録画を少しずつ解析用の Worker に渡し、リアルタイムより重い設定（全体の画像・溝の候補・窓の別の読み・手順の知識）で
  // 1 フレームずつ解き直す。途中結果が届くたびに、リアルタイムの追跡をそれに乗り換える（その後の観測は通し直す）。
  // タイマーでは止めたときに残りを解析して、タイムと手順を確定する（止めてから解析を始めるより早く終わる）。
  // フリーでは遅れたらフレームを間引いて追いつく。タイマーは間引かない（タイムの正確さのため）

  // timed: タイマーの計測（止めたときに結果を使う）。keep: いまの追跡の手のうち、解析の前からある手の数
  async startAnalysis(opts: { state: ArrayLike<number>; refs?: Lab[]; keep: number; timed: boolean }): Promise<boolean> {
    this.cancelAnalysis();
    // ネイティブの録画（一時ファイル）も。前のソルブの解析がまだなら（長い解き直しの間に次を始めた）、終わって残す・書き出すまで待つ
    const old = this.lastRecording;
    void old?.native?.then(async (n) => {
      if (!n?.rec.path) return;
      if (!old.result && !old.error) {
        await old.settled;
        await new Promise((ok) => setTimeout(ok, 10000));
      }
      discardNative(n.rec.path);
    });
    this.lastRecording = null; // 前のソルブの録画は、次の録画を始めるときに手放す（持ち方の上限は録画 1 回分のまま）
    const s = settingsStore.get();
    const refs = opts.refs ?? this.store.get().track?.refs ?? this.store.get().cube?.refs;
    // 前回の解析中に落ちていたら軽い設定で解析する（やめはしない: 結果は必ず出す。落ちずに終われば元に戻っていく: src/app/crashGuard.ts）
    if (!s.analyzeSolves || !refs || this.store.get().camera !== "on" || !FrameRecorder.available()) return false;
    this.recorder.clear();
    const session: AnalysisSession = { id: -1, keep: opts.keep, timed: opts.timed, timer: 0, started: false, from: performance.now(), input: null as unknown as RefineInput };
    this.session = session;
    this.syncPace(); // 全部のフレームを撮って読む形に戻す
    // 始められなかった・待っている間に別の解析に替わった
    const abandon = () => {
      if (this.session === session) this.session = null;
      this.dropReads(session);
      return false;
    };
    // ネイティブのカメラのタイマーは、録画を読まず Swift が全フレームを読んだもの（マーカーとキューブ当てはめ）で解析する（RefineInput.native。
    // ?nativeread=0 で録画を読む）。ライブも Swift で読んでいれば同じ読みを使う（Swift が読むのは 1 回だけ）
    const native = opts.timed && nativeReadOn() ? this.native : null;
    // Swift の読みを始められたら JS の録画は撮らない（?jsrec=1 で撮る）。始められなければ録画を撮る
    const tryNoRec = !!native && !jsRecOn();
    const openReads = async (ns: NativeStream) => {
      const shared = this.liveReads;
      session.reads = shared ?? (await startNativeReads(ns));
      session.ownReads = !shared;
      if (session.reads && session.ownReads) this.watchFits(session.reads);
      if (session.reads) session.collector = new ReadsCollector(session.reads, tryNoRec || s.debug || s.devExport || s.autoSend !== "off"); // 録画がなければ、解き直すのは読みから
    };
    if (tryNoRec) {
      await openReads(native);
      if (this.session !== session) return abandon();
      session.noRec = !!session.reads;
    }
    if (!session.noRec && (!(await this.recorder.start(this.camera.video, s.workWidth, opts.timed ? 150000 : 20000)) || this.session !== session)) return abandon();
    // ネイティブのカメラなら、タイマーの録画をネイティブでも（撮ったままの fps・HEVC。書き出しに添える: src/native/nativeCamera.ts）
    if (opts.timed && this.native) session.nativeRec = await nativeRecStart(this.native.turn());
    session.from = performance.now();
    session.input = {
      state: Array.from(opts.state),
      refs,
      from: session.from,
      to: Infinity,
      engine: this.engineOptions(),
      pipeline: this.pipelineConfig(),
      ...(opts.timed ? {} : { keepPatchesMs: 3000 }),
      ...refinePool(),
      ...(opts.timed && nativeLiveMode() === "blend" ? { forwardShow: true } : {}),
    };
    // ?livefeed=1・2: ソルブ中は精密解析がライブの読みを使う（RefineInput.liveFeed。タイマーの解析だけ）。キューブ当てはめは頭の分しか読めないので使わない。
    // ?livefeed=3（share）はライブのマーカーで当てはめを続ける
    if (opts.timed && LIVE_FEED) {
      session.input.liveFeed = { headMs: LIVE_FEED_HEAD_MS, ...(LIVE_FEED_Q === "2" ? { lagMs: LIVE_FEED_LAG_MS } : {}), ...(LIVE_FEED_Q === "3" ? { share: true } : {}) };
      if (LIVE_FEED_Q !== "3") session.input.lattice = false;
      session.live = [];
    }
    if (native) {
      if (!tryNoRec) await openReads(native);
      if (this.session !== session) return abandon();
      if (session.reads) session.input.native = true;
      else this.toast("Swift の読みを始められませんでした。60fps の録画で解析します", 6000);
    }
    // 止めた後の画面に見せる知らせ（src/app/stopShow.ts。タイマーの解析だけ）
    const show = opts.timed ? beginShow() : undefined;
    if (show) session.input.show = show;
    // 録画に重ねる線の知らせ（src/app/fitTapes.ts。「動画と比べる」で使う）
    const fitsTo = opts.timed ? beginFits() : undefined;
    if (fitsTo) session.input.fitsTo = fitsTo;
    const id = await this.refiner.startStream((p) => this.onAnalysisPartial(session, p));
    if (id === null || this.session !== session) return abandon();
    session.id = id;
    session.timer = window.setInterval(() => this.feedAnalysis(session), 250);
    // 前向きの途中を 3D に出すときは、Swift の読みだけ細かく渡す
    if (session.input.forwardShow && session.reads) session.readTimer = window.setInterval(() => this.solvingNow && this.feedReads(session), FORWARD_FEED_MS);
    if (SOLVE_LOAD.lazy) this.refiner.setLazy(id);
    return true;
  }

  /** ソルブを残しているか（JS の録画か、録画を撮らずに Swift の読みだけ）。止めたときに精密解析ができる */
  get capturing(): boolean {
    return this.recorder.recording || !!this.session?.noRec;
  }

  // 解析をやめた: 読みの受け取りをやめる（ライブの読みを分けてもらっていたら止めない）
  private dropReads(session: AnalysisSession): void {
    session.collector?.off();
    if (!session.ownReads || !session.reads) return;
    this.watchFits(null, session.reads);
    void session.reads.stop();
  }

  private feedAnalysis(session: AnalysisSession, untilMs = Infinity, final = false): void {
    // ソルブ中は渡さない（?solveload=pause。止めたら残りをまとめて渡す）
    if (!final && this.solvingNow && SOLVE_LOAD.refine === "pause" && session.started) return;
    // 録画を撮らないときは、解析の Worker を始めるために空の録画を 1 回だけ渡す
    const rec = session.noRec ? (session.started ? null : emptyRecording(this.camera.video)) : this.recorder.takeNew(untilMs);
    if (rec && session.id >= 0 && (rec.chunks.length || session.noRec)) {
      const first = !session.started;
      this.refiner.feed(session.id, rec, first ? session.input : undefined, first ? session.timed : undefined);
      session.started = true;
      // 回し始めの知らせが、解析の Worker の準備より先だった
      if (first && session.solvingFrom !== undefined) this.refiner.solving(session.id, session.solvingFrom);
      if (session.live?.length) this.refiner.feedLive(session.id, session.live.splice(0));
    }
    this.feedReads(session);
  }

  // Swift の読み（解析の Worker が始まってから。それまでは取っておく）
  private feedReads(session: AnalysisSession): void {
    if (session.started && session.reads && session.collector) {
      const d = session.collector.take();
      if (d) this.refiner.feedNative(session.id, d, session.reads.offsetMs());
    }
  }

  // タイマー: 回し始めた（リアルタイムの開始の時刻 startT）。解析はここの少し前から全部のフレームを処理する（それまでは間引く）
  solvingStarted(startT: number): void {
    const session = this.session;
    if (!session || !session.timed) return;
    session.solvingFrom = startT - SOLVE_LEAD_MS;
    if (session.id >= 0 && session.started) this.refiner.solving(session.id, session.solvingFrom);
  }

  private onAnalysisPartial(session: AnalysisSession, p: StreamPartial): void {
    if (this.session !== session) return;
    // ライブには反映しない（見えているキューブに従う）。遅れだけ画面に出す
    this.store.set({ analysis: { behindMs: p.behindMs, frames: p.frames } });
  }

  // タイマーを止めた: to までの録画を渡し切り、終わりの状態（完成）で解き直した結果を待つ Promise を返す
  // stop: ライブが揃ったと判断して止めた時刻（精密解析はその前の最後の揃いで打ち切る: RefineInput.stop）。手動・GAN タイマーは渡さない
  // live: 記録の番号とリアルタイムの開始・停止（開発用の録画の書き出しに残す）
  // quick: 2 回目（深い解き直し）に入る前に先に出す結果（RefineResult.quick。タイムを先に出す）
  // motion: 結果の後から届く、見えた通りの 3D 再生の材料の残り（RefineResult.motionPending のとき）
  async endAnalysis(to: number, target: ArrayLike<number> | null, progress?: (p: number) => void, stop?: LiveStop, live?: SolveRecording["live"], quick?: (r: RefineResult) => void, motion?: (m: MotionTrack) => void): Promise<Promise<RefineResult> | null> {
    const session = this.session;
    if (!session || !session.timed || !session.input) return null;
    clearInterval(session.timer);
    clearInterval(session.readTimer);
    // 記録を受け取り終えるまでは「記録中」のまま（先に session だけ外すと、下の休みで syncPace がライトを消し、止めたときの撮り方が残らない）
    this.closing++;
    this.session = null;
    this.store.set({ analysis: null });
    // ライブは録画の残りを圧縮し終えるのを待つ間から休む（精密解析を先に終わらせる。「次のソルブ」を押していたら休まない）
    const restSpan = this.liveRest.start(performance.now());
    const nativeRec = session.nativeRec ? nativeRecStop() : null;
    const nativeClock = session.nativeRec ? (this.native?.clock(session.from - 2000) ?? []) : [];
    // Swift の読みは読みかけを読み終えてから残りを受け取る（録画の残りの圧縮と同時に）
    if (session.ownReads) this.watchFits(null, session.reads);
    const readsDone = session.reads ? (session.ownReads ? session.reads.stop() : session.reads.flush().then(() => null)) : undefined;
    const finished = this.recorder.finish(to);
    void Promise.allSettled([finished, readsDone, nativeRec]).then(() => {
      this.closing--;
      this.syncPace();
    });
    await finished;
    const readStats = (await readsDone) ?? null;
    session.collector?.off();
    if (session.id >= 0) this.feedAnalysis(session, to, true);
    // 解析が途中で失敗した（Worker が落ちた・例外・止まった）ときのために、録画全体を取っておく（圧縮した映像のかたまりを指すだけ）
    const backup = this.recorder.extract(session.from, to);
    const whole = this.recorder.extract(session.from, Infinity);
    const capInput: RefineInput = { ...session.input, to, ...(session.solvingFrom !== undefined ? { inspectUntil: session.solvingFrom } : {}), ...(stop ? { stop } : {}) };
    this.recorder.clear(); // 渡し終えた録画は使わない（解析の Worker が自分の分を持っている）
    // 必ず結果を出す:
    //   - 解析の Worker がまだ始まっていなかった（OpenCV の読み込み中に解き終えた）ら、録画全体をいまから解析する
    //   - 失敗した・STALL_MS のあいだ何も届かない（iPhone は Worker だけを黙って止めることがあり、いつまでも「解析中」のままだった）なら、
    //     Worker を作り直して軽い設定で録画全体（録画を撮っていなければ、受け取った Swift の読み全部）を最初から解析し直す（これも見張る）
    const again = (why: unknown) => {
      if (!backup && !session.noRec) throw why instanceof Error ? why : new Error(String(why));
      console.warn("解析をやり直します", why);
      if (this.lastRecording?.input === capInput) this.lastRecording.retried = errorText(why);
      this.refiner.close();
      if (backup) return this.watched((p) => this.refiner.run(backup, capInput, p), progress);
      return this.watched(async (p) => {
        const id = await this.refiner.replayNative(emptyRecording(this.camera.video), capInput, session.solvingFrom, session.collector?.all ?? [], session.reads!.offsetMs());
        return endStream(id, p);
      }, progress);
    };
    // 先に出す結果が届いた時刻（開発用の書き出しに: SolveRecording.quickMs）
    const firstAt = performance.now();
    let quickAt: number | undefined;
    const onQuick = (r: RefineResult) => {
      quickAt = performance.now();
      quick?.(r);
    };
    let lateMotion: Promise<MotionTrack | null> = Promise.resolve(null);
    const endStream = (id: number, p: (p: number) => void) => {
      let got!: (m: MotionTrack | null) => void;
      lateMotion = new Promise((resolve) => (got = resolve));
      return this.refiner.endStream(id, to, target, p, stop, onQuick, got);
    };
    const first = session.id >= 0 ? this.watched((p) => endStream(session.id, p), progress) : Promise.reject(new Error("解析が始まっていませんでした"));
    const result = first.catch(again);
    // 3D の材料の残りが届いたら結果に入れて知らせる
    const motionDone = result.then(
      async (r) => {
        if (!r.motionPending) return;
        const m = await lateMotion;
        delete r.motionPending;
        if (!m) return;
        r.motion = m;
        motion?.(m);
      },
      () => {},
    );
    // 開発用の「書き出す」: 直近のソルブの録画（解析に渡した圧縮のまま）と、解析の入力・結果を次の録画を始めるまで持つ。
    // 録画のかたまりは解析が終わるまで持っている backup と同じもの（写さない）。書き出すのは利用者がボタンを押したときだけ
    if (backup || session.noRec) {
      const cap: SolveRecording = {
        // ソルブ中から進めた解析は、止めた時刻 to より後のフレームも（止めた知らせが届く前に）処理していることがあるので、録画の終わりまで
        recording: whole ?? backup ?? emptyRecording(this.camera.video),
        recorder: session.noRec ? { ...this.recorder.info(), codec: null, width: this.camera.video.videoWidth, height: this.camera.video.videoHeight, frames: 0, dropped: 0 } : this.recorder.info(),
        input: capInput,
        solvingFrom: session.solvingFrom,
        target: target ? Array.from(target) : null,
        ...(live ? { live } : {}),
        solveLoad: typeof location === "undefined" ? "" : (new URLSearchParams(location.search).get("solveload") ?? ""),
        ...(nativeRec ? { native: nativeRec.then((rec) => (rec ? { rec, clock: nativeClock } : null)) } : {}),
        ...(session.reads ? { nativeReads: { info: session.reads.info, stats: readStats, client: session.reads.stats(), offsetMs: session.reads.offsetMs(), data: session.collector?.all ?? [], arrived: session.collector?.arrived ?? [], ...(session.ownReads ? {} : { shared: true }) } } : {}),
      };
      const look = this.look;
      this.lastRecording = cap;
      cap.settled = motionDone;
      const endAt = performance.now();
      result.then(
        (r) => {
          cap.result = r;
          cap.waitMs = Math.round(performance.now() - endAt);
          if (quickAt !== undefined) cap.quickMs = Math.round(quickAt - firstAt);
          // 書き出しは 3D の材料がそろってから作る
          void motionDone.then(async () => {
            await this.noteTrial(cap, look).catch((e) => console.warn("撮り方の比べを残せませんでした", e));
            this.onCaptureSettled?.(cap);
          });
        },
        (e) => {
          cap.error = errorText(e);
          this.onCaptureSettled?.(cap);
        },
      );
    }
    const guard = window.setInterval(() => this.liveRest.check(performance.now()), 1000);
    // 終わったら休みを解き、解析の Worker を閉じてメモリを返す（次のインスペクションで作り直す）
    void result
      .then(
        () => this.liveRest.end(performance.now(), "result", restSpan),
        () => this.liveRest.end(performance.now(), "error", restSpan),
      )
      .finally(() => {
        clearInterval(guard);
        this.refiner.closeIfIdle();
      });
    return result;
  }

  // 解析を見張る: 進み具合・段階の知らせが STALL_MS 届かなければ「止まった」として失敗にする（Worker は閉じる）
  private watched(start: (progress: (p: number) => void) => Promise<RefineResult>, progress?: (p: number) => void): Promise<RefineResult> {
    return new Promise((resolve, reject) => {
      let last = performance.now();
      const bump = () => (last = performance.now());
      const prevPhase = this.refiner.onPhase;
      this.refiner.onPhase = (phase) => {
        bump();
        prevPhase?.(phase);
      };
      const timer = window.setInterval(() => {
        if (performance.now() - last < STALL_MS) return;
        done();
        this.refiner.close();
        reject(new Error("解析が止まりました"));
      }, 1000);
      const done = () => {
        clearInterval(timer);
        this.refiner.onPhase = prevPhase;
      };
      start((p) => {
        bump();
        progress?.(p);
      }).then(
        (r) => {
          done();
          resolve(r);
        },
        (e) => {
          done();
          reject(e);
        },
      );
    });
  }

  // 撮り方の比べ（src/app/camLook.ts）の途中なら、このソルブの読みを残す
  private async noteTrial(cap: SolveRecording, look: CamLookName): Promise<void> {
    if (!camTrial().on || !cap.live || !cap.nativeReads || !cap.native) return;
    const rec = (await cap.native)?.rec;
    const { data, offsetMs } = cap.nativeReads;
    const score = rec?.look ? readScore(data, offsetMs, cap.live.startT, cap.live.endT) : null;
    if (!rec || !score) return;
    const done = addTrialRow({ look, at: Date.now(), ...score, shutter: rec.shutter, iso: rec.iso, torch: rec.looks?.length ? rec.looks.reduce((s, l) => s + l[3], 0) / rec.looks.length : rec.look?.torch, thermal: rec.thermal?.at(-1) });
    this.syncPace(); // 次の撮り方に
    if (done) this.toast("撮り方の比べが終わりました。このソルブを「送る」と、全部の結果が届きます", 8000);
  }

  cancelAnalysis(): void {
    const session = this.session;
    if (!session) return;
    markPhase(null);
    clearInterval(session.timer);
    clearInterval(session.readTimer);
    if (session.id >= 0) this.refiner.cancelStream(session.id);
    if (session.nativeRec) void nativeRecStop().then((r) => r?.path && discardNative(r.path));
    this.dropReads(session);
    this.session = null;
    this.recorder.clear();
    this.store.set({ analysis: null });
  }


  // キューブを完成させた（見失った後など）: 完成状態からやり直す
  resetToSolved(): void {
    this.startTrackingFrom(solvedState());
    this.toast("完成状態から追跡し直します");
  }

  // 動画ファイル（スマホのカメラアプリで撮ったスロー撮影など）を精密解析する。state: 動画の始まりの状態、target: 終わりの状態
  // （タイマーなら完成。分からなければ null）
  analyzeVideo(
    file: Blob,
    opts: { state: ArrayLike<number>; target: ArrayLike<number> | null; captureFps?: number; maxFps?: number },
    progress?: (p: number) => void,
    onInfo?: (info: VideoFileInfo, analyzedFrames: number) => void,
  ): { result: Promise<RefineResult>; cancel: () => void } {
    const s = settingsStore.get();
    const input: RefineInput = { state: Array.from(opts.state), refs: ARUCO_REFS, from: 0, to: Infinity, engine: this.engineOptions(), pipeline: this.pipelineConfig(), ...refinePool() };
    return this.videoRefiner.runVideo(file, input, opts.target, { maxSide: s.workWidth, captureFps: opts.captureFps, maxFps: opts.maxFps ?? VIDEO_MAX_FPS }, progress, onInfo);
  }

  clearMoves(): void {
    this.store.set({ baseMoves: this.store.get().track?.moves.length ?? 0 });
  }

  // 直近のキューブの連続的な向き（キューブ固定 → カメラの四元数）。リザルト画面の 3D で、カメラから見えた傾きのまま再生する
  readonly poseLog: { t: number; q: number[] }[] = [];
  private onFrame(m: FrameMessage): void {
    this.latestFrame = m;
    if (m.native) this.liveReadAt = performance.now();
    // ソルブ中は精密解析がライブの読みを使う（?livefeed=1）: 回し始めから頭の分の後の読みをためる（feedAnalysis で渡す）
    const ses = this.session;
    if (ses?.live && !m.dropped && ses.solvingFrom !== undefined && m.t >= ses.solvingFrom + LIVE_FEED_HEAD_MS - 100) {
      ses.live.push({ t: m.t, faces: m.faces, ...(LIVE_FEED_Q === "3" && m.markers ? { markers: m.markers, width: m.width, height: m.height } : {}) });
      // 解析の Worker が始まっていればすぐ渡す（録画を読みながら同じ時刻の読みを待っている: ?livefeed=2）
      if (ses.started && ses.id >= 0) this.refiner.feedLive(ses.id, ses.live.splice(0));
    }
    if (m.pose) {
      const r = mul(m.pose.R as Mat3, ORIENTATIONS[m.pose.orient]);
      const q = new Quaternion().setFromRotationMatrix(new Matrix4().set(r[0], r[1], r[2], 0, r[3], r[4], r[5], 0, r[6], r[7], r[8], 0, 0, 0, 0, 1));
      this.poseLog.push({ t: m.t, q: [q.x, q.y, q.z, q.w] });
      while (this.poseLog.length && m.t - this.poseLog[0].t > 180000) this.poseLog.shift();
    }
    for (const l of this.frameListeners) l(m);
    if (this.store.get().scan) this.onScanFrame(m);
    if (m.track) {
      this.store.set({ track: m.track });
      for (const l of this.trackListeners) l(m.track);
    }
  }

  // ---- 効果音 ----
  // 層を回した音（記録の再生）。ms 後に回り終わるのに合わせて鳴らす
  turnSound(ms: number): void {
    this.withTurnAudio((a) => this.turns.play(a, ms));
  }

  // 最初の手から鳴るように、音を先に読んでおく
  loadTurnSound(): void {
    this.withTurnAudio((a) => void this.turns.load(a));
  }

  private withTurnAudio(use: (a: AudioContext) => void): void {
    if (!settingsStore.get().sound) return;
    try {
      this.audio ??= new AudioContext();
      if (this.audio.state !== "running") void this.audio.resume().catch(() => {});
      use(this.audio);
    } catch {
      // 音が出せない環境
    }
  }

  private turns = new TurnSound();
  private audio: AudioContext | null = null;
  beep(freq = 880, duration = 0.1): void {
    if (!settingsStore.get().sound) return;
    try {
      this.audio ??= new AudioContext();
      const osc = this.audio.createOscillator();
      const gain = this.audio.createGain();
      osc.frequency.value = freq;
      gain.gain.value = 0.08;
      osc.connect(gain).connect(this.audio.destination);
      osc.start();
      osc.stop(this.audio.currentTime + duration);
    } catch {
      // 音が出せない環境
    }
  }

  // 実際に使ったカメラのフレームの渡し方（書き出しに残す: vframe = VideoFrame のまま・bitmap = 今までのやり方）と、戻した理由
  // waits: 映像のフレームがまだないなど一時的に VideoFrame を作れず・渡せず、そのフレームだけ渡さなかった回数（戻してはいない）と最後の理由
  framePath(): FramePath {
    return {
      requested: SOLVE_LOAD.vframe,
      live: this.vision?.videoFrames ? "vframe" : "bitmap",
      liveNote: this.vision?.videoFrameNote ?? null,
      liveWaits: this.vision?.frameGate.waits ?? 0,
      liveWaitNote: this.vision?.frameGate.waitNote ?? null,
      recorder: this.recorder.videoFrames ? "vframe" : "bitmap",
      recorderNote: this.recorder.videoFrameNote,
      recorderWaits: this.recorder.frameGate.waits,
      recorderWaitNote: this.recorder.frameGate.waitNote,
      liveTurn: this.vision?.frameTurn ?? 0,
      liveTurnChanges: this.vision?.turnChanges ?? 0,
      recorderTurned: this.recorder.turnedFrames,
      recorderTurnedAway: this.recorder.turnedAway,
      recorderTurnNote: this.recorder.turner.note,
    };
  }

  // 調査用（E2E が読む）: from〜to（ms）の 1 秒ごとの処理の様子のまとめ
  perfSummary(from: number, to: number): string {
    return summarizePerf(this.perf.rows.filter((r) => r.t >= from && r.t + 1000 <= to));
  }

  dispose(): void {
    clearInterval(this.statsTimer);
  }
}

// 直近のソルブの録画（開発用の書き出し: src/ui/recordingExport.ts）。input は解析に渡したもの（止めた時刻 to・インスペクションの終わり・
// 止めた時刻 stop を足したもの: 手元で同じ解析をし直すため）。result・error は解析が終わると入る
export interface SolveRecording {
  recording: Recording;
  recorder: RecorderInfo;
  input: RefineInput;
  solvingFrom?: number;
  target: number[] | null;
  live?: { solveId: string; startT: number; endT: number; how: string };
  result?: RefineResult;
  error?: string;
  retried?: string; // ソルブ中から進めた解析が失敗し、録画全体を解析し直した（その理由）
  settled?: Promise<void>; // 解析が終わった（失敗でも）
  waitMs?: number; // 止めてから解析の結果が出るまで（ms。止めた後の待ち）
  quickMs?: number; // 2 回目に入る前の結果（タイムを先に出す: RefineResult.quick）が届くまで（ms。届かなければ無い）
  solveLoad?: string; // ソルブ中の重さの配り方（URL の ?solveload=）
  // ネイティブのカメラで撮った同じソルブの録画（撮ったままの fps。src/native/nativeCamera.ts）と、アプリの時間軸に合わせる時刻の組
  native?: Promise<{ rec: import("../native/highFps").NativeRecording; clock: import("../native/nativeCamera").ClockSample[] } | null>;
  // 全部 Swift で読んだとき: Swift の様子・受け取りの様子・時刻の合わせ（足した ms）・受け取った読み（開発用の書き出しがオンのときだけ）
  nativeReads?: { info: NativeReads["info"]; stats: NativeReadStats | null; client: ReturnType<NativeReads["stats"]>; offsetMs: number; data: Float64Array[]; arrived: number[]; shared?: boolean };
  // 開発用の「書き出す」の材料（解析が終わったときに src/app/devCapture.ts が足す）: ライブの記録（このソルブを通し直せる分）・要約
  bundle?: { live: Record<string, unknown>; liveBytes: Uint8Array; liveGzip: boolean; summary: import("./solveSummary").SolveSummary; native?: { file: Blob; meta: Record<string, unknown>; path?: string }; smartcube?: { bytes: Uint8Array; gzip: boolean; meta: Record<string, unknown> }; nativeReads?: { bytes: Uint8Array; gzip: boolean; meta: Record<string, unknown> } };
}

// JS の録画を撮らなかったときの空の録画
const emptyRecording = (v: HTMLVideoElement): Recording => ({ config: { codec: "none" }, chunks: [], width: v.videoWidth, height: v.videoHeight });

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

interface AnalysisSession {
  id: number; // 解析 Worker の中の番号（始まるまで -1）
  nativeRec?: boolean; // ネイティブの録画も始めた
  reads?: NativeReads | null; // 全部 Swift の 240fps で読む（RefineInput.native）
  noRec?: boolean; // JS の録画を撮らない（Swift の読みだけで解析する）
  ownReads?: boolean; // reads をこの解析で始めた（false = ライブの読みを分けてもらった: 止めない）
  collector?: ReadsCollector;
  keep: number;
  timed: boolean;
  timer: number;
  readTimer?: number; // Swift の読みだけを細かく渡す（RefineInput.forwardShow）
  started: boolean;
  from: number;
  input: RefineInput;
  solvingFrom?: number; // 回し始めた（この時刻から後は全部のフレームを解析する）
  live?: LiveRead[]; // まだ渡していないライブの読み（RefineInput.liveFeed）
}

export const controller = new Controller();
export type { Controller };
