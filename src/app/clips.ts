// ソルブの動画（src/ui/ClipVideo.tsx で映す）: 止めた後の待ちの間は撮ったばかりの録画（capClip）、リザルト画面の「動画と比べる」では
// 端末に残した直近の分（keepClip・openClip）。送信はしない。
// - 残すのは新しい方から KEEP 本。ネイティブ版は 240fps の録画（Swift が消えない場所に置く: HighFps.keepFile）、それと JS の 60fps の録画があれば
//   MP4 にして IndexedDB に（240fps が開けないときの控え。Web 版はこれだけ）
// - 時刻: ソルブの時刻（記録の moves と同じ、計測開始からの ms）+ t0 = 動画の時刻（ms）。動画ごとに持つ
// - 切り抜き: 計測中にライブが見た面の外枠から、キューブの真ん中と大きさ（映像に対する割合）を残す
import { Capacitor } from "@capacitor/core";
import { HighFps, isNative } from "../native/highFps";
import { applyH } from "../vision/homography";
import { FitTape } from "../track/shape/fitTape";
import { muxRecording } from "../vision/mp4Mux";
import { type SolveRecording, controller } from "./controller";
import { tapeOf } from "./fitTapes";
import { createStore } from "./store";

export const KEEP = 10;
const LOOK_EVERY_MS = 60; // 切り抜きの点の間隔
const LOOK_KEEP_MS = 200000;

/** キューブを囲む四角 [時刻, 真ん中の x, y（映像の幅・高さに対する 0〜1）, 大きい方の辺（映像の幅に対する割合）] */
export type Look = [number, number, number, number];

interface ClipMeta {
  id: string; // 記録の番号（Solve.id）
  at: number;
  looks: Look[]; // 時刻はソルブの時刻
  native?: { name: string; t0: number; fps: number };
  rec?: { t0: number };
  fits?: Float32Array; // フレームごとの当てはめたキューブ（src/track/shape/fitTape.ts。時刻はソルブの時刻）
}
export interface ClipSource {
  url: string;
  t0: number;
  fps: number | null; // null = ふつうの録画（60fps まで）
}
export interface Clip {
  looks: Look[];
  sources: ClipSource[]; // 見せたい順（開けなければ次）
  fits: FitTape | null; // 重ねる線
  release: () => void;
}

// 残してある記録の番号（リザルト画面がボタンを出すか決める）
export const clipStore = createStore<{ ids: string[] }>({ ids: [] });
// 録画がそろったソルブの番号（止めた後の画面が capClip で開く）
export const recordedStore = createStore<{ id: string }>({ id: "" });
controller.onRecording = (cap) => recordedStore.set({ id: cap.live?.solveId ?? "" });
// 比べる画面を開いている（下のバーを隠す）
export const compareStore = createStore<{ on: boolean }>({ on: false });

// ---- 端末に置く ----

let opened: Promise<IDBDatabase> | null = null;
const db = () =>
  (opened ??= new Promise((ok, ng) => {
    const r = indexedDB.open("cubevision-clips", 1);
    r.onupgradeneeded = () => {
      r.result.createObjectStore("meta", { keyPath: "id" });
      r.result.createObjectStore("video"); // 番号 → MP4 の Blob
    };
    r.onsuccess = () => ok(r.result);
    r.onerror = () => {
      opened = null;
      ng(r.error);
    };
  }));
async function read<T>(store: "meta" | "video", f: (s: IDBObjectStore) => IDBRequest): Promise<T> {
  const d = await db();
  return new Promise((ok, ng) => {
    const q = f(d.transaction(store).objectStore(store));
    q.onsuccess = () => ok(q.result as T);
    q.onerror = () => ng(q.error);
  });
}
async function write(f: (meta: IDBObjectStore, video: IDBObjectStore) => void): Promise<void> {
  const d = await db();
  return new Promise((ok, ng) => {
    const t = d.transaction(["meta", "video"], "readwrite");
    t.oncomplete = () => ok();
    t.onerror = t.onabort = () => ng(t.error);
    f(t.objectStore("meta"), t.objectStore("video"));
  });
}

const newestFirst = async () => (await read<ClipMeta[]>("meta", (s) => s.getAll())).sort((a, b) => b.at - a.at);

// 新しい方から KEEP 本だけにする（drop: 消した記録）
async function prune(drop?: string): Promise<void> {
  const all = await newestFirst();
  const keep = all.filter((m) => m.id !== drop).slice(0, KEEP);
  const gone = all.filter((m) => !keep.includes(m));
  if (gone.length)
    await write((meta, video) => {
      for (const m of gone) {
        meta.delete(m.id);
        video.delete(m.id);
      }
    });
  if (isNative()) await HighFps.pruneKept({ keep: keep.flatMap((m) => (m.native ? [m.native.name] : [])) });
  clipStore.set({ ids: keep.map((m) => m.id) });
}

export async function loadClips(): Promise<void> {
  try {
    clipStore.set({ ids: (await newestFirst()).map((m) => m.id) });
  } catch (e) {
    console.warn("残した動画を読めませんでした", e);
  }
}

// ---- 切り抜きの点（計測の間、ライブのフレームから） ----

let looks: Look[] = [];
controller.onFrameResult((m) => {
  if (!m.faces.length || !m.width || !m.height) return;
  const last = looks[looks.length - 1];
  if (last && m.t - last[0] < LOOK_EVERY_MS) return;
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const f of m.faces)
    for (const [u, v] of [[0, 0], [3, 0], [3, 3], [0, 3]]) {
      const [x, y] = applyH(f.H, u, v);
      x0 = Math.min(x0, x);
      x1 = Math.max(x1, x);
      y0 = Math.min(y0, y);
      y1 = Math.max(y1, y);
    }
  const size = Math.max(x1 - x0, y1 - y0) / m.width;
  if (!(size > 0)) return;
  looks.push([m.t, (x0 + x1) / 2 / m.width, (y0 + y1) / 2 / m.height, size]);
  if (looks[0][0] < m.t - LOOK_KEEP_MS * 1.2) looks = looks.filter((l) => l[0] >= m.t - LOOK_KEEP_MS);
});

// ---- 残す・出す ----

/** from（performance.now の時間軸）からの切り抜きの点を、ソルブの時刻で */
export const looksFrom = (from: number, zero: number): Look[] => looks.filter((l) => l[0] >= from).map(([t, x, y, s]) => [Math.round(t - zero), +x.toFixed(4), +y.toFixed(4), +s.toFixed(4)]);

// 240fps の録画の置き場所と、動画の時刻への合わせ
async function nativeOf(cap: SolveRecording, zero: number): Promise<{ path: string; t0: number; fps: number } | null> {
  const native = await cap.native;
  if (!native?.rec.path || native.rec.recorded === false) return null;
  // アプリの時刻 = 撮影時刻 + offset。精密解析が使った Swift の読みと同じ合わせ方（なければ、描くまでの遅れがいちばん短いフレームから）
  const offset = cap.nativeReads?.offsetMs ?? native.clock.reduce((a, c) => Math.min(a, c.at - c.pts * 1000), Infinity);
  return Number.isFinite(offset) ? { path: native.rec.path, t0: zero - (native.rec.first * 1000 + offset), fps: Math.round(native.rec.fps) } : null;
}

// JS の録画を MP4 に
function mp4Of(cap: SolveRecording, zero: number): { mp4: Blob; t0: number } | null {
  if (!cap.recording.chunks.length) return null;
  const m = muxRecording(cap.recording);
  return { mp4: new Blob(m.parts as BlobPart[], { type: "video/mp4" }), t0: zero - m.timeOriginUs / 1000 };
}

/** 精密解析が終わったソルブの動画を残す。zero: 記録の時刻 0（計測開始。performance.now の時間軸の ms） */
export async function keepClip(cap: SolveRecording | null, id: string, zero: number): Promise<void> {
  if (!cap || cap.live?.solveId !== id) return;
  try {
    const meta: ClipMeta = { id, at: Date.now(), looks: looksFrom(cap.input.from, zero) };
    const fits = tapeOf(cap.input.fitsTo)?.from(zero).cut(-1000, cap.live.endT - zero + 1000);
    if (fits?.length) meta.fits = fits;
    const native = await nativeOf(cap, zero);
    if (native) {
      const name = `${id}.mov`;
      try {
        await HighFps.keepFile({ path: native.path, name });
        meta.native = { name, t0: native.t0, fps: native.fps };
      } catch (e) {
        console.warn("240fps の動画を残せませんでした", e);
      }
    }
    const rec = mp4Of(cap, zero);
    const mp4 = rec?.mp4;
    if (rec) meta.rec = { t0: rec.t0 };
    if (!meta.native && !meta.rec) return;
    await write((ms, video) => {
      ms.put(meta);
      if (mp4) video.put(mp4, id);
    });
    await prune();
  } catch (e) {
    console.warn("ソルブの動画を残せませんでした", e);
  }
}

export function dropClip(id: string): void {
  if (clipStore.get().ids.includes(id)) void prune(id).catch((e) => console.warn("動画を消せませんでした", e));
}

/** 止めたばかりの録画（解析が終わる前。controller.lastRecording）。240fps があればそれだけ */
export async function capClip(id: string): Promise<Clip | null> {
  const cap = controller.lastRecording;
  if (!cap?.live || cap.live.solveId !== id) return null;
  const zero = cap.live.startT;
  const clip = { looks: looksFrom(cap.input.from, zero), fits: tapeOf(cap.input.fitsTo)?.from(zero) ?? null };
  const native = await nativeOf(cap, zero);
  if (native) return { ...clip, sources: [{ url: Capacitor.convertFileSrc(native.path), t0: native.t0, fps: native.fps }], release: () => undefined };
  const rec = mp4Of(cap, zero);
  if (!rec) return null;
  const url = URL.createObjectURL(rec.mp4);
  return { ...clip, sources: [{ url, t0: rec.t0, fps: null }], release: () => URL.revokeObjectURL(url) };
}

export async function openClip(id: string): Promise<Clip | null> {
  const meta = await read<ClipMeta | undefined>("meta", (s) => s.get(id));
  if (!meta) return null;
  const sources: ClipSource[] = [];
  if (meta.native) {
    // 置き場所の絶対パスはアプリを入れ直すと変わるので、名前から毎回聞く
    const { path } = await HighFps.keptFile({ name: meta.native.name }).catch(() => ({ path: "" }));
    if (path) sources.push({ url: Capacitor.convertFileSrc(path), t0: meta.native.t0, fps: meta.native.fps });
  }
  let blobUrl = "";
  if (meta.rec) {
    const blob = await read<Blob | undefined>("video", (s) => s.get(id));
    if (blob) {
      blobUrl = URL.createObjectURL(blob);
      sources.push({ url: blobUrl, t0: meta.rec.t0, fps: null });
    }
  }
  return { looks: meta.looks, sources, fits: meta.fits ? new FitTape([meta.fits]) : null, release: () => blobUrl && URL.revokeObjectURL(blobUrl) };
}
