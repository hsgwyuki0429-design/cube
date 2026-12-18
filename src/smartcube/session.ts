// スマートキューブとつないでいる間の流れ（Bluetooth そのものは link: Web Bluetooth か iOS のネイティブ。src/smartcube/link*.ts）。
//   1. MAC の候補ごとに、名前の問い合わせ（0xA1）をその鍵で送る（害のない形: probePacket）。返事の名前が読めた鍵と形の版に決める。
//      V11 は 2 回送らないと黙っていることがある（CubeDesk）ので 2 周する
//   2. 状態（0xA3）を問い合わせて通し番号を合わせる。電池（0xA4）を 60 秒ごと
//   3. 手の知らせを MoyuDecoder に流す。抜けたら履歴を取り寄せ（0xA8）、500ms で届かなければ状態から数え直す
// 受けた・送ったパケットはすべて記録（record.ts）に残す。キューブの状態をこちらから書き換える問い合わせ（0xA2）は送らない
import { type MoyuCipher, type MoyuVersion, Op, command, historyCommand, macCandidates, macFromManufacturer, moyuCipher, probePacket } from "./moyu";
import { type Decoded, MoyuDecoder, type SmartCubeLog, newLog, toHex } from "./record";
import type { SmartMove } from "./tracker";

/** Bluetooth の 1 本のつながり（つないで、知らせを受け始めた後のもの） */
export interface BleLink {
  name: string;
  /** 広告のメーカーのデータ（先頭 2 バイトが会社の番号）。読めなければ空 */
  manufacturer: Uint8Array[];
  write(bytes: Uint8Array): Promise<void>;
  /** 知らせ: bytes・JS が受けた時刻（performance.now）・ネイティブが受けた時刻（秒。ネイティブ版だけ） */
  onNotify(fn: (bytes: Uint8Array, t: number, h?: number) => void): void;
  onDisconnect(fn: () => void): void;
  close(): Promise<void>;
}

export interface SessionEvents {
  onMove?(m: SmartMove, decoded: Decoded): void;
  onInfo?(decoded: Decoded): void;
  onDisconnect?(): void;
}

const PAUSE_MS = 350;
const HISTORY_WAIT_MS = 500;
const POWER_EVERY_MS = 60000;

export class MoyuSession {
  readonly log: SmartCubeLog;
  decoder: MoyuDecoder | null = null;
  private recoverTimer: ReturnType<typeof setTimeout> | null = null;
  private powerTimer: ReturnType<typeof setInterval> | null = null;
  private closed = false;
  private waiters: ((d: MoyuDecoder) => void)[] = [];
  private candidates: MoyuCipher[];

  constructor(
    readonly link: BleLink,
    readonly events: SessionEvents = {},
    now = () => performance.now(),
  ) {
    const advertised = [...new Set(link.manufacturer.flatMap(macFromManufacturer))];
    this.now = now;
    this.log = newLog(link.name, advertised, now());
    this.candidates = macCandidates(link.name, advertised).map(moyuCipher);
    link.onNotify((b, t, h) => this.receive(b, t, h));
    link.onDisconnect(() => {
      this.note("切れた");
      this.stop();
      events.onDisconnect?.();
    });
  }
  private readonly now: () => number;

  note(text: string): void {
    this.log.notes.push({ t: this.now(), text });
  }

  private async send(enc: Uint8Array): Promise<void> {
    this.log.packets.push({ t: this.now(), d: "tx", x: toHex(enc) });
    await this.link.write(enc);
  }

  private async cmd(raw: Uint8Array): Promise<void> {
    if (!this.decoder) throw new Error("鍵がまだ決まっていない");
    await this.send(this.decoder.cipher.encrypt(raw));
  }

  private receive(bytes: Uint8Array, t: number, h?: number): void {
    this.log.packets.push(h !== undefined ? { t, h, d: "rx", x: toHex(bytes) } : { t, d: "rx", x: toHex(bytes) });
    if (!this.decoder) {
      this.identify(bytes);
      return;
    }
    const r = this.decoder.push(bytes, t);
    for (const m of r.moves) this.events.onMove?.(m, this.decoder.out);
    if (r.packet && !r.moves.length) this.events.onInfo?.(this.decoder.out);
    if (r.gap) this.recover(r.gap.step, r.gap.count);
    else if (this.recoverTimer && !r.gap && r.moves.length) {
      clearTimeout(this.recoverTimer);
      this.recoverTimer = null;
    }
  }

  // 名前の返事が読めた鍵に決める
  private identify(bytes: Uint8Array): void {
    for (const c of this.candidates) {
      const raw = c.decrypt(bytes);
      if (raw[0] !== Op.Info) continue;
      for (const v of [5, 4] as MoyuVersion[]) {
        const d = new MoyuDecoder(c, v);
        const r = d.push(bytes, this.now());
        if (d.out.info?.name && /^[\x20-\x7e]{3,8}$/.test(d.out.info.name) && r.packet) {
          this.decoder = d;
          this.log.mac = c.mac;
          this.log.format = v;
          this.note(`鍵が決まった: ${c.mac}・形 ${v}・${d.out.info.name}`);
          for (const w of this.waiters.splice(0)) w(d);
          return;
        }
      }
    }
  }

  private recover(step: number, count: number): void {
    if (!this.decoder || this.recoverTimer) return;
    this.note(`抜け ${count} 手: 履歴を取り寄せる`);
    void this.cmd(historyCommand(this.decoder.format, step, count)).catch(() => {});
    this.recoverTimer = setTimeout(() => {
      this.recoverTimer = null;
      if (this.closed) return;
      this.note("履歴が届かない: 状態から数え直す");
      void this.cmd(command(Op.Status)).catch(() => {});
    }, HISTORY_WAIT_MS);
  }

  /** 鍵を決めて、状態を受けるまで（だめなら例外） */
  async start(timeoutMs = 8000): Promise<void> {
    const found = new Promise<MoyuDecoder>((res) => this.waiters.push(res));
    const deadline = this.now() + timeoutMs;
    const wait = (p: Promise<unknown>, ms: number) => Promise.race([p, new Promise((r) => setTimeout(r, ms))]);
    for (let round = 0; round < 2 && !this.decoder; round++) {
      for (const c of this.candidates) {
        if (this.decoder || this.closed) break;
        await this.send(probePacket(c, this.candidates, Op.Info));
        await wait(found, PAUSE_MS);
      }
    }
    if (!this.decoder) await wait(found, Math.max(0, deadline - this.now()));
    if (!this.decoder) throw new Error(`キューブの返事が読めません（MAC の候補 ${this.candidates.map((c) => c.mac).join("・") || "なし"}）。キューブを回して起こし、ほかのアプリを閉じてやり直してください`);
    // 状態を受けるまで（2 回まで問い合わせる）
    const d = this.decoder;
    for (let i = 0; i < 2 && !d.out.states.length; i++) {
      await this.cmd(command(Op.Status));
      const t0 = this.now();
      while (!d.out.states.length && this.now() - t0 < 1500) await new Promise((r) => setTimeout(r, 50));
    }
    if (!d.out.states.length) throw new Error("キューブの状態が届きません");
    await this.cmd(command(Op.Power));
    this.powerTimer = setInterval(() => void this.cmd(command(Op.Power)).catch(() => {}), POWER_EVERY_MS);
    this.note("つないだ");
  }

  private stop(): void {
    this.closed = true;
    if (this.recoverTimer) clearTimeout(this.recoverTimer);
    if (this.powerTimer) clearInterval(this.powerTimer);
    this.recoverTimer = this.powerTimer = null;
  }

  async close(): Promise<void> {
    this.stop();
    this.note("切断した");
    await this.link.close();
  }
}
