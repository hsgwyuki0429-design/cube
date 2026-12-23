// 精密解析の Worker から、処理したフレームごとの当てはめたキューブを本体に送る（受けるのは src/app/fitTapes.ts）。使うのは精密解析がどのみち
// 出しているものだけで、解き方・認識は変えない。送り先は BroadcastChannel（Worker と本体のメッセージの受け口 visionClient.ts を触らないため）
import { packFit } from "../track/shape/fitTape";
import type { LiveFit } from "../track/shape/liveFit";

// 送り先: BroadcastChannel の名前と、この解析の番号
export interface FitsTo {
  channel: string;
  token: number;
}
export interface FitsMessage {
  token: number;
  data: Float64Array; // fitTape.ts の並び
}

const EVERY_MS = 250;

export class FitFeed {
  private rows: number[] = [];
  private posted = 0;
  constructor(
    private readonly post: (m: FitsMessage) => void,
    private readonly token: number,
    private readonly now: () => number = () => performance.now(),
  ) {}

  push(t: number, fit: LiveFit | null): void {
    this.rows.push(...packFit(t, fit));
    if (this.now() - this.posted >= EVERY_MS) this.flush();
  }

  // たまっている分を送る（録画を読み終えたら、手順を探し始める前に呼ぶ）
  flush(): void {
    if (this.rows.length) this.post({ token: this.token, data: Float64Array.from(this.rows) });
    this.rows = [];
    this.posted = this.now();
  }
}
