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
  /** zoom: 0.5 = 超広角のレンズ・2 = 広角のレンズを 2 倍に切り出す（既定 1） */
  camStart(options: { fps: number; zoom?: number; minWidth?: number }): Promise<{ width: number; height: number; fps: number; lens?: NativeLens }>;
  camStop(): Promise<Record<string, unknown>>;
  /** 撮る速さ（1 秒の枚数）と、Swift で読むかどうか */
  camPace(options: { fps: number; read: boolean; motion: boolean }): Promise<{ fps?: number; thermal?: string }>;
  /** 撮り方（src/app/camLook.ts）。maxShutter: 秒（0 = 撮る fps のまま）・bias: EV・torch: 0〜1 */
  camLook(options: { maxShutter: number; bias: number; torch: number }): Promise<Partial<NativeLook>>;
  /** ページの印（.native-cam）の中に、カメラの映像を直接映す。delayMs: 撮ってから映すまで。何度呼んでもよい */
  previewAttach(options: { width: number; height: number; turn: number; delayMs: number }): Promise<{ ok: boolean; shown?: number; thermal?: string }>;
  previewDetach(): Promise<void>;
  recStart(options: { bitrate?: number; turn?: number }): Promise<void>;
  recStop(): Promise<NativeRecording | Record<string, never>>;
  removeFile(options: { path: string }): Promise<void>;
  /** 一時ファイルの録画を、消えない場所に name で残す（同じ中身を指すだけなので、一瞬で容量も増えない）。src/app/clips.ts */
  keepFile(options: { path: string; name: string }): Promise<void>;
  keptFile(options: { name: string }): Promise<{ path: string }>;
  /** 残した録画のうち keep にないものを消す */
  pruneKept(options: { keep: string[] }): Promise<void>;
  frameServer(): Promise<{ port: number; error?: string }>;
  readStart(options: { threads?: number; maxInflight?: number; focal?: number; quads?: boolean; markerScale?: number; blueBody?: boolean; bare?: "but-centers" | "all" | "all54"; placement?: number[]; learn?: boolean }): Promise<{ focal: number; fov: number; focalByFov?: number; intrinsics?: { fx: number; cx: number; cy: number }; width: number; height: number; fps: number }>;
  readStop(): Promise<NativeReadStats | Record<string, never>>;
}

/** 実際の撮り方（FrameServer.swift の lookNow）。torch: 点いているライトの強さ */
export interface NativeLook {
  maxShutter: number;
  bias: number;
  torch: number;
  torchBlocked?: boolean; // 熱いなどで、iPhone がライトを使わせない
  error?: string;
}

/** 使っているレンズと倍率（FrameServer.swift の lensInfo）。fov: 撮れている映像の画角・upscaleAt: これを超える倍率は引き伸ばすだけ・
 * nativeZooms: センサーの読み方を変えて引き伸ばさずに撮れる倍率・corrected: ゆがみの補正 */
export interface NativeLens {
  zoom: number;
  lens: "wide" | "ultraWide";
  fov: number;
  formatFov: number;
  correctedFov: number; // ゆがみの補正の後の、形式の画角
  corrected: boolean;
  upscaleAt: number;
  binned: boolean;
  nativeZooms?: number[];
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
  // カメラが捨てた枚数（late = 受け取りが遅れた・buffers = 置き場がない）・始めと終わりの熱・低電力モード・止めたときのシャッター（秒）と ISO
  drops?: { late?: number; buffers?: number; other?: number };
  thermal?: string[];
  lowPower?: boolean;
  // 録画の間の重さ: cores = アプリ（WebView を除く）が使ったコアの数・readMs = 1 枚の検出と当てはめの平均（ms）・battery = 始めたときの充電
  load?: { cores?: number; readMs?: { frames: number; detect: number; fit: number }; battery?: { charging: boolean; level: number } };
  shutter?: number;
  iso?: number;
  lensPosition?: number; // ピントの位置（0 = いちばん近い）
  look?: NativeLook; // 止めたときの撮り方
  looks?: number[][]; // 録画の間の撮り方を 1 秒ごとに: 秒・シャッター（秒）・ISO・点いているライトの強さ・熱（0〜3）
  intrinsics?: { fx: number; cx: number; cy: number }; // iPhone が付けた焦点距離と光軸（0.5・2 倍のとき）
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
