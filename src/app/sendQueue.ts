// 自動で送る（設定の「自動で送る」・src/ui/autoSend.ts）の決まり: どのソルブを送るか・送る順番・失敗したときの送り直し。
// DOM もネイティブも知らない（置き場所と送り方は外から渡す: tests/sendQueue.test.ts）
import type { SolveSummary } from "./solveSummary";

export type AutoSend = "off" | "odd" | "all";

const SLOW_MS = 10000; // 止めてから結果まで、これより長ければおかしい（目標は 3 秒ほど）

/** おかしいソルブの理由（空 = ふつう） */
export function oddWhy(s: Pick<SolveSummary, "analysis" | "stage" | "waitMs" | "retried" | "error">): string[] {
  const why: string[] = [];
  if (s.stage === "deep" || s.stage === "deep-tried") why.push("深い解き直し");
  if (s.error) why.push("解析の失敗");
  else if (s.analysis === "failed") why.push("速報値のまま");
  else if (s.analysis === "partial") why.push("一部推定");
  if (s.retried) why.push("解析のやり直し");
  if ((s.waitMs ?? 0) >= SLOW_MS) why.push(`待ち ${Math.round(s.waitMs! / 1000)} 秒`);
  return why;
}

export interface SendItem {
  id: string; // 記録の番号
  at: number;
  why: string[];
  name: string; // 録画の MP4 の名前
  mp4: Blob;
  movName?: string; // ネイティブの録画の名前（本体は「動画と比べる」のために残したファイル: src/app/clips.ts）
  lastTry?: number;
}

export interface SendStore {
  all(): Promise<SendItem[]>;
  put(item: SendItem): Promise<void>;
  remove(id: string): Promise<void>;
}

export const QUEUE_KEEP = 5; // 待たせておく本数（1 本 20MB ほど。多ければ古い方から捨てる）

export class SendQueue {
  private running = false;
  private store: SendStore;
  private send: (item: SendItem) => Promise<void>;
  private quiet: () => boolean; // いま送り始めてよいか（計測中・スクランブル中はだめ）
  private changed: (waiting: number, error?: string) => void;
  // 引数に private を付ける書き方は使わない（scripts/real/triage.mjs が Node で型を消すだけで読む）
  constructor(store: SendStore, send: (item: SendItem) => Promise<void>, quiet: () => boolean, changed: (waiting: number, error?: string) => void = () => {}) {
    this.store = store;
    this.send = send;
    this.quiet = quiet;
    this.changed = changed;
  }

  async add(item: SendItem): Promise<void> {
    await this.store.put(item);
    const all = (await this.store.all()).sort((a, b) => b.at - a.at);
    for (const old of all.slice(QUEUE_KEEP)) await this.store.remove(old.id);
    this.changed(Math.min(all.length, QUEUE_KEEP));
  }

  /** 待っているものを 1 本ずつ送る。1 本でも失敗したらそこでやめ、次に呼ばれたときに送り直す（失敗したものは後回し） */
  async run(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      while (this.quiet()) {
        const all = await this.store.all();
        const next = all.sort((a, b) => (a.lastTry ?? 0) - (b.lastTry ?? 0) || a.at - b.at)[0];
        if (!next) return;
        try {
          await this.send(next);
        } catch (e) {
          await this.store.put({ ...next, lastTry: Date.now() });
          this.changed(all.length, e instanceof Error ? e.message : String(e));
          return;
        }
        await this.store.remove(next.id);
        this.changed(all.length - 1);
      }
    } finally {
      this.running = false;
    }
  }
}
