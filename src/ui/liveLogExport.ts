// 「ライブの記録を書き出す」（設定画面）: 認識の Worker が残しているライブの記録（src/track/liveLog.ts）に、端末・カメラ・直前のソルブを
// 添えて 1 つのファイルにし、共有シート（できなければ保存）に渡す。手元では tests/debug/liveLog.debug.test.ts で同じ追跡を通し直す。
// 映像は入れない（読み取ったマーカーの ID・色・位置だけ）
import { STICKERS } from "../aruco/design";
import { controller } from "../app/controller";
import { settingsStore } from "../app/settings";
import { timerStore } from "../app/timer";
import { BUILD } from "../app/version";

export async function gzip(text: string): Promise<Blob | null> {
  if (typeof CompressionStream === "undefined") return null;
  try {
    const stream = new Blob([text]).stream().pipeThrough(new CompressionStream("gzip"));
    return await new Response(stream).blob();
  } catch {
    return null;
  }
}

function analysisOf() {
  const cap = controller.lastRecording;
  const r = cap?.result;
  if (!cap || !r) return undefined;
  return {
    solveId: cap.live?.solveId,
    solved: r.solved,
    start: r.start,
    end: r.end,
    startState: r.startState ?? cap.input.state,
    moves: r.moves.map((m) => ({ move: m.move, start: m.start, end: m.end, ...(m.inferred ? { inferred: true } : {}) })),
  };
}

// 書き出すライブの記録（log: 認識の Worker の LiveLog.toJSON）。timer: タイマーの場面（開発用の「書き出す」は止めたときのものを渡す:
// 休み中に「次のソルブ」を押すとスクランブルが替わる）
export function liveLogData(log: unknown, timer?: { phase: string; startT: number; startIndex: number; scramble: number[] }): Record<string, unknown> {
  const st = controller.store.get();
  const t = timerStore.get();
  const s = settingsStore.get();
  return {
    kind: "cubevision-live-log",
    date: new Date().toISOString(),
    app: BUILD, // どの版のアプリか
    device: { ua: navigator.userAgent, cores: navigator.hardwareConcurrency ?? 0, dpr: window.devicePixelRatio, screen: [screen.width, screen.height] },
    camera: st.cameraInfo,
    stats: st.stats,
    settings: { viewpoint: s.viewpoint, notation: s.notation, workWidth: s.workWidth, cameraFps: s.cameraFps, resolution: s.resolution },
    helperFrames: controller.vision?.helperFrames,
    timer: timer ?? { phase: t.phase, startT: t.startT, startIndex: t.startIndex, scramble: t.scramble },
    // 直前のソルブ（精密解析の手順と時刻: 本当の動きとして比べる）
    solves: t.solves.slice(0, 3), // 新しい順（先頭が直前のソルブ）
    // 直前のソルブの精密解析（手の時刻はフレームの時間軸。Solve.moves の時刻は解析の回し始めからで、timer.startT からではない）
    analysis: analysisOf(),
    // 1 秒ごとの処理の様子（src/app/perfLog.ts。ソルブ中に fps が落ちる原因を調べる）と、ソルブ中の重さの配り方（URL の ?solveload=）
    perf: controller.perf.rows,
    // 止めた後にライブが休んだ区間（t0・t1・終わった理由 why）と、実際に使ったカメラのフレームの渡し方（vframe か bitmap か・戻した理由）
    rests: controller.perf.rests,
    framePath: controller.framePath(),
    url: location.search,
    // ステッカーのマーカーの配置（STICKERS）
    stickers: STICKERS.arucoDesign,
    log,
  };
}

export async function exportLiveLog(): Promise<void> {
  const vision = controller.vision;
  if (!vision) {
    controller.toast("カメラを開始してから書き出してください");
    return;
  }
  const log = (await vision.liveLog()) as { segments?: { readings: unknown[] }[] } | null;
  const frames = log?.segments?.reduce((n, s) => n + s.readings.length, 0) ?? 0;
  if (!log || !frames) {
    controller.toast("書き出すライブの記録がありません（キューブを追跡している間の記録を残します）");
    return;
  }
  const data = liveLogData(log);
  const text = JSON.stringify(data);
  const gz = await gzip(text);
  const stamp = new Date().toISOString().slice(0, 19).replace(/[-:T]/g, "");
  const name = `cubevision-live-${stamp}.json${gz ? ".gz" : ""}`;
  const file = new File([gz ?? text], name, { type: gz ? "application/gzip" : "application/json" });
  try {
    if (navigator.canShare?.({ files: [file] })) {
      await navigator.share({ files: [file] });
      return;
    }
  } catch (e) {
    if ((e as Error).name === "AbortError") return;
  }
  const url = URL.createObjectURL(file);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
  controller.toast(`ライブの記録を保存しました（${frames} フレーム）`);
}
