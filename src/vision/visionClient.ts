// 認識 Worker のクライアント。空いているときだけ最新フレームを送る（詰まったら間引く）。
import { TURN_REF_MS, TURN_REF_N, sampleGray } from "./frameTurn";
import { markerSize, stickerScheme } from "../aruco/codes";
import { STICKERS } from "../aruco/design";
import type { EngineOptions, TrackUpdate } from "../track/engine";
import type { Lab } from "./color";
import type { PipelineConfig } from "./pipeline";
import type { FrameMessage, FromWorker, LiveRead, StreamPartial, ToWorker, VideoRefineOptions } from "./protocol";
import type { Recording } from "./recorder";
import type { LiveStop } from "../track/stopCut";
import type { ForwardShow, RefineInput, RefineResult } from "./refine";
import type { MotionTrack } from "../track/shape/latticeMotion";
import type { VideoFileInfo } from "./videoFile";
import type { WorkerPerf } from "../app/perfLog";
import { FrameGate } from "./frameGate";

// Worker に送って結果がまだ来ていないフレームの上限。Worker は待っているフレームのうち動きのいちばん小さいものを処理する
// （src/vision/vision.worker.ts の pickFrame）。処理が速ければ待つフレームはほとんどない
const MAX_INFLIGHT = 3;

// 認識を Worker 2 つで交互に処理する（src/vision/vision.worker.ts の「認識を Worker 2 つで」）: ライブは処理できる枚数がそのまま
// 正確さになる（実物の 7 本の平均で、1 秒 10 枚 69.0%・20 枚 80.9%）。補助の Worker は認識だけをし、追跡は主の Worker が送った順に入れる。
// コアが少ない端末では作らない。補助の Worker が落ちたら主の Worker だけで続ける
const HELPER_MIN_CORES = 4;
const MAX_INFLIGHT_EACH = 2; // Worker 2 つのとき、それぞれに送って結果がまだ来ていないフレームの上限

// 本体のステッカー（3×3 の符号を 1 枚に 1 個）は専用の検出（src/aruco/quadDetect.ts。stickerPipeline の arucoQuad）で読むので、
// 認識の Worker は OpenCV を読み込まない（約 4MB の読み込みと、Worker 1 個あたり 134MB のヒープがいらない）
const NEEDS_OPENCV = markerSize(stickerScheme(STICKERS.stickers)) !== 3;

// Worker に処理の様子（累計）を聞く（src/app/perfLog.ts）。忙しくて 900ms 以内に答えなければ null
const perfAsks = new Map<number, (p: WorkerPerf | null) => void>();
let perfId = 1;
function askPerf(w: Worker | null): Promise<WorkerPerf | null> {
  if (!w) return Promise.resolve(null);
  const id = perfId++;
  return new Promise((resolve) => {
    perfAsks.set(id, resolve);
    w.postMessage({ type: "perf", id } satisfies ToWorker);
    setTimeout(() => {
      if (perfAsks.delete(id)) resolve(null);
    }, 900);
  });
}
function perfAnswer(m: FromWorker): boolean {
  if (m.type !== "perf") return false;
  perfAsks.get(m.id)?.(m.perf);
  perfAsks.delete(m.id);
  return true;
}

export class VisionClient {
  private worker: Worker;
  // Worker に送って結果がまだ来ていないフレームの数。MAX_INFLIGHT まで送る（処理している間に次のフレームを Worker に待たせておく）:
  // 1 枚ずつだと、結果が返ってから次のカメラのフレームが来て画像にして送るまで（平均で半フレーム + 数 ms）Worker が空いていた
  private inflight = 0;
  private nextId = 1;
  // 補助の Worker（認識だけ）
  private helper: Worker | null = null;
  private helperReady = false;
  private helperInflight = 0;
  private nextSeq = 1;
  helperFrames = 0; // 補助の Worker が認識したフレームの数（調査用）
  // カメラのフレームを VideoFrame のまま送るか（既定。?solveload=default で使わない）。一時的な失敗では戻さない（src/vision/frameGate.ts）
  readonly frameGate = new FrameGate("ライブ");
  get videoFrames(): boolean {
    return this.frameGate.enabled;
  }
  set videoFrames(on: boolean) {
    this.frameGate.enabled = on;
  }
  get videoFrameNote(): string | null {
    return this.frameGate.note; // VideoFrame をやめた理由（調査用）
  }

  // VideoFrame を Worker で描けなかった: 今までのやり方（メインスレッドで画像にする）に戻す
  private disableVideoFrames(why: string): void {
    this.frameGate.disable(why);
  }
  // 補助の Worker に送ってよいか（録画の圧縮が詰まっている間は休ませる: 精密解析の録画の方が大事。controller が決める）
  useHelper = true;
  private listeners = new Set<(m: FrameMessage) => void>();
  private procTimes: number[] = [];
  private fallbackCanvas: OffscreenCanvas | HTMLCanvasElement | null = null;
  private queries = new Map<number, (t: TrackUpdate | null) => void>();
  readonly ready: Promise<{ opencv: boolean; ms: number }>;
  isReady = false;
  opencv = false;
  workWidth = 1280;
  procFps = 0;
  processed = 0; // 処理したフレームの数（調査用）
  skipped = 0; // 待っている間に、より動きの小さいフレームを選んで処理しなかった数
  lastProcMs = 0;
  lastError: string | null = null;
  onShow: ((t: TrackUpdate) => void) | null = null; // フレームの結果の間の、3D に出すだけの追跡の答え（8 本の多数決）
  // 調査用（src/app/perfLog.ts）: 送った・補助に送った・送れなかった・選ばず捨てた
  onStat: ((k: "sent" | "sentHelper" | "full" | "skipped") => void) | null = null;

  constructor() {
    this.worker = new Worker(new URL("./vision.worker.ts", import.meta.url), { type: "module" });
    this.ready = new Promise((resolve, reject) => {
      this.worker.onmessage = (e: MessageEvent<FromWorker>) => {
        const m = e.data;
        if (perfAnswer(m)) return;
        if (m.type === "vframe-failed") {
          this.disableVideoFrames(`Worker で描けない: ${m.message}`);
          return;
        }
        if (m.type === "vframe-turn") {
          this.frameTurn = m.turn;
          this.turnChanges++;
          return;
        }
        if (m.type === "ready") {
          this.isReady = true;
          this.opencv = m.opencv;
          resolve({ opencv: m.opencv, ms: m.ms });
        } else if (m.type === "error") {
          this.lastError = m.message;
          console.error("vision worker:", m.message);
          if (!this.isReady) reject(new Error(m.message));
          this.inflight = 0;
        } else if (m.type === "frame-skipped") {
          this.inflight = Math.max(0, this.inflight - 1);
          this.skipped++;
          this.onStat?.("skipped");
        } else if (m.type === "frame") {
          if (m.foreign) this.helperFrames++;
          else if (!m.native) this.inflight = Math.max(0, this.inflight - 1);
          this.processed++;
          this.lastProcMs = m.procMs;
          const now = performance.now();
          this.procTimes.push(now);
          while (this.procTimes.length && now - this.procTimes[0] > 1000) this.procTimes.shift();
          this.procFps = this.procTimes.length;
          for (const l of this.listeners) l(m);
        } else if (m.type === "bare-reads") {
          this.onBareReads?.(m.data);
        } else if (m.type === "bare-failed") {
          this.onBareFailed?.(m.message);
        } else if (m.type === "live-show") {
          this.onShow?.(m.track);
        } else if (m.type === "track-snapshot") {
          this.queries.get(m.id)?.(m.track);
          this.queries.delete(m.id);
        } else if (m.type === "live-log") {
          this.logQueries.get(m.id)?.(m.log);
          this.logQueries.delete(m.id);
        }
      };
      this.worker.onerror = (e) => {
        this.lastError = e.message;
        console.error("vision worker:", e.message);
        if (!this.isReady) reject(new Error(e.message));
        this.inflight = 0; // 処理中のフレームの結果は来ないので、次のフレームを送れるようにする
      };
    });
    this.post({ type: "init", opencv: NEEDS_OPENCV });
    this.startHelper();
  }

  private startHelper(): void {
    const cores = typeof navigator !== "undefined" ? navigator.hardwareConcurrency || 0 : 0;
    if (cores < HELPER_MIN_CORES) return;
    try {
      const w = new Worker(new URL("./vision.worker.ts", import.meta.url), { type: "module" });
      this.helper = w;
      w.onmessage = (e: MessageEvent<FromWorker>) => {
        const m = e.data;
        if (perfAnswer(m)) return;
        if (m.type === "vframe-failed") this.disableVideoFrames(`補助の Worker で描けない: ${m.message}`);
        else if (m.type === "vframe-turn") return;
        else if (m.type === "ready") this.helperReady = true;
        else if (m.type === "recognized") {
          this.helperInflight = Math.max(0, this.helperInflight - 1);
          this.worker.postMessage({ type: "foreign", id: m.id, seq: m.seq, t: m.t, width: m.width, height: m.height, result: m.result, procMs: m.procMs } satisfies ToWorker);
        } else if (m.type === "frame-skipped") {
          this.helperInflight = Math.max(0, this.helperInflight - 1);
          this.skipped++;
          this.onStat?.("skipped");
          if (m.seq !== undefined) this.worker.postMessage({ type: "foreign-skip", seq: m.seq } satisfies ToWorker);
        } else if (m.type === "error") this.dropHelper(m.message);
      };
      w.onerror = (e) => this.dropHelper(e.message);
      w.postMessage({ type: "init", opencv: NEEDS_OPENCV } satisfies ToWorker);
    } catch (e) {
      this.dropHelper(String(e));
    }
  }

  // 補助の Worker が使えない: 主の Worker だけで続ける（送ってあったフレームは、主の Worker が待ちきれずに飛ばす）
  private dropHelper(message: string): void {
    console.warn("vision helper:", message);
    this.helperReady = false;
    this.helperInflight = 0;
    try {
      this.helper?.terminate();
    } catch {
      // 無視
    }
    this.helper = null;
  }

  private post(msg: ToWorker, transfer: Transferable[] = []): void {
    this.worker.postMessage(msg, transfer);
  }

  // VideoFrame を Worker で描く向き（主の Worker が映像に合わせた時計回りの 90° の数。src/vision/frameTurn.ts）。0 でなければ
  // VideoFrame の絵は映像と向きが違う（録画は VideoFrame を使わずに描く: src/vision/recorder.ts）
  frameTurn = 0;
  turnChanges = 0; // 向きを変えた回数（調査用）
  private refCanvas: HTMLCanvasElement | null = null;
  private refAt = [-Infinity, -Infinity]; // 主・補助の Worker に映像の絵を最後に添えた時刻
  private refSize = ["", ""];

  // 映像（video 要素。正しい向き）を N×N に縮めた明るさ。Worker ごとに TURN_REF_MS に 1 回と、映像の大きさが変わったとき
  private turnRef(video: HTMLVideoElement, helper: boolean): Uint8Array | undefined {
    const k = helper ? 1 : 0;
    const now = performance.now();
    const size = `${video.videoWidth}x${video.videoHeight}`;
    if (now - this.refAt[k] < TURN_REF_MS && size === this.refSize[k]) return undefined;
    try {
      if (!this.refCanvas) {
        this.refCanvas = document.createElement("canvas");
        this.refCanvas.width = this.refCanvas.height = TURN_REF_N;
      }
      const ctx = this.refCanvas.getContext("2d", { willReadFrequently: true });
      if (!ctx) return undefined;
      ctx.drawImage(video, 0, 0, TURN_REF_N, TURN_REF_N);
      const data = ctx.getImageData(0, 0, TURN_REF_N, TURN_REF_N).data;
      this.refAt[k] = now;
      this.refSize[k] = size;
      return sampleGray(data, TURN_REF_N, TURN_REF_N);
    } catch {
      return undefined;
    }
  }

  onResult(cb: (m: FrameMessage) => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  /** Swift の読み（src/native/nativeReads.ts。?nativelive=1）をライブの Worker へ。Worker が間引いて追跡に入れる（結果は native の印つき） */
  submitNative(data: Float64Array, offsetMs: number, gapMs: number, all: boolean): void {
    if (!this.isReady) return;
    this.worker.postMessage({ type: "native-live", data, offsetMs, gapMs, all } satisfies ToWorker, [data.buffer]);
  }

  /** 映像に重ねて描くキューブを、ライブの Worker でも当てはめるか（FrameMessage.fit） */
  setLiveFit(on: boolean): void {
    this.post({ type: "live-fit", on });
  }

  async submit(video: HTMLVideoElement, t: number): Promise<boolean> {
    if (!this.isReady || !video.videoWidth) return false;
    // 送り先: 補助の Worker があれば、送って結果の来ていない数の少ない方（同じなら主）
    const both = this.helperReady && !!this.helper && this.useHelper && !this.bare;
    const toHelper = both && this.helperInflight < this.inflight && this.helperInflight < MAX_INFLIGHT_EACH;
    if (!toHelper && this.inflight >= (both ? MAX_INFLIGHT_EACH : MAX_INFLIGHT)) {
      this.onStat?.("full");
      return false;
    }
    // vframe（既定）: カメラのフレームを VideoFrame のまま渡し、縮める・画素にするのは Worker で（メインスレッドの 1 枚ごとの時間を減らす。
    // 実機の iPhone でメインスレッド 580 → 30ms/秒）。映像のフレームがまだない（一時的）ならこのフレームは送らずに次を待つ。
    // 映像があるのに続けて作れない・渡せない端末では、今までのやり方に戻して以後も使わない（src/vision/frameGate.ts）
    let frame: VideoFrame | null = null;
    if (this.frameGate.enabled) {
      const made = this.frameGate.make(video, Math.round(t * 1000));
      if (made.kind === "wait") return false;
      if (made.kind === "frame") frame = made.frame;
    }
    if (toHelper) this.helperInflight++;
    else this.inflight++;
    this.onStat?.(toHelper ? "sentHelper" : "sent");
    const seq = this.nextSeq++;
    try {
      // 長辺を workWidth に（縦向きの映像で幅を基準にすると画素が 3 倍になり、認識が追いつかない）
      const s = Math.min(1, this.workWidth / Math.max(video.videoWidth, video.videoHeight));
      const w = Math.round(video.videoWidth * s);
      const h = Math.round(video.videoHeight * s);
      const id = this.nextId++;
      let ref: Uint8Array | undefined;
      const send = (bitmap: ImageBitmap | VideoFrame) => {
        if (toHelper && this.helper) this.helper.postMessage({ type: "recognize", id, t, bitmap, seq, w, h, ref } satisfies ToWorker, [bitmap]);
        else this.post({ type: "frame", id, t, bitmap, seq, w, h, ref }, [bitmap]);
      };
      if (frame) {
        ref = this.turnRef(video, toHelper);
        try {
          send(frame);
          this.frameGate.sent();
          return true;
        } catch (e) {
          frame.close();
          // 一時的なら、このフレームは送らなかったことにする（下の catch）。続けば今までのやり方に戻し、このフレームからそちらで
          if (this.frameGate.sendFailed(video, e).kind === "wait") throw e;
        }
      }
      let bitmap: ImageBitmap;
      try {
        bitmap = await createImageBitmap(video, { resizeWidth: w, resizeHeight: h, resizeQuality: "low" });
      } catch {
        // resize オプション非対応のブラウザ向け
        if (!this.fallbackCanvas) this.fallbackCanvas = typeof OffscreenCanvas !== "undefined" ? new OffscreenCanvas(w, h) : document.createElement("canvas");
        this.fallbackCanvas.width = w;
        this.fallbackCanvas.height = h;
        const ctx = this.fallbackCanvas.getContext("2d") as CanvasRenderingContext2D;
        ctx.drawImage(video, 0, 0, w, h);
        bitmap = await createImageBitmap(this.fallbackCanvas);
      }
      send(bitmap);
      return true;
    } catch (e) {
      if (toHelper) this.helperInflight = Math.max(0, this.helperInflight - 1);
      else this.inflight = Math.max(0, this.inflight - 1);
      // 送らなかった通し番号を飛ばす（主の Worker が待たない）
      this.worker.postMessage({ type: "foreign-skip", seq } satisfies ToWorker);
      this.lastError = String(e);
      return false;
    }
  }

  // 枠なしのシール（Web 版。src/aruco/bareRead.ts）: 前のフレームの続きで読むので、補助の Worker には送らない
  private bare = false;
  /** 貼った位置を覚える間の読み（PipelineConfig.bare の learn。src/track/shape/latticeWire.ts の書き方） */
  onBareReads: ((data: Float64Array) => void) | null = null;
  onBareFailed: ((message: string) => void) | null = null;

  setConfig(config: Partial<PipelineConfig>): void {
    this.bare = !!config.bare;
    this.post({ type: "config", config });
    this.helper?.postMessage({ type: "config", config: { ...config, bare: undefined } } satisfies ToWorker);
  }

  startTracking(state: ArrayLike<number>, refs: Lab[], options: Partial<EngineOptions>, orients?: number[]): void {
    this.post({ type: "track-start", state: Array.from(state), refs, options, orients });
  }

  setTrackingOptions(options: Partial<EngineOptions>): void {
    this.post({ type: "track-options", options });
  }

  resetTracking(state: ArrayLike<number>, orients?: number[]): void {
    this.post({ type: "track-reset", state: Array.from(state), orients });
  }

  stopTracking(): void {
    this.post({ type: "track-stop" });
  }

  // ライブの記録（src/track/liveLog.ts）をもらう
  private logQueries = new Map<number, (log: unknown) => void>();
  liveLog(from?: number): Promise<unknown> {
    const id = this.nextId++;
    return new Promise((resolve) => {
      this.logQueries.set(id, resolve);
      this.post({ type: "live-log", id, ...(from !== undefined ? { from } : {}) });
      setTimeout(() => {
        if (this.logQueries.delete(id)) resolve(null);
      }, 10000);
    });
  }

  // 処理の様子（src/app/perfLog.ts）: 主の Worker と補助の Worker
  async perf(): Promise<{ live: WorkerPerf | null; helper: WorkerPerf | null }> {
    const [live, helper] = await Promise.all([askPerf(this.worker), askPerf(this.helperReady ? this.helper : null)]);
    return { live, helper };
  }

  // 観測を待たずに、今の追跡結果（各手の時刻はその時点までのフレームから）をもらう
  query(): Promise<TrackUpdate | null> {
    const id = this.nextId++;
    return new Promise((resolve) => {
      this.queries.set(id, resolve);
      this.post({ type: "track-query", id });
      setTimeout(() => {
        if (this.queries.delete(id)) resolve(null);
      }, 2000);
    });
  }
}

// ソルブ後の精密解析を、リアルタイムの認識とは別の Worker で動かす（追跡を止めない）。
// Worker は OpenCV の読み込みに時間がかかるので、しばらく使い回してから閉じる。
export class RefineClient {
  // 解析の段階（止めた後の解析で、落ちたときにどこで落ちたかを残す: src/app/crashGuard.ts）
  onPhase: ((phase: "flush" | "decode" | "timing") => void) | null = null;
  // 前向きの途中の状態（RefineInput.forwardShow）
  onForward: ((id: number, show: ForwardShow) => void) | null = null;
  private worker: Worker | null = null;
  private ready: Promise<boolean> | null = null;
  private idleTimer = 0;
  private nextId = 1;
  // 結果の後から届く 3D の材料（refine-motion）を待っている解析。届くか Worker を閉じるまで（閉じたら null）
  private motions = new Map<number, (m: MotionTrack | null) => void>();
  private closeAfterMotion = false;
  private jobs = new Map<number, { resolve: (r: RefineResult) => void; reject: (e: Error) => void; progress?: (p: number) => void; quick?: (r: RefineResult) => void }>();

  // 処理の様子（src/app/perfLog.ts）。Worker がなければ null
  perf(): Promise<WorkerPerf | null> {
    return askPerf(this.worker);
  }

  private ensure(): Promise<boolean> {
    if (this.worker && this.ready) return this.ready;
    const worker = new Worker(new URL("./vision.worker.ts", import.meta.url), { type: "module" });
    this.worker = worker;
    this.ready = new Promise((resolve) => {
      worker.onmessage = (e: MessageEvent<FromWorker>) => {
        const m = e.data;
        if (perfAnswer(m)) return;
        if (m.type === "ready") resolve(m.opencv);
        else if (m.type === "refine-progress") this.jobs.get(m.id)?.progress?.(Math.min(1, m.done / Math.max(1, m.total)));
        else if (m.type === "refine-phase") this.onPhase?.(m.phase);
        else if (m.type === "stream-partial") this.partialListeners.get(m.id)?.(m.partial);
        else if (m.type === "stream-forward") this.onForward?.(m.id, m.show);
        else if (m.type === "video-info") this.infoListeners.get(m.id)?.(m.info, m.analyzedFrames);
        else if (m.type === "refine-quick") this.jobs.get(m.id)?.quick?.(m.result);
        else if (m.type === "refine-result") {
          if (!m.result.motionPending) this.settleMotion(m.id, null);
          this.settle(m.id, (j) => j.resolve(m.result));
        } else if (m.type === "refine-motion") {
          this.settleMotion(m.id, m.motion);
          if (this.closeAfterMotion) this.closeIfIdle();
        } else if (m.type === "refine-error") {
          this.settleMotion(m.id, null);
          this.settle(m.id, (j) => j.reject(new Error(m.message)));
        } else if (m.type === "error") for (const id of [...this.jobs.keys()]) this.settle(id, (j) => j.reject(new Error(m.message)));
      };
      worker.onerror = (e) => {
        resolve(false);
        for (const id of [...this.jobs.keys()]) this.settle(id, (j) => j.reject(new Error(e.message || "worker error")));
        this.close();
      };
    });
    worker.postMessage({ type: "init", opencv: NEEDS_OPENCV } satisfies ToWorker);
    return this.ready;
  }

  private settleMotion(id: number, m: MotionTrack | null): void {
    const f = this.motions.get(id);
    this.motions.delete(id);
    f?.(m);
  }

  private settle(id: number, f: (j: { resolve: (r: RefineResult) => void; reject: (e: Error) => void }) => void): void {
    const job = this.jobs.get(id);
    if (!job) return;
    this.jobs.delete(id);
    f(job);
    if (!this.jobs.size) {
      clearTimeout(this.idleTimer);
      this.idleTimer = window.setTimeout(() => this.close(), 90000);
    }
  }

  async run(recording: Recording, input: RefineInput, progress?: (p: number) => void): Promise<RefineResult> {
    clearTimeout(this.idleTimer);
    const opencv = await this.ensure();
    if (!opencv || !this.worker) throw new Error("画像認識（OpenCV）を読み込めませんでした");
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.jobs.set(id, { resolve, reject, progress });
      this.worker!.postMessage({ type: "refine", id, recording, input } satisfies ToWorker);
    });
  }

  // ---- 動画ファイルの解析 ----

  private infoListeners = new Map<number, (info: VideoFileInfo, analyzedFrames: number) => void>();

  // 動画ファイル（スロー撮影など）を精密解析する。cancel() で中止（結果は「中止しました」のエラー）
  runVideo(
    file: Blob,
    input: RefineInput,
    target: ArrayLike<number> | null,
    options: VideoRefineOptions,
    progress?: (p: number) => void,
    onInfo?: (info: VideoFileInfo, analyzedFrames: number) => void,
  ): { result: Promise<RefineResult>; cancel: () => void } {
    clearTimeout(this.idleTimer);
    let id = -1;
    let cancelled = false;
    const result = (async () => {
      const opencv = await this.ensure();
      if (!opencv || !this.worker) throw new Error("画像認識（OpenCV）を読み込めませんでした");
      if (cancelled) throw new Error("中止しました");
      id = this.nextId++;
      if (onInfo) this.infoListeners.set(id, onInfo);
      try {
        return await new Promise<RefineResult>((resolve, reject) => {
          this.jobs.set(id, { resolve, reject, progress });
          this.worker!.postMessage({ type: "video-refine", id, file, input, target: target ? Array.from(target) : null, options } satisfies ToWorker);
        });
      } finally {
        this.infoListeners.delete(id);
      }
    })();
    const cancel = () => {
      cancelled = true;
      if (id >= 0) this.worker?.postMessage({ type: "video-cancel", id } satisfies ToWorker);
    };
    return { result, cancel };
  }

  // ---- ソルブ中から進める解析 ----

  private partialListeners = new Map<number, (p: StreamPartial) => void>();

  // 解析を始める（録画の増えた分は feed で渡す）。onPartial に途中結果が届く
  async startStream(onPartial: (p: StreamPartial) => void): Promise<number | null> {
    clearTimeout(this.idleTimer);
    const opencv = await this.ensure();
    if (!opencv || !this.worker) return null;
    const id = this.nextId++;
    this.partialListeners.set(id, onPartial);
    return id;
  }

  // inspection: インスペクションから始める解析（最初の feed で渡す。solving が届くまでのフレームは間引く: vision.worker.ts の INSPECT_*）
  feed(id: number, recording: Recording, input?: RefineInput, inspection?: boolean): void {
    this.worker?.postMessage({ type: "stream-feed", id, input, recording, inspection } satisfies ToWorker);
  }

  // 回し始めた: 時刻 from から後のフレームは全部処理させる
  solving(id: number, from: number): void {
    this.worker?.postMessage({ type: "stream-solving", id, from } satisfies ToWorker);
  }

  // ライブの Worker が読んだフレーム（RefineInput.liveFeed）
  feedLive(id: number, frames: LiveRead[]): void {
    this.worker?.postMessage({ type: "stream-live", id, frames } satisfies ToWorker);
  }

  // Swift が読んだフレーム（RefineInput.native）。data は渡したら使えなくなる（transfer）
  feedNative(id: number, data: Float64Array, offsetMs: number): void {
    this.worker?.postMessage({ type: "stream-native", id, data, offsetMs } satisfies ToWorker, [data.buffer]);
  }

  // 取っておいた Swift の読みで、新しい解析を最初から始める（Worker が落ちた後）。reads は写して渡すので、呼んだ側で使い続けられる。続けて endStream で結果をもらう
  async replayNative(empty: Recording, input: RefineInput, solvingFrom: number | undefined, reads: readonly Float64Array[], offsetMs: number): Promise<number> {
    const id = await this.startStream(() => {});
    if (id === null) throw new Error("解析の Worker を作り直せませんでした");
    this.feed(id, empty, input, true);
    if (solvingFrom !== undefined) this.solving(id, solvingFrom);
    for (const d of reads) this.feedNative(id, d.slice(), offsetMs);
    return id;
  }

  setDuty(id: number, duty: number): void {
    this.worker?.postMessage({ type: "stream-duty", id, duty } satisfies ToWorker);
  }

  setLazy(id: number): void {
    this.worker?.postMessage({ type: "stream-lazy", id } satisfies ToWorker);
  }

  // 終わりの時刻と状態（完成なら solved）を渡し、全体の結果をもらう
  // stop: ライブが揃ったと判断して止めた時刻（RefineInput.stop）
  // quick: 2 回目（深い解き直し）に入る前に先に出す結果（RefineResult.quick）を受け取る
  // motion: 結果の後に届く 3D の材料の残りを 1 回だけ受け取る（結果が motionPending でない・失敗した・Worker を閉じたときは null）
  endStream(id: number, to: number, target: ArrayLike<number> | null, progress?: (p: number) => void, stop?: LiveStop, quick?: (r: RefineResult) => void, motion?: (m: MotionTrack | null) => void): Promise<RefineResult> {
    this.partialListeners.delete(id);
    return new Promise((resolve, reject) => {
      if (!this.worker) return reject(new Error("解析の Worker がありません"));
      this.jobs.set(id, { resolve, reject, progress, quick });
      if (motion) this.motions.set(id, motion);
      this.worker.postMessage({ type: "stream-end", id, to, target: target ? Array.from(target) : null, ...(stop ? { stop } : {}) } satisfies ToWorker);
    });
  }

  cancelStream(id: number): void {
    this.partialListeners.delete(id);
    this.worker?.postMessage({ type: "stream-cancel", id } satisfies ToWorker);
  }

  // 解析が何も残っていなければ Worker を閉じる（OpenCV のヒープ 130MB ほどと解析で使ったメモリを返す。次の解析で作り直す）
  // 3D の材料の残りを待っていれば、届いてから閉じる
  closeIfIdle(): void {
    this.closeAfterMotion = this.motions.size > 0;
    if (!this.closeAfterMotion && !this.jobs.size && !this.partialListeners.size) this.close();
  }

  close(): void {
    this.closeAfterMotion = false;
    for (const id of [...this.motions.keys()]) this.settleMotion(id, null);
    this.worker?.terminate();
    this.worker = null;
    this.ready = null;
  }
}
