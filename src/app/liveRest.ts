// 止めた後の精密解析の間、ライブの認識を休む（ライブ 2.5）。休むのは解析が終わるまで（時間では切らない）。ただし利用者が「次のソルブ」を
// 押してタイマーの場面が done から離れたら（preparing・scrambling・idle）休みを解く: 休み中にスクランブルを回すとライブがその手を見ず、
// スクランブル中は作り変えを使わない（controller.setLiveSnap）ので、再開しても追いつけず案内が崩れる。精密解析はそのまま続ける（遅くなってよい）。
// 休みの始まり・終わり・終わった理由を残す（書き出しの perf.rests）。DOM もカメラも知らない（tests/liveRest.test.ts）

export type RestEnd = "result" | "error" | "next" | "guard" | "replay";

export interface RestSpan {
  t0: number; // 休み始め（performance.now() の ms）
  t1?: number; // 休み終わり
  why?: RestEnd; // result = 解析の結果が出た・error = 解析が失敗した・next = 次のソルブ（done から離れた）・guard = 保険の時間・replay = リザルトの再生が止まった
  replay?: boolean; // リザルト画面で再生している間の休み（解析の休みではない）
}

export const LIVE_REST_GUARD_MS = 180000; // 解析が返ってこないときの保険

export class LiveRest {
  readonly spans: RestSpan[] = [];
  private cur: RestSpan | null = null;
  private allowed = false; // タイマーの場面が done（休んでよい）か。done 以外ではそもそも休まない（timer.ts が setPhase で知らせる）
  private listeners = new Set<(resting: boolean) => void>();

  // 休み始めた・解けたとき。戻り値でやめる
  onChange(fn: (resting: boolean) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
  private tell(resting: boolean): void {
    for (const fn of this.listeners) fn(resting);
  }

  // 止めた後（タイマーの場面が done）か
  get stopped(): boolean {
    return this.allowed;
  }

  get resting(): boolean {
    return this.cur !== null;
  }

  // 止めた後の解析を始めた（done から離れていたら休まない）。戻り値: 始めた休み（休まなければ null）
  start(t: number): RestSpan | null {
    if (!this.allowed || this.cur) return null;
    this.cur = { t0: t };
    this.spans.push(this.cur);
    if (this.spans.length > 50) this.spans.shift();
    this.tell(true);
    return this.cur;
  }

  // span: この休みだけを解く（前のソルブの解析の終わりで、次のソルブの休みを解かない）
  end(t: number, why: RestEnd, span?: RestSpan | null): void {
    if (!this.cur || (span !== undefined && span !== this.cur)) return;
    this.cur.t1 = t;
    this.cur.why = why;
    this.cur = null;
    this.tell(false);
  }

  // リザルト画面（src/ui/ResultScreen.tsx）で手順を再生している間も休む（再生の描画がライブとメインスレッドを取り合わないように）。
  // done の間だけ。止めたら解く（解析の休みが続いていれば、それには触らない）
  private replaySpan: RestSpan | null = null;
  replay(on: boolean, t: number): void {
    if (on) {
      if (this.cur) return;
      const span = this.start(t);
      if (span) {
        span.replay = true;
        this.replaySpan = span;
      }
      return;
    }
    if (this.replaySpan) this.end(t, "replay", this.replaySpan);
    this.replaySpan = null;
  }

  // タイマーの場面（done のときだけ休んでよい。離れたら休みを解く）
  setPhase(phase: string, t: number): void {
    this.allowed = phase === "done";
    if (!this.allowed) this.end(t, "next");
  }

  // 保険: 休み始めてから LIVE_REST_GUARD_MS たったら解く
  check(t: number): void {
    if (this.cur && t - this.cur.t0 >= LIVE_REST_GUARD_MS) this.end(t, "guard");
  }
}
