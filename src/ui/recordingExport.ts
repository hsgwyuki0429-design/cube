// 開発用の「書き出す」（src/ui/bundleExport.ts）の部品: 直近のソルブの録画（精密解析に渡した、圧縮したままの映像）の MP4 に入れるメタデータ
// （録画の設定・間引いたフレームの数・タイマーの開始と停止（Solve.edges）・精密解析の入力と結果）と、共有シート（できなければ保存）に渡す所。
// 手元では tests/debug/realVideo.debug.test.ts に REAL_VIDEO=書き出したファイル で通す（圧縮し直さずに読み、始まりの状態・ソルブの範囲・
// 解析の設定は書き出しから取る）。映像は端末の外に勝手に送らない: 書き出すのは利用者がボタンを押したときだけ
import { liveDelayMs, nativeLiveMode } from "../native/nativeReads";
import { STICKERS } from "../aruco/design";
import { placementNow } from "../aruco/placed";
import { type SolveRecording, controller } from "../app/controller";
import { settingsStore } from "../app/settings";
import { timerStore } from "../app/timer";
import { camTrial } from "../app/camLook";
import { lastPlays } from "../app/clipLog";
import { BUILD } from "../app/version";

export const RECORDING_EXPORT_VERSION = 1;

// 録画のメタデータ（uuid ボックスの JSON）
export function recordingMeta(cap: SolveRecording): Record<string, unknown> {
  const st = controller.store.get();
  const t = timerStore.get();
  const s = settingsStore.get();
  const solve = cap.live ? t.solves.find((x) => x.id === cap.live!.solveId) : undefined;
  const chunks = cap.recording.chunks;
  let bytes = 0;
  for (const c of chunks) bytes += c.data.byteLength;
  return {
    kind: "cubevision-recording",
    version: RECORDING_EXPORT_VERSION,
    date: new Date().toISOString(),
    app: BUILD, // どの版のアプリか
    url: location.search,
    // ステッカーのマーカーの配置（STICKERS。精密解析の入力の pipeline.arucoDesign と同じ。手元の解析し直しはこれに従う）
    stickers: STICKERS.arucoDesign,
    ...(placementNow() ? { placement: placementNow() } : {}), // シールの貼った位置（src/aruco/placed.ts。nativeReads の四隅はこれで直した後のもの）
    device: { ua: navigator.userAgent, cores: navigator.hardwareConcurrency ?? 0, dpr: window.devicePixelRatio, screen: [screen.width, screen.height] },
    camera: st.cameraInfo,
    stats: st.stats,
    settings: { workWidth: s.workWidth, cameraFps: s.cameraFps, resolution: s.resolution, inspection: s.inspection },
    // 録画の設定（hw = 頼んだハードウェアの使い方）と数（frames = 圧縮に回したフレーム・dropped = 圧縮が追いつかずに間引いたフレーム）
    recorder: { ...cap.recorder, config: { codec: cap.recording.config.codec, codedWidth: cap.recording.config.codedWidth, codedHeight: cap.recording.config.codedHeight, colorSpace: cap.recording.config.colorSpace }, chunks: chunks.length, keyframes: chunks.filter((c) => c.type === "key").length, bytes },
    // 精密解析: input = 解析に渡したもの（時刻は performance.now() の時間軸の ms。録画の時刻 = timeOriginUs / 1000 + 動画の時刻）
    analysis: { input: cap.input, solvingFrom: cap.solvingFrom, target: cap.target, live: cap.live, result: cap.result, error: cap.error, retried: cap.retried, pending: !cap.result && !cap.error, waitMs: cap.waitMs, solveLoad: cap.solveLoad },
    // 記録（タイム・手順・開始と停止の理由 edges・精密解析の方法）
    solve,
    // 1 秒ごとの処理の様子（src/app/perfLog.ts）: 録画の始まりから
    perf: controller.perf.between(cap.input.from - 30000),
    clipPlays: lastPlays(), // 「動画と比べる」の直近の再生で、動画が飛んだ・止まった所（src/app/clipLog.ts）
    rests: controller.perf.rests.filter((r) => (r.t1 ?? Infinity) >= cap.input.from),
    framePath: controller.framePath(),
    ...(camTrial().rows.length ? { camTrial: camTrial().rows } : {}), // カメラの撮り方の比べの結果（src/app/camLook.ts）
    nativeLive: nativeLiveMode(), // ライブの読み方（off・thin・team・blend: src/native/nativeReads.ts）
    liveDelay: liveDelayMs(!!controller.native), // 計測中のライブの 3D を遅らせた長さ（ms）
    // 3D に出したもの・見失いの切り替え・前向きの遅れ（src/ui/liveDelay.ts の ShownLog）。このソルブのものだけ
    ...(controller.liveShown && controller.liveShown.from >= cap.input.from ? { liveShown: controller.liveShown } : {}),
    // 録画を撮らなかった（Swift の読みで解いた）: 時刻の基準は解析の始まり（録画があれば muxRecording が最初のフレームの時刻を入れる）
    ...(chunks.length ? {} : { timeOriginUs: Math.round(cap.input.from * 1000) }),
  };
}

// 共有シート（できなければ保存）に渡す。saved: 保存したときに出す文
export async function shareOrSave(file: File | File[], saved: string): Promise<void> {
  const files = Array.isArray(file) ? file : [file];
  try {
    if (navigator.canShare?.({ files })) {
      await navigator.share({ files });
      return;
    }
  } catch (e) {
    if ((e as Error).name === "AbortError") return;
  }
  for (const f of files) {
    const url = URL.createObjectURL(f);
    const a = document.createElement("a");
    a.href = url;
    a.download = f.name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  }
  controller.toast(saved);
}
