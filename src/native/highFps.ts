// ネイティブ版（Capacitor で包んだ iOS アプリ）だけ: 高い fps（120・240）で撮るカメラ（native/highfps の Swift。docs/native.md）。
// ブラウザ・PWA では isNative() が false で、何もしない。撮った動画は時刻が実際の時間のまま（撮影した fps はそのまま）で、
// 本体の「動画を解析」（controller.analyzeVideo）にそのまま渡せる。写真にも保存する（手元の scripts/fps で比べるため）
import { Capacitor, registerPlugin } from "@capacitor/core";

export interface HighFpsFormat {
  width: number;
  height: number;
  maxFps: number;
}
export interface HighFpsRecording {
  path: string;
  fps: number;
  width: number;
  height: number;
  seconds: number;
  savedToPhotos: boolean;
}
interface HighFpsPlugin {
  formats(): Promise<{ formats: HighFpsFormat[]; device: string; system: string }>;
  record(options: { fps: number; minWidth?: number }): Promise<HighFpsRecording>;
  probeStart(options: { fps: number; minWidth?: number; record?: boolean }): Promise<{ width: number; height: number; fps: number }>;
  probeStop(): Promise<Record<string, unknown>>;
  camStart(options: { fps: number; minWidth?: number; lockShutter?: number; lockFocus?: boolean; lockWb?: boolean; lockAfter?: number }): Promise<{ width: number; height: number; fps: number }>;
  camStop(): Promise<Record<string, unknown>>;
  recStart(options: { bitrate?: number; turn?: number }): Promise<void>;
  recStop(): Promise<NativeRecording | Record<string, never>>;
  removeFile(options: { path: string }): Promise<void>;
  frameServer(): Promise<{ port: number; error?: string }>;
  readStart(options: { threads?: number; maxInflight?: number; focal?: number }): Promise<{ focal: number; fov: number; width: number; height: number; fps: number }>;
  readStop(): Promise<NativeReadStats | Record<string, never>>;
  detectBench(options: { fps: number; seconds: number; mode: "live" | "full"; record?: boolean; minWidth?: number }): Promise<DetectBenchResult>;
}

/** Swift のマーカーの検出（native/detect）を撮ったフレームに通した結果（DetectBench.swift）。ms は 1 枚（画素を開く〜検出）、stage は段ごとの平均 */
export interface DetectBenchResult {
  processed: number;
  offered: number;
  skipped: number;
  readFps: number;
  ms: { mean: number; p50: number; p90: number; p99: number; max: number };
  stage: Record<"open" | "luma" | "thresh" | "runs" | "comp" | "cand", number>;
  markers: number;
  fullRate: number;
  shrinkRate: number;
  area: number;
  thermal: string;
  camera: { width: number; height: number; fps: number; captured: number; dropped: number; seconds: number };
}

/** 全部 Swift で読んだ様子（NativeReader.swift の finish）。ms は 1 枚の検出・当てはめ */
export interface NativeReadStats {
  offered: number;
  dropped: number;
  read: number;
  tracked: number;
  readFps: number;
  detectMs: { mean?: number; p50?: number; p90?: number; max?: number };
  fitMs: { mean?: number; p50?: number; p90?: number; max?: number };
  markers: number;
  maxLagMs: number;
  focal: number;
  threads: number;
  lastSeq: number;
}

/** ネイティブの録画（撮影時刻はホストの時計の秒: first・last） */
export interface NativeRecording {
  path?: string;
  first: number;
  last: number;
  captured: number;
  written: number;
  notReady: number;
  width: number;
  height: number;
  fps: number;
  turn?: number; // 正しい向きにするのに時計回りに何回（× 90°）回すか（なければ 1 = 縦持ち）
  bytes?: number;
  recorded?: boolean;
}

export const HighFps = registerPlugin<HighFpsPlugin>("HighFps");

export const isNative = (): boolean => Capacitor.isNativePlatform();

export const highFpsFormats = () => HighFps.formats();

/** 撮る画面を出し、止めたら撮った動画を File にして返す（やめたら null） */
export async function recordHighFps(fps: number): Promise<{ file: File; rec: HighFpsRecording } | null> {
  let rec: HighFpsRecording;
  try {
    rec = await HighFps.record({ fps });
  } catch (e) {
    if ((e as { code?: string }).code === "cancelled") return null;
    throw e;
  }
  const res = await fetch(Capacitor.convertFileSrc(rec.path));
  const blob = await res.blob();
  const name = rec.path.split("/").pop() ?? `cubevision-${rec.fps}fps.mov`;
  return { file: new File([blob], name, { type: "video/quicktime" }), rec };
}

/** フレームの受け口を 1 回試した結果 */
export interface FrameTry {
  base: string;
  ok: boolean;
  status?: number;
  error?: string;
  ms: number;
}

let fetchN = 0;
/** いちばん新しいフレームを問い合わせる（after より新しいものがなければ 204）。毎回違う URL にして、cache の指定はしない
 * （cache: "no-store" は Cache-Control・Pragma を足し、別オリジンへの CORS の下見を起こしうる） */
export const fetchFrame = (base: string, after: number, signal?: AbortSignal): Promise<Response> =>
  fetch(`${base}/latest?after=${after}&n=${++fetchN}`, { signal });

/**
 * フレームの受け口の候補。12/13 の実機（iOS 18.7）では cvframe://f が最初の問い合わせから TypeError: Load failed だった。
 * ページ capacitor://localhost が安全な文脈なのはホストが localhost だからなので、受け口もホストを localhost にする。
 * 予備に 127.0.0.1 だけで待つ HTTP（native/highfps の LoopbackServer.swift）。最後の cvframe://f は比べる用（試しの記録だけ）
 */
export async function frameBases(withOld = false): Promise<{ bases: string[]; loopError?: string }> {
  const bases = ["cvframe://localhost"];
  let loopError: string | undefined;
  try {
    const r = await HighFps.frameServer();
    if (r.port) bases.push(`http://127.0.0.1:${r.port}`);
    else loopError = r.error ?? "no port";
  } catch (e) {
    loopError = String(e);
  }
  if (withOld) bases.push("cvframe://f");
  return { bases, loopError };
}

/** 受け口を 1 つずつ試す（200 か 204 が返れば使える）。最初に使えたものと、全部の結果 */
export async function pickFrameBase(withOld = false): Promise<{ base: string | null; tries: FrameTry[]; loopError?: string }> {
  const { bases, loopError } = await frameBases(withOld);
  const tries: FrameTry[] = [];
  for (const base of bases) {
    const a = performance.now();
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 3000);
    try {
      const res = await fetchFrame(base, 1e12, ac.signal);
      await res.arrayBuffer();
      tries.push({ base, ok: res.status === 200 || res.status === 204, status: res.status, ms: Math.round(performance.now() - a) });
    } catch (e) {
      tries.push({ base, ok: false, error: String(e), ms: Math.round(performance.now() - a) });
    } finally {
      clearTimeout(timer);
    }
  }
  return { base: tries.find((t) => t.ok)?.base ?? null, tries, loopError };
}

/** つなぎの試しの結果（ネイティブがカメラを持ち、JS へフレームを渡す費用。docs/native.md） */
export interface FrameProbeResult {
  want: { fps: number; record: boolean; seconds: number };
  camera: { width: number; height: number; fps: number };
  native: Record<string, unknown>;
  /** JS が受け取ったフレームの数と毎秒の枚数 */
  pulled: number;
  pulledFps: number;
  /** 新しいフレームがなかった問い合わせ */
  empty: number;
  /** 1 回の受け取り（fetch → ArrayBuffer）の時間 ms */
  fetchMs: { mean: number; p50: number; p90: number; max: number };
  /** 受け取ったバイト列から VideoFrame を作って閉じる時間 ms（作れなければ null） */
  frameMs: { mean: number; p90: number } | null;
  /** 受け取ったフレームの番号が飛んだ合計（ネイティブの撮った枚数に対して受け取れなかった数） */
  skipped: number;
  mbPerSec: number;
  /** 使った受け口と、試した受け口ごとの結果 */
  base?: string | null;
  tries?: FrameTry[];
  loopError?: string;
  error?: string;
  ua: string;
}

const pct = (xs: number[], q: number) => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(q * s.length))];
};
const r1 = (x: number) => Math.round(x * 10) / 10;

/** ネイティブのカメラ（fps・録画あり / なし）を seconds 秒動かし、その間 cvframe:// からできるだけ速くフレームを受け取る */
export async function runFrameProbe(
  opts: { fps: number; record: boolean; seconds: number },
  progress?: (text: string) => void,
): Promise<FrameProbeResult> {
  const pick = await pickFrameBase(true);
  const camera = await HighFps.probeStart({ fps: opts.fps, record: opts.record });
  const fetchMs: number[] = [];
  const frameMs: number[] = [];
  let pulled = 0;
  let empty = 0;
  let bytes = 0;
  let skipped = 0;
  let last = -1;
  let error: string | undefined;
  const t0 = performance.now();
  const until = t0 + opts.seconds * 1000;
  try {
    if (!pick.base) throw new Error("どの受け口からもフレームを受け取れません");
    while (performance.now() < until) {
      const a = performance.now();
      const res = await fetchFrame(pick.base, last);
      if (res.status === 204) {
        empty++;
        await new Promise((r) => setTimeout(r, 1));
        continue;
      }
      const buf = await res.arrayBuffer();
      fetchMs.push(performance.now() - a);
      const seq = Number(res.headers.get("X-Seq"));
      const w = Number(res.headers.get("X-Width"));
      const h = Number(res.headers.get("X-Height"));
      if (last >= 0 && seq > last + 1) skipped += seq - last - 1;
      last = seq;
      pulled++;
      bytes += buf.byteLength;
      if (typeof VideoFrame !== "undefined" && w && h) {
        const b = performance.now();
        try {
          const vf = new VideoFrame(buf, { format: "NV12", codedWidth: w, codedHeight: h, timestamp: Math.round(Number(res.headers.get("X-Pts")) * 1e6) });
          vf.close();
          frameMs.push(performance.now() - b);
        } catch (e) {
          error ??= `VideoFrame: ${String(e)}`;
        }
      }
      if (pulled % 30 === 0) progress?.(`${Math.round((performance.now() - t0) / 1000)} 秒・${pulled} 枚`);
    }
  } catch (e) {
    error = String(e);
  }
  const secs = (performance.now() - t0) / 1000;
  const native = await HighFps.probeStop();
  const mean = (xs: number[]) => (xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : 0);
  return {
    want: opts,
    camera,
    native,
    pulled,
    pulledFps: r1(pulled / secs),
    empty,
    fetchMs: { mean: r1(mean(fetchMs)), p50: r1(pct(fetchMs, 0.5)), p90: r1(pct(fetchMs, 0.9)), max: r1(Math.max(0, ...fetchMs)) },
    frameMs: frameMs.length ? { mean: r1(mean(frameMs)), p90: r1(pct(frameMs, 0.9)) } : null,
    skipped,
    mbPerSec: r1(bytes / secs / 1e6),
    base: pick.base,
    tries: pick.tries,
    loopError: pick.loopError,
    error,
    ua: navigator.userAgent,
  };
}
