// リザルト画面（止めた後の画面で精密解析の答えが出たら。src/ui/StoppedScreen.tsx から）: タイムラインを中心に、ソルブを再生しながら見る。
//   上: タイム（自己ベストなら札と演出）・手数・TPS
//   キューブを大きく（記録のリプレイ ReplayCube。答えが出た時点で 1 回、最初から実際の速さで再生する）、その横にタイム
//   タイムライン（ソルブ全体を 1 本）: ブロックの帯（クロス・間・F2L 1・間…。フェーズと、フェーズの間で手を回していなかった時間を色分けして。
//     押すとその始めへ）・TPS の曲線・再生位置の線と丸・帯の上を流れる手順（再生位置のまわり 2.4 秒。一定の速さで流れる）。なぞると再生位置が動く
//   再生・一時停止・速さ（1×・½・¼）・F2L のペアを目立たせる・再生位置の秒数。3D の向きは「手順の向き」（既定。正面を固定した見せる動き:
//     src/cube/solveShow.ts。手順はいまのまとまりを並べて出す）・「実際の向き」（カメラから見えていた向き）・
//   「見やすい向き」（クロスの面を下に、上・右から見下ろし、次に入るスロットを手前の右に）を 3D の下で切り替える（端末に覚える）
//   下: 今いるブロックの名前・一言・時間・手数・TPS・止まり（間は時間だけ。クロスはおすすめの X クロスも）
//   次のソルブ（形のあるボタンはこれだけ）・共有・+2・DNF・削除（PenaltyRow）・開発用の書き出し
// データの画面から記録を開いたとき（src/ui/SolveScreen.tsx）も同じ画面（saved: 次のソルブ・開発用の書き出しの代わりに戻る。ライブは休ませない）
// 数字は src/cube/solveStats.ts から。再生している間はライブの認識を休ませる（controller.liveRest.replay。止めたら解く）。
// 速報値（failed）はタイムと速報値の印だけ（タイムラインは出さない）。一部推定（partial）は端が不確かなことを出す
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { controller } from "../app/controller";
import { settingsStore } from "../app/settings";
import { type Solve, averageOf, effectiveTime, formatTime } from "../app/storage";
import { useStore } from "../app/store";
import { newScramble } from "../app/timer";
import { f2lLook, f2lPlan } from "../cube/f2l";
import { holdWithDown } from "../cube/hold";
import {
  type CubeState,
  MOVE_NAMES,
  applyMoves,
  moveIndex,
  parseMoves,
  relativeMove,
  solvedState,
} from "../cube/model";
import { ollName, pllName } from "../cube/pll";
import {
  type PhaseStat,
  type SolveStats,
  type TimelineBlock,
  slotSide,
  solveStats,
  statsInputFromSolve,
  timelineBlocks,
  tpsCurve,
} from "../cube/solveStats";
import { optimalXCross } from "../cube/solver";
import { countMoves, groupLabels, joinedMoves } from "../cube/wideMoves";
import { DevExport } from "./DevExport";
import { FACE_COLORS } from "./cubeScene";
import { type ShowPart, type SolveShow, shownTimes, solveShow } from "../cube/solveShow";
import { type ReplayApi, ReplayCube } from "./ReplayCube";
import { SolveCube, SolveLine } from "./SolveCube";
import { replayMoves } from "./replayMoves";
import { type ResultInk, drawTicker, drawTrack } from "./resultDraw";
import { shareSolve } from "./shareCard";
import { PenaltyRow, bestGain } from "./solveUi";
import { type Size, watchSize } from "./stopDraw";

const FACE_COLOR = ["白", "赤", "緑", "黄", "橙", "青"];
const STEP_MS = 100; // TPS の曲線の区間
const TICKER_SPAN_MS = 2400; // 帯の上に流す手順の秒数
const GAP_MIN_MS = 150; // フェーズの間をブロックにする長さ

const sec = (ms: number) => (Math.max(0, ms) / 1000).toFixed(2);

// タイムラインの絵の色（白い地に黒: src/split.css）
const INK: ResultInk = { line: "#000", fill: "#000", text: "#000", done: "rgba(0,0,0,0.3)", now: "#000" };
const SPEEDS = [
  { slow: 1, label: "1×" },
  { slow: 2, label: "½" },
  { slow: 4, label: "¼" },
];

// 見え方・ペアを目立たせるかは端末に覚える（読めなくても既定で動く）
function usePref<T extends string | boolean>(key: string, fallback: T): [T, (v: T) => void] {
  const [v, setV] = useState<T>(() => {
    try {
      const x = localStorage.getItem(`cubevision.result.${key}`);
      return x === null ? fallback : (JSON.parse(x) as T);
    } catch {
      return fallback;
    }
  });
  const set = (x: T) => {
    setV(x);
    try {
      localStorage.setItem(`cubevision.result.${key}`, JSON.stringify(x));
    } catch {
      // 覚えられなくても表示はできる
    }
  };
  return [v, set];
}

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
    return {
      start,
      ids,
      stats,
      from,
      to,
      face: stats.crossFace >= 0 ? stats.crossFace : 0,
    };
  } catch {
    return null;
  }
}

// フェーズの一言
function phaseNote(
  p: PhaseStat,
  d: ResultData,
  r: Solve,
  show: SolveShow,
  selfView: boolean,
): string {
  const st = d.stats;
  const out: string[] = [];
  if (p.name === "クロス" && st.cross) {
    out.push(st.cross.within8 ? "8 手以内" : `${st.cross.moves} 手`);
    out.push(
      st.cross.noRegrip ? "持ち替えなし" : `持ち替え約 ${st.cross.regrips}`,
    );
    if (st.xcross?.done) out.push("X クロス");
  } else if (p.slot) {
    const o = r.moves[p.to - 1]?.o;
    out.push(
      o !== undefined
        ? `${slotSide(p.slot, o, selfView)}のペア`
        : `${FACE_COLOR[p.slot[0]]}・${FACE_COLOR[p.slot[1]]}のペア`,
    );
  } else if (p.name === "OLL" || p.name === "PLL") {
    // 覚えた手順を回していればその名前（2 回に分けたら「T-perm・Ub-perm」）、なければ区間の始めの形（OLL は F2L、PLL は OLL まで済んだ状態）で
    const s = applyMoves(d.start, d.ids.slice(0, p.from));
    const n = p.name === "OLL" ? ollName(s, d.face) : pllName(s, d.face);
    const inside = (x: ShowPart) => show.steps[x.from].from >= p.from && show.steps[x.to - 1].from < p.to;
    const algs = show.parts.filter((x) => x.name && inside(x)).map((x) => x.name);
    if (p.to === p.from || n === "skip") out.push("スキップ");
    else if (algs.length) out.push(...algs);
    else if (n) out.push(p.name === "PLL" ? `${n}-perm` : n);
  }
  if (p.uncertain) out.push("推定の手を含む");
  return out.join("・");
}

// フェーズの表示名
const phaseTitle = (name: string) =>
  name.startsWith("F2L") ? `F2L ${name.slice(4)} つ目` : name;

// saved: データの画面から開いた記録（戻る。次のソルブ・開発用の書き出しを出さず、ライブを休ませない）
export interface SavedView {
  onBack: () => void;
}

export function ResultScreen({
  r,
  data,
  solves,
  saved,
}: {
  r: Solve;
  data: ResultData | null;
  solves: Solve[];
  saved?: SavedView;
}) {
  const gain = bestGain(solves, r);
  const failed = r.analysis === "failed" || r.analysis === "pending" || !data;
  return (
    <div class={`rs${failed ? " rs-failed" : ""}`}>
      <ResultTop r={r} gain={gain} saved={!!saved} solves={solves} />
      {failed || !data ? (
        <>
          <div class="rs-right">
            <div class="rs-spacer" />
            <ResultActions r={r} solves={solves} saved={saved} />
          </div>
        </>
      ) : (
        <ResultBody
          r={r}
          d={data}
          saved={!!saved}
          actions={<ResultActions r={r} solves={solves} saved={saved} />}
        />
      )}
    </div>
  );
}

// 上の帯（プレイ画面の帯と同じ形）: 確定の札・タイム・自己ベスト、下の 1 行に全体の手数・TPS・ao5・ao12
function ResultTop({ r, gain, saved, solves }: { r: Solve; gain: number | null; saved?: boolean; solves: Solve[] }) {
  const inferred = r.moves.filter((m) => m.inferred).length;
  const n = solves.length - solves.findIndex((x) => x.id === r.id);
  const label = r.analysis === "failed" ? "速報値" : r.analysis === "pending" ? "解析中" : r.analysis === "partial" ? "確定（一部推定）" : "確定";
  return (
    <header class={`rs-top${gain !== null ? " pb" : ""}`}>
      <div class="rs-top-label">
        <span>
          {label}　{saved ? new Date(r.date).toLocaleString() : n > 0 && n <= solves.length ? `ソルブ #${n}` : ""}
        </span>
      </div>
      <div class="rs-top-row">
        <div class="rs-time" key={`t-${r.id}-${r.penalty}`}>
          {formatTime(effectiveTime(r))}
          {r.penalty === "+2" && <small> +2</small>}
        </div>
        {gain !== null && <span class="rs-pb">自己ベスト −{(gain / 1000).toFixed(2)}</span>}
      </div>
      <div class="rs-sub">
        <span>{countMoves(r.moves.length, r.motion?.wide)} 手</span>
        <span>
          {r.tps.toFixed(2)} TPS
          {r.penalty === "+2" ? "（+2 込み）" : ""}
        </span>
        {!saved && <span>ao5 {formatTime(averageOf(solves, 5))}</span>}
        {!saved && <span>ao12 {formatTime(averageOf(solves, 12))}</span>}
        {inferred > 0 && <span>推定 {inferred} 手</span>}
      </div>
    </header>
  );
}

// ブロックの色（フェーズごとに違う色。間は灰色）
const BLOCK_COLOR: Record<string, string> = {
  クロス: "#5e8bff",
  "F2L 1": "#3ecf6e",
  "F2L 2": "#2ec4c4",
  "F2L 3": "#a77bf3",
  "F2L 4": "#f27ab8",
  OLL: "#ff9f43",
  PLL: "#8fd3ff",
};
const blockColor = (b: TimelineBlock) => (b.kind === "gap" ? "#5a5a62" : (BLOCK_COLOR[b.name] ?? "#4f8cff"));
const blockShort = (b: TimelineBlock) => (b.kind === "gap" ? "" : b.name);
// 狭いブロックの短い名前（F2L は番号だけ）
const blockTiny = (b: TimelineBlock) =>
  b.kind === "gap" ? "" : b.name.startsWith("F2L ") ? b.name.slice(4) : b.name === "クロス" ? "+" : b.name.slice(0, 1);
// ブロックの幅（画面の画素）に入る名前
const blockLabel = (b: TimelineBlock, px: number) =>
  px >= blockShort(b).length * 7 + 8 ? blockShort(b) : px >= 12 ? blockTiny(b) : "";

// actions: 下のボタン（横持ちでは右の列の下に）
function ResultBody({
  r,
  d,
  saved,
  actions,
}: {
  r: Solve;
  d: ResultData;
  saved: boolean;
  actions: preact.ComponentChildren;
}) {
  const notation = useStore(settingsStore, (s) => s.notation);
  const viewpoint = useStore(settingsStore, (s) => s.viewpoint);
  const mirror = useStore(controller.store, (s) => s.mirror);
  const demo = useStore(controller.store, (s) => s.demo);
  const selfView = viewpoint === "user" && !demo;
  const hold = holdWithDown(d.face);
  const [speed, setSpeed] = useState(1); // 再生の速さ（1 = 実際・2 = ½・4 = ¼）
  const [view, setView] = usePref<"show" | "camera" | "down">("view2", "show");
  // F2L の間、いま入れているペアを目立たせる（ほかを白っぽくする: src/ui/cubeScene.ts）
  const [glow, setGlow] = usePref<boolean>("f2lPair", true);
  const plan = useMemo(() => f2lPlan(d.stats.stages, d.ids.length), [r.id]);
  const rmoves = useMemo(() => replayMoves(r.moves, d.ids), [r.id, r.moves]);
  // 2 層回し・中層回しは 1 手で（中層回しの 2 手目は空: src/cube/wideMoves.ts）
  const labels = groupLabels(
    r.moves.map((m) => (notation === "relative" ? m.r : m.m)),
    r.motion?.wide,
  );
  const joined = useMemo(() => joinedMoves(r.moves.length, r.motion?.wide), [r.id, r.motion]);
  const ticker = useMemo(
    () =>
      r.moves.map((m, i) => ({
        s: rmoves[i].s,
        label: labels[i],
        ...(m.inferred ? { inferred: true } : {}),
      })),
    [r.id, notation],
  );
  // 手順の向き（既定）: 手順のまとまりの間は正面を固定し、のぞき込んだ傾き・持ち替えを入れた「見せる動き」（src/cube/solveShow.ts）
  const shown = useMemo(
    () =>
      solveShow(
        { start: d.start, moves: rmoves, timeMs: d.to, crossFace: d.stats.crossFace, poses: r.motion?.poses ?? r.poses, flip: selfView, wide: r.motion?.wide },
        (d.stats.phases ?? []).map((p) => p.to),
      ),
    [r.id, r.moves, selfView],
  );
  // 段階のブロックと TPS は、3D で見せる時刻から（計測した時刻の重なりをほどいた後: shownTimes）
  const { blocks, tps } = useMemo(() => {
    const input = statsInputFromSolve(r);
    const at = shownTimes(shown, input.moves.length, d.stats.start ?? 0, d.to);
    const timed = { ...input, moves: input.moves.map((m, i) => ({ ...m, ...at[i] })) };
    return { blocks: timelineBlocks(timed, solveStats(timed), GAP_MIN_MS, "next"), tps: tpsCurve(timed.moves, d.from, d.to, STEP_MS) };
  }, [shown]);
  const [step, setStep] = useState(-1);
  const api = useRef<ReplayApi | null>(null);
  const [playing, setPlaying] = useState(false);
  const [blockIdx, setBlockIdx] = useState(0);
  const [trackW, setTrackW] = useState(0); // タイムラインの幅（px。ブロックの名前が入るかを決める）
  const tRef = useRef(d.from);
  const clock = useRef<HTMLSpanElement>(null);
  const head = useRef<HTMLDivElement>(null);
  const tickerCanvas = useRef<HTMLCanvasElement>(null);
  const tickerSize = useRef<Size>({ w: 0, h: 0 });
  const track = useRef<HTMLCanvasElement>(null);
  const trackSize = useRef<Size>({ w: 0, h: 0 });
  const dragging = useRef<{ wasPlaying: boolean } | null>(null);
  // 再生位置は一定の速さで進める（3D は exact: 計測した時刻のとおりに回すので、この時計と一致する）。slow: 速さ（½ なら 2）
  const steady = useRef<{ wall0: number; t0: number; slow: number } | null>(null);
  const speedRef = useRef(speed);
  speedRef.current = speed;
  const raf = useRef(0);
  const span = d.to - d.from;

  // 今の手（t までに回し始めた最後の手）
  const curMove = (t: number) => {
    let k = -1;
    while (k + 1 < rmoves.length && rmoves[k + 1].s <= t) k++;
    // 中層回しの 2 手目は 1 手目と一緒
    while (k > 0 && joined[k]) k--;
    return k;
  };
  const blockAt = (t: number) => {
    let k = 0;
    for (let i = 0; i < blocks.length; i++) if (blocks[i].t0 <= t) k = i;
    return k;
  };
  // 再生位置を描く（時刻の数字・線と丸・手順の帯・ブロック）
  const show = (t: number) => {
    const tc = Math.min(d.to, Math.max(d.from, t));
    tRef.current = tc;
    if (clock.current) clock.current.textContent = sec(tc - d.from);
    if (head.current)
      head.current.style.transform = `translateX(${((tc - d.from) / span) * (trackSize.current.w || 0)}px)`;
    if (tickerCanvas.current && !tickerCanvas.current.hidden)
      drawTicker(
        tickerCanvas.current,
        tickerSize.current,
        ticker,
        tc,
        curMove(tc),
        TICKER_SPAN_MS,
        INK,
      );
    const bi = blockAt(tc);
    setBlockIdx((q) => (q === bi ? q : bi));
  };
  const loop = () => {
    const s = steady.current;
    if (!s) return;
    const t = s.t0 + (performance.now() - s.wall0) / s.slow;
    show(t);
    if (t < d.to) raf.current = requestAnimationFrame(loop);
    else steady.current = null;
  };
  const startSteady = (t: number) => {
    steady.current = { wall0: performance.now(), t0: t, slow: speedRef.current };
    cancelAnimationFrame(raf.current);
    raf.current = requestAnimationFrame(loop);
  };
  const stopSteady = () => {
    steady.current = null;
    cancelAnimationFrame(raf.current);
  };
  useEffect(() => () => cancelAnimationFrame(raf.current), []);

  // TPS の曲線（大きさが変わったときだけ描く）と、手順の帯の大きさ
  useEffect(() => {
    const c = track.current;
    if (!c) return;
    const draw = () => {
      drawTrack(c, trackSize.current, { tps, from: d.from, to: d.to, ink: INK });
      setTrackW(trackSize.current.w);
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

  // 再生している間はライブの認識を休ませる（止めたら・画面を離れたら解く）。データの画面から開いた記録では休ませない
  useEffect(() => {
    if (saved) return;
    controller.liveRest.replay(playing, performance.now());
    (
      window as unknown as { __cubevisionResultPlaying?: boolean }
    ).__cubevisionResultPlaying = playing; // E2E が読む
  }, [playing]);
  useEffect(
    () => () => {
      if (!saved) controller.liveRest.replay(false, performance.now());
    },
    [],
  );

  const playFrom = (t: number) => {
    api.current?.playFrom(t);
    startSteady(t);
    show(t);
  };
  // 答えが出た時点で 1 回、最初から実際の速さで再生する
  const onApi = (a: ReplayApi) => {
    const first = !api.current;
    api.current = a;
    // 見え方を切り替えたときは、いまの再生位置のまま（再生していれば続ける）
    if (first) playFrom(d.from);
    else if (steady.current) playFrom(tRef.current);
    else a.seek(tRef.current);
  };
  // 速さを変えたら、いまの再生位置からその速さで（3D も同じ時刻から）
  const speedSeen = useRef(speed);
  useEffect(() => {
    if (speedSeen.current === speed) return;
    speedSeen.current = speed;
    if (steady.current) playFrom(tRef.current);
  }, [speed]);
  const pause = () => {
    stopSteady();
    // 3D が遅れていたら、再生位置の状態にそろえる
    api.current?.seek(tRef.current);
  };
  const toggle = () => {
    if (playing) pause();
    else playFrom(tRef.current >= d.to - 1 ? d.from : tRef.current);
  };
  const seekTo = (t: number, play: boolean) => {
    if (play) playFrom(t);
    else {
      stopSteady();
      api.current?.seek(t);
      show(t);
    }
  };

  // タイムラインをなぞる: 再生位置を動かす（なぞっている間は止め、離したら前の状態に戻す）
  const tAtX = (e: PointerEvent) => {
    const el = e.currentTarget as HTMLElement;
    const rc = el.getBoundingClientRect();
    return (
      d.from +
      Math.min(1, Math.max(0, (e.clientX - rc.left) / Math.max(1, rc.width))) *
        span
    );
  };
  const onDown = (e: PointerEvent) => {
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    dragging.current = { wasPlaying: playing };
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

  const b = blocks[blockIdx];
  const look = useMemo(() => (glow ? (k: number) => f2lLook(d.face, plan[k] ?? null) : undefined), [glow, plan]);
  const pct = (t: number) => `${(((t - d.from) / span) * 100).toFixed(3)}%`;
  return (
    <>
      <div class="rs-hero">
        <div class="rs-cube">
          {view === "show" ? (
            <>
              <SolveCube
                show={shown}
                start={d.start}
                moves={d.ids}
                from={d.from}
                to={d.to}
                slow={speed}
                look={look}
                api={onApi}
                onStep={setStep}
                onTurn={() => controller.turnSound()}
                onPlaying={(p) => {
                  setPlaying(p);
                  if (!p && !steady.current) show(tRef.current);
                }}
              />
              <span class="rs-now" aria-hidden="true">
                {shown.steps[step]?.label ?? ""}
              </span>
            </>
          ) : (
            <ReplayCube
              bare
              exact
              view={view === "down" ? "down" : "camera"}
              slotFront
              glow={glow}
              slow={speed}
              setupAlg={r.scramble}
              moves={rmoves}
              from={0}
              poses={r.poses}
              {...(r.motion ? { motion: r.motion } : {})}
              onTurn={() => controller.turnSound()}
              mirror={mirror && !demo}
              solverFlip={selfView}
              downOrient={hold.o}
              downLabel=""
              crossFace={d.face}
              plan={plan}
              labels={labels}
              api={onApi}
              onPlaying={(p) => {
                setPlaying(p);
                if (!p && !steady.current) show(tRef.current);
              }}
            />
          )}
          {/* 再生の操作は 3D の左上・再生位置は右上に文字だけ（M: 2026-12 のデザインの一新） */}
          <div class="rs-ovl">
            <button type="button" class="rs-playbtn" onClick={toggle} aria-label={playing ? "一時停止" : "再生"}>
              {playing ? "■ 停止" : "▶ 再生"}
            </button>
            <div class="rs-speeds" role="radiogroup" aria-label="再生の速さ">
              {SPEEDS.map((x) => (
                <button key={x.slow} type="button" role="radio" aria-checked={speed === x.slow} onClick={() => setSpeed(x.slow)}>
                  {x.label}
                </button>
              ))}
            </div>
            <button type="button" class="rs-glow" aria-pressed={glow} onClick={() => setGlow(!glow)} title="F2L で、いま入れているペアを目立たせる">
              F2L ペア
            </button>
            <div class="rs-views" role="radiogroup" aria-label="3D の向き">
              {(
                [
                  ["show", "手順の向き"],
                  ["camera", "実際の向き"],
                  ["down", "見やすい向き"],
                ] as const
              ).map(([id, label]) => (
                <button key={id} type="button" role="radio" aria-checked={view === id} onClick={() => setView(id)}>
                  {label}
                </button>
              ))}
            </div>
          </div>
          <span class="rs-clock">
            <span ref={clock}>0.00</span>
          </span>
        </div>

      </div>
      <div class="rs-right">
        <section class="rs-timeline" aria-label="タイムライン">
          {view === "show" && <SolveLine show={shown} step={step} />}
          <canvas
            ref={tickerCanvas}
            class="rs-ticker"
            hidden={view === "show"}
            aria-label="再生位置のまわりの手順"
          />
          <div class="rs-blocks">
            {blocks.map((x, i) => (
              <button
                key={`${x.name}-${i}`}
                type="button"
                class={`rs-block${x.kind === "gap" ? " gap" : ""}${i === blockIdx ? " on" : ""}`}
                style={{
                  left: pct(x.t0),
                  width: pct(d.from + Math.max(1, x.t1 - x.t0)),
                  "--c": blockColor(x),
                }}
                aria-label={
                  x.kind === "gap"
                    ? `間（${x.name}）へ`
                    : `${phaseTitle(x.name)}へ`
                }
                onClick={() => seekTo(x.t0 + 1, !!steady.current)}
              >
                <span>{blockLabel(x, ((x.t1 - x.t0) / span) * trackW)}</span>
              </button>
            ))}
          </div>
          <div
            class="rs-track"
            onPointerDown={onDown}
            onPointerMove={onMove}
            onPointerUp={onUp}
            onPointerCancel={onUp}
          >
            <canvas ref={track} aria-label="TPS の推移" />
            <div class="rs-head" ref={head} aria-hidden="true">
              <i />
            </div>
          </div>
          <div class="rs-axis" aria-hidden="true">
            <span>0</span>
            <span>TPS</span>
            <span>{sec(span)}</span>
          </div>
        </section>
        {r.analysis === "partial" && <p class="rs-note warn">{edgeNote(r)}</p>}
        {b && (
          <BlockInfo
            key={`${b.name}-${blockIdx}`}
            b={b}
            d={d}
            r={r}
            show={shown}
            selfView={selfView}
            hold={hold.o}
          />
        )}
        {actions}
      </div>
    </>
  );
}

function edgeNote(r: Solve): string {
  const e = r.liveEdges ?? [];
  const which =
    e.length === 2
      ? "始まりと終わり"
      : e[0] === "start"
        ? "始まり"
        : e[0] === "end"
          ? "終わり"
          : "端の一部";
  return `タイムの${which}は録画から決められず、リアルタイムの値です。`;
}

// 今いるブロック（フェーズか、フェーズの間の回していなかった時間。変わったら短いフェードで切り替わる: key）
function BlockInfo({
  b,
  d,
  r,
  show,
  selfView,
  hold,
}: {
  b: TimelineBlock;
  d: ResultData;
  r: Solve;
  show: SolveShow;
  selfView: boolean;
  hold: number;
}) {
  const note = useMemo(
    () =>
      b.phase
        ? phaseNote(b.phase, d, r, show, selfView)
        : b.name.split("→").map(phaseTitle).join(" → "),
    [b, show],
  );
  return (
    <section
      class="rs-phase"
      style={{ "--c": blockColor(b) }}
      aria-live="polite"
    >
      <div class="rs-phase-head">
        <h2>{b.kind === "gap" ? "回していない間" : phaseTitle(b.name)}</h2>
        {b.phase?.slot && (
          <span class="rs-pair" aria-hidden="true">
            {b.phase.slot.map((f) => (
              <i key={f} style={{ background: FACE_COLORS[f] }} />
            ))}
          </span>
        )}
        {note && <span>{note}</span>}
      </div>
      <div class="rs-nums">
        <div>
          <small>時間</small>
          <b>
            {sec(b.ms)}
            {b.kind === "gap" && b.uncertain && (
              <em title="推定の手の前後">?</em>
            )}
          </b>
        </div>
        {b.kind === "phase" && (
          <>
            <div>
              <small>手数</small>
              <b>{b.moves}</b>
            </div>
            <div>
              <small>TPS</small>
              <b>{b.tps.toFixed(1)}</b>
            </div>
            <div>
              <small>止まり</small>
              <b>
                {sec(b.idleMs)}
                {b.phase?.idleUncertain && (
                  <em title="推定の手の前後を含む">?</em>
                )}
              </b>
            </div>
          </>
        )}
      </div>
      {b.name === "クロス" && <XCrossTip d={d} hold={hold} />}
    </section>
  );
}

// おすすめの X クロス（optimalXCross）。表記はクロスの面を下にした持ち方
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

// 下: 次のソルブ・共有・+2・DNF・削除・開発用の書き出し（今の止めた後の画面と同じ動き）。saved は次のソルブ・書き出しの代わりに戻る
function ResultActions({ r, solves, saved }: { r: Solve; solves: Solve[]; saved?: SavedView }) {
  const reads = r.liveReads;
  return (
    <div class="rs-actions">
      <div class="rs-bar">
      {!saved && (
        <button class="btn primary rs-next" onClick={() => newScramble()}>
          次のソルブ
        </button>
      )}
      <div class="rs-links">
        {saved && (
          <button class="sp-text" onClick={saved.onBack}>
            戻る
          </button>
        )}
        <button class="sp-text" onClick={() => shareSolve(r, solves)}>
          共有
        </button>
        <PenaltyRow solve={r} onDeleted={saved?.onBack} />
      </div>
      </div>
      {(reads || r.settleMs !== undefined) && (
        <p class="rs-foot">
          {reads
            ? `ライブが読んだマス ${reads.cells.toLocaleString()}（1 フレーム平均 ${(reads.cells / Math.max(1, reads.frames)).toFixed(1)}）`
            : ""}
          {reads && r.settleMs !== undefined ? "・" : ""}
          {r.settleMs !== undefined
            ? `止めてから ${(r.settleMs / 1000).toFixed(1)} 秒で${r.analysis === "failed" ? "速報値" : "確定"}`
            : ""}
        </p>
      )}
      {!saved && <DevExport />}
    </div>
  );
}
