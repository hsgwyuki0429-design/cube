// 「録画を書き出す」（設定画面。開発用）: 直近のソルブの録画（精密解析に渡した、圧縮したままの映像）を MP4 にまとめ、録画の設定・
// 間引いたフレームの数・タイマーの開始と停止（Solve.edges）・精密解析の入力と結果をメタデータとして入れて、共有シート（できなければ保存）に渡す。
// 手元では tests/debug/realVideo.debug.test.ts に REAL_VIDEO=書き出したファイル で通す（圧縮し直さずに読み、始まりの状態・ソルブの範囲・
// 解析の設定は書き出しから取る）。映像は端末の外に勝手に送らない: 書き出すのは利用者がボタンを押したときだけ
// 止めた後の画面の開発用の「書き出す」（src/ui/bundleExport.ts）も同じメタデータを使い、ライブの記録と要約を足す
import { liveDelayMs, nativeLiveMode } from "../native/nativeReads";
import { STICKERS } from "../aruco/design";
import { type SolveRecording, controller } from "../app/controller";
import { settingsStore } from "../app/settings";
import { timerStore } from "../app/timer";
import { lastPlays } from "../app/clipLog";
import { BUILD } from "../app/version";
import { muxRecording } from "../vision/mp4Mux";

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
    nativeLive: nativeLiveMode(), // ライブの読み方（off・thin・team・blend: src/native/nativeReads.ts）
    liveDelay: liveDelayMs(), // 計測中のライブの 3D を遅らせた長さ（ms）
    // 3D に出したもの・見失いの切り替え・前向きの遅れ（src/ui/liveDelay.ts の ShownLog）。このソルブのものだけ
    ...(controller.liveShown && controller.liveShown.from >= cap.input.from ? { liveShown: controller.liveShown } : {}),
    // 録画を撮らなかった（?jsrec=0）: 時刻の基準は解析の始まり（録画があれば muxRecording が最初のフレームの時刻を入れる）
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

export async function exportRecording(): Promise<void> {
  const cap = controller.lastRecording;
  if (!cap) {
    controller.toast("書き出す録画がありません（タイマーで計ったソルブの録画を、次のソルブを始めるまで残します）");
    return;
  }
  let muxed: ReturnType<typeof muxRecording>;
  try {
    muxed = muxRecording(cap.recording, recordingMeta(cap));
  } catch (e) {
    controller.toast(`録画を書き出せませんでした（${(e as Error).message}）`);
    return;
  }
  const stamp = new Date().toISOString().slice(0, 19).replace(/[-:T]/g, "");
  const file = new File(muxed.parts as BlobPart[], `cubevision-rec-${stamp}.mp4`, { type: "video/mp4" });
  await shareOrSave(file, `録画を保存しました（${muxed.frames} フレーム・${(file.size / 1e6).toFixed(1)}MB）`);
}
