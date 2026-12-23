// 録画に足すフレームの向きを直す Worker（src/vision/turnClient.ts から）。届いた順に、映像の向きに回して描き、VideoFrame にして返す
import { drawTurned } from "./frameTurn";

export interface TurnRequest {
  id: number;
  frame: VideoFrame;
  turn: number; // 時計回りの 90° の数（0 = 回さない）
  width: number;
  height: number;
}
export type TurnReply = { type: "ready" } | { type: "frame"; id: number; frame: VideoFrame } | { type: "error"; message: string };

const post = (m: TurnReply, transfer: Transferable[] = []) => (self as unknown as Worker).postMessage(m, transfer);
let canvas: OffscreenCanvas | null = null;
let ctx: OffscreenCanvasRenderingContext2D | null = null;

self.onmessage = (e: MessageEvent<TurnRequest>) => {
  const { id, frame, turn, width, height } = e.data;
  try {
    if (!canvas || canvas.width !== width || canvas.height !== height) {
      canvas = new OffscreenCanvas(width, height);
      ctx = canvas.getContext("2d");
    }
    drawTurned(ctx!, frame, width, height, turn);
    const out = new VideoFrame(canvas, { timestamp: frame.timestamp });
    post({ type: "frame", id, frame: out }, [out]);
  } catch (err) {
    post({ type: "error", message: String(err) });
  } finally {
    frame.close();
  }
};
post({ type: "ready" });
