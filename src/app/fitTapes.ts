// 精密解析の Worker が送ってくる、フレームごとの当てはめたキューブ（src/vision/fitFeed.ts）を、解析ごとに持つ。DOM を使わない
import { FitTape } from "../track/shape/fitTape";
import type { FitsMessage, FitsTo } from "../vision/fitFeed";

const CHANNEL = `cubevision-fits-${Math.random().toString(36).slice(2)}`;
let bc: BroadcastChannel | null = null;
let nextToken = 1;
// 直近の 2 つ（解析が終わる前に次のソルブを始めても、前の分を動画と一緒に残せるように）
let tapes: { token: number; tape: FitTape }[] = [];

export const tapeOf = (to: FitsTo | undefined): FitTape | null => tapes.find((x) => x.token === to?.token)?.tape ?? null;

export function onFits(m: FitsMessage): void {
  tapeOf({ channel: CHANNEL, token: m.token })?.push(m.data);
}

/** 新しい解析を始める: 送り先と番号（RefineInput.fitsTo） */
export function beginFits(): FitsTo | undefined {
  if (typeof BroadcastChannel === "undefined") return undefined;
  if (!bc) {
    try {
      bc = new BroadcastChannel(CHANNEL);
      bc.onmessage = (e: MessageEvent<FitsMessage>) => onFits(e.data);
    } catch {
      return undefined;
    }
  }
  const token = nextToken++;
  tapes = [...tapes.slice(-1), { token, tape: new FitTape() }];
  return { channel: CHANNEL, token };
}
