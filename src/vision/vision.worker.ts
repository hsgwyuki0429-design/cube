// 認識 Worker: OpenCV.js（約13MB）の読み込み、1フレームの処理、追跡エンジンの実行。
// メインスレッドは描画と UI だけを受け持つ。
import { BareReader, bareLoaded, loadBare } from "../aruco/bareRead";
import { sightFrame } from "../track/sight";
import { brightness, viewMetrics } from "./captureMetrics";
import { slotsPlausible } from "../track/slotCheck";
import { type Mat3, ORIENTATIONS, mul } from "../cube/model";
import { TrackerEngine, focusCells } from "../track/engine";
import { LiveLog } from "../track/liveLog";
import { StreamDecoder, decodeRecording } from "./decode";
import type { DecodeInfo } from "./videoDecoder";
import type { Recording } from "./recorder";
import { StillSkipper } from "./motion";
import { type LatFrame, decodeLat } from "../track/shape/latticeWire";
import type { MotionTrack } from "../track/shape/latticeMotion";
import { FrameTurn, drawTurned, sampleGray } from "./frameTurn";
import { FocalTracker, rotationAngle } from "./pose";
import { type RefineInput, Refiner } from "./refine";
import { DetectPool, ParallelFeeder, poolSize } from "./detectPool";
import { stickerScheme } from "../aruco/codes";
import { detectWithHint, detectorFor, markersOf, orderedSlotJump } from "./arucoFrame";
import { readGap } from "./readGaps";
import { NativeLive, type NativeLiveFrame } from "../track/shape/nativeLive";
import { LiveFitter } from "../track/shape/liveFit";
import { DEFAULT_PIPELINE, type FrameResult, type PipelineConfig, frameReading, processFrame } from "./pipeline";
import type { FrameMessage, FromWorker, LiveMarker, LiveRead, StreamPartial, ToWorker } from "./protocol";
import type { CV, PixelSource } from "./image";
import { loadOpenCv } from "./opencv";
import { errorMessage } from "../lib/util";
import { FitFeed } from "./fitFeed";
import { ShowFeed, showFrames } from "./showFeed";
import type { ShowFrames } from "./showProtocol";

let cv: CV | null = null;
let config: PipelineConfig = { ...DEFAULT_PIPELINE };
let ctx: OffscreenCanvasRenderingContext2D | null = null;
let engine: TrackerEngine | null = null;
// ライブの記録（src/track/liveLog.ts。開発用の「書き出す」に入る）: 追跡に渡した読みと結果の要点を直近 120 秒だけ残す
const liveLog = new LiveLog();
// 1 秒ごとの処理の様子（src/app/perfLog.ts）: この Worker が処理していた時間・枚数の累計
const perf = { busyMs: 0, frames: 0, grabMs: 0, recMs: 0, natGot: 0, natMs: 0, natMax: 0 };
let doneReadMs = 0; // 終わった解析の、画素にした時間
let lastLight = -Infinity;
const LIGHT_EVERY_MS = 250;
const memory = {}; // フレームの間で引き継ぐもの（processFrame）
const order = {}; // 撮った順に見る面の割り当ての入れ替わり（arucoSlotJump "ordered": 主の Worker の追跡だけ）
// 焦点距離の見積もり（カメラごとに違う。超広角は長辺の 0.4 倍ほど: src/vision/pose.ts）
const focal = new FocalTracker();
let liveFit: LiveFitter | null = null; // 映像に重ねて描くキューブ（live-fit がオンの間だけ）
let lastPose: { t: number; M: Mat3 } | null = null; // 直前に送った 3D の向き（キューブ固定 → カメラ）
let focus: number[] | undefined; // 追跡が未確定・推定とみているマス（ArUco で先に読み直す）

// ソルブ中から進める精密解析（解析用の Worker で使う）
interface Stream {
  refiner: Refiner;
  decoder: StreamDecoder | null;
  fedUntil: number; // 受け取った録画の最後の時刻（ms）
  lastPartial: number;
  // インスペクションの間引き（下の INSPECT_*）: これより前のフレームは間引く（Infinity = まだ回し始めていない・-Infinity = 間引かない）
  fullFrom: number;
  held: Recording["chunks"]; // まだ復号に回していない録画（インスペクションの間は HOLD_MS だけ遅らせる）
  lastInspect: number; // 間引いている間に最後に処理したフレームの時刻
  still: StillSkipper;
  end?: { from: number; to: number; posted: number }; // 止めた後: 残りの解析の進み具合を知らせる
  // 検出を別の Worker に分ける（src/vision/detectPool.ts。null ならこの Worker だけで）。既定は分けない: URL の ?refinepool=1・2 で分ける
  // （RefineInput.parallel）。以前は OpenCV を読み込んだ Worker が 1 個 130MB ほどを確保し、iPhone ではプレイ中にタブごと落ちた。
  // 専用の検出では OpenCV を読み込まないのでメモリの理由はなくなったが、検出は精密解析の 1 フレームの半分ほどになり、ブラウザで
  // 実物の動画（46 秒・5Mbps）の解析が 0 個 73 秒 → 1 個 67 秒・2 個 62 秒と 1〜2 割しか縮まない。ソルブ中はライブの認識と CPU を
  // 取り合うので、実機で確かめるまで既定にしない（2026-11）
  par: Promise<{ pool: DetectPool; feeder: ParallelFeeder } | null>;
  // 手元で同じ解析をし直すため（RefineResult.decodeInfo.stream）: 最後に streamFrame に来たフレームの時刻と、回し始めの知らせ・止めた知らせが
  // 届いたときのそれ（その前のフレームは間引きの境・解析の範囲の終わりを知らずに処理している）
  lastSeen: number;
  solvingAt: number | null;
  endAt: number | null;
  duty: number; // 処理していた時間の割合の上限（stream-duty）
  lazy: boolean; // 間引くフレームを画素にしない（stream-lazy）
  show: Show | null; // 止めた後の画面に見せる知らせ（RefineInput.show）
  fed: number[]; // 受け取ったフレーム（録画か、Swift の読み）の時刻（ms。知らせの「読み終えたフレーム」を数える。show のときだけ）
  // ソルブ中はライブの読みを使う（RefineInput.liveFeed）: この時刻からは録画を読まず、届いたライブの読み（live）を時刻の順に追跡に入れる
  // （Infinity = まだ回し始めていない・使わない）。録画の読みがこの時刻に届くまでは入れない（録画の読みと時刻が前後しないように）
  liveFrom: number;
  live: LiveRead[];
  size: { width: number; height: number } | null; // 録画のフレームの大きさ（share でライブの読みを使うとき、同じ大きさの読みだけ使う）
  liveT: number; // 追跡に入れた最後のライブの読みの時刻
  liveUsed: number; // 追跡に入れたライブの読みの数（調査用）
  liveLatest: number; // 届いたライブの読みの最後の時刻
  liveWake: (() => void) | null; // ライブの読みを待っている録画のフレーム（lagMs）
  liveWaited: number; // 待った回数（調査用）
  // 全部 Swift の 240fps で読む（RefineInput.native）: 届いた Swift の読みのうち、まだ追跡に入れていないもの（null = 使わない）。
  // インスペクションの間は録画と同じく HOLD_MS だけ遅らせて入れ、間引く
  native: LatFrame[] | null;
  nativeLatest: number; // 届いた Swift の読みの最後の時刻
  nativeUsed: number; // 追跡に入れた Swift の読みの数
  nativeGot: number; // 届いた Swift の読みの数
  readTimes: number[]; // 届いた Swift の読みと録画のフレームの時刻（ms。読みが途切れていないか: src/vision/readGaps.ts）
  recTimes: number[];
}

// 前向きの途中の状態を、計測中のライブの 3D へ（RefineInput.forwardShow）
function postForward(id: number, s: Stream): void {
  if (s.fullFrom === Infinity || s.end) return;
  const show = s.refiner.takeForward();
  if (show) post({ type: "stream-forward", id, show });
}

// Swift が読んだフレームを追跡に入れる（RefineInput.native。録画のフレームの streamFrame と同じ決まりで間引く・遅れを知らせる）
function pumpNative(id: number, s: Stream, all = false): void {
  const q = s.native;
  if (!q?.length) return;
  const until = s.fullFrom === Infinity && !all ? s.nativeLatest - HOLD_MS : Infinity;
  const t0 = performance.now();
  let n = 0;
  for (; n < q.length && q[n].t <= until; n++) {
    const f = q[n];
    if (f.t <= s.lastSeen) continue;
    s.lastSeen = f.t;
    if (f.pair) s.refiner.addPair(f.pair);
    if (f.t < s.fullFrom) {
      if (f.t - s.lastInspect < INSPECT_EVERY_MS) continue;
      s.lastInspect = f.t;
    }
    s.refiner.fromNative(f.t, f.markers, f.out, f.cam.cx * 2, f.cam.cy * 2, f.cam.f, f.motion);
    s.nativeUsed++;
  }
  q.splice(0, n);
  if (n) postForward(id, s);
  perf.busyMs += performance.now() - t0;
  if (s.end && performance.now() - s.end.posted > 200) {
    s.end.posted = performance.now();
    post({ type: "refine-progress", id, done: Math.max(0, s.lastSeen - s.end.from), total: Math.max(1, s.end.to - s.end.from) });
  }
  if (s.refiner.lastT - s.lastPartial >= 400) {
    s.lastPartial = s.refiner.lastT;
    const partial: StreamPartial = { t: s.refiner.lastT, frames: s.refiner.frames, behindMs: Math.max(0, s.nativeLatest - s.refiner.lastT - (s.fullFrom === Infinity ? HOLD_MS : 0)) };
    post({ type: "stream-partial", id, partial });
  }
}

// 録画のフレームと同じ時刻のライブの読みがまだ届いていなければ、届くまで（ms まで）待つ（lagMs: 録画も読んでライブの読みを足すとき）
async function waitLive(s: Stream, t: number, ms: number): Promise<void> {
  const until = performance.now() + ms;
  while (s.liveLatest < t && !s.end && performance.now() < until) {
    s.liveWaited++;
    await new Promise<void>((resolve) => {
      s.liveWake = resolve;
      setTimeout(resolve, Math.max(1, until - performance.now()));
    });
    s.liveWake = null;
  }
}
const LIVE_WAIT_MS = 300;

// ライブの読みを追跡に入れる（RefineInput.liveFeed）。録画の読みが liveFrom まで来てから、届いた分を時刻の順に。until より後は入れない
// （lagMs があるときは、録画のフレームの所で入れる: liveUpTo。届いたときには入れない）
function pumpLive(s: Stream, until = Infinity): void {
  if (s.refiner.liveFeed?.share) return; // share は録画のフレームの所で（streamFrame・onSkip）
  if (s.lastSeen < s.liveFrom && until === Infinity) return;
  if (s.refiner.liveFeed?.lagMs !== undefined && until === Infinity) return;
  liveUpTo(s, Math.min(until, s.end?.to ?? Infinity), true);
}

// ライブの読みのうち t まで（inclusive）を、use なら追跡に入れ、そうでなければ捨てる（その時刻は録画を読んだ）
function liveUpTo(s: Stream, t: number, use: boolean): void {
  let n = 0;
  for (const f of s.live) {
    if (f.t > t) break;
    n++;
    if (!use || f.t < s.liveFrom || f.t <= s.liveT) continue;
    s.liveT = f.t;
    s.liveUsed++;
    s.refiner.replay(f.t, { faces: f.faces, quads: [] });
  }
  if (n) s.live.splice(0, n);
}

// 録画のフレームと同じとみなすライブの読みの時刻の差（同じカメラのフレームなら同じ時刻のはず）
const LIVE_MATCH_MS = 5;
const LIVE_KEEP_MS = 1000;

// 録画のこのフレームをライブの読みで済ませるか（RefineInput.liveFeed）。lagMs があれば、録画の読みが遅れているときだけ。
// share はフレームごとに決める（shareRead）
function liveOnly(s: Stream, t: number): boolean {
  if (t < s.liveFrom || s.refiner.liveFeed?.share) return false;
  const lag = s.refiner.liveFeed?.lagMs;
  return lag === undefined || !!s.end || s.fedUntil - t > lag;
}

// share: 録画のこのフレームと同じ時刻にライブが読んだフレーム（面があり、同じ大きさのもの）。それより前のライブの読みは捨てる
function shareRead(s: Stream, t: number): LiveRead | undefined {
  if (!s.refiner.liveFeed?.share || t < s.liveFrom) return undefined;
  let i = 0;
  while (i < s.live.length && s.live[i].t <= t - LIVE_MATCH_MS) i++;
  if (i) s.live.splice(0, i);
  const f = s.live[0];
  if (!f || Math.abs(f.t - t) >= LIVE_MATCH_MS || !f.faces.length || !f.markers || !s.size) return undefined;
  return f.width === s.size.width && f.height === s.size.height ? f : undefined;
}

// share: ライブの読みで済ませる（認識はしない。キューブ当てはめはライブのマーカーで続ける）。img があればタイムの端を画素で詰めるパッチを作る
function useShare(s: Stream, f: LiveRead, t: number, img: PixelSource | null = null): void {
  s.refiner.fromLive(t, { faces: f.faces, quads: [] }, f.markers!, s.size!.width, s.size!.height, img);
  s.liveUsed++;
  s.liveT = Math.max(s.liveT, t);
}

// 止めた後の画面に見せる知らせ（src/vision/showFeed.ts）と、録画に重ねる線の知らせ（src/vision/fitFeed.ts）。
// 送り先は BroadcastChannel（本体のメッセージの受け口を増やさない）
interface Show {
  end: () => void; // 録画を読み終えて、結果が出た
  flush: () => void; // 録画を読み終えた（線のたまっている分を送る）
  close: () => void;
}
function showFor(refiner: Refiner, input: RefineInput, frames: () => ShowFrames): Show | null {
  if ((!input.show && !input.fitsTo) || typeof BroadcastChannel === "undefined") return null;
  try {
    const open: BroadcastChannel[] = [];
    const to = (channel: string) => {
      const bc = new BroadcastChannel(channel);
      open.push(bc);
      return bc;
    };
    const show = input.show && to(input.show.channel);
    const fits = input.fitsTo && to(input.fitsTo.channel);
    const feed = show && new ShowFeed((m) => show.postMessage(m), input.show!.token, frames);
    const lines = fits && new FitFeed((m) => fits.postMessage(m), input.fitsTo!.token);
    refiner.onFrame = (t, r) => {
      feed?.frame(t, r, refiner.frameSize);
      lines?.push(t, refiner.fitNow(t));
    };
    if (feed) refiner.onSearch = (stage, e) => feed.search(stage, e);
    return { end: () => feed?.end(), flush: () => lines?.flush(), close: () => open.forEach((bc) => bc.close()) };
  } catch {
    return null;
  }
}

// 読み終えたフレーム: 解析の範囲（回し始めの少し前〜止めた時刻）のうち、処理か飛ばすかを決め終えたもの。Swift の読みで解析するときは
// Swift が読んだフレーム、そうでなければ録画のフレーム
function streamFrames(s: Stream): ShowFrames {
  return showFrames(s.fed, s.fullFrom === Infinity ? -Infinity : s.fullFrom, s.end?.to ?? Infinity, s.lastSeen, s.native ? "swift" : "video");
}
const streams = new Map<number, Stream>();
const pendingLazy = new Set<number>(); // 解析が始まる前に届いた stream-lazy
// 中止を頼まれた動画の解析
const videoCancels = new Set<number>();

// インスペクションの間引き: 精密解析はインスペクションから進めるが、インスペクションの間はキューブを回して見ているだけで手は
// 回さない（要るのは始まりの状態の確かめと、持ち替えを追うことだけ）。全部のフレームを処理すると、回して見ている間ずっと動きが
// あって飛ばせず、処理の遅い端末では回し始める前から解析が何秒も遅れ、止めた後の待ちがその分だけ長くなっていた。
// 回し始めたと分かる（stream-solving）までのフレームは INSPECT_EVERY_MS に 1 枚だけ処理する。回し始めの判定は実際の回し始めより
// 遅れて届くので、インスペクションの間は録画を HOLD_MS だけ遅らせて復号し、届いた開始の時刻の少し前からは全部処理する
const INSPECT_EVERY_MS = 60;
const HOLD_MS = 3000;

// 録画を復号に回す（インスペクションの間は HOLD_MS より新しい分を取っておく）
function releaseChunks(id: number, s: Stream): void {
  if (!s.decoder) return;
  const until = s.fullFrom === Infinity ? (s.fedUntil - HOLD_MS) * 1000 : Infinity;
  let n = 0;
  while (n < s.held.length && s.held[n].timestamp <= until) n++;
  if (!n) return;
  s.decoder.push(s.held.splice(0, n)).catch((e) => {
    streams.delete(id);
    s.show?.close();
    post({ type: "refine-error", id, message: errorMessage(e) });
  });
}

// インスペクションの間引きで処理しないフレームか（streamFrame と同じ決まり）
const thinned = (s: Stream, t: number) => t < s.fullFrom && t - s.lastInspect < INSPECT_EVERY_MS;

async function streamFrame(id: number, s: Stream, img: PixelSource, t: number): Promise<void> {
  s.lastSeen = t;
  // share: ライブが読んだフレームはその読みで（まだ届いていなければ少し待つ）。読まなかった・何も見えなかったフレームは録画を読む
  if (s.refiner.liveFeed?.share && t >= s.liveFrom) {
    if (s.liveLatest < t && !s.end) await waitLive(s, t, LIVE_WAIT_MS);
    const f = shareRead(s, t);
    if (f) {
      useShare(s, f, t, img);
      return;
    }
  }
  if (liveOnly(s, t)) {
    if (s.refiner.liveFeed?.lagMs === undefined) pumpLive(s);
    else liveUpTo(s, t, true);
    return;
  }
  const mixing = t >= s.liveFrom;
  if (mixing) await waitLive(s, t, LIVE_WAIT_MS);
  if (t < s.fullFrom) {
    if (t - s.lastInspect < INSPECT_EVERY_MS) return;
    s.lastInspect = t;
  }
  const par = await s.par;
  // 止まっている間は飛ばして追いつく（動き出したら直前の 1 枚も処理する）
  const t0 = performance.now();
  for (const f of s.still.next(img, t)) {
    if (par) await par.feeder.push(f.img, f.t);
    else s.refiner.push(f.img, f.t);
  }
  postForward(id, s);
  const spent = performance.now() - t0;
  perf.busyMs += spent;
  if (mixing) {
    // 軽い検査・止まったフレームを飛ばす所が取っておいたフレームは後で処理されるので、少し前の読みは残しておく
    liveUpTo(s, t - LIVE_KEEP_MS, false);
    s.liveT = Math.max(s.liveT, t);
  }
  // ソルブ中の重さの配り方（stream-duty）: 処理していた時間の割合を duty までにする（止めた知らせの後は制限しない）
  if (s.duty < 1 && !s.end && spent > 0) await new Promise((r) => setTimeout(r, spent * (1 / Math.max(0.05, s.duty) - 1)));
  if (s.end && performance.now() - s.end.posted > 200) {
    s.end.posted = performance.now();
    post({ type: "refine-progress", id, done: Math.max(0, t - s.end.from), total: Math.max(1, s.end.to - s.end.from) });
  }
  if (s.refiner.lastT - s.lastPartial >= 400) {
    s.lastPartial = s.refiner.lastT;
    // 遅れ（インスペクションの間は、わざと遅らせている分を除く）
    const partial: StreamPartial = { t: s.refiner.lastT, frames: s.refiner.frames, behindMs: Math.max(0, s.fedUntil - s.refiner.lastT - (s.fullFrom === Infinity ? HOLD_MS : 0)) };
    post({ type: "stream-partial", id, partial });
  }
}

const post = (msg: FromWorker) => (self as unknown as Worker).postMessage(msg);

// 解き直しの段階を本体に知らせる。解き直しの間の "decode"（動いている知らせ）は 1 秒に 1 回まで
function phasePoster(id: number): (phase: "decode" | "timing") => void {
  let last = -Infinity;
  return (phase) => {
    if (phase === "decode") {
      const now = performance.now();
      if (now - last < 1000) return;
      last = now;
    }
    post({ type: "refine-phase", id, phase });
  };
}

// 検出の Worker の数（RefineInput.parallel: false は 0・数はその数・省略か true はコア数から）
const poolFor = (input: RefineInput): number => (input.parallel === false ? 0 : typeof input.parallel === "number" ? input.parallel : poolSize());

// 精密解析の検出を別の Worker に分ける（src/vision/detectPool.ts）。作れない・OpenCV を読み込めないときは null（この Worker だけで）
async function parallelFeeder(refiner: Refiner, n = poolSize()): Promise<{ pool: DetectPool; feeder: ParallelFeeder } | null> {
  if (!n || typeof Worker === "undefined") return null;
  const cfg = refiner.pipelineConfig;
  if (cfg.bare) return null; // 枠なしのシールは、前のフレームの続きで読む
  let pool: DetectPool | null = null;
  try {
    pool = new DetectPool(n, { scheme: stickerScheme(cfg.stickers), design: cfg.arucoDesign ?? "standard", thorough: cfg.arucoFineWindows ?? !!cfg.arucoThorough, quad: cfg.arucoQuad });
    await pool.start();
    const p = pool;
    return { pool: p, feeder: new ParallelFeeder(refiner, (img, hint) => p.detect(img, hint), n * 2) };
  } catch (e) {
    console.warn("検出を並列にできませんでした。", e);
    pool?.close();
    return null;
  }
}

// OpenCV。専用の検出だけを使うとき（init の opencv: false）は読み込んでいないので null のまま渡す（検出器を作る所で、要るのに
// なければ例外になる: src/vision/arucoFrame.ts の detectorFor）
let wantCv = true;
function needCv(): CV {
  if (!cv && wantCv) throw new Error("画像認識（OpenCV）を読み込めませんでした");
  return cv as CV;
}

// 精密解析の進み具合: 1 フレーム処理するたびに呼ぶと、200ms ごとに送る
function progressPoster(id: number, total: () => number): () => void {
  let done = 0;
  let lastPost = 0;
  return () => {
    done++;
    if (performance.now() - lastPost > 200) {
      lastPost = performance.now();
      post({ type: "refine-progress", id, done, total: total() });
    }
  };
}

// 精密解析（いまの認識の設定に、解析ごとの設定を重ねる）
const newRefiner = (input: RefineInput) => new Refiner(needCv(), { ...input, pipeline: { ...config, ...input.pipeline } });

// ライブのフレームの待ち行列: 処理している間に届いたフレームのうち、動きのいちばん小さいもの（同じくらいなら新しいもの）を処理する。
// 回している途中のフレームより、層が止まっているフレームの方が読めるマスが多く（格子で追えて検出もいらないので軽い）、追跡の観測に
// なる。合成の 10 手 × 20 本（約 6 手/秒、1 秒 5 枚）で、手順の正しさ 18 → 19/20・1 フレームの処理 36 → 21ms（tests/debug/seqBench の @f5s）
interface QueuedFrame {
  id: number;
  t: number;
  bitmap: ImageBitmap | VideoFrame;
  w?: number; // 縮めた大きさ（VideoFrame のとき: Worker で縮める）
  h?: number;
  motion?: number;
  seq?: number; // 送った順の通し番号（下の「認識を Worker 2 つで」）
  helper?: boolean; // 補助の Worker として受けた（認識だけして返す）
  ref?: Uint8Array; // 映像の向きの絵（src/vision/frameTurn.ts。時々だけ添えてある）
}
const queue: QueuedFrame[] = [];
const frameTurn = new FrameTurn(); // VideoFrame を描く向き（Worker ごと）
let scheduled = false;
let thumbCtx: OffscreenCanvasRenderingContext2D | null = null;
let lastThumb: Uint8ClampedArray | null = null;
const THUMB_W = 64;
const THUMB_H = 48;
const MOTION_DIFF = 25; // 縮小画像の点の明るさがこれより変わったら動いた点
const STILLER = 0.7; // 新しいフレームより動きがこれ倍未満のときだけ、古いフレームを選ぶ

function scheduleFrames(): void {
  if (scheduled) return;
  scheduled = true;
  // 処理している間に届いたメッセージ（フレーム）を先に受け取ってから選ぶ
  setTimeout(runFrames, 0);
}

function runFrames(): void {
  scheduled = false;
  const f = pickFrame();
  if (f) {
    try {
      processLiveFrame(f);
    } catch (e) {
      post({ type: "error", message: e instanceof Error ? `${e.message}\n${e.stack}` : String(e) });
    }
  }
  if (queue.length) scheduleFrames();
}

// 前に届いたフレームからの動き（縮小画像で変わった点の数）
function motionOf(bitmap: ImageBitmap | VideoFrame): number {
  if (!thumbCtx) thumbCtx = new OffscreenCanvas(THUMB_W, THUMB_H).getContext("2d", { willReadFrequently: true });
  if (!thumbCtx) return 0;
  try {
    thumbCtx.drawImage(bitmap, 0, 0, THUMB_W, THUMB_H);
  } catch {
    return 0; // 描けない VideoFrame（processLiveFrame が本体に知らせる）
  }
  const d = thumbCtx.getImageData(0, 0, THUMB_W, THUMB_H).data;
  const prev = lastThumb;
  lastThumb = d;
  if (!prev) return Infinity;
  let n = 0;
  for (let i = 0; i < d.length; i += 4) {
    const a = Math.max(d[i], d[i + 1], d[i + 2]);
    const b = Math.max(prev[i], prev[i + 1], prev[i + 2]);
    if (Math.abs(a - b) > MOTION_DIFF) n++;
  }
  return n;
}

function pickFrame(): QueuedFrame | null {
  if (!queue.length) return null;
  if (config.bare) return queue.shift()!; // 枠なしのシールは続きで読むので、撮った順に全部
  if (queue.length > 1) for (const f of queue) f.motion ??= motionOf(f.bitmap);
  let best = queue[queue.length - 1];
  for (const f of queue) if (f.motion !== undefined && best.motion !== undefined && f.motion < best.motion * STILLER) best = f;
  for (const f of queue.splice(0)) {
    if (f === best) continue;
    best.ref ??= f.ref; // 向きの絵は捨てずに選んだフレームで比べる（少し前の絵でも向きは分かる）
    f.bitmap.close();
    post({ type: "frame-skipped", id: f.id, seq: f.seq });
    if (!f.helper && engine) liveLog.skip();
    if (!f.helper && f.seq !== undefined) skipSeq(f.seq);
  }
  return best;
}

// 認識を Worker 2 つで（src/vision/visionClient.ts）: フレームを送った順の通し番号（seq）で、主の Worker（追跡をする）と補助の Worker
// （認識だけ）に交互に送る。追跡は通し番号の順に入れる: 補助の結果はメイン経由で届く（foreign）ので、届くまで後のフレームの追跡を待つ。
// SEQ_WAIT_MS 待っても届かなければ飛ばす。実物の 7 本で、1 秒 20 枚を Worker 2 つで交互に処理したときのライブの一致は、1 つで 20 枚
// 処理したときとほぼ同じ（80.9 → 79.7%。各 Worker は 1 枚おきにしか見ないので、前のフレームの格子を引き継ぐ効き目が少し落ちる）
const SEQ_WAIT_MS = 300;
interface Recognized {
  id: number;
  t: number;
  width: number;
  height: number;
  result: FrameResult;
  procMs: number;
  foreign: boolean;
  native?: boolean; // Swift の読みから作った（processNativeLive）
  light?: { cube: number; frame: number };
  markers?: LiveMarker[];
}
const ready = new Map<number, Recognized | null>(); // 通し番号 → 認識結果（null = 処理しなかった）
let nextSeq = -1; // 次に追跡に入れる通し番号（-1 = まだ）
let waitTimer = 0;

function skipSeq(seq: number): void {
  if (nextSeq >= 0 && seq < nextSeq) return;
  ready.set(seq, null);
  drain();
}

function deliver(seq: number | undefined, r: Recognized): void {
  if (seq === undefined) {
    track(r);
    return;
  }
  if (nextSeq >= 0 && seq < nextSeq) return; // 待ちきれずに飛ばした後に届いた
  ready.set(seq, r);
  drain();
}

function drain(): void {
  if (nextSeq < 0 && ready.size) nextSeq = Math.min(...ready.keys());
  while (ready.has(nextSeq)) {
    const r = ready.get(nextSeq)!;
    ready.delete(nextSeq);
    nextSeq++;
    if (r) {
      try {
        track(r);
      } catch (e) {
        post({ type: "error", message: e instanceof Error ? `${e.message}\n${e.stack}` : String(e) });
      }
    }
  }
  clearTimeout(waitTimer);
  if (ready.size)
    waitTimer = setTimeout(() => {
      // 待っている通し番号が届かない: 届いている中でいちばん前まで飛ばす
      if (!ready.size) return;
      nextSeq = Math.min(...ready.keys());
      drain();
    }, SEQ_WAIT_MS) as unknown as number;
}

function processLiveFrame(msg: QueuedFrame): void {
  const t0 = performance.now();
  const { bitmap } = msg;
  const w = msg.w ?? (bitmap as ImageBitmap).width;
  const h = msg.h ?? (bitmap as ImageBitmap).height;
  if (!ctx || ctx.canvas.width !== w || ctx.canvas.height !== h) ctx = new OffscreenCanvas(w, h).getContext("2d", { willReadFrequently: true });
  // VideoFrame は端末の向きの回転が落ちて描かれることがある（iPhone）: 映像の向きに合わせて回して描く（src/vision/frameTurn.ts）
  const vframe = typeof VideoFrame !== "undefined" && bitmap instanceof VideoFrame;
  try {
    drawTurned(ctx!, bitmap, w, h, vframe ? frameTurn.turn : 0);
  } catch (e) {
    // VideoFrame を描けない端末: 本体に知らせて今までのやり方に戻してもらう（このフレームは処理しなかったとして返す）
    bitmap.close();
    if (typeof VideoFrame !== "undefined" && bitmap instanceof VideoFrame) {
      post({ type: "vframe-failed", message: String(e) });
      post({ type: "frame-skipped", id: msg.id, seq: msg.seq });
      if (!msg.helper && msg.seq !== undefined) skipSeq(msg.seq);
      return;
    }
    throw e;
  }
  bitmap.close();
  const img = ctx!.getImageData(0, 0, w, h);
  if (vframe && msg.ref && frameTurn.update(msg.ref, sampleGray(img.data, w, h))) post({ type: "vframe-turn", turn: frameTurn.turn });
  const t1 = performance.now();
  if (config.bare) {
    liveBare(msg, img, t0, t1);
    return;
  }
  const result: FrameResult = cv || !wantCv ? processFrame(cv as CV, img, msg.t, focus?.length ? { ...config, focus } : config, memory) : { faces: [], quads: [] };
  const t2 = performance.now();
  const procMs = t2 - t0;
  perf.busyMs += procMs;
  perf.grabMs += t1 - t0;
  perf.recMs += t2 - t1;
  perf.frames++;
  // 撮り方の案内の明るさ（主の Worker だけ。250ms に 1 回ほど。1ms もかからない）
  let light: { cube: number; frame: number } | undefined;
  if (!msg.helper && msg.t - lastLight >= LIGHT_EVERY_MS) {
    lastLight = msg.t;
    const sight = result.faces.length ? sightFrame(msg.t, result) : undefined;
    light = brightness(img, viewMetrics(sight, w, h).box, 32);
  }
  if (msg.helper) {
    post({ type: "recognized", id: msg.id, seq: msg.seq!, t: msg.t, width: w, height: h, result: { faces: result.faces, quads: result.quads, turn: result.turn, markers: liveMarkerList() }, procMs });
    return;
  }
  deliver(msg.seq, { id: msg.id, t: msg.t, width: w, height: h, result, procMs, foreign: false, light, markers: liveMarkerList() });
}

// 枠なしのシール（Web 版。src/aruco/bareRead.ts）: 前のフレームの続きで読むので、補助の Worker には分けない（visionClient.ts）。読みは
// Swift の読みと同じ形なので、下の processNativeLive と同じ決まりで面にする。使わないフレーム（層が回っている途中など）は、処理しなかったとして返す
let bareLive: { key: string; reader: BareReader; live: NativeLive } | null = null;
function liveBare(msg: QueuedFrame, img: ImageData, t0: number, t1: number): void {
  const { width: w, height: h } = img;
  let got: NativeLiveFrame | undefined;
  if (bareLoaded()) {
    const opts = { design: config.arucoDesign!, placement: config.placement, learn: config.bare!.learn, lens: config.lensFocal };
    const key = JSON.stringify([w, h, opts]);
    if (bareLive?.key !== key) bareLive = { key, reader: new BareReader(w, h, opts), live: new NativeLive(0) };
    const d = bareLive.reader.stepRaw(img, msg.t);
    if (d && opts.learn) post({ type: "bare-reads", data: d });
    else if (d) got = bareLive.live.read(decodeLat(d))[0];
  }
  const t2 = performance.now();
  const procMs = t2 - t0;
  perf.busyMs += procMs;
  perf.grabMs += t1 - t0;
  perf.recMs += t2 - t1;
  perf.frames++;
  if (!got) {
    post({ type: "frame-skipped", id: msg.id, seq: msg.seq });
    if (msg.seq !== undefined) skipSeq(msg.seq);
    return;
  }
  let light: { cube: number; frame: number } | undefined;
  if (msg.t - lastLight >= LIGHT_EVERY_MS) {
    lastLight = msg.t;
    light = brightness(img, viewMetrics(got.result.faces.length ? sightFrame(msg.t, got.result) : undefined, w, h).box, 32);
  }
  const markers = got.markers.map((mk) => ({ id: mk.id, corners: mk.corners, side: mk.side }));
  deliver(msg.seq, { id: msg.id, t: msg.t, width: w, height: h, result: got.result, procMs, foreign: false, light, markers });
}

// ライブも Swift の読みで回す（?nativelive=1。controller.startLiveReads → native-live）: 間引いて当てはめた面を読みにする（src/track/shape/nativeLive.ts）。
// 画素は読まないので、撮り方の案内の明るさは出ない
let nativeLive: NativeLive | null = null;
let nativeLiveId = -1;
function processNativeLive(data: Float64Array, offsetMs: number, gapMs: number, all: boolean): void {
  if (nativeLive?.gapMs !== gapMs) nativeLive = new NativeLive(gapMs);
  const t0 = performance.now();
  const frames = decodeLat(data, offsetMs);
  const got = nativeLive.read(frames, all && !!engine?.team);
  const readMs = performance.now() - t0;
  const procMs = got.length ? readMs / got.length : 0;
  perf.busyMs += readMs;
  perf.natGot += frames.length;
  perf.natMs += readMs;
  for (const f of got) {
    const a = performance.now();
    if (f.extra) extraLive(f);
    else trackNative(f, procMs);
    const ms = performance.now() - a;
    if (f.extra) perf.busyMs += ms;
    else perf.frames++;
    perf.natMs += ms;
    perf.natMax = Math.max(perf.natMax, ms);
  }
}

// 間引いた残りのフレーム: 8 本の多数決（src/track/liveTeam.ts）にだけ入れる。面の置き方は推定がマーカーの ID から決めるので、
// 面の割り当ての入れ替わり（orderedSlotJump）は見ない（見ると 5 本の平均で 96.5 → 92.7% に下がった）
function extraLive(f: NativeLiveFrame): void {
  const sight = f.result.faces.length ? sightFrame(f.t, f.result) : undefined;
  const show = engine?.pushExtra(f.t, sight && slotsPlausible(sight) ? sight : undefined, f.turning);
  if (show) post({ type: "live-show", track: show });
}

function trackNative(f: NativeLiveFrame, procMs: number): void {
  const markers = f.markers.map((mk) => ({ id: mk.id, corners: mk.corners, side: mk.side }));
  track({ id: nativeLiveId--, t: f.t, width: f.width, height: f.height, result: f.result, procMs, foreign: false, native: true, markers });
}

// このフレームでライブの認識が検出したマーカー（精密解析がライブの読みを使うとき、キューブ当てはめに渡す: RefineInput.liveFeed の share）
function liveMarkerList(): LiveMarker[] {
  return (markersOf(memory) ?? []).map((mk) => ({ id: mk.id, corners: mk.corners, side: mk.side }));
}

// 認識した結果を追跡に入れ、画面に送る
function track(r: Recognized): void {
  const t0 = performance.now();
  try {
    trackInner(r);
  } finally {
    perf.busyMs += performance.now() - t0;
  }
}

function trackInner(r: Recognized): void {
  // 面の割り当ての入れ替わりは、補助の Worker の結果も合わせて撮った順にここで見る（arucoSlotJump "ordered"。認識の中で見ると前のフレームが
  // 2 枚前で古く、入れ替わりでないフレームまで捨てていた）
  const result = config.arucoSlotJump === "ordered" && orderedSlotJump(order, r.result.faces, r.t) ? { ...r.result, faces: [] } : r.result;
  const w = r.width;
  const h = r.height;
  // スロットがありえないフレーム（正面・上・下が同時に見えた・センターと面の接し方に合わない）は、追跡には何も見えなかったとして渡す
  // （src/track/pieces/slotCheck.ts。実物の 7 本 × 3〜5 通りの fps で、ライブの 3D の一致が 1 本ずつの平均で 75.2 → 77.1%）
  const read0 = frameReading(r.t, result);
  const sight = read0.faces.length ? sightFrame(r.t, result) : undefined;
  const dropped = !!sight && !slotsPlausible(sight);
  const reading = dropped ? { ...read0, faces: [] } : read0;
  // 面の割り当てで捨てたフレームの面（スロットなし）: ソルブ中のライブの状態の推定だけが使う（追跡・開始と停止の見え方には入れない）
  const unslotted = result.unslotted?.length ? { t: r.t, faces: result.unslotted } : undefined;
  const track = engine?.push(reading, sight, unslotted) ?? undefined;
  if (engine)
    liveLog.add({
      ...read0,
      sight,
      ...(unslotted ? { unslotted } : {}),
      procMs: Math.round(r.procMs * 10) / 10,
      ...(r.foreign ? { helper: true } : {}),
      ...(dropped ? { dropped: true } : {}),
      ...(track
        ? { out: { status: track.status, obsCost: Math.round(track.obsCost * 100) / 100, moves: track.moves.length, last: track.moves.slice(-4).map((m) => m.move), base: track.base?.n ?? 0, view: track.view?.n ?? 0 } }
        : {}),
    }, () => engine!.checkpoint());
  if (track) focus = focusCells(track.cells, track.orient);
  let pose: FrameMessage["pose"];
  if (engine && reading.faces.length) {
    const labels = engine.labelsOf(reading);
    const p = focal.estimate(result.faces, w, h);
    if (p && p.err < Math.max(4, w / 100)) {
      // 直前の 3D の向き（キューブ固定 → カメラ）に近い姿勢を優先する（見え方で区別できないときに跳ねない）
      const prev = lastPose && r.t - lastPose.t < 1500 ? lastPose.M : null;
      const orient = engine.frameOrient(reading, labels, prev ? (o) => (0.9 * rotationAngle([...mul(p.R as Mat3, ORIENTATIONS[o])], [...prev])) / Math.PI : undefined);
      lastPose = { t: r.t, M: mul(p.R as Mat3, ORIENTATIONS[orient]) };
      pose = { R: p.R, err: p.err, orient };
    }
  }
  const fit = liveFit && !r.native && r.markers ? liveFit.step(r.t, w, h, r.markers, result.faces) : undefined;
  post({ type: "frame", id: r.id, t: r.t, width: w, height: h, faces: result.faces, quads: result.quads, procMs: r.procMs, track, sight, pose, ...(r.foreign ? { foreign: true } : {}), ...(r.native ? { native: true } : {}), ...(dropped ? { dropped: true } : {}), ...(r.light ? { light: r.light } : {}), ...(r.markers ? { markers: r.markers } : {}), ...(fit !== undefined ? { fit } : {}) });
}

// 枠なしのシールを読む解析は、読み（WebAssembly）を読み込んでから始める。その間に届いたメッセージも、届いた順のまま待たせる
let bareWait: Promise<void> | null = null;
self.onmessage = (event: MessageEvent<ToWorker>) => {
  const msg = event.data;
  const bare = "input" in msg ? msg.input?.pipeline?.bare : undefined;
  if (bare && !bareLoaded() && !bareWait)
    bareWait = loadBare(bare.url)
      .catch((e) => console.warn(e)) // 読み込めなければ、解析が理由つきで失敗する
      .finally(() => (bareWait = null));
  if (bareWait) void bareWait.then(() => handle(msg));
  else void handle(msg);
};

const handle = async (msg: ToWorker) => {
  try {
    switch (msg.type) {
      case "init": {
        const t0 = performance.now();
        wantCv = msg.opencv !== false;
        if (wantCv) {
          try {
            cv = await loadOpenCv();
          } catch (e) {
            cv = null;
            console.warn("OpenCV.js を読み込めませんでした。", e);
          }
        }
        post({ type: "ready", ms: performance.now() - t0, opencv: !!cv || !wantCv });
        return;
      }
      case "config":
        config = { ...config, ...msg.config };
        if (config.bare && !bareLoaded()) loadBare(config.bare.url).catch((e) => post({ type: "bare-failed", message: errorMessage(e) }));
        return;
      case "live-fit":
        liveFit = msg.on ? (liveFit ?? new LiveFitter()) : null;
        return;
      case "track-start":
        engine = new TrackerEngine(Uint8Array.from(msg.state), msg.refs, msg.options, msg.orients);
        liveLog.start(msg.state, msg.options, msg.orients);
        focus = undefined;
        return;
      case "track-options":
        engine?.setOptions(msg.options);
        liveLog.event("options", msg.options);
        return;
      case "track-reset":
        engine?.reset(Uint8Array.from(msg.state), msg.orients);
        if (engine) liveLog.start(msg.state, null, msg.orients);
        focus = undefined;
        return;
      case "track-stop":
        engine = null;
        focus = undefined;
        return;
      case "live-log":
        post({ type: "live-log", id: msg.id, log: liveLog.toJSON(msg.from) });
        return;
      case "perf": {
        // 精密解析: 復号した・処理した枚数と遅れ（ソルブ中から進めている解析）。画素にする時間も忙しさに入れる
        let decoded = 0;
        let refined = 0;
        let readMs = 0;
        let behindMs: number | undefined;
        for (const s of streams.values()) {
          decoded += s.decoder?.frames ?? 0;
          refined += s.refiner.frames;
          readMs += s.decoder?.readMs ?? 0;
          behindMs = Math.max(0, s.fedUntil - s.refiner.lastT);
        }
        // 1 フレームの内訳: ライブは取り出し・認識、精密解析は画素にする時間（streams がある = 精密解析の Worker）
        const parts = streams.size ? { grabMs: readMs + doneReadMs } : { grabMs: perf.grabMs, recMs: perf.recMs, ...(perf.natGot ? { natGot: perf.natGot, natMs: perf.natMs, natMax: perf.natMax } : {}) };
        perf.natMax = 0;
        post({ type: "perf", id: msg.id, perf: { busyMs: perf.busyMs + readMs + doneReadMs, frames: streams.size ? refined : perf.frames, decoded, ...(behindMs !== undefined ? { behindMs } : {}), ...parts } });
        return;
      }
      case "track-query":
        post({ type: "track-snapshot", id: msg.id, track: engine ? engine.snapshot() : null });
        return;
      case "refine": {
        // ソルブ後の精密解析（タイマー用の別の Worker で動かす。リアルタイムの追跡は止めない）
        const { recording, input, id } = msg;
        try {
          const refiner = newRefiner(input);
          const times = recording.chunks.map((c) => c.timestamp / 1000);
          let seenT = -Infinity;
          const frames = () => showFrames(times, input.from, input.to, seenT, "video");
          const { total } = frames();
          const show = showFor(refiner, input, frames);
          const progress = progressPoster(id, () => total);
          // 止まっているフレームは飛ばす（ソルブ中から進める解析と同じ。やり直しの解析を待つ時間を短く）
          const still = new StillSkipper();
          // インスペクションの間は、ソルブ中から進める解析と同じく間引く（streamFrame）
          const inspectUntil = input.inspectUntil ?? -Infinity;
          if (Number.isFinite(inspectUntil)) refiner.setInspectUntil(inspectUntil);
          let lastInspect = -Infinity;
          let info: DecodeInfo | null = null;
          await decodeRecording(
            recording,
            (img, t) => {
              if (t < input.from || t > input.to) return;
              seenT = t;
              progress();
              if (t < inspectUntil) {
                if (t - lastInspect < INSPECT_EVERY_MS) return;
                lastInspect = t;
              }
              for (const f of still.next(img, t)) refiner.push(f.img, f.t);
            },
            (i) => (info = i),
          );
          show?.flush();
          post({ type: "refine-phase", id, phase: "decode" });
          const result = refiner.result(undefined, phasePoster(id));
          show?.end();
          show?.close();
          if (info) result.decodeInfo = { ...(info as DecodeInfo), refined: refiner.frames, gated: refiner.gated };
          post({ type: "refine-result", id, result });
        } catch (e) {
          post({ type: "refine-error", id, message: errorMessage(e) });
        }
        return;
      }
      case "stream-feed": {
        let s = streams.get(msg.id);
        if (!s) {
          if (!msg.input) return;
          const refiner = newRefiner(msg.input);
          const par = parallelFeeder(refiner, msg.input.parallel === undefined ? 0 : poolFor(msg.input));
          s = { refiner, decoder: null, fedUntil: 0, lastPartial: -Infinity, still: new StillSkipper(), fullFrom: msg.inspection ? Infinity : -Infinity, held: [], lastInspect: -Infinity, par, lastSeen: -Infinity, solvingAt: null, endAt: null, duty: 1, lazy: false, show: null, fed: [], liveFrom: Infinity, live: [], size: null, liveT: -Infinity, liveUsed: 0, liveLatest: -Infinity, liveWake: null, liveWaited: 0, native: msg.input.native ? [] : null, nativeLatest: -Infinity, nativeUsed: 0, nativeGot: 0, readTimes: [], recTimes: [] };
          const made = s;
          s.show = showFor(refiner, msg.input, () => streamFrames(made));
          if (pendingLazy.delete(msg.id)) s.lazy = true;
          streams.set(msg.id, s);
        }
        const st = s;
        const rec = msg.recording;
        if (!rec.chunks.length) return;
        // Swift の読みで解析するときは録画を読まない（受け取った時刻だけ数える）
        if (st.native) {
          st.fedUntil = Math.max(st.fedUntil, rec.chunks[rec.chunks.length - 1].timestamp / 1000);
          for (const c of rec.chunks) st.recTimes.push(c.timestamp / 1000);
          return;
        }
        if (!st.decoder) {
          st.decoder = new StreamDecoder(rec.config, rec.width, rec.height, (img, t) => streamFrame(msg.id, st, img, t));
          st.size = { width: rec.width, height: rec.height };
          // share もフレームは画素にする（タイムの端を画素で詰めるパッチ。外すと実機の書き出し 8 本中 4 本で最後の手の終わりが 50〜180ms 遅れた）
          st.decoder.want = (t) => !liveOnly(st, t) && (!st.lazy || !thinned(st, t));
          st.decoder.onSkip = (t) => {
            st.lastSeen = t;
            const sf = shareRead(st, t);
            if (sf) return useShare(st, sf, t);
            if (!liveOnly(st, t)) return;
            if (st.refiner.liveFeed?.lagMs === undefined) pumpLive(st);
            else liveUpTo(st, t, true);
          };
        }
        st.fedUntil = Math.max(st.fedUntil, rec.chunks[rec.chunks.length - 1].timestamp / 1000);
        if (st.show) for (const c of rec.chunks) st.fed.push(c.timestamp / 1000);
        st.held.push(...rec.chunks);
        releaseChunks(msg.id, st);
        return;
      }
      case "stream-live": {
        const s = streams.get(msg.id);
        if (!s || !s.refiner.liveFeed) return;
        for (const f of msg.frames) if (f.t > (s.live.length ? s.live[s.live.length - 1].t : s.liveT)) s.live.push(f);
        for (const f of msg.frames) s.liveLatest = Math.max(s.liveLatest, f.t);
        s.liveWake?.();
        pumpLive(s);
        return;
      }
      case "stream-native": {
        const s = streams.get(msg.id);
        if (!s?.native) return;
        const frames = decodeLat(msg.data, msg.offsetMs);
        for (const f of frames)
          if (f.t > Math.max(s.nativeLatest, s.lastSeen)) {
            s.native.push(f);
            s.readTimes.push(f.t);
            if (s.show) s.fed.push(f.t);
          }
        s.nativeGot += frames.length;
        if (frames.length) s.nativeLatest = Math.max(s.nativeLatest, frames[frames.length - 1].t);
        pumpNative(msg.id, s);
        return;
      }
      case "stream-duty": {
        const s = streams.get(msg.id);
        if (s) s.duty = msg.duty;
        return;
      }
      case "stream-lazy": {
        const s = streams.get(msg.id);
        if (s) s.lazy = true;
        else pendingLazy.add(msg.id);
        return;
      }
      case "stream-solving": {
        const s = streams.get(msg.id);
        if (!s || s.fullFrom !== Infinity) return;
        s.solvingAt = s.lastSeen;
        s.fullFrom = msg.from;
        const lf = s.refiner.liveFeed;
        if (lf) {
          s.liveFrom = msg.from + lf.headMs;
          // 録画も読むとき（lagMs）は、同じ時刻のライブの読みを足す
          if (lf.lagMs !== undefined) {
            const st2 = s;
            s.refiner.liveAt = (t) => {
              if (t < st2.liveFrom) return undefined;
              let best: (typeof st2.live)[number] | undefined;
              for (const f of st2.live) if (Math.abs(f.t - t) < LIVE_MATCH_MS && (!best || Math.abs(f.t - t) < Math.abs(best.t - t))) best = f;
              return best?.faces;
            };
          }
        }
        s.refiner.setInspectUntil(msg.from);
        releaseChunks(msg.id, s);
        pumpNative(msg.id, s);
        return;
      }
      case "stream-end": {
        const s = streams.get(msg.id);
        if (!s) {
          post({ type: "refine-error", id: msg.id, message: "解析が始まっていません" });
          return;
        }
        s.endAt = s.lastSeen;
        s.refiner.setEnd(msg.to);
        s.refiner.setStop(msg.stop);
        s.end = { from: s.refiner.lastT, to: msg.to, posted: 0 };
        // 回し始めの知らせが届かないまま終わった（手動で止めたなど）: 残りは間引かない
        if (s.fullFrom === Infinity) s.fullFrom = s.refiner.lastT;
        releaseChunks(msg.id, s);
        try {
          const t0 = performance.now();
          const behind = s.fedUntil - s.refiner.lastT;
          post({ type: "refine-phase", id: msg.id, phase: "flush" });
          // ライブの読みを使っていて、録画の読みがそこまで来ていれば、残りの録画は読まない（復号もしない）
          const liveOn = s.liveFrom !== Infinity;
          // share はライブが読まなかったフレームを録画から読むので、いつも最後まで
          if (!liveOn || s.refiner.liveFeed?.share || s.lastSeen < s.liveFrom) await s.decoder?.flush();
          if (liveOn) pumpLive(s, msg.to);
          // Swift の読みが途切れていて録画はあるなら、ここで失敗にして録画全体で解き直してもらう（controller.endAnalysis）
          const gap = s.native ? readGap(s.readTimes, s.recTimes, s.fullFrom, msg.to) : 0;
          if (gap) throw new Error(`Swift の読みが ${(gap / 1000).toFixed(1)} 秒途切れました`);
          pumpNative(msg.id, s, true);
          const par = await s.par;
          await par?.feeder.flush();
          const pool = par?.pool.size ?? 0;
          par?.pool.close();
          const t1 = performance.now();
          s.show?.flush();
          post({ type: "refine-phase", id: msg.id, phase: "decode" });
          const tr = performance.now();
          // 手順とタイムを先に返し、3D の材料のうち時間のかかる分は後から送る（refine-motion）
          s.refiner.deferMotion = true;
          const result = s.refiner.result(msg.target ? Uint8Array.from(msg.target) : null, phasePoster(msg.id), (quick) => post({ type: "refine-quick", id: msg.id, result: quick }));
          perf.busyMs += performance.now() - tr;
          s.show?.end();
          if (s.native) result.decodeInfo = { decoded: 0, copied: 0, format: null, matrix: null, fullRange: null, refined: s.refiner.frames, gated: 0, native: { got: s.nativeGot, used: s.nativeUsed, latest: s.nativeLatest }, stream: { solvingAt: s.solvingAt, endAt: s.endAt, fullFrom: s.fullFrom } };
          else if (s.decoder) result.decodeInfo = { ...s.decoder.info(), refined: s.refiner.frames, gated: s.refiner.gated, stream: { solvingAt: s.solvingAt, endAt: s.endAt, fullFrom: s.fullFrom, ...(liveOn ? { liveFrom: s.liveFrom, liveUsed: s.liveUsed, liveMatched: s.refiner.liveMatched, liveMerged: s.refiner.liveMerged } : {}) } };
          // 調査用: 止めた時点の遅れ・残りの処理・解き直しの時間
          console.info(`[analysis] behind ${behind.toFixed(0)}ms${liveOn ? ` live ${s.liveUsed} matched ${s.refiner.liveMatched} merged ${s.refiner.liveMerged} waited ${s.liveWaited}` : ""} rest ${(t1 - t0).toFixed(0)}ms result ${(performance.now() - t1).toFixed(0)}ms frames ${s.refiner.frames} gated ${s.refiner.gated} copied ${s.decoder?.copied ?? 0} pool ${pool}`);
          post({ type: "refine-result", id: msg.id, result });
          if (result.motionPending) {
            const tm = performance.now();
            let motion: MotionTrack | null = null;
            try {
              motion = s.refiner.fullMotion();
            } catch (e) {
              console.warn("3D の材料を作れませんでした", e);
            }
            perf.busyMs += performance.now() - tm;
            post({ type: "refine-motion", id: msg.id, motion });
          }
        } catch (e) {
          post({ type: "refine-error", id: msg.id, message: errorMessage(e) });
        } finally {
          s.decoder?.close();
          s.show?.close();
          doneReadMs += s.decoder?.readMs ?? 0;
          void s.par.then((p) => p?.pool.close());
          streams.delete(msg.id);
        }
        return;
      }
      case "video-refine": {
        // 動画ファイルの精密解析（動画の読み込みは、使うときだけ読み込む）
        const { id, file, input, target, options } = msg;
        videoCancels.delete(id);
        try {
          const { decodeVideoFile } = await import("./videoFile");
          const refiner = newRefiner(input);
          const still = new StillSkipper();
          // 検出を別の Worker に分ける（コアが少ない・Worker を作れないときは、この Worker だけで）
          const feeder = await parallelFeeder(refiner, poolFor(input));
          let total = 1;
          const progress = progressPoster(id, () => total);
          await decodeVideoFile(
            file,
            {
              ...options,
              cancelled: () => videoCancels.has(id),
              onInfo: (info, analyzedFrames) => {
                total = analyzedFrames;
                post({ type: "video-info", id, info, analyzedFrames });
              },
            },
            async (img, t) => {
              for (const f of still.next(img, t)) {
                if (feeder) await feeder.feeder.push(f.img, f.t);
                else refiner.push(f.img, f.t);
              }
              progress();
            },
          );
          await feeder?.feeder.flush();
          feeder?.pool.close();
          if (videoCancels.has(id)) throw new Error("中止しました");
          post({ type: "refine-progress", id, done: total, total });
          post({ type: "refine-result", id, result: refiner.result(target ? Uint8Array.from(target) : null, phasePoster(id)) });
        } catch (e) {
          post({ type: "refine-error", id, message: errorMessage(e) });
        } finally {
          videoCancels.delete(id);
        }
        return;
      }
      case "detect": {
        // 検出だけ（精密解析の並列化: 解析の Worker が、この Worker を何個か作って検出を分ける）
        const b = detectorFor(needCv(), msg.scheme, msg.thorough, msg.design, msg.quad);
        post({ type: "detected", id: msg.id, markers: detectWithHint(b, msg.img, msg.hint) });
        return;
      }
      case "video-cancel": {
        videoCancels.add(msg.id);
        return;
      }
      case "stream-cancel": {
        streams.get(msg.id)?.decoder?.close();
        streams.get(msg.id)?.show?.close();
        void streams.get(msg.id)?.par.then((p) => p?.pool.close());
        streams.delete(msg.id);
        return;
      }
      case "frame": {
        queue.push({ id: msg.id, t: msg.t, bitmap: msg.bitmap, seq: msg.seq, w: msg.w, h: msg.h, ref: msg.ref });
        scheduleFrames();
        return;
      }
      case "recognize": {
        queue.push({ id: msg.id, t: msg.t, bitmap: msg.bitmap, seq: msg.seq, helper: true, w: msg.w, h: msg.h, ref: msg.ref });
        scheduleFrames();
        return;
      }
      case "foreign":
        deliver(msg.seq, { id: msg.id, t: msg.t, width: msg.width, height: msg.height, result: msg.result, procMs: msg.procMs, foreign: true, markers: msg.result.markers });
        return;
      case "native-live":
        processNativeLive(msg.data, msg.offsetMs, msg.gapMs, msg.all);
        return;
      case "foreign-skip":
        skipSeq(msg.seq);
        return;
    }
  } catch (e) {
    post({ type: "error", message: e instanceof Error ? `${e.message}\n${e.stack}` : String(e) });
  }
};
