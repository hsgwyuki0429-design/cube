// スマートキューブの手の知らせを、抜けなく順に並べる（通し番号 0〜255 で回る）。考え方は btcube-web の MoveTracker（MIT）と同じ:
// 知らせには新しい順に直近の 5〜6 手と、それぞれの前の手からの ms（キューブの時計）が入る。前に受けた通し番号との差だけ新しい手を出す。
// 差が入っている手の数より大きい（知らせが落ちた）ときは、抜けた手を履歴の問い合わせで取り寄せる（gap）。
//
// 手はキューブの芯（センサー）から見た面。中層（版 4 の M・E・S）を回すとセンターが動くので、センター基準（このアプリの状態の決まり:
// 中層回しは両側の面を回したのと同じ）に直す: M = R L'（+ センターが L の向きに回る）、E = U D'（D の向き）、S = F' B（F の向き）
import { FACES, moveIndex } from "../cube/model";

export interface SmartMove {
  /** キューブが送った手（芯から見た面。"R" "R'" "M" …） */
  name: string;
  /** センター基準のこのアプリの手（MOVE_NAMES の番号。中層は 2 つ） */
  moves: number[];
  /** 通し番号 */
  step: number;
  /** キューブの時計（ms）。同じ run の中だけで比べられる */
  cubeMs: number;
  /** 知らせを受けた時刻（ホストの時計の ms）。その知らせのいちばん新しい手だけ（後から取り寄せた手・前の手にはない） */
  hostMs?: number;
  /** 履歴で取り寄せた・まとめて届いた手 */
  recovered: boolean;
  /** キューブの時計のつながり（抜けを取り戻せなかった・時計があふれた・眠って止まっていたら次へ） */
  run: number;
}

const MOD = 256;
const OVERFLOW_MS = 60000; // 16 ビットの間隔はこれより長いと当てにならない（65535 で頭打ち）
const SLEEP_MS = 5000; // 受けた時刻の方がこれより長く進んでいたら、キューブが眠って時計が止まっていた（10 分後の手を 114ms 後と知らせた）

export class CenterFrame {
  /** 芯の向き d に今あるセンターの面（FACES の文字） */
  at: string[] = [...FACES];

  /** キューブの手 → センター基準の手の番号 */
  convert(name: string): number[] {
    const prime = name.endsWith("'");
    const f = name[0];
    const sfx = prime ? "'" : "";
    const inv = prime ? "" : "'";
    const c = (d: string) => this.at[FACES.indexOf(d as (typeof FACES)[number])];
    switch (f) {
      case "M":
        this.cycle(["U", "F", "D", "B"], prime);
        return [moveIndex(c("R") + sfx), moveIndex(c("L") + inv)];
      case "E":
        this.cycle(["F", "R", "B", "L"], prime);
        return [moveIndex(c("U") + sfx), moveIndex(c("D") + inv)];
      case "S":
        this.cycle(["U", "R", "D", "L"], prime);
        return [moveIndex(c("F") + inv), moveIndex(c("B") + sfx)];
      default:
        return [moveIndex(c(f) + sfx)];
    }
  }

  // 芯の向き ring[0] → ring[1] → … にあるセンターが次へ移る（prime なら逆）
  private cycle(ring: string[], prime: boolean): void {
    const idx = ring.map((d) => FACES.indexOf(d as (typeof FACES)[number]));
    const old = idx.map((i) => this.at[i]);
    for (let k = 0; k < 4; k++) {
      const to = prime ? (k + 3) % 4 : (k + 1) % 4;
      this.at[idx[to]] = old[k];
    }
  }
}

export interface TrackResult {
  moves: SmartMove[];
  /** 抜け: いちばん新しい手の通し番号と抜けた数（履歴を取り寄せる） */
  gap?: { step: number; count: number };
}

export class StepTracker {
  step: number | undefined;
  cubeMs = 0;
  run = 0;
  frame = new CenterFrame();
  // 最後に受けた時刻のある手（同じ run の中）
  private last: { hostMs: number; cubeMs: number } | undefined;

  /** 状態（0xA3）を受けた: 通し番号をそこに合わせる（その前の手は出さない）。新しい run */
  reset(step: number | undefined): void {
    this.step = step;
    this.nextRun();
    this.frame = new CenterFrame();
  }

  private nextRun(): void {
    this.run++;
    this.last = undefined;
  }

  accept(step: number, names: readonly string[], durations: readonly number[] | undefined, hostMs: number | undefined, recovered: boolean): TrackResult {
    step = ((step % MOD) + MOD) % MOD;
    if (this.step === undefined) {
      this.step = step;
      return { moves: [] };
    }
    const delta = (step - this.step + MOD) % MOD;
    if (delta === 0 || delta >= MOD / 2) return { moves: [] };
    if (delta > names.length) return { moves: [], gap: { step, count: delta } };
    const out: SmartMove[] = [];
    if (this.last && hostMs !== undefined) {
      let cube = this.cubeMs - this.last.cubeMs;
      for (let i = 0; i < delta; i++) cube += durations?.[i] ?? 0;
      if (hostMs - this.last.hostMs - cube > SLEEP_MS) this.nextRun();
    }
    for (let i = delta - 1; i >= 0; i--) {
      const d = durations?.[i];
      if (d === undefined || d >= OVERFLOW_MS) this.nextRun();
      else this.cubeMs += d;
      out.push({
        name: names[i],
        moves: this.frame.convert(names[i]),
        step: (step - i + MOD) % MOD,
        cubeMs: this.cubeMs,
        ...(i === 0 && !recovered && hostMs !== undefined ? { hostMs } : {}),
        recovered: recovered || i > 0,
        run: this.run,
      });
    }
    this.step = step;
    if (hostMs !== undefined && !recovered) this.last = { hostMs, cubeMs: this.cubeMs };
    return { moves: out };
  }
}
