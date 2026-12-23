// ネイティブ版だけ: カメラの映像を、JS の canvas・video を通さずに iPhone が直接映す場所（.native-cam）を映像に合わせ、Swift に知らせる
// （native/highfps の CameraPreview.swift）。何かの都合で外れても戻るように、CHECK_MS ごとに確かめ直す。止めた後の画面では外す
import { PREVIEW_DELAY_MS, controller } from "../app/controller";
import { HighFps } from "../native/highFps";
import { nativeViewOn } from "../native/nativeCamera";

const CHECK_MS = 250;

/** 枠 W×H いっぱいに切り抜いて映す映像（vw×vh）の置き場所（CSS の px。CameraView の cover と同じ） */
export function coverRect(W: number, H: number, vw: number, vh: number): { left: number; top: number; width: number; height: number } {
  const s = Math.max(W / vw, H / vh);
  return { left: (W - vw * s) / 2, top: (H - vh * s) / 2, width: vw * s, height: vh * s };
}

export function keepNativeView(el: HTMLElement): () => void {
  let shown = false; // 印を出しているか
  let asking = false;
  let ended = false;
  const off = () => {
    if (!shown) return;
    shown = false;
    controller.preview = false;
    el.style.display = "none";
    void HighFps.previewDetach().catch(() => undefined);
  };
  const check = async () => {
    const native = controller.native;
    const video = controller.camera.video;
    const box = el.parentElement;
    if (!native || !nativeViewOn() || !box || !box.clientWidth || !video.videoWidth || controller.liveRest.stopped || document.hidden) return off();
    const r = coverRect(box.clientWidth, box.clientHeight, video.videoWidth, video.videoHeight);
    el.style.display = "block";
    for (const k of ["left", "top", "width", "height"] as const) {
      const v = `${r[k].toFixed(2)}px`;
      if (el.style[k] !== v) el.style[k] = v;
    }
    shown = true;
    if (asking) return;
    asking = true;
    try {
      const a = await HighFps.previewAttach({ width: r.width, height: r.height, turn: native.turn(), delayMs: PREVIEW_DELAY_MS });
      if (a.shown !== undefined) controller.perf.nativeView(a.shown, a.thermal ?? "");
      if (shown) controller.preview = a.ok;
      else if (a.ok) void HighFps.previewDetach().catch(() => undefined);
    } catch {
      controller.preview = false;
    } finally {
      asking = false;
    }
    if (ended) off();
  };
  const timer = window.setInterval(() => void check(), CHECK_MS);
  const unrest = controller.liveRest.onChange((on) => on && off());
  void check();
  return () => {
    ended = true;
    clearInterval(timer);
    unrest();
    off();
  };
}
