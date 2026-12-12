// ネイティブ版（Capacitor で包んだ iOS アプリ）だけ: 高い fps（120・240）で撮るカメラ（native/highfps の Swift。docs/native.md）。
// ブラウザ・PWA では isNative() が false で、何もしない。撮った動画は時刻が実際の時間のまま（撮影した fps はそのまま）で、
// 本体の「動画を解析」（controller.analyzeVideo）にそのまま渡せる。写真にも保存する（手元の scripts/fps で比べるため）
import { Capacitor, registerPlugin } from "@capacitor/core";

export interface HighFpsFormat {
  width: number;
  height: number;
  maxFps: number;
}
export interface HighFpsRecording {
  path: string;
  fps: number;
  width: number;
  height: number;
  seconds: number;
  savedToPhotos: boolean;
}
interface HighFpsPlugin {
  formats(): Promise<{ formats: HighFpsFormat[]; device: string; system: string }>;
  record(options: { fps: number; minWidth?: number }): Promise<HighFpsRecording>;
}

const HighFps = registerPlugin<HighFpsPlugin>("HighFps");

export const isNative = (): boolean => Capacitor.isNativePlatform();

export const highFpsFormats = () => HighFps.formats();

/** 撮る画面を出し、止めたら撮った動画を File にして返す（やめたら null） */
export async function recordHighFps(fps: number): Promise<{ file: File; rec: HighFpsRecording } | null> {
  let rec: HighFpsRecording;
  try {
    rec = await HighFps.record({ fps });
  } catch (e) {
    if ((e as { code?: string }).code === "cancelled") return null;
    throw e;
  }
  const res = await fetch(Capacitor.convertFileSrc(rec.path));
  const blob = await res.blob();
  const name = rec.path.split("/").pop() ?? `cubevision-${rec.fps}fps.mov`;
  return { file: new File([blob], name, { type: "video/quicktime" }), rec };
}
