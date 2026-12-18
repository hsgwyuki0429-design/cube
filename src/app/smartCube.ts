// スマートキューブ（MoYu。開発用: 動画の「精密解析を通らない正解」を取る）とのつながりを 1 つ持つ。設定画面の「スマートキューブ」から使う。
// つないでいる間、受けたパケットをすべて記録（src/smartcube/record.ts）し、開発用の「書き出す」にそのソルブの範囲を入れる（bundleExport.ts）。
// 認識・追跡・タイマーには何も渡さない（つないでもアプリの動きは変わらない）。しくみと届いたらやることは docs/native.md の「スマートキューブ」
import { isNative } from "../native/highFps";
import { nativeLink, scanNative } from "../smartcube/linkNative";
import { webBluetoothAvailable, webLink } from "../smartcube/linkWeb";
import { type SmartCubeLog, sliceLog } from "../smartcube/record";
import { MoyuSession } from "../smartcube/session";
import { MOVE_NAMES } from "../cube/model";
import { createStore } from "./store";

export type CubeLinkStatus = "unsupported" | "disconnected" | "connecting" | "connected";

export interface SmartCubeInfo {
  status: CubeLinkStatus;
  name: string;
  battery: number | null;
  moves: number;
  /** 直近の手（センター基準の表記） */
  recent: string[];
  message: string | null;
  /** 抜け（取り戻せなかった数） */
  lost: number;
}

const supported = () => isNative() || webBluetoothAvailable();

export const smartCubeStore = createStore<SmartCubeInfo>({ status: supported() ? "disconnected" : "unsupported", name: "", battery: null, moves: 0, recent: [], message: null, lost: 0 });

let session: MoyuSession | null = null;
/** 前につないでいた記録（切れても書き出せるように残す。次につなぐと替わる） */
let lastLog: SmartCubeLog | null = null;
const MAX_PACKETS = 200_000; // 向きの知らせが続いても 10MB ほどで止める（古いものから捨てる）

export async function connectSmartCube(): Promise<void> {
  if (smartCubeStore.get().status === "connecting") return;
  smartCubeStore.set({ status: "connecting", message: isNative() ? "近くのキューブを探しています…（キューブを回して起こしてください）" : null, moves: 0, recent: [], lost: 0, battery: null });
  try {
    let link: Awaited<ReturnType<typeof webLink>>;
    if (isNative()) {
      const found = await scanNative(4);
      if (!found.length) throw new Error("キューブが見つかりません。キューブを回して起こし、WCU などほかのアプリを閉じてからやり直してください");
      smartCubeStore.set({ message: `${found[0].name} につないでいます…` });
      link = await nativeLink(found[0]);
    } else {
      link = await webLink();
    }
    const s = new MoyuSession(link, {
      onMove: (m, d) => {
        const names = m.moves.map((i) => MOVE_NAMES[i]);
        smartCubeStore.set((x) => ({ moves: d.moves.length, recent: [...x.recent, ...names].slice(-12), lost: d.gaps.filter((g) => g.lost).length }));
        trim(s.log);
      },
      onInfo: (d) => {
        smartCubeStore.set({ battery: d.battery ?? null });
        trim(s.log);
      },
      onDisconnect: () => {
        if (session === s) session = null;
        smartCubeStore.set({ status: "disconnected", message: "切れました（記録は書き出せます）" });
      },
    });
    session = s;
    lastLog = s.log;
    smartCubeStore.set({ name: link.name, message: "キューブの鍵を確かめています…" });
    await s.start();
    const d = s.decoder!.out;
    smartCubeStore.set({ status: "connected", battery: d.battery ?? null, message: `${d.info?.name ?? link.name}（形 ${s.log.format}・MAC ${s.log.mac}）` });
  } catch (e) {
    const s = session;
    session = null;
    await s?.close().catch(() => {});
    smartCubeStore.set({ status: supported() ? "disconnected" : "unsupported", message: (e as Error).message });
  }
}

export async function disconnectSmartCube(): Promise<void> {
  const s = session;
  session = null;
  await s?.close().catch(() => {});
  smartCubeStore.set({ status: "disconnected", message: null });
}

function trim(log: SmartCubeLog): void {
  if (log.packets.length > MAX_PACKETS) log.packets.splice(0, log.packets.length - MAX_PACKETS);
}

/** 書き出し用: [from, to] の記録（なければ null） */
export function smartCubeLogBetween(from: number, to: number): SmartCubeLog | null {
  const log = session?.log ?? lastLog;
  if (!log || !log.packets.some((p) => p.t >= from && p.t <= to)) return null;
  return sliceLog(log, from, to);
}

/** 今の記録全体（設定画面の「記録を書き出す」） */
export const smartCubeLog = (): SmartCubeLog | null => session?.log ?? lastLog;
