// Web Bluetooth でスマートキューブとつなぐ（Chrome・Edge・iPhone の Bluefy など。iOS の Safari・WKWebView にはない → ネイティブ版は linkNative.ts）
import { MOYU_NAME_PREFIXES, MOYU_READ, MOYU_SERVICE, MOYU_WRITE } from "./moyu";
import type { BleLink } from "./session";

interface Char extends EventTarget {
  value?: DataView;
  startNotifications(): Promise<unknown>;
  writeValue(b: BufferSource): Promise<void>;
}
interface Dev extends EventTarget {
  name?: string;
  watchAdvertisements?(o?: { signal?: AbortSignal }): Promise<void>;
  gatt?: {
    connected: boolean;
    connect(): Promise<{ getPrimaryService(s: string): Promise<{ getCharacteristic(c: string): Promise<Char> }> }>;
    disconnect(): void;
  };
}
interface Bt {
  requestDevice(o: unknown): Promise<Dev>;
}
const bt = (): Bt | undefined => (typeof navigator !== "undefined" ? (navigator as unknown as { bluetooth?: Bt }).bluetooth : undefined);

export const webBluetoothAvailable = () => !!bt();

// メーカーのデータは、申し出た会社の番号の分しか渡されない。MoYu は WCU のアプリに結びつけるとアカウントの番号の上位、結びつけていなければ 0（csTimer）
const CICS = [0, ...Array.from({ length: 255 }, (_, i) => (i + 1) << 8)];

export async function webLink(): Promise<BleLink> {
  const b = bt();
  if (!b) throw new Error("このブラウザは Bluetooth に対応していません");
  const dev = await b.requestDevice({
    filters: MOYU_NAME_PREFIXES.map((namePrefix) => ({ namePrefix })),
    optionalServices: [MOYU_SERVICE],
    optionalManufacturerData: CICS,
  });
  const manufacturer = await advertisement(dev, 2500);
  const server = await dev.gatt!.connect();
  const svc = await server.getPrimaryService(MOYU_SERVICE);
  const rd = await svc.getCharacteristic(MOYU_READ);
  const wr = await svc.getCharacteristic(MOYU_WRITE);
  const notify: ((b: Uint8Array, t: number) => void)[] = [];
  rd.addEventListener("characteristicvaluechanged", () => {
    const t = performance.now();
    const v = rd.value;
    if (!v) return;
    const bytes = new Uint8Array(v.buffer.slice(v.byteOffset, v.byteOffset + v.byteLength));
    for (const f of notify) f(bytes, t);
  });
  await rd.startNotifications();
  return {
    name: (dev.name ?? "").trim(),
    manufacturer,
    write: (bytes) => wr.writeValue(bytes as BufferSource),
    onNotify: (f) => void notify.push(f),
    onDisconnect: (f) => dev.addEventListener("gattserverdisconnected", f),
    close: async () => dev.gatt?.disconnect(),
  };
}

// 広告を少しだけ待って、メーカーのデータ（MAC が入っている）を読む。読めなくても名前から MAC の候補を作れる
async function advertisement(dev: Dev, ms: number): Promise<Uint8Array[]> {
  if (typeof dev.watchAdvertisements !== "function") return [];
  const out: Uint8Array[] = [];
  const ac = new AbortController();
  const on = (e: Event) => {
    const md = (e as unknown as { manufacturerData?: Map<number, DataView> }).manufacturerData;
    if (!md) return;
    for (const [id, v] of md) {
      const b = new Uint8Array(2 + v.byteLength);
      b[0] = id & 255;
      b[1] = id >> 8;
      b.set(new Uint8Array(v.buffer, v.byteOffset, v.byteLength), 2);
      out.push(b);
    }
    if (out.length) ac.abort();
  };
  dev.addEventListener("advertisementreceived", on);
  try {
    await dev.watchAdvertisements({ signal: ac.signal });
    await new Promise<void>((res) => {
      const t = setTimeout(res, ms);
      ac.signal.addEventListener("abort", () => {
        clearTimeout(t);
        res();
      });
    });
  } catch {
    // 広告を見られないブラウザ
  } finally {
    ac.abort();
    dev.removeEventListener("advertisementreceived", on);
  }
  return out;
}
