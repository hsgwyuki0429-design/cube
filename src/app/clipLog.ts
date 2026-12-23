// 「動画と比べる」の再生のようす（調べる用）: 動画が飛んだ・止まった所を数えて端末に残し、次の書き出しに入れる（src/ui/recordingExport.ts の
// clipPlays）。書き出しはソルブの解析が終わった時に作るので、入るのは前までの再生の分
export interface ClipPlay {
  at: number; // Date.now()
  fps: number | null; // 動画（null = ふつうの録画）
  duration: number; // 動画が答えた長さ（秒）
  end: number; // ソルブの終わりの、動画の時刻（秒）
  slow: number; // 1 = 実際の速さ・2 = 半分
  frames: number; // 画面に出たフレーム
  last: number; // 最後に出たフレーム（ソルブの時刻 ms）
  jumps: [number, number][]; // 飛んだ所: [ソルブの時刻 ms, 余分に進んだ ms]
  stalls: [number, number][]; // 止まった所: [ソルブの時刻 ms, 止まっていた ms]
  events: string[]; // waiting・stalled・error・ended（ソルブの時刻つき）
}

const KEY = "cubevision.clipPlays";
const KEEP = 6;
const MAX = 40; // 1 回の再生で残す数
const JUMP_MS = 120;

export function lastPlays(): ClipPlay[] {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? "[]") as ClipPlay[];
  } catch {
    return [];
  }
}

export class PlayLog {
  readonly play: ClipPlay;
  private media = NaN;
  private wall = 0;
  constructor(info: Pick<ClipPlay, "fps" | "duration" | "end" | "slow">) {
    this.play = { at: Date.now(), ...info, frames: 0, last: 0, jumps: [], stalls: [], events: [] };
  }
  /** 画面に出たフレームの時刻（ソルブの時刻）と、出た時（performance.now） */
  frame(media: number, wall: number): void {
    const p = this.play;
    if (p.frames++) {
      const passed = wall - this.wall;
      const extra = media - this.media - passed / p.slow;
      if (extra > JUMP_MS && p.jumps.length < MAX) p.jumps.push([Math.round(this.media), Math.round(extra)]);
      if (passed > JUMP_MS && p.stalls.length < MAX) p.stalls.push([Math.round(this.media), Math.round(passed)]);
    }
    this.media = media;
    this.wall = wall;
    p.last = Math.round(media);
  }
  event(name: string): void {
    if (this.play.events.length < MAX) this.play.events.push(`${name}@${this.play.last}`);
  }
  save(): void {
    if (!this.play.frames && !this.play.events.length) return;
    try {
      localStorage.setItem(KEY, JSON.stringify([...lastPlays().slice(1 - KEEP), this.play]));
    } catch {
      // 残せなくても再生はできる
    }
  }
}
