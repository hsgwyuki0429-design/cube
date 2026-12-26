// 全部 Swift の 240fps で読む（ネイティブのカメラの既定。?nativeread=0 で録画を読む形に。佑樹さんの方針 2026-12-19）: ネイティブのカメラ（src/native/nativeCamera.ts）の全フレームを Swift が
// マーカー検出とキューブ当てはめに通し（native/highfps の NativeReader.swift）、ここで cvframe://localhost/reads?after=通し番号 から受け取る。
// 受け取った読みは本体（controller）が精密解析の Worker に渡す（stream-native → Refiner.fromNative）。書き方は src/track/shape/latticeWire.ts。
// 時刻は撮影時刻（ホストの時計の ms）。アプリの時間軸には offsetMs を足す: 描いた時刻 − 撮影時刻 のいちばん小さい値（描くまでの遅れが
// いちばん短いフレーム。書き出しのネイティブの録画と同じ合わせ方: src/ui/bundleExport.ts の nativeOf）
import { STICKERS, designOf, markerScale } from "../aruco/design";
import { placementNow, placementPaused } from "../aruco/placed";
import { HighFps, type NativeReadStats, isNative } from "./highFps";
import { decodeLat, turnLat } from "../track/shape/latticeWire";
import type { NativeStream } from "./nativeCamera";

const QUADS_KEY = "cv-latquads";
/** 見えた通りの 3D を、答えの手順を読めたマーカーに合わせて作るか（RefineInput.answerMotion。?answermotion=0 で前の形） */
export const answerMotionOn = (): boolean => typeof location === "undefined" || new URLSearchParams(location.search).get("answermotion") !== "0";
/** ID の読めない四角も渡したキューブ当てはめを見えた通りの 3D に使う（案1。?latquads=1・0 か端末の cv-latquads の "1"・"0"）: RefineInput.latticeQuads。
 * 既定はオフ。前の形の 3D（?answermotion=0）のときだけ、Swift の読み（native）で既定でオン: readStart の quads で Swift が 2 つ目の当てはめ（四角あり）を回して送る */
export const latticeQuadsOn = (native = false): boolean => {
  const q = typeof location === "undefined" ? null : new URLSearchParams(location.search).get("latquads");
  if (q !== null) return q === "1";
  try {
    const v = localStorage.getItem(QUADS_KEY);
    if (v === "1" || v === "0") return v === "1";
  } catch {
    // 端末に覚えられないときは既定
  }
  return native && !answerMotionOn();
};
/** 精密解析を Swift の読みだけで解くか（いつもオン。?nativeread=0 で録画を読む形に）。設定の切り替えは 2026-12-23 に消し、端末に残った値（cv-nativeread）は見ない */
export const nativeReadOn = (): boolean => {
  const q = typeof location === "undefined" ? null : new URLSearchParams(location.search).get("nativeread");
  return q === null || q === "1";
};

/**
 * Swift で全部読むソルブでも JS の録画を撮るか（既定は撮らない: iPhone が 240fps の録画を撮っているので、同じ映像を 2 回圧縮することになる）。
 * ?jsrec=1 で撮る（読みが 0.5 秒より長く途切れたとき録画で解き直せる）。設定の切り替えは 2026-12-23 に消し、端末に残った値（cv-jsrec）は見ない
 */
export const jsRecOn = (): boolean => (typeof location === "undefined" ? null : new URLSearchParams(location.search).get("jsrec")) === "1";

const LIVE_KEY = "cv-nativelive";
/**
 * ライブの読み方（設定の「ライブの読み方」。端末に覚える）: off = 今までの JS（Web 版の既定）・thin = Swift の読みを間引いて（?nativelive=1 だけ。
 * 設定からは 2026-12-23 に消し、端末に残った "1" は選んでいないのと同じ）・
 * team = Swift の読みを全部使い、8 本の追跡の多数決で決める（?nativelive=team。src/track/liveTeam.ts）・
 * blend = 精密解析の前向きの途中の状態を出し、見失ったときだけ 8 本の多数決（?nativelive=blend。src/ui/liveBlend.ts。ネイティブ版の既定。2026-12-25）
 */
export type NativeLiveMode = "off" | "thin" | "team" | "blend";
const liveModeOf = (v: string | null): NativeLiveMode => (v === "team" || v === "blend" ? v : v === "1" ? "thin" : "off");
export const nativeLiveMode = (): NativeLiveMode => {
  const q = typeof location === "undefined" ? null : new URLSearchParams(location.search).get("nativelive");
  if (q !== null) return liveModeOf(q);
  const unset = isNative() ? "blend" : "off";
  try {
    const v = localStorage.getItem(LIVE_KEY);
    return v === null || v === "1" ? unset : liveModeOf(v);
  } catch {
    return unset;
  }
};
export const nativeLiveOn = (): boolean => nativeLiveMode() !== "off";
/** 8 本の多数決を動かすか */
export const nativeLiveTeam = (): boolean => nativeLiveMode() === "team" || nativeLiveMode() === "blend";
export const setNativeLiveMode = (mode: Exclude<NativeLiveMode, "thin">): void => {
  try {
    localStorage.setItem(LIVE_KEY, mode === "off" ? "0" : mode);
  } catch {
    /* 覚えられなくても次に URL で */
  }
};

const DELAY_KEY = "cv-livedelay";
/** 計測中のライブの 3D を遅らせて流す長さ（ms。?livedelay=・設定「ライブの 3D の遅れ」。0 = 遅らせない: src/ui/liveDelay.ts）。
 * 選んでいなければ、精密解析の途中を出すとき（blend）だけ 300。swift: Swift が読むカメラが動いているか（前面カメラなど、Swift が読まないなら遅らせても良くならない） */
export const liveDelayMs = (swift = true): number => {
  const of = (v: string | null): number => Math.min(2000, Math.max(0, Number(v) || 0));
  const q = typeof location === "undefined" ? null : new URLSearchParams(location.search).get("livedelay");
  if (q !== null) return of(q);
  const unset = swift && nativeLiveMode() === "blend" ? 300 : 0;
  try {
    const v = localStorage.getItem(DELAY_KEY);
    return v === null ? unset : of(v);
  } catch {
    return unset;
  }
};
export const setLiveDelayMs = (ms: number): void => {
  try {
    localStorage.setItem(DELAY_KEY, String(ms));
  } catch {
    /* 覚えられなくても次に URL で */
  }
};

/** ライブに入れる Swift の読みの間隔（ms。?nativelivegap=。既定 15 = 60 枚/秒ほど: src/track/shape/nativeLive.ts） */
export const nativeLiveGap = (): number => {
  const q = typeof location === "undefined" ? null : new URLSearchParams(location.search).get("nativelivegap");
  return q !== null && Number.isFinite(Number(q)) ? Number(q) : 15;
};

export interface NativeReads {
  /** readStart の答え（焦点距離・画角・縦にした大きさ・fps） */
  info: { focal: number; fov: number; width: number; height: number; fps: number };
  /** 届いた読みを受け取る（受け取る側ごとに別の配列: 渡して使えなくしてよい）。戻り値で受け取りをやめる */
  subscribe(fn: (d: Float64Array) => void): () => void;
  /** 問い合わせの間隔（ms。ふだんは 50）。映像に当てはめを重ねて描く間だけ短くする */
  setPoll(ms?: number): void;
  /** 撮影時刻（ms）→ アプリの時間軸に足す値 */
  offsetMs(): number;
  /** 今の時点までに読んだ分を受け取り切る（読みかけが追いつくのを少し待ってから、届かなくなるまで問い合わせる） */
  flush(): Promise<void>;
  /** 読むのをやめ、読みかけを読み終えて残りを受け取る。Swift の様子を返す */
  stop(): Promise<NativeReadStats | null>;
  stats(): { fetches: number; empty: number; failed: number; bytes: number; last: number };
}

const POLL_MS = 50;
const FLUSH_WAIT_MS = 60;
const OFFSET_SPAN_MS = 5000;
// 時刻のずれは、描いたフレームの時刻の組がこれだけの長さにわたってそろってから決める（描き始めは遅れが大きい）
const CLOCK_READY_MS = 500;
const CLOCK_WAIT_MS = 5000;

// 撮影時刻をアプリの時間軸に直せるようになるまで待つ。カメラを始めた直後はまだ 1 枚も描いていない。直せないまま読みを渡すと、
// 時刻が端末の起動からの長さ（はるか先）になり、その後の読みが全部「もう済んだ時刻」になる
async function clockReady(ns: NativeStream): Promise<boolean> {
  const t0 = performance.now();
  for (;;) {
    const c = ns.clock();
    if (c.length > 1 && c[c.length - 1].at - c[0].at >= CLOCK_READY_MS) return true;
    if (performance.now() - t0 > CLOCK_WAIT_MS) return false;
    await new Promise((r) => setTimeout(r, 50));
  }
}

export async function startNativeReads(ns: NativeStream): Promise<NativeReads | null> {
  if (!(await clockReady(ns))) {
    console.warn("Swift の読みを始められませんでした: カメラの映像が届いていません");
    return null;
  }
  let info: NativeReads["info"];
  try {
    const design = designOf(STICKERS.arucoDesign);
    const scale = markerScale(design);
    const placement = placementNow();
    info = await HighFps.readStart({ ...(latticeQuadsOn(true) ? { quads: true } : {}), ...(scale !== 1 ? { markerScale: scale, blueBody: true } : {}), ...(design.bare ? { bare: design.bare, ...(placementPaused() ? { learn: true } : {}) } : {}), ...(placement ? { placement } : {}) });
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
  const subs = new Set<(d: Float64Array) => void>();
  let offset: number | undefined;
  let running = true;
  let pollMs = POLL_MS;
  // 問い合わせは 1 本ずつ（同じ通し番号を 2 回受け取らない）
  let busy: Promise<boolean> | null = null;
  const fetchOnce = async (): Promise<boolean> => {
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
    // Swift の読みはいつも縦持ちの向き。横持ちなら映像（nativeCamera.ts の描き方）と同じ向きに回す
    const d = turnLat(new Float64Array(buf), ns.turn() - 1);
    let k = 0;
    for (const fn of subs) fn(k++ === subs.size - 1 ? d : d.slice());
    return true;
  };
  const once = (): Promise<boolean> => {
    if (busy) return busy;
    busy = fetchOnce().finally(() => (busy = null));
    return busy;
  };
  const drainAll = async () => {
    for (let k = 0; k < 40; k++) {
      try {
        if (!(await once())) break;
      } catch {
        failed++;
        break;
      }
    }
  };
  const loop = (async () => {
    while (running) {
      try {
        await once();
      } catch {
        failed++;
      }
      if (running) await new Promise((r) => setTimeout(r, pollMs));
    }
  })();
  return {
    info,
    subscribe(fn) {
      subs.add(fn);
      return () => subs.delete(fn);
    },
    setPoll(ms = POLL_MS) {
      pollMs = ms;
    },
    offsetMs() {
      if (offset !== undefined) return offset;
      let best = Infinity;
      const c = ns.clock(performance.now() - OFFSET_SPAN_MS);
      for (const x of c) best = Math.min(best, x.at - x.pts * 1000);
      // 描いたフレームがまだない（ありえないが）: 決まるまで 0
      if (!Number.isFinite(best)) return 0;
      // カメラを始めてすぐは描くのが遅く、ずれを大きく見る: 組が十分な長さにそろうまでは決めずに毎回求め直す
      if (c[c.length - 1].at - c[0].at >= OFFSET_SPAN_MS * 0.9) offset = best;
      return best;
    },
    async flush() {
      await new Promise((r) => setTimeout(r, FLUSH_WAIT_MS));
      await drainAll();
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
      await drainAll();
      subs.clear();
      return stats;
    },
    stats: () => ({ fetches, empty, failed, bytes, last }),
  };
}

/** 計測中（from〜to。アプリの時間軸の ms）の読みの様子: 枚数/秒・フレームの間の最大（抜け）・撮ってから届くまで。ライブの読み方を変えて比べる用
 * （カメラの間ずっと読むライブの試しでは、Swift の stats はソルブ 1 回分にならないので出ない） */
export interface ReadsSummary {
  frames: number;
  perSec: number;
  maxGapMs: number;
  gaps: number; // 12ms（240fps の 3 枚分）より長い間の数
  lagMs: { p50: number; p90: number; max: number };
}
export function readsSummary(data: readonly Float64Array[], arrived: readonly number[], offsetMs: number, from: number, to: number): ReadsSummary | null {
  const ts: number[] = [];
  const lags: number[] = [];
  data.forEach((d, i) => {
    for (const { t } of decodeLat(d, offsetMs)) {
      if (t < from || t > to) continue;
      ts.push(t);
      lags.push(arrived[i] - t);
    }
  });
  if (ts.length < 2) return null;
  const gaps = ts.slice(1).map((t, i) => t - ts[i]);
  lags.sort((a, b) => a - b);
  const q = (p: number) => Math.round(lags[Math.min(lags.length - 1, Math.floor(lags.length * p))]);
  return {
    frames: ts.length,
    perSec: Math.round((ts.length * 1000) / Math.max(1, to - from)),
    maxGapMs: Math.round(gaps.reduce((a, b) => Math.max(a, b), 0)),
    gaps: gaps.filter((g) => g > 12).length,
    lagMs: { p50: q(0.5), p90: q(0.9), max: q(1) },
  };
}

/** 受け取った読みを貯めるもの（精密解析の 1 回分: 渡すまで取っておく・書き出し用に全部持つ） */
export class ReadsCollector {
  private pending: Float64Array[] = [];
  readonly all: Float64Array[] = [];
  readonly arrived: number[] = []; // all が届いた時刻（performance.now の ms）
  readonly off: () => void;
  constructor(reads: NativeReads, keep: boolean) {
    this.off = reads.subscribe((d) => {
      this.pending.push(d);
      if (!keep) return;
      this.all.push(d.slice());
      this.arrived.push(performance.now());
    });
  }
  /** 貯まった分をつないで返す（なければ null） */
  take(): Float64Array | null {
    if (!this.pending.length) return null;
    const len = this.pending.reduce((s, d) => s + d.length, 0);
    const out = new Float64Array(len);
    let k = 0;
    for (const d of this.pending.splice(0)) {
      out.set(d, k);
      k += d.length;
    }
    return out;
  }
}
