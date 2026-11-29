// リザルト画面（止めた後の画面で精密解析の答えが出たら。src/ui/StoppedScreen.tsx から）: タイムラインを中心に、ソルブを再生しながら見る。
//   上: タイム（自己ベストなら札と演出）・手数・TPS
//   真ん中: 再生位置の 3D キューブ（記録のリプレイ ReplayCube。答えが出た時点で 1 回、最初から実際の速さで再生する）
//   タイムライン（ソルブ全体を 1 本）: フェーズの帯（押すとそのフェーズの始めへ）・止まり具合のヒートマップ（0.1 秒ごと、手を回していなかった
//     割合を赤の濃さで。推定の手の前後は灰色の斜線）・TPS の曲線・再生位置の線と丸・帯の上を流れる手順（再生位置のまわり 2.4 秒）。なぞると再生位置が動く
//   再生・一時停止と再生位置の秒数
//   下: 今いるフェーズの名前・一言・時間・手数・TPS・止まり（クロスはおすすめの X クロスも）
//   次のソルブ（形のあるボタンはこれだけ）・詳しく・共有・+2・DNF・削除（PenaltyRow）・開発用の書き出し
// 数字は src/cube/solveStats.ts から。再生している間はライブの認識を休ませる（controller.liveRest.replay。止めたら解く）。
// 速報値（failed）はタイムと速報値の印だけ（タイムラインは出さない）。一部推定（partial）は端が不確かなことを出す
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { controller } from "../app/controller";
import { settingsStore } from "../app/settings";
import { type Solve, effectiveTime, formatTime } from "../app/storage";
import { useStore } from "../app/store";
import { newScramble } from "../app/timer";
import { f2lPlan } from "../cube/f2l";
import { holdWithDown } from "../cube/hold";
import { type CubeState, MOVE_NAMES, applyMoves, moveIndex, parseMoves, relativeMove, solvedState } from "../cube/model";
import { ollName, pllName } from "../cube/pll";
import { type PhaseStat, type SolveStats, idleSeries, slotSide, solveStats, statsInputFromSolve, tpsCurve } from "../cube/solveStats";
import { optimalXCross } from "../cube/solver";
import { DevExport } from "./DevExport";
import { type ReplayApi, ReplayCube } from "./ReplayCube";
import { replayMoves } from "./SolveDetail";
import { drawTicker, drawTrack } from "./resultDraw";
import { shareSolve } from "./shareCard";
import { PenaltyRow, bestGain, openSolve } from "./solveUi";
import { type Size, watchSize } from "./stopDraw";

const FACE_COLOR = ["白", "赤", "緑", "黄", "橙", "青"];
const PHASE_COLOR: Record<string, string> = { クロス: "#2f5fbf", OLL: "#8fb5ff", PLL: "#c9dcff" };
const phaseColor = (name: string) => PHASE_COLOR[name] ?? "#4f8cff";
const STEP_MS = 100; // ヒートマップ・TPS の曲線の区間
const TICKER_SPAN_MS = 2400; // 帯の上に流す手順の秒数
const HEAT_H = 6;
const TRACK_GAP = 8;

const sec = (ms: number) => (Math.max(0, ms) / 1000).toFixed(2);

export interface ResultData {
  start: CubeState;
  ids: number[];
  stats: SolveStats;
  from: number; // 時間軸（ms、計測開始から）
  to: number;
  face: number;
}

// 記録から（読めない記録は null）
export function resultData(r: Solve): ResultData | null {
  if (!r.moves.length) return null;
  try {
    const input = statsInputFromSolve(r);
    const stats = solveStats(input);
    const start = applyMoves(solvedState(), parseMoves(r.scramble));
    const ids = r.moves.map((m) => moveIndex(m.m));
    const from = Math.min(0, stats.start ?? 0);
    const to = Math.max(stats.end ?? 0, from + 1);
    return { start, ids, stats, from, to, face: stats.crossFace >= 0 ? stats.crossFace : 0 };
  } catch {
    return null;
  }
}

// フェーズの一言
function phaseNote(p: PhaseStat, d: ResultData, r: Solve, selfView: boolean): string {
  const st = d.stats;
  const out: string[] = [];
  if (p.name === "クロス" && st.cross) {
    out.push(st.cross.within8 ? "8 手以内" : `${st.cross.moves} 手`);
    out.push(st.cross.noRegrip ? "持ち替えなし" : `持ち替え約 ${st.cross.regrips}`);
    if (st.xcross?.done) out.push("X クロス");
  } else if (p.slot) {
    const o = r.moves[p.to - 1]?.o;
    out.push(o !== undefined ? `${slotSide(p.slot, o, selfView)}のペア` : `${FACE_COLOR[p.slot[0]]}・${FACE_COLOR[p.slot[1]]}のペア`);
  } else if (p.name === "OLL" || p.name === "PLL") {
    // OLL は F2L まで済んだ状態、PLL は OLL まで済んだ状態（どちらもこの区間の始め）で見分ける
    const s = applyMoves(d.start, d.ids.slice(0, p.from));
    const n = p.name === "OLL" ? ollName(s, d.face) : pllName(s, d.face);
    if (p.to === p.from || n === "skip") out.push("スキップ");
    else if (n) out.push(p.name === "PLL" ? `${n}-perm` : n);
  }
  if (p.uncertain) out.push("推定の手を含む");
  return out.join("・");
}

// フェーズの表示名
const phaseTitle = (name: string) => (name.startsWith("F2L") ? `F2L ${name.slice(4)} つ目` : name);

export function ResultScreen({ r, data, solves }: { r: Solve; data: ResultData | null; solves: Solve[] }) {
  const gain = bestGain(solves, r);
  const failed = r.analysis === "failed" || !data;
  return (
    <div class={`rs${failed ? " rs-failed" : ""}`}>
      <ResultTop r={r} gain={gain} />
      {!failed && data && <ResultBody r={r} d={data} />}
      {failed && <div class="rs-spacer" />}
      <ResultActions r={r} solves={solves} />
    </div>
  );
}

function ResultTop({ r, gain }: { r: Solve; gain: number | null }) {
  const inferred = r.moves.filter((m) => m.inferred).length;
  return (
    <div class={`rs-top${gain !== null ? " pb" : ""}`}>
      <div class="rs-time" key={`t-${r.id}-${r.penalty}`}>
        {formatTime(effectiveTime(r))}
        {r.penalty === "+2" && <small> +2</small>}
      </div>
      <div class="rs-sub">
        {gain !== null && (
          <span class="pb-badge">
            <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M12 3l2.6 5.6 6 .7-4.5 4.1 1.2 6L12 16.4 6.7 19.4l1.2-6L3.4 9.3l6-.7z" />
            </svg>
            自己ベスト −{(gain / 1000).toFixed(2)}
          </span>
        )}
        {r.analysis === "failed" && <span class="sp-chip bad">速報値</span>}
        {r.analysis === "partial" && <span class="sp-chip warn">確定（一部推定）</span>}
        <span>{r.moves.length} 手</span>
        <span>
          TPS {r.tps.toFixed(2)}
          {r.penalty === "+2" ? "・+2 込み" : ""}
        </span>
        {inferred > 0 && <span>推定 {inferred} 手</span>}
      </div>
    </div>
  );
}

function ResultBody({ r, d }: { r: Solve; d: ResultData }) {
  const notation = useStore(settingsStore, (s) => s.notation);
  const viewpoint = useStore(settingsStore, (s) => s.viewpoint);
  const mirror = useStore(controller.store, (s) => s.mirror);
  const demo = useStore(controller.store, (s) => s.demo);
  const selfView = viewpoint === "user" && !demo;
  const phases = d.stats.phases ?? [];
  const hold = holdWithDown(d.face);
  const plan = useMemo(() => f2lPlan(d.start, d.ids, d.face), [r.id]);
  const rmoves = useMemo(() => replayMoves(r.moves, d.ids), [r.id, r.moves]);
  const labels = r.moves.map((m) => (notation === "relative" ? m.r : m.m));
  const ticker = useMemo(() => r.moves.map((m, i) => ({ s: rmoves[i].s, label: labels[i], ...(m.inferred ? { inferred: true } : {}) })), [r.id, notation]);
  const idle = useMemo(() => idleSeries(statsInputFromSolve(r).moves, d.from, d.to, STEP_MS), [r.id]);
  const tps = useMemo(() => tpsCurve(statsInputFromSolve(r).moves, d.from, d.to, STEP_MS), [r.id]);
  const api = useRef<ReplayApi | null>(null);
  const [playing, setPlaying] = useState(false);
  const [phaseIdx, setPhaseIdx] = useState(0);
  const tRef = useRef(d.from);
  const clock = useRef<HTMLSpanElement>(null);
  const head = useRef<HTMLDivElement>(null);
  const tickerCanvas = useRef<HTMLCanvasElement>(null);
  const tickerSize = useRef<Size>({ w: 0, h: 0 });
  const track = useRef<HTMLCanvasElement>(null);
  const trackSize = useRef<Size>({ w: 0, h: 0 });
  const dragging = useRef<{ wasPlaying: boolean } | null>(null);
  const span = d.to - d.from;

  // 今の手（t までに回し始めた最後の手）
  const curMove = (t: number) => {
    let k = -1;
    while (k + 1 < rmoves.length && rmoves[k + 1].s <= t) k++;
    return k;
  };
  const phaseAt = (t: number) => {
    let k = phases.findIndex((p) => p.to > p.from && t < p.t1);
    if (k < 0) k = phases.length - 1;
    return Math.max(0, k);
  };
  // 再生位置を描く（時刻の数字・線と丸・手順の帯・フェーズ）
  const show = (t: number) => {
    const tc = Math.min(d.to, Math.max(d.from, t));
    tRef.current = tc;
    if (clock.current) clock.current.textContent = sec(tc - d.from);
    if (head.current) head.current.style.transform = `translateX(${((tc - d.from) / span) * (trackSize.current.w || 0)}px)`;
    if (tickerCanvas.current) drawTicker(tickerCanvas.current, tickerSize.current, ticker, tc, curMove(tc), TICKER_SPAN_MS);
    const pi = phaseAt(tc);
    setPhaseIdx((q) => (q === pi ? q : pi));
  };

  // 動かない絵（ヒートマップ・TPS）と、手順の帯の大きさ
  useEffect(() => {
    const c = track.current;
    if (!c) return;
    const draw = () => {
      drawTrack(c, trackSize.current, { idle, tps, from: d.from, to: d.to, heatH: HEAT_H, gap: TRACK_GAP });
      show(tRef.current);
    };
    draw();
    return watchSize(c, trackSize.current, draw);
  }, [r.id]);
  useEffect(() => {
    const c = tickerCanvas.current;
    if (!c) return;
    const draw = () => show(tRef.current);
    return watchSize(c, tickerSize.current, draw);
  }, [r.id]);

  // 再生している間はライブの認識を休ませる（止めたら・画面を離れたら解く）
  useEffect(() => {
    controller.liveRest.replay(playing, performance.now());
    (window as unknown as { __cubevisionResultPlaying?: boolean }).__cubevisionResultPlaying = playing; // E2E が読む
  }, [playing]);
  useEffect(() => () => controller.liveRest.replay(false, performance.now()), []);

  // 答えが出た時点で 1 回、最初から実際の速さで再生する
  const onApi = (a: ReplayApi) => {
    api.current = a;
    a.playFrom(d.from);
  };
  const toggle = () => {
    const a = api.current;
    if (!a) return;
    if (playing) a.pause();
    else a.playFrom(tRef.current >= d.to - 1 ? d.from : tRef.current);
  };
  const seekTo = (t: number, play: boolean) => {
    const a = api.current;
    if (!a) return;
    if (play) a.playFrom(t);
    else a.seek(t);
    show(t);
  };

  // タイムラインをなぞる: 再生位置を動かす（なぞっている間は止め、離したら前の状態に戻す）
  const tAtX = (e: PointerEvent) => {
    const el = e.currentTarget as HTMLElement;
    const rc = el.getBoundingClientRect();
    return d.from + Math.min(1, Math.max(0, (e.clientX - rc.left) / Math.max(1, rc.width))) * span;
  };
  const onDown = (e: PointerEvent) => {
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    dragging.current = { wasPlaying: playing };
    api.current?.pause();
    seekTo(tAtX(e), false);
  };
  const onMove = (e: PointerEvent) => {
    if (dragging.current) seekTo(tAtX(e), false);
  };
  const onUp = (e: PointerEvent) => {
    const g = dragging.current;
    dragging.current = null;
    if (g?.wasPlaying) seekTo(tAtX(e), true);
  };

  const ph = phases[phaseIdx];
  return (
    <>
      <div class="rs-cube">
        <ReplayCube
          bare
          setupAlg={r.scramble}
          moves={rmoves}
          from={0}
          poses={r.poses}
          onTurn={() => controller.turnSound()}
          mirror={mirror && !demo}
          solverFlip={selfView}
          downOrient={hold.o}
          downLabel=""
          crossFace={d.face}
          plan={plan}
          labels={labels}
          api={onApi}
          onClock={(t) => show(t)}
          onPlaying={setPlaying}
          onEnd={() => show(d.to)}
        />
      </div>
      <section class="rs-timeline" aria-label="タイムライン">
        <canvas ref={tickerCanvas} class="rs-ticker" aria-label="再生位置のまわりの手順" />
        <div class="rs-phases">
          {phases.map((p, i) =>
            p.to > p.from ? (
              <button
                key={p.name}
                type="button"
                class={`rs-seg${i === phaseIdx ? " on" : ""}`}
                style={{ flex: `${Math.max(1, p.t1 - p.t0)} 1 0`, "--c": phaseColor(p.name) }}
                aria-label={`${phaseTitle(p.name)}へ`}
                onClick={() => seekTo(p.t0 + 1, playing)}
              />
            ) : null,
          )}
        </div>
        <div class="rs-track" onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp}>
          <canvas ref={track} aria-label="手が止まっていた度合いと TPS の推移" />
          <div class="rs-head" ref={head} aria-hidden="true">
            <i />
          </div>
        </div>
        <div class="rs-axis" aria-hidden="true">
          <span>0</span>
          <span>止まり</span>
          <span>TPS</span>
          <span>{sec(span)}</span>
        </div>
      </section>
      <div class="rs-play">
        <button type="button" class="rs-playbtn" onClick={toggle} aria-label={playing ? "一時停止" : "再生"}>
          {playing ? (
            <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
              <rect x="2" y="1" width="3.5" height="12" rx="1" fill="currentColor" />
              <rect x="8.5" y="1" width="3.5" height="12" rx="1" fill="currentColor" />
            </svg>
          ) : (
            <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
              <path d="M3 1.5 L12 7 L3 12.5 Z" fill="currentColor" />
            </svg>
          )}
        </button>
        <span class="rs-clock">
          <span ref={clock}>0.00</span> 秒
        </span>
      </div>
      {r.analysis === "partial" && <p class="rs-note warn">{edgeNote(r)}</p>}
      {ph && <PhaseInfo key={ph.name} p={ph} d={d} r={r} selfView={selfView} hold={hold.o} />}
    </>
  );
}

function edgeNote(r: Solve): string {
  const e = r.liveEdges ?? [];
  const which = e.length === 2 ? "始まりと終わり" : e[0] === "start" ? "始まり" : e[0] === "end" ? "終わり" : "端の一部";
  return `タイムの${which}は録画から決められず、リアルタイムの値です。`;
}

// 今いるフェーズ（変わったら短いフェードで切り替わる: key）
function PhaseInfo({ p, d, r, selfView, hold }: { p: PhaseStat; d: ResultData; r: Solve; selfView: boolean; hold: number }) {
  const note = useMemo(() => phaseNote(p, d, r, selfView), [p, r.id]);
  return (
    <section class="rs-phase" style={{ "--c": phaseColor(p.name) }} aria-live="polite">
      <div class="rs-phase-head">
        <h2>{phaseTitle(p.name)}</h2>
        {note && <span>{note}</span>}
      </div>
      <div class="rs-nums">
        <div>
          <small>時間</small>
          <b>{sec(p.ms)}</b>
        </div>
        <div>
          <small>手数</small>
          <b>{p.moves}</b>
        </div>
        <div>
          <small>TPS</small>
          <b>{p.tps.toFixed(1)}</b>
        </div>
        <div>
          <small>止まり</small>
          <b>
            {sec(p.idleMs)}
            {p.idleUncertain && <em title="推定の手の前後を含む">?</em>}
          </b>
        </div>
      </div>
      {p.name === "クロス" && <XCrossTip d={d} hold={hold} />}
    </section>
  );
}

// おすすめの X クロス（記録の詳しい画面の「X クロスの最短」と同じ: optimalXCross）。表記はクロスの面を下にした持ち方
function XCrossTip({ d, hold }: { d: ResultData; hold: number }) {
  const [moves, setMoves] = useState<number[] | null | "busy">("busy");
  useEffect(() => {
    let alive = true;
    optimalXCross(d.start, d.face)
      .then((x) => alive && setMoves(x ? x.moves : null))
      .catch(() => alive && setMoves(null));
    return () => {
      alive = false;
    };
  }, [d.start]);
  if (moves === "busy" || moves === null) return null;
  return (
    <div class="rs-tip">
      <span>おすすめの X クロス（{moves.length} 手）</span>
      <b>{moves.map((m) => MOVE_NAMES[relativeMove(m, hold)]).join(" ")}</b>
    </div>
  );
}

// 下: 次のソルブ・詳しく・共有・+2・DNF・削除・開発用の書き出し（今の止めた後の画面と同じ動き）
function ResultActions({ r, solves }: { r: Solve; solves: Solve[] }) {
  const reads = r.liveReads;
  return (
    <div class="rs-actions">
      <button class="btn primary rs-next" onClick={() => newScramble()}>
        次のソルブ
      </button>
      <div class="rs-links">
        <button class="sp-text" onClick={() => openSolve(r.id)}>
          詳しく
        </button>
        <button class="sp-text" onClick={() => shareSolve(r, solves)}>
          共有
        </button>
        <PenaltyRow solve={r} />
      </div>
      {(reads || r.settleMs !== undefined) && (
        <p class="rs-foot">
          {reads ? `ライブが読んだマス ${reads.cells.toLocaleString()}（1 フレーム平均 ${(reads.cells / Math.max(1, reads.frames)).toFixed(1)}）` : ""}
          {reads && r.settleMs !== undefined ? "・" : ""}
          {r.settleMs !== undefined ? `止めてから ${(r.settleMs / 1000).toFixed(1)} 秒で${r.analysis === "failed" ? "速報値" : "確定"}` : ""}
        </p>
      )}
      <DevExport />
    </div>
  );
}
