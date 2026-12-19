// 全部 Swift の 240fps で読む（?nativeread=1。佑樹さんの方針 2026-12-19）: ネイティブのカメラ（src/native/nativeCamera.ts）の全フレームを Swift が
// マーカー検出とキューブ当てはめに通し（native/highfps の NativeReader.swift）、ここで cvframe://localhost/reads?after=通し番号 から受け取る。
// 受け取った読みは本体（controller）が精密解析の Worker に渡す（stream-native → Refiner.fromNative）。書き方は src/track/shape/latticeWire.ts。
// 時刻は撮影時刻（ホストの時計の ms）。アプリの時間軸には offsetMs を足す: 描いた時刻 − 撮影時刻 のいちばん小さい値（描くまでの遅れが
// いちばん短いフレーム。書き出しのネイティブの録画と同じ合わせ方: src/ui/bundleExport.ts の nativeOf）
import { HighFps, type NativeReadStats } from "./highFps";
import type { NativeStream } from "./nativeCamera";

const READ_KEY = "cv-nativeread";
/** 設定の「Swift で全部読む」（端末に覚える。既定はオフ）か ?nativeread=1（?nativeread=0 で外す） */
export const nativeReadOn = (): boolean => {
  const q = typeof location === "undefined" ? null : new URLSearchParams(location.search).get("nativeread");
  if (q !== null) return q === "1";
  try {
    return localStorage.getItem(READ_KEY) === "1";
  } catch {
    return false;
  }
};
export const setNativeReadOn = (on: boolean): void => {
  try {
    localStorage.setItem(READ_KEY, on ? "1" : "0");
  } catch {
    /* 覚えられなくても次に URL で */
  }
};

export interface NativeReads {
  /** readStart の答え（焦点距離・画角・縦にした大きさ・fps） */
  info: { focal: number; fov: number; width: number; height: number; fps: number };
  /** 届いてまだ渡していない読み（つないだもの。なければ null） */
  take(): Float64Array | null;
  /** 撮影時刻（ms）→ アプリの時間軸に足す値 */
  offsetMs(): number;
  /** 読むのをやめ、読みかけを読み終えて残りを受け取る（take で取れる）。Swift の様子を返す */
  stop(): Promise<NativeReadStats | null>;
  /** 受け取った読み全部（keep のときだけ。書き出し用） */
  kept(): Float64Array[];
  stats(): { fetches: number; empty: number; failed: number; bytes: number; last: number };
}

const POLL_MS = 100;
const OFFSET_SPAN_MS = 5000;

export async function startNativeReads(ns: NativeStream, keep: boolean): Promise<NativeReads | null> {
  let info: NativeReads["info"];
  try {
    info = await HighFps.readStart({});
  } catch (e) {
    console.warn("Swift の読みを始められませんでした", e);
    return null;
  }
  let last = -1;
  let fetches = 0;
  let empty = 0;
  let failed = 0;
  let bytes = 0;
  let n = 0;
  const pending: Float64Array[] = [];
  const all: Float64Array[] = [];
  let offset: number | undefined;
  let running = true;
  // 1 回問い合わせる（届いたら true）
  const once = async (): Promise<boolean> => {
    fetches++;
    const res = await fetch(`${ns.base}/reads?after=${last}&n=${++n}`);
    if (res.status === 204) {
      empty++;
      return false;
    }
    const buf = await res.arrayBuffer();
    const seq = Number(res.headers.get("X-Seq"));
    if (!buf.byteLength || !Number.isFinite(seq)) return false;
    last = seq;
    bytes += buf.byteLength;
    const d = new Float64Array(buf);
    pending.push(d);
    if (keep) all.push(d.slice());
    return true;
  };
  const loop = (async () => {
    while (running) {
      try {
        await once();
      } catch {
        failed++;
      }
      if (running) await new Promise((r) => setTimeout(r, POLL_MS));
    }
  })();
  return {
    info,
    take() {
      if (!pending.length) return null;
      const len = pending.reduce((s, d) => s + d.length, 0);
      const out = new Float64Array(len);
      let k = 0;
      for (const d of pending.splice(0)) {
        out.set(d, k);
        k += d.length;
      }
      return out;
    },
    offsetMs() {
      if (offset !== undefined) return offset;
      let best = Infinity;
      const now = performance.now();
      for (const c of ns.clock(now - OFFSET_SPAN_MS)) best = Math.min(best, c.at - c.pts * 1000);
      // 描いたフレームがまだない（ありえないが）: 0 のまま渡すとアプリの時間軸から大きく外れるので、決まるまで待たずに今の差を使う
      if (!Number.isFinite(best)) return 0;
      offset = best;
      return offset;
    },
    async stop() {
      let stats: NativeReadStats | null = null;
      try {
        const r = await HighFps.readStop();
        stats = "read" in r ? (r as NativeReadStats) : null;
      } catch (e) {
        console.warn("Swift の読みを止められませんでした", e);
      }
      running = false;
      await loop;
      // 読み終えた残り（届かなくなるまで）
      for (let k = 0; k < 20; k++) {
        try {
          if (!(await once())) break;
        } catch {
          failed++;
          break;
        }
      }
      return stats;
    },
    kept: () => all,
    stats: () => ({ fetches, empty, failed, bytes, last }),
  };
}
