// 測るモード（docs/native.md の「測るモード」）: 端末の上で、同じ動画を URL の設定ごとに精密解析して、待ち時間と結果を並べる。
// 設定（?thin=1・?deepms=30・?refinepool=0 など）は読み込んだときに決まるものが多いので、1 回ごとに URL を変えて読み直す
// （?bench=run&設定#bench）。動画は IndexedDB、順番と結果は localStorage に置くので、読み直しても続きから走る。
// vmaxfps=240 は動画の解析で間引かない上限（既定 VIDEO_MAX_FPS = 120）。iPhone のネイティブ版でも Web 版でも動く
import { MOVE_NAMES, solvedState } from "../cube/model";
import type { RefineResult } from "../vision/refine";
import { VIDEO_MAX_FPS, controller } from "./controller";

export interface BenchVideo {
  id: string;
  name: string;
  size: number;
  added: number;
}
export interface BenchRow {
  video: string;
  variant: string;
  repeat: number;
  waitMs: number; // 解析を始めてから答えが出るまで（端末の時計）
  fileFps: number | null;
  analyzed: number | null; // 解析に回したフレーム
  refined: number | null; // 精密に処理したフレーム（止まったフレームを飛ばした後）
  solved: boolean;
  method: string | null;
  stage: string | null;
  moves: number;
  inferred: number;
  start: number | null;
  end: number | null;
  startUncertain: boolean;
  endUncertain: boolean;
  alg: string;
  error?: string;
  at: number;
  ua: string;
  cores: number;
}
interface BenchQueue {
  jobs: { video: string; variant: string; repeat: number }[];
  next: number;
  stopped?: boolean;
}

const DB = "cubevision-bench";
const QKEY = "cv-bench-queue";
const RKEY = "cv-bench-results";

function db(): Promise<IDBDatabase> {
  return new Promise((ok, ng) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore("videos");
    r.onsuccess = () => ok(r.result);
    r.onerror = () => ng(r.error);
  });
}
async function tx<T>(mode: IDBTransactionMode, f: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const d = await db();
  return new Promise((ok, ng) => {
    const req = f(d.transaction("videos", mode).objectStore("videos"));
    req.onsuccess = () => ok(req.result);
    req.onerror = () => ng(req.error);
  });
}

export async function benchVideos(): Promise<BenchVideo[]> {
  const all = (await tx("readonly", (s) => s.getAll())) as { meta: BenchVideo }[];
  return all.map((x) => x.meta).sort((a, b) => a.added - b.added);
}
export async function addBenchVideo(file: File): Promise<void> {
  const meta: BenchVideo = { id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, name: file.name, size: file.size, added: Date.now() };
  await tx("readwrite", (s) => s.put({ meta, blob: file }, meta.id));
}
export async function removeBenchVideo(id: string): Promise<void> {
  await tx("readwrite", (s) => s.delete(id));
}
async function videoBlob(id: string): Promise<{ meta: BenchVideo; blob: Blob } | undefined> {
  return (await tx("readonly", (s) => s.get(id))) as { meta: BenchVideo; blob: Blob } | undefined;
}

export const benchResults = (): BenchRow[] => JSON.parse(localStorage.getItem(RKEY) ?? "[]");
export const clearBenchResults = () => localStorage.removeItem(RKEY);
const queue = (): BenchQueue | null => JSON.parse(localStorage.getItem(QKEY) ?? "null");
export const benchQueue = queue;

/** 1 行 1 つの設定（"" = 既定。"thin=1&deepms=30" のように URL の ? の後ろの形） */
export function parseVariants(text: string): string[] {
  const v = text
    .split("\n")
    .map((l) => l.replace(/#.*$/, "").trim().replace(/^\?/, ""))
    .filter((l, i, a) => a.indexOf(l) === i);
  return v.length ? v : [""];
}

const urlFor = (variant: string) => `${location.pathname}?bench=run${variant ? `&${variant}` : ""}#bench`;

/** 動画 × 設定 × 回数を順番に並べて、最初の 1 回へ（読み直す） */
export function startBench(videos: string[], variants: string[], repeats: number): void {
  const jobs: BenchQueue["jobs"] = [];
  for (let r = 0; r < repeats; r++) for (const video of videos) for (const variant of variants) jobs.push({ video, variant, repeat: r });
  if (!jobs.length) return;
  localStorage.setItem(QKEY, JSON.stringify({ jobs, next: 0 } satisfies BenchQueue));
  location.assign(urlFor(jobs[0].variant));
}
/** 止めた・途中で落ちた続きから */
export function resumeBench(): void {
  const q = queue();
  if (!q || q.next >= q.jobs.length) return;
  localStorage.setItem(QKEY, JSON.stringify({ ...q, stopped: false }));
  location.assign(urlFor(q.jobs[q.next].variant));
}
export function stopBench(): void {
  const q = queue();
  if (q) localStorage.setItem(QKEY, JSON.stringify({ ...q, stopped: true }));
  location.assign(`${location.pathname}#bench`);
}
export const isBenchRun = () => typeof location !== "undefined" && new URLSearchParams(location.search).get("bench") === "run";

/** ?bench=run で読み込んだとき: 今の 1 回を走らせ、結果を足して次へ（読み直す）。progress は画面に出す */
export async function runBenchStep(progress: (text: string) => void): Promise<void> {
  const q = queue();
  if (!q || q.stopped || q.next >= q.jobs.length) {
    location.replace(`${location.pathname}#bench`);
    return;
  }
  const job = q.jobs[q.next];
  const params = new URLSearchParams(location.search);
  const maxFps = Number(params.get("vmaxfps")) || VIDEO_MAX_FPS;
  const row: BenchRow = {
    video: job.video,
    variant: job.variant,
    repeat: job.repeat,
    waitMs: 0,
    fileFps: null,
    analyzed: null,
    refined: null,
    solved: false,
    method: null,
    stage: null,
    moves: 0,
    inferred: 0,
    start: null,
    end: null,
    startUncertain: true,
    endUncertain: true,
    alg: "",
    at: Date.now(),
    ua: navigator.userAgent,
    cores: navigator.hardwareConcurrency ?? 0,
  };
  try {
    const v = await videoBlob(job.video);
    if (!v) throw new Error("動画が見つかりません（消した？）");
    row.video = v.meta.name;
    progress(`${q.next + 1}/${q.jobs.length}: ${v.meta.name}・${job.variant || "既定"}`);
    // カメラは止めておく（解析と取り合わない）
    controller.stopCamera();
    const t0 = performance.now();
    const run = controller.analyzeVideo(
      v.blob,
      { state: solvedState(), target: solvedState(), maxFps },
      (p) => progress(`${q.next + 1}/${q.jobs.length}: ${v.meta.name}・${job.variant || "既定"}・${Math.round(p * 100)}%`),
      (info, analyzed) => {
        row.fileFps = info.fps;
        row.analyzed = analyzed;
      },
    );
    const r: RefineResult = await run.result;
    row.waitMs = Math.round(performance.now() - t0);
    Object.assign(row, {
      refined: r.decodeInfo?.refined ?? null,
      solved: r.solved,
      method: r.method ?? null,
      stage: r.decodeStage ?? null,
      moves: r.moves.length,
      inferred: r.moves.filter((m) => m.inferred).length,
      start: r.start,
      end: r.end,
      startUncertain: r.startUncertain,
      endUncertain: r.endUncertain,
      alg: r.moves.map((m) => `${MOVE_NAMES[m.move]}${m.inferred ? "?" : ""}`).join(" "),
    });
  } catch (e) {
    row.error = e instanceof Error ? e.message : String(e);
  }
  localStorage.setItem(RKEY, JSON.stringify([...benchResults(), row]));
  const after = queue();
  if (!after || after.stopped) return location.replace(`${location.pathname}#bench`);
  const next = { ...after, next: after.next + 1 };
  localStorage.setItem(QKEY, JSON.stringify(next));
  if (next.next >= next.jobs.length) location.replace(`${location.pathname}#bench`);
  else location.replace(urlFor(next.jobs[next.next].variant));
}

/** 結果を JSON にして共有（iPhone は共有シート → ファイルに保存）か、ダウンロード */
export async function exportBench(): Promise<void> {
  const body = JSON.stringify({ kind: "cubevision-bench", version: 1, exportedAt: new Date().toISOString(), rows: benchResults() }, null, 1);
  const name = `cubevision-bench-${new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19)}.json`;
  const file = new File([body], name, { type: "application/json" });
  if (navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file] });
      return;
    } catch {
      /* 共有をやめた・できない → ダウンロード */
    }
  }
  const a = document.createElement("a");
  a.href = URL.createObjectURL(file);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}
