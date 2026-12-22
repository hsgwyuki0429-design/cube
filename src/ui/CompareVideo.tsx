// 「動画と比べる」の上（横持ちは左）の半分: 実際のソルブの動画（src/app/clips.ts）を、キューブを真ん中に切り抜いて映す。
// 再生の時計はこの動画: いま画面に出ているフレームの時刻を now() で返し、3D とタイムラインはそれに合わせる（動画がつかえても、ずれない）
import { useEffect, useRef, useState } from "preact/hooks";
import { type Clip, openClip } from "../app/clips";
import { type ClipCrop, clipCrop, clipPlace } from "./clipCrop";

const OPEN_WAIT_MS = 6000; // これだけ待っても絵が出なければ、次の動画（なければ開けない）
const AHEAD_MS = 80; // 次のフレームが来ないとき、これより先へは進めない

export interface VideoApi {
  play: (t: number, slow: number) => void; // ソルブの時刻 t から、1/slow の速さで
  seek: (t: number) => void; // 止めて、t の絵に
  now: () => number | null; // 出ているフレームの時刻。null = 動画が使えない
}


export function CompareVideo({ id, from, to, onReady, onTap }: { id: string; from: number; to: number; onReady: (a: VideoApi | null) => void; onTap: () => void }) {
  const host = useRef<HTMLDivElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const [clip, setClip] = useState<Clip | null>(null);
  const [n, setN] = useState(0); // 使う動画（開けなければ次）
  const [state, setState] = useState<"wait" | "ok" | "none">("wait");
  const src = clip?.sources[n];
  const ready = useRef(onReady);
  ready.current = onReady;

  useEffect(() => {
    let alive = true;
    let got: Clip | null = null;
    openClip(id)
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
  }, [id]);

  useEffect(() => {
    if (state === "none") ready.current(null);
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
    let last = from; // now() は戻さない（再生中）
    let want: number | null = null; // 送っている間に頼まれた、次に送る時刻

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
      if (v.ended) last = Math.max(last, to); // 録画がソルブの終わりより短かった
      return last;
    };
    const onFrame = (at: number, m: VideoFrameCallbackMetadata) => {
      if (!live) return;
      shown = m.mediaTime * 1000 - src.t0;
      // 送り終わる前の古いフレームは時計に使わない
      if (playing && !v.seeking && want === null) shownAt = Math.max(at, m.expectedDisplayTime || at);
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

    const api: VideoApi = {
      play: (t, s) => {
        playing = true;
        slow = s;
        last = t;
        shownAt = 0;
        v.playbackRate = 1 / s;
        go(t); // 送り終わったら再生（onSeeked）
      },
      seek: (t) => {
        playing = false;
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
      ready.current(api);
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
    };
    raf = requestAnimationFrame(tick);
    return () => {
      live = false;
      clearTimeout(limit);
      cancelAnimationFrame(raf);
      v.removeEventListener("loadeddata", prime);
      v.removeEventListener("error", fail);
      v.removeEventListener("seeked", onSeeked);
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
        {state === "none" && <p>この動画は開けませんでした</p>}
        {state === "ok" && <span class="rs-tag">実際{src?.fps ? `　${src.fps}fps` : ""}</span>}
      </div>
    </div>
  );
}
