// 3D の層が回った音。本物のキューブの録音から作った 8 音を 1 本に並べた turn.wav から 1 つずつ鳴らす
// （作り方と選んだ経緯: docs/history.md「3D が回る音」）。音はデータを先に読んでおき、1 手ごとに作るのは再生の部品 2 つだけ
import url from "../assets/turn.wav?url";

export const CLIPS = 8;
export const CLIP_S = 0.21; // 1 音の長さ（秒）
export const LAND_S = 0.078; // そのうち、層がはまる（いちばん大きい）瞬間

// はまる瞬間までの残り left 秒 → いつから・音のどこから鳴らすか。間に合わない分は、頭を飛ばす
export const clipStart = (left: number, rate = 1): { wait: number; skip: number } => {
  const early = left - LAND_S / rate;
  return early >= 0 ? { wait: early, skip: 0 } : { wait: 0, skip: Math.min(LAND_S, -early * rate) };
};

// 前の手がはまってから gap 秒で次がはまるときの大きさ。続けて回すほど小さくして、うるさくしない
export const clipVolume = (gap: number): number => Math.min(1, Math.max(0.55, Math.sqrt(Math.max(0, gap) / 0.28)));

// 同じ音を続けない
export const nextClip = (last: number, rand: number): number => {
  if (last < 0) return Math.floor(rand * CLIPS);
  const i = Math.floor(rand * (CLIPS - 1));
  return i >= last ? i + 1 : i;
};

export class TurnSound {
  private clips: AudioBuffer | null = null;
  private loading: Promise<void> | null = null;
  private last = -1;
  private landed = -9;

  load(a: AudioContext): Promise<void> {
    return (this.loading ??= fetch(url)
      .then((r) => r.arrayBuffer())
      .then((b) => a.decodeAudioData(b))
      .then((b) => {
        this.clips = b;
      })
      .catch(() => {
        this.loading = null; // 次の手でまた読む
      }));
  }

  // ms 後に回り終わる手の音
  play(a: AudioContext, ms: number): void {
    // 音が止められている間（iPhone の割り込みなど）に予約すると、戻ったときにまとめて鳴る
    if (a.state !== "running") return;
    const now = a.currentTime;
    const land = now + ms / 1000;
    if (!this.clips) {
      void this.load(a).then(() => {
        const left = land - a.currentTime;
        if (this.clips && left > 0) this.play(a, left * 1000);
      });
      return;
    }
    const rate = 0.97 + Math.random() * 0.06;
    const { wait, skip } = clipStart(ms / 1000, rate);
    this.last = nextClip(this.last, Math.random());
    const src = a.createBufferSource();
    src.buffer = this.clips;
    src.playbackRate.value = rate;
    const gain = a.createGain();
    const v = clipVolume(land - this.landed) * (0.88 + Math.random() * 0.24);
    this.landed = land;
    // 途中から鳴らすときにプツッといわないように、2ms で立ち上げる
    gain.gain.setValueAtTime(0, now + wait);
    gain.gain.linearRampToValueAtTime(v, now + wait + 0.002);
    src.connect(gain).connect(a.destination);
    src.start(now + wait, this.last * CLIP_S + skip, CLIP_S - skip);
  }
}
