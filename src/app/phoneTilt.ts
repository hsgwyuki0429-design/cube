// スマホの傾き: カメラが見下ろす角度（度。0° = 水平・90° = 真下）。ネイティブ版は CoreMotion（TiltPlugin.swift）、ブラウザは許可なしで
// 読める端末だけ（iPhone の Safari は許可の窓が要るので頼まず、値が来ないまま = 合わせる画面を出さない）。使うのは start〜stop の間だけで、ソルブ中は止めておく
import { registerPlugin } from "@capacitor/core";
import { isNative } from "../native/highFps";
import { createStore } from "./store";

interface TiltPlugin {
  start(): Promise<void>;
  stop(): Promise<void>;
  addListener(e: "tilt", f: (d: { z: number }) => void): Promise<{ remove(): Promise<void> }>;
}
const Tilt = registerPlugin<TiltPlugin>("Tilt");

export const tiltStore = createStore<{ down: number | null }>({ down: null });

// 合わせる画面（src/ui/AngleFit.tsx）をこのソルブの前に出した時間（ms）と、そのときの目標・自動で出す設定か。記録に残す（Solve.phoneFit）
export const fitLog = { target: 0, auto: true, ms: 0 };

// up: 端末の画面の向き（背中のカメラの反対）が、どれだけ真上を向いているか（1 = 画面を上にして平ら）
export const downOf = (up: number, facing: "user" | "environment"): number => (Math.asin(Math.max(-1, Math.min(1, facing === "user" ? -up : up))) * 180) / Math.PI;

let stopNow: (() => void) | null = null;

export function startTilt(facing: "user" | "environment"): void {
  stopTilt();
  let on = true;
  const put = (up: number) => on && Number.isFinite(up) && tiltStore.set({ down: downOf(up, facing) });
  if (isNative()) {
    const handle = Tilt.addListener("tilt", (d) => put(-d.z));
    void Tilt.start().catch(() => undefined);
    stopNow = () => {
      void Tilt.stop().catch(() => undefined);
      void handle.then((h) => h.remove()).catch(() => undefined);
    };
  } else {
    const f = (e: DeviceOrientationEvent) => {
      if (e.beta !== null && e.gamma !== null) put(Math.cos((e.beta * Math.PI) / 180) * Math.cos((e.gamma * Math.PI) / 180));
    };
    window.addEventListener("deviceorientation", f);
    stopNow = () => window.removeEventListener("deviceorientation", f);
  }
  const off = stopNow;
  stopNow = () => {
    on = false;
    off();
  };
}

// 最後の値は残す（ソルブの記録に使う）
export function stopTilt(): void {
  stopNow?.();
  stopNow = null;
}
