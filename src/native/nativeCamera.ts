// ネイティブ版だけ: ネイティブがカメラを持つ「つなぎ」（docs/native.md の「つなぎ」・2026-12-12 佑樹さんが選んだ）。
// iOS では WebView の getUserMedia とネイティブの AVCaptureSession が同じカメラを同時に使えない。そこでネイティブが背面カメラを高い fps（既定 240）で
// 動かし、タイマーの録画をネイティブで HEVC に書く（native/highfps の FrameServer.swift の NativeCamera）。アプリ（JS）には、いちばん新しいフレームを
// cvframe://localhost（だめなら 127.0.0.1 の HTTP: pickFrameBase）から受け取って canvas に縦にして描き、canvas.captureStream() を今までのカメラ（Camera.attach）に渡す。ライブ・JS の録画・精密解析は今のまま
// この映像で動く（60fps まで）。ネイティブの録画は書き出しに添える（src/ui/bundleExport.ts）。
// 向き: フレームはいつもセンサーの向き（横）。端末の持ち方に合わせて 90° ずつ回して描く（deviceTurn。横持ちにすると映像も横長になる）
// 時刻: フレームを描いたときの performance.now と、そのフレームの撮影時刻（ホストの時計の秒）の組を残す（clock）。手元でネイティブの録画をアプリの
// 時間軸に合わせるのに使う（描くまでの遅れの分だけずれる: いちばん小さい差がいちばん近い）
import { HighFps, type NativeLens, type NativeRecording, fetchFrame, isNative, pickFrameBase } from "./highFps";

export interface ClockSample {
  /** 撮影時刻（ホストの時計の秒） */
  pts: number;
  /** 描いた時刻（performance.now、ms） */
  at: number;
}

export interface NativeStream {
  stream: MediaStream;
  /** フレームの受け口（cvframe://localhost か 127.0.0.1 の HTTP）。Swift の読みも同じ所から（/reads） */
  base: string;
  fps: number;
  /** レンズと倍率（書き出しに残す） */
  lens?: NativeLens;
  stop(): void;
  /** 今、フレームを時計回りに何回（× 90°）回して描いているか（縦持ちは 1） */
  turn(): number;
  /** 撮る・渡す・読む量（PACES）。light: 映像は iPhone が直接映しているので、JS へは少なく渡す（JS の録画の控えの分だけ）。
   * motion: 四角ありの当てはめ（3D 再生の材料）も要るか */
  setPace(pace: CameraPace, light?: boolean, motion?: boolean): void;
  /** 今（performance.now）のホストの時計（撮影時刻と同じ軸の ms）。まだ合わせていなければ null */
  hostNow(): number | null;
  /** 渡したフレームの数・受け取りにかかった時間など */
  stats(): { pulled: number; empty: number; failed: number; fetchMs: number };
  /** 時刻の組（直近 MAX_CLOCK 個） */
  clock(from?: number): ClockSample[];
  /** 時刻 at（performance.now、ms）に canvas にあったフレームの撮影時刻（秒。まだなければ null） */
  ptsAt(at: number): number | null;
}

/**
 * カメラの働き方: full = 全部（240fps で撮って読む。スキャンとインスペクション〜止めた後の受け取りまで）・ready = 記録を取っていない間
 * （スクランブル中など。ライブが使うのは 60 枚/秒ほどなので 120fps で足りる）・idle = リザルト画面を止めて見ている間（ライブが追えるだけ）・
 * rest = ライブが休んでいる間（解析の待ち・リザルトの再生。読まない）。見ていない映像のために 240fps で撮って読み続けると、
 * iPhone が熱くなって再生も次のソルブも遅くなる（→ history の「画面のラグ」）
 */
export type CameraPace = "full" | "ready" | "idle" | "rest";
const PACES: Record<CameraPace, { cam: number; pull: number; read: boolean }> = {
  full: { cam: Infinity, pull: Infinity, read: true },
  ready: { cam: 120, pull: Infinity, read: true },
  idle: { cam: 60, pull: 60, read: true },
  rest: { cam: 30, pull: 5, read: false },
};

// 映像を iPhone が直接映している間に JS へ渡す fps（JS の録画の控え・映像の下に敷く予備の絵）
const LIGHT_PULL = 30;

const NATIVE_VIEW_KEY = "cv-nativeview";
/** カメラの映像を iPhone が直接映す（CameraPreview.swift。既定はオン。?nativeview=0 か設定で、JS を通した今までの映像） */
export const nativeViewOn = (): boolean => {
  const q = typeof location === "undefined" ? null : new URLSearchParams(location.search).get("nativeview");
  if (q !== null) return q !== "0";
  try {
    return localStorage.getItem(NATIVE_VIEW_KEY) !== "0";
  } catch {
    return true;
  }
};
export const setNativeViewOn = (on: boolean): void => {
  try {
    localStorage.setItem(NATIVE_VIEW_KEY, on ? "1" : "0");
  } catch {
    /* 覚えられなくても次に URL で */
  }
};

const MAX_CLOCK = 20000;

const NATIVE_KEY = "cv-nativecam";
/** 設定の「ネイティブのカメラを使う」（端末に覚える。既定はオン） */
export const nativeCamOn = (): boolean => {
  try {
    return localStorage.getItem(NATIVE_KEY) !== "0";
  } catch {
    return true;
  }
};
export const setNativeCamOn = (on: boolean): void => {
  try {
    localStorage.setItem(NATIVE_KEY, on ? "1" : "0");
  } catch {
    /* 覚えられなくても今回は効く */
  }
};

/** ネイティブ版の背面カメラでは既定でネイティブのカメラ。設定でオフ・?nativecam=0 なら今までの WebView のカメラ */
export function useNativeCamera(facing: string | undefined): boolean {
  if (!isNative() || facing === "user" || !nativeCamOn()) return false;
  if (typeof location !== "undefined" && new URLSearchParams(location.search).get("nativecam") === "0") return false;
  return true;
}

const LOCK_KEY = "cv-camlock";
/**
 * カメラの固定（ネイティブのカメラだけ。既定はしない）: シャッターの分母（1000 = 1/1000 秒）。0 = しない。設定の「カメラの固定」で端末に覚える。
 * ?camlock=2000 で上書き（試す用）。固定するときはピントと色合い（ホワイトバランス）も止める（FrameServer.swift の lock）
 */
export const camLockDenom = (): number => {
  const q = typeof location === "undefined" ? null : new URLSearchParams(location.search).get("camlock");
  if (q !== null && Number.isFinite(Number(q))) return Math.max(0, Number(q));
  try {
    return Math.max(0, Number(localStorage.getItem(LOCK_KEY) ?? 0) || 0);
  } catch {
    return 0;
  }
};
export const setCamLockDenom = (n: number): void => {
  try {
    localStorage.setItem(LOCK_KEY, String(n));
  } catch {
    /* 覚えられなくても今回は効く */
  }
};

export const nativeCamFps = (): number => {
  const q = typeof location === "undefined" ? null : new URLSearchParams(location.search).get("nativefps");
  const n = Number(q);
  return q && Number.isFinite(n) && n > 0 ? n : 240;
};

/** JS へ渡す fps の上限（canvas に描く回数）。?nativepull= で変えられる */
const pullFps = (): number => {
  const q = typeof location === "undefined" ? null : new URLSearchParams(location.search).get("nativepull");
  const n = Number(q);
  return q && Number.isFinite(n) && n > 0 ? n : 60;
};

/**
 * 背面カメラのフレームを、画面で正しい向きにするのに時計回りに何回（× 90°）回すか。センサーの向きは、端末の上を左にした横持ち
 * （window.orientation が 90）でそのまま正しい。縦持ち（0）は 1・上を右にした横持ち（−90）は 2・逆さの縦持ち（180）は 3
 */
export const turnOf = (orientation: number): number => (((1 - Math.round(orientation / 90)) % 4) + 4) % 4;
const deviceTurn = (): number => turnOf(typeof window.orientation === "number" ? window.orientation : (screen.orientation?.angle ?? 0));

/** zoom: 倍率（設定の「カメラの倍率」。0.5・1・2） */
export async function startNativeStream(zoom = 1): Promise<NativeStream> {
  // カメラを持つ前に受け口を確かめる。どれもだめなら投げて、呼んだ側が WebView のカメラに戻る（controller.startCamera）
  const pick = await pickFrameBase();
  const base = pick.base;
  if (!base) throw new Error(`フレームの受け口がありません: ${pick.tries.map((t) => `${t.base} ${t.error ?? t.status}`).join("・")}`);
  const lock = camLockDenom();
  const cam = await HighFps.camStart({ fps: nativeCamFps(), zoom, ...(lock > 0 ? { lockShutter: 1 / lock, lockFocus: true, lockWb: true } : {}) });
  const canvas = document.createElement("canvas");
  let turn = -1;
  // 持ち方が変わったら、映像の縦横も入れ替える
  const fit = () => {
    const q = deviceTurn();
    if (q === turn) return;
    turn = q;
    const [w, h] = q % 2 ? [cam.height, cam.width] : [cam.width, cam.height];
    if (canvas.width !== w) canvas.width = w;
    if (canvas.height !== h) canvas.height = h;
  };
  fit();
  const ctx = canvas.getContext("2d", { alpha: false })!;
  const stream = canvas.captureStream();
  const clock: ClockSample[] = [];
  let running = true;
  let last = -1;
  let pulled = 0;
  let empty = 0;
  let failed = 0;
  let fetchSum = 0;
  const full = 1000 / pullFps();
  let minGap = full;
  let pace: CameraPace = "full";
  let withMotion = true;
  // performance.now − ホストの時計（ms）。答えに付いてくる時刻との差のいちばん小さいもの（受け取りの遅れがいちばん短い）
  let hostOffset = Infinity;
  let lastDraw = 0;
  const loop = async () => {
    while (running) {
      const wait = lastDraw + minGap - performance.now();
      if (wait > 1) {
        // 長く待つときは細かく分ける（休みが解けたらすぐ戻る）
        await new Promise((r) => setTimeout(r, Math.min(wait, 40)));
        continue;
      }
      if (!running) break;
      const a = performance.now();
      let res: Response;
      try {
        res = await fetchFrame(base, last);
      } catch {
        failed++;
        await new Promise((r) => setTimeout(r, 50));
        continue;
      }
      if (res.status === 204) {
        empty++;
        await new Promise((r) => setTimeout(r, 2));
        continue;
      }
      const host = Number(res.headers.get("X-Now")) * 1000;
      if (host > 0) hostOffset = Math.min(hostOffset, performance.now() - host);
      const buf = await res.arrayBuffer();
      fetchSum += performance.now() - a;
      const w = Number(res.headers.get("X-Width"));
      const h = Number(res.headers.get("X-Height"));
      const pts = Number(res.headers.get("X-Pts"));
      last = Number(res.headers.get("X-Seq"));
      if (!running) break;
      try {
        const vf = new VideoFrame(buf, { format: "NV12", codedWidth: w, codedHeight: h, timestamp: Math.round(pts * 1e6) });
        fit();
        if (turn === 0) ctx.setTransform(1, 0, 0, 1, 0, 0);
        else if (turn === 1) ctx.setTransform(0, 1, -1, 0, canvas.width, 0);
        else if (turn === 2) ctx.setTransform(-1, 0, 0, -1, canvas.width, canvas.height);
        else ctx.setTransform(0, -1, 1, 0, 0, canvas.height);
        ctx.drawImage(vf, 0, 0, w, h);
        vf.close();
      } catch {
        failed++;
        continue;
      }
      lastDraw = performance.now();
      pulled++;
      clock.push({ pts, at: lastDraw });
      if (clock.length > MAX_CLOCK) clock.splice(0, clock.length - MAX_CLOCK);
    }
  };
  void loop();
  return {
    stream,
    base,
    turn: () => turn,
    fps: cam.fps,
    lens: cam.lens,
    stop() {
      running = false;
      stream.getTracks().forEach((t) => t.stop());
      void HighFps.camStop().catch(() => undefined);
    },
    hostNow: () => (Number.isFinite(hostOffset) ? performance.now() - hostOffset : null),
    setPace(p, light = false, motion = true) {
      if (!running) return;
      const { cam: want, pull, read } = PACES[p];
      minGap = Math.max(full, 1000 / (light ? Math.min(pull, LIGHT_PULL) : pull));
      if (p === pace && motion === withMotion) return;
      pace = p;
      withMotion = motion;
      void HighFps.camPace({ fps: Math.min(cam.fps, want), read, motion }).catch((e) => console.warn("カメラの速さを変えられませんでした", e));
    },
    stats: () => ({ pulled, empty, failed, fetchMs: pulled ? Math.round((fetchSum / pulled) * 10) / 10 : 0 }),
    clock: (from = -Infinity) => clock.filter((c) => c.at >= from),
    ptsAt: (at) => clock.findLast((c) => c.at <= at)?.pts ?? null,
  };
}

let recTurn = 1; // 録画を始めたときの回し方（フレームはセンサーの向きのまま書くので、書き出しに添えて手元で回す）
/** タイマーの録画（ネイティブ）。turn: 見るときに時計回りに何回（× 90°）回すか。失敗しても本体は止めない（JS の録画はいつも通り） */
export async function nativeRecStart(turn: number): Promise<boolean> {
  try {
    await HighFps.recStart({ turn });
    recTurn = turn;
    return true;
  } catch (e) {
    console.warn("ネイティブの録画を始められませんでした", e);
    return false;
  }
}

export async function nativeRecStop(): Promise<NativeRecording | null> {
  try {
    const r = await HighFps.recStop();
    return "first" in r ? { ...(r as NativeRecording), turn: recTurn } : null;
  } catch (e) {
    console.warn("ネイティブの録画を止められませんでした", e);
    return null;
  }
}

/** 使い終わったネイティブの録画（一時ファイル）を消す */
export function discardNative(path: string): void {
  void HighFps.removeFile({ path }).catch(() => undefined);
}
