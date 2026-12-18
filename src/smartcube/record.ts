// スマートキューブの記録（受けた・送ったパケットをそのまま、届いた時刻つきで）と、それを読み直すもの。
// 記録はいつも暗号のままのパケットで残す: 読み方（moyu.ts）を後で直しても、同じ記録から読み直せる（実機で確かめていないので大事）。
//
// 時刻:
//   t = JS が受けた時刻（performance.now()。カメラのフレームの captureTime・タイマー・精密解析と同じ時間軸）
//   h = ネイティブ版だけ: Swift が受けた時刻（CACurrentMediaTime() の秒 = ネイティブのカメラの撮影時刻と同じホストの時計）。
//       JS へ渡る遅れの揺れを除くため、h があれば h × 1000 + (t − h × 1000 のいちばん小さい値) を受けた時刻にする
// キューブの手の時刻はキューブの時計（手と手の間の ms）で正確なので、受けた時刻は「時計のずれ」を決めるのにだけ使う（fitClock:
// 同じ run の中で、受けた時刻 − キューブの時計 のいちばん小さい値 = Bluetooth の遅れがいちばん短かった知らせに合わせる）
import { type MoyuCipher, type MoyuPacket, type MoyuVersion, Op, macCandidates, moyuCipher, parsePacket } from "./moyu";
import { type SmartMove, StepTracker } from "./tracker";

export const SMARTCUBE_KIND = "cubevision-smartcube";
export const SMARTCUBE_VERSION = 1;

export interface PacketEntry {
  t: number;
  h?: number;
  d: "rx" | "tx";
  /** 暗号のままの 16 進 */
  x: string;
}

export interface SmartCubeLog {
  kind: typeof SMARTCUBE_KIND;
  version: number;
  /** Bluetooth の名前（WCU_MY32_ABCD など） */
  name: string;
  /** 広告から読めた MAC の候補 */
  advertised: string[];
  /** 合った MAC と形の版（つないだときに決まる。決まらなければ null: 読み直しで候補を全部試す） */
  mac: string | null;
  format: MoyuVersion | null;
  /** Date.now() と performance.now() の組（記録を開いたとき）: 端末の時刻と並べる用 */
  clock: { date: number; perf: number };
  packets: PacketEntry[];
  /** つないだ・切れた・抜けを取り寄せたなどの印（読み直しには使わない） */
  notes: { t: number; text: string }[];
}

export const toHex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
export function fromHex(s: string): Uint8Array {
  const out = new Uint8Array(s.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = Number.parseInt(s.slice(i * 2, i * 2 + 2), 16);
  return out;
}

export function newLog(name: string, advertised: string[], now = performance.now()): SmartCubeLog {
  return { kind: SMARTCUBE_KIND, version: SMARTCUBE_VERSION, name, advertised, mac: null, format: null, clock: { date: Date.now(), perf: now }, packets: [], notes: [] };
}

/** 記録の [from, to]（ms）の部分だけ（書き出しで、録画の範囲 + 前後だけを入れる）。状態の知らせより前は、読み直しに要るので残す */
export function sliceLog(log: SmartCubeLog, from: number, to: number): SmartCubeLog {
  // 範囲の前の最後の状態（0xA3）の知らせから入れる: 通し番号と状態の始まりが要る
  const lastStateBefore = lastStatusBefore(log, from);
  const start = Math.min(from, lastStateBefore ?? from);
  return { ...log, packets: log.packets.filter((p) => p.t >= start && p.t <= to), notes: log.notes.filter((n) => n.t >= start && n.t <= to) };
}

function lastStatusBefore(log: SmartCubeLog, t: number): number | null {
  if (!log.mac || !log.format) return log.packets[0]?.t ?? null;
  const c = moyuCipher(log.mac);
  let best: number | null = null;
  for (const p of log.packets) {
    if (p.t > t) break;
    if (p.d === "rx" && c.decrypt(fromHex(p.x))[0] === Op.Status) best = p.t;
  }
  return best;
}

// ---- 読み直し ----

export interface Identified {
  cipher: MoyuCipher;
  format: MoyuVersion;
}

/** 受けたパケットから鍵と形の版を決める: 名前（0xA1）が読める候補 */
export function identify(log: Pick<SmartCubeLog, "name" | "advertised" | "packets">, candidates = macCandidates(log.name, log.advertised)): Identified | null {
  const ciphers = candidates.map(moyuCipher);
  for (const p of log.packets) {
    if (p.d !== "rx") continue;
    const enc = fromHex(p.x);
    for (const c of ciphers) {
      const raw = c.decrypt(enc);
      if (raw[0] !== Op.Info) continue;
      for (const v of [5, 4] as const) {
        try {
          const pk = parsePacket(raw, v);
          if (pk.name && /^[\x20-\x7e]{3,8}$/.test(pk.name)) return { cipher: c, format: v };
        } catch {}
      }
    }
  }
  return null;
}

export interface DecodedState {
  t: number;
  step?: number;
  facelets: string;
}

export interface Decoded {
  mac: string | null;
  format: MoyuVersion | null;
  info?: { name?: string; hardware?: string; firmware?: string };
  battery?: number;
  moves: SmartMove[];
  states: DecodedState[];
  /** 抜け（t = 気づいた時刻。lost = 取り寄せられずに状態から数え直した: その間の手は分からない） */
  gaps: { t: number; step: number; count: number; lost: boolean }[];
  /** 読めなかったパケット（鍵が違う・知らない形） */
  bad: number;
  /** 受けたパケットの数 */
  rx: number;
}

/** 受けた時刻（h があれば JS へ渡る遅れの揺れを除く） */
export function hostTimes(packets: readonly PacketEntry[]): (p: PacketEntry) => number {
  let bridge = Infinity;
  for (const p of packets) if (p.h !== undefined) bridge = Math.min(bridge, p.t - p.h * 1000);
  return (p) => (p.h !== undefined && Number.isFinite(bridge) ? p.h * 1000 + bridge : p.t);
}

/**
 * 1 つのパケットを流し込む（つないでいる間の session.ts と、記録の読み直しの decodeLog が同じものを使う）。
 * 戻り値の gap があれば、履歴を取り寄せる（session.ts）
 */
export class MoyuDecoder {
  readonly tracker = new StepTracker();
  readonly out: Decoded;
  private pendingGap: { t: number; step: number; count: number } | null = null;

  constructor(
    readonly cipher: MoyuCipher,
    readonly format: MoyuVersion,
  ) {
    this.out = { mac: cipher.mac, format, moves: [], states: [], gaps: [], bad: 0, rx: 0 };
  }

  push(enc: Uint8Array, t: number): { packet?: MoyuPacket; moves: SmartMove[]; gap?: { step: number; count: number } } {
    this.out.rx++;
    let p: MoyuPacket;
    try {
      p = parsePacket(this.cipher.decrypt(enc), this.format);
    } catch {
      this.out.bad++;
      return { moves: [] };
    }
    if (p.battery !== undefined) this.out.battery = p.battery;
    if (p.name) this.out.info = { name: p.name, hardware: p.hardware, firmware: p.firmware };
    if (p.op === Op.Status && p.facelets) {
      // 初めて・抜けを取り戻せていない（取り寄せても届かなかった）ときだけ、状態から数え直す
      if (this.tracker.step === undefined || this.pendingGap) {
        if (this.pendingGap) this.out.gaps.push({ ...this.pendingGap, lost: true });
        this.pendingGap = null;
        this.tracker.reset(p.step);
        this.out.states.push({ t, step: p.step, facelets: p.facelets });
      }
      return { packet: p, moves: [] };
    }
    if (p.moves && p.step !== undefined) {
      const recovered = p.op === Op.MoveHistory;
      const r = this.tracker.accept(p.step, p.moves, p.durations, recovered ? undefined : t, recovered);
      this.out.moves.push(...r.moves);
      if (r.gap) {
        if (!this.pendingGap) this.pendingGap = { t, ...r.gap };
      } else if (this.pendingGap && this.tracker.step !== undefined && (this.tracker.step - this.pendingGap.step + 256) % 256 < 128) {
        this.out.gaps.push({ ...this.pendingGap, lost: false });
        this.pendingGap = null;
      }
      return { packet: p, moves: r.moves, gap: r.gap };
    }
    return { packet: p, moves: [] };
  }

  /** 抜けを取り戻せないまま終わった */
  finish(): Decoded {
    if (this.pendingGap) this.out.gaps.push({ ...this.pendingGap, lost: true });
    this.pendingGap = null;
    return this.out;
  }
}

export function decodeLog(log: SmartCubeLog): Decoded {
  const id = log.mac && log.format ? { cipher: moyuCipher(log.mac), format: log.format } : identify(log);
  if (!id) return { mac: null, format: null, moves: [], states: [], gaps: [], bad: log.packets.filter((p) => p.d === "rx").length, rx: log.packets.filter((p) => p.d === "rx").length };
  const host = hostTimes(log.packets);
  const dec = new MoyuDecoder(id.cipher, id.format);
  for (const p of log.packets) if (p.d === "rx") dec.push(fromHex(p.x), host(p));
  return dec.finish();
}

// ---- 時計を合わせる ----

export interface ClockFit {
  /** run ごと: ホストの時刻 = キューブの時計 + offset */
  runs: Map<number, { offset: number; samples: number; jitterMs: number; spanMs: number }>;
}

/** 受けた時刻 − キューブの時計 の、run ごとのいちばん小さい値（遅れがいちばん短かった知らせ） */
export function fitClock(moves: readonly SmartMove[]): ClockFit {
  const by = new Map<number, number[]>();
  const span = new Map<number, [number, number]>();
  for (const m of moves) {
    const s = span.get(m.run) ?? [m.cubeMs, m.cubeMs];
    span.set(m.run, [Math.min(s[0], m.cubeMs), Math.max(s[1], m.cubeMs)]);
    if (m.hostMs === undefined) continue;
    const a = by.get(m.run) ?? [];
    a.push(m.hostMs - m.cubeMs);
    by.set(m.run, a);
  }
  const runs: ClockFit["runs"] = new Map();
  for (const [run, xs] of by) {
    xs.sort((a, b) => a - b);
    const sp = span.get(run) ?? [0, 0];
    runs.set(run, { offset: xs[0], samples: xs.length, jitterMs: xs[Math.floor(xs.length / 2)] - xs[0], spanMs: sp[1] - sp[0] });
  }
  return { runs };
}

/** 手の時刻（ホストの時間軸 = アプリの時間軸）。キューブの時計を合わせられない run の手は受けた時刻（なければ undefined） */
export function moveTimes(moves: readonly SmartMove[], fit = fitClock(moves)): (number | undefined)[] {
  return moves.map((m) => {
    const r = fit.runs.get(m.run);
    return r ? m.cubeMs + r.offset : m.hostMs;
  });
}
