// 開発用の「書き出す」（止めた後の画面: src/ui/DevExport.tsx。?debug か設定の「開発用の書き出し」がオンのとき）: 直近のソルブの録画
// （MP4。メタデータは src/ui/recordingExport.ts）に、そのソルブを通し直せる範囲のライブの記録（src/ui/liveLogExport.ts を gzip して
// 別の uuid ボックス: src/vision/mp4Mux.ts の LIVE_LOG_UUID）と、最後のソルブの様子の要約（src/app/solveSummary.ts。メタデータの summary）を
// 入れた 1 つのファイルにする。ファイル名はソルブの日時・タイム・配置（cubevision-20261128-153012-12.34s-quad.mp4。1 個は -std）。
// 材料（ライブの記録・要約）は精密解析が終わったとき（controller.onCaptureSettled）に作っておく: 押したらすぐ共有シートに渡す（iPhone は
// 押してから時間がかかると共有シートを出せない）。ライブの記録は直近 120 秒しか残らないので、後で押しても同じソルブの分が入る。
// 手元では realVideo・liveLog・fpsPhases・recordingStats・scripts/real-table.mjs がこの 1 つのファイルをそのまま読む
import { readsSummary } from "../native/nativeReads";
import { Capacitor } from "@capacitor/core";
import { STICKERS } from "../aruco/design";
import { type SolveRecording, controller } from "../app/controller";
import { settingsStore } from "../app/settings";
import { type SolveSummary, summarizeSolve } from "../app/solveSummary";
import { createStore } from "../app/store";
import { timerStore } from "../app/timer";
import { smartCubeLogBetween } from "../app/smartCube";
import { LIVE_LOG_UUID, NATIVE_READS_UUID, SMARTCUBE_UUID, muxRecording } from "../vision/mp4Mux";
import { gzip, liveLogData } from "./liveLogExport";
import { recordingMeta, shareOrSave } from "./recordingExport";

export const BUNDLE_VERSION = 1;
const LIVE_LEAD_MS = 2000; // ライブの記録は、スクランブルの案内を始めた所（分からなければ録画の始まり = インスペクションの始まり）のこの長さ前から通し直せる分

export const devExportOn = (s = settingsStore.get()) => s.debug || s.devExport;

// 止めた後の画面が読む: 直近のソルブの材料ができたか（rev は作り直すたびに増やす: 画面を描き直す）
export const bundleStore = createStore<{ rev: number }>({ rev: 0 });

// 止めたときのタイマーの場面（休み中に「次のソルブ」を押すとスクランブルが替わるので、止めた時点のものを記録に入れる）
const timerAtStop = new Map<string, { phase: string; startT: number; startIndex: number; scramble: number[]; scrambleT: number }>();
let prevPhase = timerStore.get().phase;
let scrambleT = Infinity; // スクランブルの案内を始めた時刻
timerStore.subscribe((t) => {
  if (t.phase === prevPhase) return;
  prevPhase = t.phase;
  if (t.phase === "scrambling") scrambleT = performance.now();
  if (t.phase === "done" && t.result) {
    timerAtStop.clear();
    timerAtStop.set(t.result.id, { phase: t.phase, startT: t.startT, startIndex: t.startIndex, scramble: [...t.scramble], scrambleT });
  }
});

const preparing = new WeakMap<SolveRecording, Promise<void>>();

// 材料を作る（ライブの記録・要約）。オンでなければ作らない（作るのは解析の後だけ: 認識・追跡・精密解析は変えない）。
// force: 自動で送るとき（src/ui/autoSend.ts）は「開発用の書き出し」がオフでも作る
export function prepareBundle(cap: SolveRecording, force = false): Promise<void> {
  const now = preparing.get(cap);
  if (now) return now;
  if (cap.bundle || !(force || devExportOn()) || (!cap.result && !cap.error)) return Promise.resolve();
  const p = makeBundle(cap);
  preparing.set(cap, p);
  return p;
}
async function makeBundle(cap: SolveRecording): Promise<void> {
  try {
    const solveId = cap.live?.solveId;
    const began = (solveId ? timerAtStop.get(solveId)?.scrambleT : undefined) ?? Infinity;
    const log = await controller.vision?.liveLog(Math.min(began, cap.input.from) - LIVE_LEAD_MS);
    const live = liveLogData(log ?? { version: 0, segments: [] }, solveId ? timerAtStop.get(solveId) : undefined);
    live.pair = pairOf(cap);
    const text = JSON.stringify(live);
    const gz = await gzip(text);
    const liveBytes = gz ? new Uint8Array(await gz.arrayBuffer()) : new TextEncoder().encode(text);
    cap.bundle = { live, liveBytes, liveGzip: !!gz, summary: summaryOf(cap, live), native: (await nativeOf(cap)) ?? undefined, smartcube: (await smartCubeOf(cap)) ?? undefined, nativeReads: (await nativeReadsOf(cap)) ?? undefined };
  } catch (e) {
    console.warn("書き出しの材料を作れませんでした", e);
  } finally {
    preparing.delete(cap);
    bundleStore.set((s) => ({ rev: s.rev + 1 }));
  }
}

// ネイティブのカメラで撮った同じソルブの録画（src/native/nativeCamera.ts）: ファイルを読んでおく（押したらすぐ共有シートへ）。
// meta はアプリの時間軸に合わせる材料: offsetMs = 描いた時刻 − 撮影時刻（ms）のいちばん小さい値（描くまでの遅れがいちばん短いフレーム）。
// アプリの時刻 ≒ 撮影時刻 × 1000 + offsetMs
async function nativeOf(cap: SolveRecording): Promise<{ file: Blob; meta: Record<string, unknown>; path?: string } | null> {
  const n = cap.native ? await cap.native : null;
  if (!n?.rec.path) return null;
  try {
    const res = await fetch(Capacitor.convertFileSrc(n.rec.path));
    const file = await res.blob();
    let offsetMs = Infinity;
    for (const c of n.clock) offsetMs = Math.min(offsetMs, c.at - c.pts * 1000);
    const { path: _path, ...rec } = n.rec;
    return { file, path: n.rec.path, meta: { ...rec, offsetMs: Number.isFinite(offsetMs) ? offsetMs : null, clock: n.clock.map((c) => [Math.round(c.pts * 1e6) / 1e6, Math.round(c.at * 10) / 10]) } };
  } catch (e) {
    console.warn("ネイティブの録画を読めませんでした", e);
    return null;
  }
}

// 全部 Swift で読んだとき（?nativeread=1）: 受け取った読み（Float64 をつないで gzip）と様子。手元の realVideo は REAL_NATIVE_READS=1 で読む
async function nativeReadsOf(cap: SolveRecording): Promise<{ bytes: Uint8Array; gzip: boolean; meta: Record<string, unknown> } | null> {
  const nr = cap.nativeReads;
  if (!nr) return null;
  const len = nr.data.reduce((s, d) => s + d.length, 0);
  const all = new Float64Array(len);
  let k = 0;
  for (const d of nr.data) {
    all.set(d, k);
    k += d.length;
  }
  const raw = new Uint8Array(all.buffer);
  let bytes = raw;
  let gz = false;
  if (typeof CompressionStream !== "undefined") {
    try {
      bytes = new Uint8Array(await new Response(new Blob([raw]).stream().pipeThrough(new CompressionStream("gzip"))).arrayBuffer());
      gz = true;
    } catch {
      bytes = raw;
    }
  }
  return { bytes, gzip: gz, meta: { info: nr.info, stats: nr.stats, client: nr.client, offsetMs: nr.offsetMs, values: len, ...(cap.live ? { solve: readsSummary(nr.data, nr.arrived, nr.offsetMs, cap.live.startT, cap.live.endT) } : {}) } };
}

// スマートキューブ（src/app/smartCube.ts）をつないでいたら、録画の始まりの少し前から今まで（解析が終わった時点）の記録
async function smartCubeOf(cap: SolveRecording): Promise<{ bytes: Uint8Array; gzip: boolean; meta: Record<string, unknown> } | null> {
  const log = smartCubeLogBetween(cap.input.from - LIVE_LEAD_MS, performance.now());
  if (!log) return null;
  const text = JSON.stringify(log);
  const gz = await gzip(text);
  return { bytes: gz ? new Uint8Array(await gz.arrayBuffer()) : new TextEncoder().encode(text), gzip: !!gz, meta: { name: log.name, mac: log.mac, format: log.format, packets: log.packets.length } };
}

controller.onCaptureSettled = (cap) => {
  bundleStore.set((s) => ({ rev: s.rev + 1 }));
  // 記録の analysis（確定・一部推定…）はタイマーが同じ結果を待って決める: その後で
  setTimeout(() => void prepareBundle(cap), 0);
};

// 同じソルブの組だと分かる印（録画のメタデータとライブの記録の両方に入れる）
function pairOf(cap: SolveRecording) {
  return { solveId: cap.live?.solveId ?? null, recFrom: cap.input.from, timeOriginUs: cap.recording.chunks[0]?.timestamp ?? null, startT: cap.live?.startT ?? null, endT: cap.live?.endT ?? null };
}

// 要約（記録の analysis は今の値で）
export function summaryOf(cap: SolveRecording, live = cap.bundle?.live): SolveSummary {
  const solve = cap.live ? timerStore.get().solves.find((x) => x.id === cap.live!.solveId) : undefined;
  const segs = ((live?.log as { segments?: { readings: { t: number }[] }[] } | undefined)?.segments ?? []).flatMap((s) => s.readings).filter((r) => r.t >= cap.input.from - LIVE_LEAD_MS) as never[];
  return summarizeSolve({
    solveId: cap.live?.solveId,
    timeMs: solve?.timeMs,
    stickers: solve?.stickers ?? STICKERS.arucoDesign,
    analysis: solve?.analysis,
    waitMs: cap.waitMs,
    quickMs: cap.quickMs,
    result: cap.result,
    error: cap.error,
    retried: cap.retried,
    startT: cap.live?.startT,
    endT: cap.live?.endT,
    framePath: controller.framePath(),
    rests: controller.perf.rests,
    perf: controller.perf.rows,
    readings: segs,
    recTimesMs: cap.recording.chunks.map((c) => c.timestamp / 1000),
    recorder: cap.recorder,
  });
}

// ファイル名: ソルブの日時（端末の時刻）・タイム・配置（std = 1 個。前は 4 個の quad もあった）
export function bundleName(date: number, timeMs: number | undefined, penalty?: string, analysis?: string, stickers: string = STICKERS.arucoDesign): string {
  const d = new Date(date);
  const p2 = (n: number) => String(n).padStart(2, "0");
  const stamp = `${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}-${p2(d.getHours())}${p2(d.getMinutes())}${p2(d.getSeconds())}`;
  const time = penalty === "DNF" ? "DNF" : timeMs !== undefined && Number.isFinite(timeMs) ? `${(timeMs / 1000).toFixed(2)}s` : "time";
  const tag = analysis === "partial" ? "-partial" : analysis === "failed" ? "-failed" : "";
  const lay = stickers === "standard" ? "std" : stickers;
  return `cubevision-${stamp}-${time}-${lay}${tag}.mp4`;
}

// 書き出すファイル（録画の MP4 + ネイティブ版は 240fps の録画）。作れなければその理由
export function bundleFiles(cap: SolveRecording | null): { files: File[]; nativePath?: string; note: string } | { error: string } {
  if (!cap?.bundle) return { error: "書き出す材料がまだありません（精密解析が終わるのを待ってください）" };
  const summary = summaryOf(cap);
  const native = cap.bundle.native;
  const cube = cap.bundle.smartcube;
  const reads = cap.bundle.nativeReads;
  const meta = { ...recordingMeta(cap), bundle: { version: BUNDLE_VERSION, liveLog: LIVE_LOG_UUID, liveGzip: cap.bundle.liveGzip }, summary, pair: pairOf(cap), ...(native ? { native: native.meta } : {}), ...(cube ? { smartcube: { ...cube.meta, uuid: SMARTCUBE_UUID, gzip: cube.gzip } } : {}), ...(reads ? { nativeReads: { ...reads.meta, uuid: NATIVE_READS_UUID, gzip: reads.gzip } } : {}) };
  let muxed: ReturnType<typeof muxRecording>;
  try {
    muxed = muxRecording(cap.recording, meta, [{ uuid: LIVE_LOG_UUID, data: cap.bundle.liveBytes }, ...(cube ? [{ uuid: SMARTCUBE_UUID, data: cube.bytes }] : []), ...(reads ? [{ uuid: NATIVE_READS_UUID, data: reads.bytes }] : [])]);
  } catch (e) {
    return { error: `書き出せませんでした（${(e as Error).message}）` };
  }
  const solve = cap.live ? timerStore.get().solves.find((x) => x.id === cap.live!.solveId) : undefined;
  const name = bundleName(solve?.date ?? Date.now(), solve?.timeMs, solve?.penalty, solve?.analysis, solve?.stickers ?? STICKERS.arucoDesign);
  const file = new File(muxed.parts as BlobPart[], name, { type: "video/mp4" });
  // ネイティブの録画は同じ名前に -native<fps>.mov を付けた 2 つ目のファイル（手元の realVideo は REAL_NATIVE= で組にして読む）
  const files = native ? [file, new File([native.file], name.replace(/\.mp4$/, `-native${Math.round(Number(native.meta.fps) || 0)}.mov`), { type: "video/quicktime" })] : [file];
  const mb = files.reduce((n, f) => n + f.size, 0) / 1e6;
  return { files, nativePath: native?.path, note: `${muxed.frames} フレーム・${mb.toFixed(1)}MB${native ? "・ネイティブの録画つき" : ""}${cube ? "・スマートキューブの記録つき" : ""}` };
}

export async function exportBundle(): Promise<void> {
  const b = bundleFiles(controller.lastRecording);
  if ("error" in b) controller.toast(b.error);
  else await shareOrSave(b.files, `書き出しました（${b.note}）`);
}

// ワンタップで送る（ネイティブ版・送り先の鍵があるとき: src/native/upload.ts）。送っている間の様子は sendStore
export const sendStore = createStore<{ busy: boolean; text: string | null }>({ busy: false, text: null });

export async function sendBundle(): Promise<void> {
  if (sendStore.get().busy) return;
  const b = bundleFiles(controller.lastRecording);
  if ("error" in b) return controller.toast(b.error);
  sendStore.set({ busy: true, text: "送っています…" });
  try {
    const { uploadFiles, uploadTarget } = await import("../native/upload");
    const [mp4, mov] = b.files;
    const list = [{ name: mp4.name, type: mp4.type, blob: mp4 as Blob }, ...(mov ? [b.nativePath ? { name: mov.name, type: mov.type, path: b.nativePath } : { name: mov.name, type: mov.type, blob: mov as Blob }] : [])];
    await uploadFiles(list, (text) => sendStore.set({ text }));
    const t = uploadTarget();
    sendStore.set({ busy: false, text: `送りました（${t.repo} のリリース ${t.tag}・${b.note}）` });
  } catch (e) {
    sendStore.set({ busy: false, text: `送れませんでした: ${(e as Error).message}` });
  }
}
