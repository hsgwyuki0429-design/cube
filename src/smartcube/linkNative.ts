// ネイティブ版（iOS）: CoreBluetooth でスマートキューブとつなぐ（native/highfps の SmartCubePlugin.swift）。
// WKWebView には Web Bluetooth がないので、Bluetooth の出入りだけ Swift がして、暗号・読み方は JS（moyu.ts・record.ts）。
// Swift は知らせを受けた時刻 h（CACurrentMediaTime() の秒 = ネイティブのカメラの撮影時刻と同じ時計）を添える
import { registerPlugin } from "@capacitor/core";
import { MOYU_NAME_PREFIXES, MOYU_READ, MOYU_SERVICE, MOYU_WRITE } from "./moyu";
import { fromHex, toHex } from "./record";
import type { BleLink } from "./session";

export interface FoundCube {
  id: string;
  name: string;
  rssi: number;
  /** メーカーのデータ（16 進。先頭 2 バイトが会社の番号） */
  manufacturer?: string;
}

interface Handle {
  remove(): Promise<void>;
}
interface SmartCubePlugin {
  scan(o: { prefixes: string[]; seconds: number }): Promise<{ devices: FoundCube[]; state: string }>;
  connect(o: { id: string; service: string; read: string; write: string }): Promise<void>;
  write(o: { hex: string }): Promise<void>;
  disconnect(): Promise<void>;
  addListener(e: "notify", f: (d: { x: string; h: number }) => void): Promise<Handle>;
  addListener(e: "disconnected", f: (d: { reason?: string }) => void): Promise<Handle>;
}

export const SmartCubeNative = registerPlugin<SmartCubePlugin>("SmartCube");

/** 近くの MoYu のキューブを探す（見つかった順。いちばん近いものを先に） */
export async function scanNative(seconds = 4): Promise<FoundCube[]> {
  const r = await SmartCubeNative.scan({ prefixes: MOYU_NAME_PREFIXES, seconds });
  if (r.state !== "poweredOn") throw new Error(r.state === "unauthorized" ? "Bluetooth の使用が許可されていません（設定 → CubeVision → Bluetooth）" : `Bluetooth が使えません（${r.state}）`);
  return [...r.devices].sort((a, b) => b.rssi - a.rssi);
}

export async function nativeLink(dev: FoundCube): Promise<BleLink> {
  const notify: ((b: Uint8Array, t: number, h?: number) => void)[] = [];
  const gone: (() => void)[] = [];
  const hs: Handle[] = [];
  hs.push(
    await SmartCubeNative.addListener("notify", (d) => {
      const t = performance.now();
      const b = fromHex(d.x);
      for (const f of notify) f(b, t, d.h);
    }),
  );
  hs.push(await SmartCubeNative.addListener("disconnected", () => gone.forEach((f) => f())));
  try {
    await SmartCubeNative.connect({ id: dev.id, service: MOYU_SERVICE, read: MOYU_READ, write: MOYU_WRITE });
  } catch (e) {
    for (const h of hs) await h.remove();
    throw e;
  }
  return {
    name: dev.name.trim(),
    manufacturer: dev.manufacturer ? [fromHex(dev.manufacturer)] : [],
    write: (bytes) => SmartCubeNative.write({ hex: toHex(bytes) }),
    onNotify: (f) => void notify.push(f),
    onDisconnect: (f) => void gone.push(f),
    close: async () => {
      await SmartCubeNative.disconnect().catch(() => {});
      for (const h of hs) await h.remove();
    },
  };
}
