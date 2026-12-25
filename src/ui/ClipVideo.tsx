// ソルブの動画（src/app/clips.ts）を、キューブを真ん中に切り抜いて映し、当てはめたキューブの線を重ねる。
// 「動画と比べる」の上（横持ちは左）の半分（src/ui/ResultScreen.tsx）。
// 再生の時計はこの動画: いま画面に出ているフレームの時刻を now() で返し、3D とタイムラインはそれに合わせる（動画がつかえても、ずれない）
import type { ComponentChildren } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { PlayLog } from "../app/clipLog";
import type { Clip } from "../app/clips";
import { settingsStore } from "../app/settings";
import { accentColor } from "./accent";
import { drawnFrame } from "./clipClock";
import { type ClipCrop, clipCrop, clipPlace } from "./clipCrop";
import { drawFit } from "./fitShow";

const OPEN_WAIT_MS = 6000; // これだけ待っても絵が出なければ、次の動画（なければ開けない）
const EARLY_MS = 300; // 動画がまだあるのに、ソルブの終わりよりこれ以上前で「終わった」なら、続きから流し直す
const AHEAD_MS = 80; // 次のフレームが来ないとき、これより先へは進めない

const LOGGED = ["waiting", "stalled", "ended", "error"];

export interface VideoApi {
  play: (t: number, slow: number) => void; // ソルブの時刻 t から、1/slow の速さで
  seek: (t: number) => void; // 止めて、t の絵に
  now: () => number | null; // 出ているフレームの時刻。null = 動画が使えない
}

interface Props {
  open: (() => Promise<Clip | null>) | null; // null = まだ録画がない
  id: string; // 開く動画が変わったら変える
  from: number; // 切り抜きを決める範囲（ソルブの時刻）
  to: number;
  lines: boolean; // 当てはめたキューブの線を重ねる
  onReady: (a: VideoApi | null, clip: Clip | null) => void;
  onTap?: () => void;
  children?: ComponentChildren; // 動画の絵が出るまで見せるもの
}

export function ClipVideo({ open: openIt, id, from, to, lines, onReady, onTap, children }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const over = useRef<HTMLCanvasElement>(null);
  const [clip, setClip] = useState<Clip | null>(null);
  const [n, setN] = useState(0); // 使う動画（開けなければ次）
  const [state, setState] = useState<"wait" | "ok" | "none">("wait");
  const src = clip?.sources[n];
  const ready = useRef(onReady);
  ready.current = onReady;

  useEffect(() => {
    if (!openIt) return;
    let alive = true;
    let got: Clip | null = null;
    openIt()
      .catch((e) => (console.warn("動画を開けませんでした", e), null))
      .then((c) => {
        if (!alive) return c?.release();
        got = c;
        setClip(c);
        if (!c?.sources.length) setState("none");
      });
    return () => {
      alive = false;
      got?.release();
    };
  }, [id, !openIt]);

  useEffect(() => {
    if (state === "none") ready.current(null, null);
  }, [state]);

  useEffect(() => {
    const v = video.current;
    const el = host.current;
    if (!v || !el || !src || !clip) return;
    const crop: ClipCrop = clipCrop(clip.looks, from, to);
    const framed = "requestVideoFrameCallback" in HTMLVideoElement.prototype; // 出したフレームの時刻が分かる
    let live = true;
    let opened = false;
    let playing = false;
    let slow = 1;
    let shown = from; // 出ているフレームの時刻と、それが出た時
    let shownAt = 0;
    let outAt = 0; // そのフレームの時刻に再生が来た時（知らせが届くのは少し後）
    let last = from; // now() は戻さない（再生中）
    let want: number | null = null; // 送っている間に頼まれた、次に送る時刻

    let log: PlayLog | null = null; // 再生のようす（次の書き出しに入れる）
    const endLog = () => {
      log?.save();
      log = null;
    };
    let resumed = false; // 途中で終わったのを流し直した

    const media = (t: number) => Math.min(Math.max(0, (v.duration || Infinity) - 0.001), Math.max(0, (t + src.t0) / 1000));
    const go = (t: number) => {
      if (v.seeking) want = t;
      else {
        want = null;
        v.currentTime = media(t);
      }
    };
    const now = () => {
      if (!playing) return last;
      if (shownAt) {
        const lead = Math.min(AHEAD_MS, Math.max(0, performance.now() - shownAt)) / slow;
        last = Math.max(last, framed ? shown + lead : v.currentTime * 1000 - src.t0);
      }
      if (v.ended) {
        // 動画はまだあるのに途中で終わったことになったら、続きから 1 回だけ流し直す。そうでなければ、録画がソルブの終わりより短かった
        if (!resumed && last < to - EARLY_MS && v.duration * 1000 - src.t0 > last + EARLY_MS) {
          resumed = true;
          shownAt = 0;
          go(last);
        } else if (!v.seeking) last = Math.max(last, to);
      }
      return last;
    };
    const onFrame = (at: number, m: VideoFrameCallbackMetadata) => {
      if (!live) return;
      shown = m.mediaTime * 1000 - src.t0;
      outAt = m.presentationTime || at;
      // 送り終わる前の古いフレームは時計に使わない
      if (playing && !v.seeking && want === null) {
        shownAt = Math.max(at, m.expectedDisplayTime || at);
        log?.frame(shown, shownAt);
      }
      v.requestVideoFrameCallback(onFrame);
    };
    if (framed) v.requestVideoFrameCallback(onFrame);
    const onSeeked = () => {
      if (want !== null) go(want);
      else if (playing) {
        if (!framed) shownAt = performance.now();
        void v.play().catch(() => undefined);
      }
    };
    v.addEventListener("seeked", onSeeked);
    const onEvent = (e: Event) => log?.event(e.type);
    for (const n of LOGGED) v.addEventListener(n, onEvent);

    const api: VideoApi = {
      play: (t, s) => {
        playing = true;
        slow = s;
        resumed = false;
        endLog();
        log = new PlayLog({ fps: src.fps, duration: v.duration, end: (to + src.t0) / 1000, slow: s });
        last = t;
        shownAt = 0;
        v.playbackRate = 1 / s;
        go(t); // 送り終わったら再生（onSeeked）
      },
      seek: (t) => {
        playing = false;
        endLog();
        last = t;
        v.pause();
        go(t);
      },
      now,
    };

    // 絵が出たら使える。iPhone は一度も再生していない video を送っても絵を出さないので、音なしで一度だけ再生して止める
    const open = () => {
      if (!live || opened) return;
      opened = true;
      clearTimeout(limit);
      setState("ok");
      ready.current(api, clip);
    };
    const prime = () => {
      void v.play().then(() => {
        v.pause();
        open();
      }, open);
    };
    const fail = () => {
      if (!live || opened) return;
      live = false;
      clearTimeout(limit);
      if (n + 1 < clip.sources.length) setN(n + 1);
      else setState("none");
    };
    const limit = window.setTimeout(fail, OPEN_WAIT_MS);
    v.addEventListener("loadeddata", prime, { once: true });
    v.addEventListener("error", fail);
    v.load();

    let raf = 0;
    let sized = "";
    let drawn = "";
    const tick = () => {
      raf = requestAnimationFrame(tick);
      if (!v.videoWidth || !el.clientWidth) return;
      const p = clipPlace(crop, now(), el.clientWidth, el.clientHeight, v.videoWidth, v.videoHeight);
      const size = `${p.w.toFixed(1)}px ${p.h.toFixed(1)}px`;
      if (size !== sized) {
        sized = size;
        v.style.width = `${p.w}px`;
        v.style.height = `${p.h}px`;
      }
      v.style.transform = `translate(${p.x.toFixed(1)}px, ${p.y.toFixed(1)}px)`;
      const c = over.current;
      if (!c || !opened) return;
      // 再生中は動画の絵もここに描き、線と同じ 1 枚にする: video の絵とキャンバスは別々に画面へ出るので、重ねただけでは線が 1〜2 画面ずれる。
      // 止めている間は下の video の絵に線だけを重ねる
      const paint = framed && playing && shownAt > 0 && !v.seeking && !v.ended;
      const at = framed ? shown : now(); // 出ているフレームの時刻（絵が動かない間は描き直さない）
      const key = `${at} ${paint} ${size} ${v.style.transform} ${el.clientWidth} ${el.clientHeight}`;
      if (key === drawn) return;
      drawn = key;
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      c.width = Math.round(el.clientWidth * dpr);
      c.height = Math.round(el.clientHeight * dpr);
      const ctx = c.getContext("2d")!;
      ctx.scale(dpr, dpr);
      const fit = clip.fits?.at(paint ? drawnFrame(shown, performance.now() - outAt, slow, src.fps, AHEAD_MS) : at);
      if (fit) drawFit(ctx, fit, ([x, y]) => [p.x + (x / fit.width) * p.w, p.y + (y / fit.height) * p.h], accentColor(settingsStore.get().accent));
      if (paint) {
        // 絵は線の後ろに（drawFit は隠れる線を消すので、先に描くと絵まで抜ける）
        ctx.globalCompositeOperation = "destination-over";
        ctx.drawImage(v, p.x, p.y, p.w, p.h);
      }
    };
    raf = requestAnimationFrame(tick);
    return () => {
      live = false;
      clearTimeout(limit);
      cancelAnimationFrame(raf);
      v.removeEventListener("loadeddata", prime);
      v.removeEventListener("error", fail);
      v.removeEventListener("seeked", onSeeked);
      for (const n of LOGGED) v.removeEventListener(n, onEvent);
      endLog();
      v.pause();
      // 復号の材料をすぐ返す（iPhone は video の数に限りがある）
      v.removeAttribute("src");
      v.load();
    };
  }, [src?.url]);

  return (
    <div class="rs-video" onClick={onTap}>
      <div class="rs-video-view" ref={host}>
        {src && <video key={src.url} ref={video} src={src.url} muted playsInline preload="auto" />}
        {lines && <canvas ref={over} aria-hidden="true" />}
        {state !== "ok" && children}
        {state === "none" && !children && <p>この動画は開けませんでした</p>}
        {state === "ok" && <span class="rs-tag">実際{src?.fps ? `　${src.fps}fps` : ""}</span>}
      </div>
    </div>
  );
}
