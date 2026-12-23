// 向きが映像と違う VideoFrame（iPhone の縦持ちなど: src/vision/frameTurn.ts）を、メインスレッドの外で回す（turn.worker.ts）。
// 録画がメインスレッドの canvas に描いていた間は 1 枚 17ms ほどかかり、カメラが 60 → 40 枚/秒に落ちていた。
// 使えない・失敗した・返ってこないときは usable が false になり、録画は前のやり方（canvas）に戻る
import type { TurnReply, TurnRequest } from "./turn.worker";

const STALL_MS = 1500; // 渡したフレームがこれだけ返ってこなければ、使うのをやめる

export interface TurnPort {
  postMessage(m: TurnRequest, transfer: Transferable[]): void;
  onmessage: ((e: MessageEvent<TurnReply>) => void) | null;
  onerror: ((e: ErrorEvent) => void) | null;
  terminate(): void;
}

export class TurnClient {
  note: string | null = null; // 使うのをやめた理由（調査用）
  onFrame: ((frame: VideoFrame) => void) | null = null; // 渡した順に届く（受けた側が閉じる）
  onFail: (() => void) | null = null; // 渡してあったフレームは返ってこない
  private port: TurnPort | null = null;
  private ready = false;
  private next = 0;
  private readonly sent = new Map<number, number>(); // 返ってきていないフレーム → 渡した時刻

  constructor(
    private readonly create: () => TurnPort = () => new Worker(new URL("./turn.worker.ts", import.meta.url), { type: "module" }) as unknown as TurnPort,
    private readonly now: () => number = () => performance.now(),
  ) {}

  get pending(): number {
    return this.sent.size;
  }

  // 使えるか。まだなら起こしておく（読み込みが終わるまでは false）
  usable(): boolean {
    if (this.note) return false;
    if (!this.port) {
      try {
        this.port = this.create();
        this.port.onmessage = (e) => this.receive(e.data);
        this.port.onerror = (e) => this.fail(e.message || "Worker のエラー");
      } catch (e) {
        this.fail(String(e));
        return false;
      }
    }
    const oldest = this.sent.values().next().value;
    if (oldest !== undefined && this.now() - oldest > STALL_MS) this.fail("返ってこない");
    return this.ready && !this.note;
  }

  // 渡せたら true（フレームは Worker のものになる）。渡せなければ閉じて false
  send(frame: VideoFrame, turn: number, width: number, height: number): boolean {
    const id = this.next++;
    try {
      this.port!.postMessage({ id, frame, turn, width, height }, [frame]);
    } catch (e) {
      frame.close();
      this.fail(String(e));
      return false;
    }
    this.sent.set(id, this.now());
    return true;
  }

  // 返ってくる分を捨てる（録画をやめた）
  forget(): void {
    this.sent.clear();
  }

  private receive(m: TurnReply): void {
    if (m.type === "ready") this.ready = true;
    else if (m.type === "error") this.fail(m.message);
    else if (this.sent.delete(m.id) && this.onFrame) this.onFrame(m.frame);
    else m.frame.close();
  }

  private fail(why: string): void {
    if (this.note) return;
    this.note = why;
    console.warn("録画の向き: Worker を使わずに描きます:", why);
    this.port?.terminate();
    this.port = null;
    this.sent.clear();
    this.onFail?.();
  }
}
