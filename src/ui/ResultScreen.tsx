// リザルト画面（止めた後の画面で精密解析の答えが出たら。src/ui/StoppedScreen.tsx から）: タイムラインを中心に、ソルブを再生しながら見る。
//   上の帯: タイム（自己ベストなら札）。その下にソルブ中と同じ大きさの正方形の 3D（右上に手数・TPS を重ねる。src/ui/SolveCube.tsx。
//     答えが出た時点で 1 回、最初から実際の速さで再生する）
//   残りの半分に、上から: いまの手順のまとまり（SolveLine）・再生の操作（再生・速さ・F2L のペア・見やすい向き・秒数）・タイムライン（ブロックの帯・
//     TPS の曲線・再生位置。なぞると動く）・今いるブロックの数字・X クロス（押すと 3D が回して見せる: src/ui/XCross.tsx）・次のソルブなどのボタン。
//     ここまでを 1 画面に収め、細かい数字と開発用の書き出しは下へスクロールした先（ResultMore）
//   3D の向きは「手順の向き」（既定。正面を固定した見せる動き: src/cube/solveShow.ts）と「見やすい向き」（手はスローで、いまそろえている
//     ピースをずっと追う: src/cube/easyView.ts）を切り替える（端末に覚える）
//   動画と比べる（残した動画があるとき: src/app/clips.ts）: ソルブ中と同じ 2 分割（実際の動画の切り抜き・同じ角度の 3D）と細いタイムラインに、
//     同じ部品のまま並べ替える（.rs-cmp。移り方は src/ui/compareSlide.ts）。時計は動画（src/ui/ClipVideo.tsx）
// データの画面から記録を開いたとき（src/ui/SolveScreen.tsx）も同じ画面（saved: 次のソルブ・開発用の書き出しの代わりに「データに戻る」。ライブは休ませない）
// 数字は src/cube/solveStats.ts から。再生している間はライブの認識を休ませる（controller.liveRest.replay。止めたら解く）。
// 速報値（failed）はタイムと速報値の印だけ（タイムラインは出さない）。一部推定（partial）は端が不確かなことを出す
import { createPortal } from "preact/compat";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import { requestedFacing } from "../app/cameraPick";
import { clipStore, compareStore, openClip } from "../app/clips";
import { controller } from "../app/controller";
import { settingsStore } from "../app/settings";
import { type Solve, effectiveTime, formatTime } from "../app/storage";
import { useStore } from "../app/store";
import { newScramble, noteBestDown } from "../app/timer";
import { easyEyes, easyPace, easyPath, evenPace, type Pace } from "../cube/easyView";
import { statesOf } from "../cube/stages";
import { crossLook, f2lLook, f2lPlan } from "../cube/f2l";
import {
  type CubeState,
  applyMoves,
  moveIndex,
  parseMoves,
  solvedState,
} from "../cube/model";
import { ollName, pllName } from "../cube/pll";
import {
  type PhaseStat,
  type SolveStats,
  type TimelineBlock,
  solveStats,
  statsInputFromSolve,
  timelineBlocks,
  tpsCurve,
} from "../cube/solveStats";
import { countMoves } from "../cube/wideMoves";
import { Band } from "./Band";
import { ClipVideo, type VideoApi } from "./ClipVideo";
import { DevExport } from "./DevExport";
import { FACE_COLORS } from "./cubeScene";
import { bestDownOf } from "../app/angleTarget";
import { setAngleAdvice } from "../app/captureGuide";
import { viewAngle } from "../cube/viewAngle";
import { type ShowPart, type SolveShow, shownTimes, solveShow } from "../cube/solveShow";
import { type ReplayApi, SolveCube, SolveLine } from "./SolveCube";
import { replayMoves } from "./replayMoves";
import { baseColors } from "./accent";
import { useCompareSlide } from "./compareSlide";
import { drawTrack } from "./resultDraw";
import { shareSolve } from "./shareCard";
import { PenaltyRow, bestGain } from "./solveUi";
import { type Size, watchSize } from "./stopDraw";
import { XCrossCube, useXCross } from "./XCross";

const STEP_MS = 100; // TPS の曲線の区間
const GAP_MIN_MS = 150; // フェーズの間をブロックにする長さ

const sec = (ms: number) => (Math.max(0, ms) / 1000).toFixed(2);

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

// OLL・PLL の名前: 覚えた手順を回していればその名前（2 回に分けたら「T-perm・Ub-perm」）、なければ区間の始めの形（OLL は F2L、PLL は OLL まで
// 済んだ状態）で
function algName(p: PhaseStat, d: ResultData, show: SolveShow): string {
  if (p.name !== "OLL" && p.name !== "PLL") return "";
  const s = applyMoves(d.start, d.ids.slice(0, p.from));
  const n = p.name === "OLL" ? ollName(s, d.face) : pllName(s, d.face);
  const inside = (x: ShowPart) => show.steps[x.from].from >= p.from && show.steps[x.to - 1].from < p.to;
  const algs = show.parts.filter((x) => x.name && inside(x)).map((x) => x.name);
  if (p.to === p.from || n === "skip") return "スキップ";
  if (algs.length) return algs.join("・");
  return n ? (p.name === "PLL" ? `${n}-perm` : n) : "";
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
  const [cmp, setCmp] = useState(false); // 動画と比べる
  useLayoutEffect(() => {
    compareStore.set({ on: cmp });
    return () => compareStore.set({ on: false });
  }, [cmp]);
  return (
    <>
    <div class={`rs${failed ? " rs-failed" : ""}${cmp ? " rs-cmp" : ""}`}>
      {!cmp && <ResultTop r={r} gain={gain} saved={!!saved} solves={solves} />}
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
          cmp={cmp}
          setCmp={setCmp}
          actions={<ResultActions r={r} solves={solves} saved={saved} />}
        />
      )}
    </div>
    {!cmp && <ResultMore r={r} d={failed ? null : data} saved={!!saved} />}
    </>
  );
}

// 上の帯: 確定の札・タイム・自己ベスト
function ResultTop({ r, gain, saved, solves }: { r: Solve; gain: number | null; saved?: boolean; solves: Solve[] }) {
  const n = solves.length - solves.findIndex((x) => x.id === r.id);
  const label = r.analysis === "failed" ? "速報値" : r.analysis === "pending" ? "解析中" : r.analysis === "partial" ? "確定（一部推定）" : "確定";
  return (
    <Band
      cls={`rs-top${gain !== null ? " pb" : ""}`}
      label={`${label}　${saved ? new Date(r.date).toLocaleString([], { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" }) : n > 0 && n <= solves.length ? `ソルブ #${n}` : ""}`}
      main={
        <span class="rs-time" key={`t-${r.id}-${r.penalty}`}>
          {formatTime(effectiveTime(r))}
          {r.penalty === "+2" && <small> +2</small>}
        </span>
      }
      side={gain !== null && <span class="rs-pb">自己ベスト −{(gain / 1000).toFixed(2)}</span>}
    />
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

// 見せる動き（src/cube/solveShow.ts）。3D とスマホの角度が同じものを使うので、最後の 1 つを覚えておく
let lastShow: { moves: Solve["moves"]; motion: Solve["motion"]; flip: boolean; tight: boolean; show: SolveShow } | null = null;
// tight: 動画と比べるとき（手の時刻を動画にいちばん近く）
function showOf(r: Solve, d: ResultData, flip: boolean, tight = false): SolveShow {
  if (lastShow?.moves === r.moves && lastShow.motion === r.motion && lastShow.flip === flip && lastShow.tight === tight) return lastShow.show;
  const show = solveShow(
    { start: d.start, moves: replayMoves(r.moves, d.ids), timeMs: d.to, crossFace: d.stats.crossFace, poses: r.motion?.poses ?? r.poses, flip, wide: r.motion?.wide, tight },
    (d.stats.phases ?? []).map((p) => p.to),
  );
  lastShow = { moves: r.moves, motion: r.motion, flip, tight, show };
  return show;
}

// actions: 下のボタン（横持ちでは右の列の下に）
function ResultBody({
  r,
  d,
  saved,
  cmp,
  setCmp,
  actions,
}: {
  r: Solve;
  d: ResultData;
  saved: boolean;
  cmp: boolean;
  setCmp: (on: boolean) => void;
  actions: preact.ComponentChildren;
}) {
  const viewpoint = useStore(settingsStore, (s) => s.viewpoint);
  const demo = useStore(controller.store, (s) => s.demo);
  // 撮ったカメラの向き。印のない前の記録は、今のカメラ（まだ開いていなければ、これから開くカメラ）と同じとみなす
  const cameraOn = useStore(controller.store, (s) => s.camera === "on");
  const facing = useStore(settingsStore, (s) => requestedFacing(s, []));
  const selfView = r.view ? r.view === "user" : !demo && (cameraOn || !facing ? viewpoint : facing) === "user";
  // おすすめの X クロス。押すと、ソルブの 3D の上に重ねた別の 3D が回して見せる
  const xc = useXCross(d.start, d.face);
  const [xOn, setXOn] = useState(false);
  const [xStep, setXStep] = useState(-1);
  const x = xOn && xc && xc !== "busy" ? xc : null;
  const inferred = r.moves.filter((m) => m.inferred).length;
  const [view, setView] = usePref<"show" | "easy">("view3", "show");
  const easy = view === "easy" && !cmp;
  // 再生の速さ（1 = 実際・2 = ½・4 = ¼）。見やすい向きははじめから ¼（向きごとに持つ）
  const [speeds, setSpeeds] = useState({ show: 1, easy: 4, cmp: 1 });
  const speedOf = cmp ? "cmp" : view;
  const speed = speeds[speedOf];
  const setSpeed = (slow: number) => setSpeeds((s) => ({ ...s, [speedOf]: slow }));
  const lines = useStore(settingsStore, (s) => s.compareLines);
  const hasClip = useStore(clipStore, (s) => s.ids.includes(r.id));
  const vid = useRef<VideoApi | null>(null); // 動画と比べているときの動画
  const clock = () => vid.current?.now() ?? null;
  // F2L の間、いま入れているペアを目立たせる（ほかを白っぽくする: src/ui/cubeScene.ts）
  const [glow, setGlow] = usePref<boolean>("f2lPair", true);
  const plan = useMemo(() => f2lPlan(d.stats.stages, d.ids.length), [r.id]);
  // 手順の向き（既定）: 手順のまとまりの間は正面を固定し、読んだ向きのとおりに傾き・持ち替える「見せる動き」（src/cube/solveShow.ts）
  const shown = useMemo(() => showOf(r, d, selfView), [r.id, r.moves, r.motion, selfView]); // motion は手順の少し後に届く
  // 動画と比べるときは、いつもカメラから見た向きで（自分の方を向いたカメラでも、映像と同じ側から）
  const onCube = useMemo(() => (cmp ? showOf(r, d, false, true) : shown), [shown, cmp]);
  // 段階のブロックと TPS は、3D で見せる時刻から（計測した時刻の重なりをほどいた後: shownTimes）
  const { blocks, tps } = useMemo(() => {
    const input = statsInputFromSolve(r);
    const at = shownTimes(shown, input.moves.length, d.stats.start ?? 0, d.to);
    const timed = { ...input, moves: input.moves.map((m, i) => ({ ...m, ...at[i] })) };
    return { blocks: timelineBlocks(timed, solveStats(timed), GAP_MIN_MS, "next"), tps: tpsCurve(timed.moves, d.from, d.to, STEP_MS) };
  }, [shown]);
  // 見やすい向き: 手はスローで、いまそろえているピース（クロスのエッジ・F2L のペア）をずっと追う（src/cube/easyView.ts）
  const pace = useMemo(() => (easy ? easyPace(shown, speed) : evenPace(speed)), [shown, easy, speed]);
  const path = useMemo(
    () =>
      easy
        ? easyPath(easyEyes({ show: shown, states: statesOf(d.start, d.ids), moves: d.ids, face: d.face, cross: d.stats.stages?.cross ?? 0, plan, pace }), pace, d.to)
        : null,
    [shown, easy, pace],
  );
  const [step, setStep] = useState(-1);
  const api = useRef<ReplayApi | null>(null);
  const [playing, setPlaying] = useState(false);
  const [aimed, setAimed] = useState(false); // 3D を見る角度を指で変えている
  const [blockIdx, setBlockIdx] = useState(0);
  const [trackW, setTrackW] = useState(0); // タイムラインの幅（px。ブロックの名前が入るかを決める）
  const tRef = useRef(d.from);
  const clockEl = useRef<HTMLSpanElement>(null);
  const head = useRef<HTMLDivElement>(null);
  const track = useRef<HTMLCanvasElement>(null);
  const trackSize = useRef<Size>({ w: 0, h: 0 });
  const dragging = useRef<{ wasPlaying: boolean } | null>(null);
  // 再生位置は 3D と同じ時計で進める（wall0 の時に再生の時間 w0。pace: 再生の時間 ⇔ ソルブの時刻）
  const steady = useRef<{ wall0: number; w0: number; pace: Pace } | null>(null);
  const paceRef = useRef(pace);
  paceRef.current = pace;
  const raf = useRef(0);
  const span = d.to - d.from;

  const blockAt = (t: number) => {
    let k = 0;
    for (let i = 0; i < blocks.length; i++) if (blocks[i].t0 <= t) k = i;
    return k;
  };
  // 再生位置を描く（時刻の数字・線と丸・手順の帯・ブロック）
  const show = (t: number) => {
    const tc = Math.min(d.to, Math.max(d.from, t));
    tRef.current = tc;
    if (clockEl.current) clockEl.current.textContent = sec(tc - d.from);
    if (head.current)
      head.current.style.transform = `translateX(${((tc - d.from) / span) * (trackSize.current.w || 0)}px)`;
    const bi = blockAt(tc);
    setBlockIdx((q) => (q === bi ? q : bi));
  };
  const loop = () => {
    const s = steady.current;
    if (!s) return;
    const at = performance.now();
    const c = clock();
    if (c !== null) Object.assign(s, { wall0: at, w0: s.pace.wall(c) });
    const t = c ?? s.pace.at(s.w0 + at - s.wall0);
    show(t);
    if (t < d.to) raf.current = requestAnimationFrame(loop);
    else {
      steady.current = null;
      vid.current?.seek(d.to);
    }
  };
  const startSteady = (t: number) => {
    steady.current = { wall0: performance.now(), w0: paceRef.current.wall(t), pace: paceRef.current };
    cancelAnimationFrame(raf.current);
    raf.current = requestAnimationFrame(loop);
  };
  const stopSteady = () => {
    steady.current = null;
    cancelAnimationFrame(raf.current);
  };
  useEffect(() => () => cancelAnimationFrame(raf.current), []);

  // TPS の曲線（大きさ・文字の色が変わったときだけ描く）
  const ink = useStore(settingsStore, (s) => baseColors(s, s.accent).ink);
  useEffect(() => {
    const c = track.current;
    if (!c) return;
    const draw = () => {
      drawTrack(c, trackSize.current, { tps, from: d.from, to: d.to, ink: { line: ink, fill: ink } });
      setTrackW(trackSize.current.w);
      show(tRef.current);
    };
    draw();
    return watchSize(c, trackSize.current, draw);
  }, [r.id, ink]);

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
    setXOn(false);
    vid.current?.play(t, speed);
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
  // 速さ・向きを変えたら、いまの再生位置からその速さで（3D も同じ時刻から）
  const paceSeen = useRef(pace);
  useEffect(() => {
    if (paceSeen.current === pace) return;
    paceSeen.current = pace;
    if (steady.current) playFrom(tRef.current);
  }, [pace]);
  const pause = () => {
    stopSteady();
    vid.current?.seek(tRef.current);
    // 3D が遅れていたら、再生位置の状態にそろえる
    api.current?.seek(tRef.current);
  };
  const playX = () => {
    if (x) return setXOn(false);
    pause();
    setXStep(-1);
    setXOn(true);
  };
  const toggle = () => {
    if (playing) pause();
    else playFrom(tRef.current >= d.to - 1 ? d.from : tRef.current);
  };
  const seekTo = (t: number, play: boolean) => {
    if (play) playFrom(t);
    else {
      setXOn(false);
      stopSteady();
      vid.current?.seek(t);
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

  // 動画と比べる画面との行き来（src/ui/compareSlide.ts）。開き終わって、動画も開いたら再生する
  const hero = useRef<HTMLDivElement>(null);
  const videoOpen = useRef(false);
  const slide = useCompareSlide({
    on: cmp,
    setOn: setCmp,
    hero,
    before: (open) => {
      pause();
      if (!open) return;
      videoOpen.current = false;
      if (tRef.current >= d.to - 1) seekTo(d.from, false);
    },
    opened: () => {
      if (videoOpen.current && !dragging.current) playFrom(tRef.current);
    },
  });
  useLayoutEffect(() => {
    if (!cmp) vid.current = null;
    show(tRef.current);
  }, [cmp]);
  const onVideo = (a: VideoApi | null) => {
    vid.current = a;
    videoOpen.current = true;
    a?.seek(tRef.current);
    if (!slide.moving() && !steady.current && !dragging.current) playFrom(tRef.current);
  };
  // 1 手ずつ: 手が終わった所へ（戻るときは、いまの手の前へ）
  const hop = (dir: 1 | -1) => {
    // 回し終わりの時刻は「動いていた最後のフレーム」と「止まった最初のフレーム」の間なので、止まったフレームが出るように少し後へ
    const ends = [d.from, ...onCube.steps.filter((s) => s.moves.length).map((s) => Math.min(d.to, s.t1 + 20))];
    const t = tRef.current;
    const to = dir > 0 ? ends.find((e) => e > t + 1) : ends.filter((e) => e < t - 1).pop();
    if (to !== undefined) seekTo(to, false);
  };

  const b = blocks[blockIdx];
  // 見やすい向きでは、クロスの間もクロスのエッジを目立たせる
  const cross = d.stats.stages?.cross ?? 0;
  const look = useMemo(() => (glow ? (k: number) => (easy && k < cross ? crossLook(d.face) : f2lLook(d.face, plan[k] ?? null)) : undefined), [glow, plan, easy]);
  const pct = (t: number) => `${(((t - d.from) / span) * 100).toFixed(3)}%`;
  return (
    <>
      {cmp && (
        <>
          <Band
            cls="rs-cmp-band"
            label={
              <button type="button" class="pl-back rs-cmp-back" onClick={() => slide.go(false)}>
                ‹ リザルトに戻る
              </button>
            }
            right={<span class="pl-label">{b ? (b.kind === "gap" ? "回していない間" : phaseTitle(b.name)) : ""}</span>}
            main={<span ref={clockEl}>0.00</span>}
            side={
              <div class="pl-moves live">
                {onCube.steps.slice(Math.max(0, step - 3), step + 1).map((s, i, a) => (
                  <span key={step - a.length + 1 + i} class={`mv ${i === a.length - 1 ? "next" : "after"}`}>
                    {s.label}
                  </span>
                ))}
              </div>
            }
          />
          <ClipVideo open={() => openClip(r.id)} id={r.id} from={d.from} to={d.to} lines={lines} onReady={onVideo} onTap={toggle} />
        </>
      )}
      <div class="rs-hero" ref={hero}>
        {(hasClip || cmp) && (
          <button type="button" class="rs-grip" {...slide.grip} aria-label={cmp ? "リザルトに戻る" : "動画と比べる"}>
            <svg viewBox="0 0 12 12" aria-hidden="true">
              <path d="M1.5 3.5 6 8l4.5-4.5" />
            </svg>
            {!cmp && <span>動画</span>}
          </button>
        )}
        <div class="rs-cube">
          <SolveCube
            show={onCube}
            start={d.start}
            moves={d.ids}
            from={d.from}
            to={d.to}
            pace={pace}
            path={path}
            look={cmp ? undefined : look}
            clock={clock}
            camera={cmp || !selfView}
            api={onApi}
            onStep={setStep}
            onTurn={(ms) => controller.turnSound(ms)}
            onAim={setAimed}
            onPlaying={(p) => {
              setPlaying(p);
              if (!p && !steady.current) show(tRef.current);
            }}
          />
          <span class="rs-now" aria-hidden="true">
            {x ? (x.labels[xStep] ?? "") : (shown.steps[step]?.label ?? "")}
          </span>
          {x && (
            <div class="rs-x">
              <XCrossCube x={x} start={d.start} face={d.face} onStep={setXStep} />
            </div>
          )}
          <div class="rs-sum">
            <span>{countMoves(r.moves.length, r.motion?.wide)} 手</span>
            <span>{r.tps.toFixed(2)} TPS</span>
            {inferred > 0 && <span>推定 {inferred} 手</span>}
          </div>
          {aimed && !x && (
            <button type="button" class="rs-aim" onClick={() => api.current?.resetAim()} aria-label="見る角度を元に戻す">
              ↺ 元に戻す
            </button>
          )}
        </div>
      </div>
      {cmp && hero.current && (
        <ResultGhost host={hero.current.closest(".sp-is-result")!.parentElement!} draw={(c) => drawTrack(c, { w: c.clientWidth, h: c.clientHeight }, { tps, from: d.from, to: d.to, ink: { line: ink, fill: ink } })}>
          <section class="rs-timeline">
            <SolveLine show={shown} step={step} />
            <div class="rs-ctl">
              <button class="rs-playbtn">▶ 再生</button>
              <div class="rs-speeds">
                {SPEEDS.map((v) => (
                  <button key={v.slow} aria-checked={speeds[view] === v.slow}>
                    {v.label}
                  </button>
                ))}
              </div>
              <button aria-pressed={glow}>F2L ペア</button>
              <button aria-pressed={view === "easy"}>見やすい向き</button>
              <span class="rs-clock">0.00</span>
            </div>
            <div class="rs-tl">
              <div class="rs-blocks" />
              <div class="rs-track">
                <canvas />
                <small>TPS</small>
              </div>
            </div>
          </section>
          {b && <BlockInfo b={b} name={b.phase ? algName(b.phase, d, shown) : ""} />}
          {xc && xc !== "busy" && (
            <button class="rs-xc">
              <span>▶ X クロス {xc.moves.length} 手</span>
              <b>{xc.labels.join(" ")}</b>
            </button>
          )}
          {actions}
        </ResultGhost>
      )}
      <div class="rs-right">
        <section class="rs-timeline" aria-label="タイムライン">
          {!cmp && <SolveLine show={x ? x.show : shown} step={x ? xStep : step} />}
          {!cmp && (
            <div class="rs-ctl">
              <button type="button" class="rs-playbtn" onClick={toggle} aria-label={playing ? "一時停止" : "再生"}>
                {playing ? "■ 停止" : "▶ 再生"}
              </button>
              <div class="rs-speeds" role="radiogroup" aria-label="再生の速さ">
                {SPEEDS.map((v) => (
                  <button key={v.slow} type="button" role="radio" aria-checked={speed === v.slow} onClick={() => setSpeed(v.slow)}>
                    {v.label}
                  </button>
                ))}
              </div>
              <button type="button" class="rs-glow" aria-pressed={glow} onClick={() => setGlow(!glow)} title="F2L で、いま入れているペアを目立たせる">
                F2L ペア
              </button>
              <button type="button" class="rs-easy" aria-pressed={easy} onClick={() => (setXOn(false), setView(easy ? "show" : "easy"))} title="手はスローで、いまそろえているピースをずっと追う">
                見やすい向き
              </button>
              <span class="rs-clock" ref={clockEl}>
                0.00
              </span>
            </div>
          )}
          <div class="rs-tl">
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
            <small aria-hidden="true">TPS</small>
            <div class="rs-head" ref={head} aria-hidden="true">
              <i />
            </div>
          </div>
          </div>
          {cmp && (
            <div class="rs-cmp-ctl">
              <button type="button" class="rs-cmp-back side" onClick={() => slide.go(false)}>
                ‹ 戻る
              </button>
              <button type="button" onClick={() => hop(-1)} aria-label="1 手戻る">
                ‹ 1 手
              </button>
              <button type="button" class="on" onClick={toggle}>
                {playing ? "■ 停止" : "▶ 再生"}
              </button>
              <button type="button" onClick={() => hop(1)} aria-label="1 手進む">
                1 手 ›
              </button>
              <span role="radiogroup" aria-label="再生の速さ">
                {SPEEDS.map((x) => (
                  <button key={x.slow} type="button" role="radio" aria-checked={speed === x.slow} onClick={() => setSpeed(x.slow)}>
                    {x.label}
                  </button>
                ))}
              </span>
            </div>
          )}
        </section>
        {b && !cmp && <BlockInfo b={b} name={b.phase ? algName(b.phase, d, shown) : ""} />}
        {!cmp && xc && (
          <button type="button" class="rs-xc" aria-pressed={!!x} disabled={xc === "busy"} onClick={playX}>
            {xc === "busy" ? (
              <span>X クロスを計算しています…</span>
            ) : (
              <>
                <span>{x ? "■" : "▶"} X クロス {xc.moves.length} 手</span>
                <b>{xc.labels.join(" ")}</b>
              </>
            )}
          </button>
        )}
        {!cmp && actions}
      </div>
    </>
  );
}

// 動画と比べる画面へ移る間だけ見せる、リザルトの 3D の下（横持ちは右）の部分の写し。同じ CSS で同じ場所に置く（src/ui/compareSlide.ts が縮める）
function ResultGhost({ host, draw, children }: { host: Element; draw: (c: HTMLCanvasElement) => void; children: preact.ComponentChildren }) {
  const el = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const c = el.current?.querySelector("canvas");
    if (c) draw(c);
  }, []);
  return createPortal(
    <div class="stop-screen sp-is-result rs-ghost" ref={el} aria-hidden="true">
      <div class="rs">
        <Band main="" />
        <div class="rs-hero" />
        <div class="rs-right">{children}</div>
      </div>
    </div>,
    host,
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

// 今いるブロック（フェーズか、フェーズの間の回していなかった時間）
function BlockInfo({ b, name }: { b: TimelineBlock; name: string }) {
  const cells: [string, preact.ComponentChildren][] = [["時間", sec(b.ms)]];
  if (b.kind === "phase")
    cells.push(["手数", b.moves], ["TPS", b.tps.toFixed(1)], ["止まり", <>{sec(b.idleMs)}{b.phase?.idleUncertain && <em title="推定の手の前後を含む">?</em>}</>]);
  return (
    <section class="rs-phase" aria-live="polite">
      <h2>
        {b.kind === "gap" ? "回していない間" : phaseTitle(b.name)}
        {name && ` ${name}`}
        {b.phase?.slot && (
          <span class="rs-pair" aria-hidden="true">
            {b.phase.slot.map((f) => (
              <i key={f} style={{ background: FACE_COLORS[f] }} />
            ))}
          </span>
        )}
      </h2>
      <div class="rs-nums">
        {cells.map(([k, v]) => (
          <div key={k}>
            <small>{k}</small>
            <b>{v}</b>
          </div>
        ))}
      </div>
    </section>
  );
}

// 下: 次のソルブ（データから開いた記録は、同じ場所に「データに戻る」）・共有・+2・DNF・削除
function ResultActions({ r, solves, saved }: { r: Solve; solves: Solve[]; saved?: SavedView }) {
  return (
    <div class="rs-bar">
      {saved ? (
        <button class="btn rs-next" onClick={saved.onBack}>
          ‹ データに戻る
        </button>
      ) : (
        <button class="btn primary rs-next" onClick={() => newScramble()}>
          次のソルブ
        </button>
      )}
      <div class="rs-links">
        <button class="sp-text" onClick={() => shareSolve(r, solves)}>
          共有
        </button>
        <PenaltyRow solve={r} onDeleted={saved?.onBack} />
      </div>
    </div>
  );
}

// スマホの角度（src/cube/viewAngle.ts）: あと何度、上か下に動かすと、2 面がカメラを向く時間が長くなりそうか。横から見た図（右が解く人から見た手前）つき
function PhoneAngle({ r, d, saved }: { r: Solve; d: ResultData; saved: boolean }) {
  // 撮ったカメラの印のない前の記録では、上と下を取り違えるので出さない
  const a = useMemo(() => (r.view ? viewAngle(showOf(r, d, r.view === "user"), r.view === "user") : null), [r.id, r.moves, r.motion, r.view]);
  // 次のソルブの前に、カメラの映像の上にも 1 行で出す
  useEffect(() => {
    if (!a || saved) return;
    // 傾きが分かるときは、次のソルブの前に合わせる画面（src/ui/AngleFit.tsx）の目標に。分からないときは文 1 行
    if (r.phoneDown === undefined) setAngleAdvice(a.move);
    else if (r.bestDown === undefined) noteBestDown(r.id, bestDownOf(r.phoneDown, a));
  }, [a, saved]);
  if (!a) return null;
  const pct = (x: number) => `${Math.round(x * 100)}%`;
  const phone = (deg: number, cls: string) => (
    <g class={cls} transform={`rotate(${-deg} 22 74) translate(84 74)`}>
      <rect x="-3" y="-11" width="6" height="22" rx="1.5" />
    </g>
  );
  return (
    <section class="rs-angle">
      <svg viewBox="0 0 100 92" aria-hidden="true">
        <rect class="cube" x="10" y="62" width="24" height="24" />
        <path class="cube" d="M18 62v24M26 62v24M10 70h24M10 78h24" />
        {phone(a.now, a.move ? "now old" : "now")}
        {a.move !== 0 && phone(a.now + a.move, "best")}
      </svg>
      <div>
        <h2>{a.move ? `スマホをあと ${Math.abs(a.move)}° くらい${a.move > 0 ? "上から" : "低く"}` : "スマホの角度はこのままでよさそうです"}</h2>
        <p>
          2 面がカメラを向いていた時間 {pct(a.share)}
          {a.move !== 0 && `。動かすと ${pct(a.bestShare)} くらいになりそうです`}
        </p>
        <p>キューブの向きからの計算で、指で隠れる分は入っていません</p>
      </div>
    </section>
  );
}

// 1 画面目の下（スクロールした先）: スマホの角度・タイムの端が不確かなこと・ライブが読んだマス・確定までの秒数・開発用の書き出し
function ResultMore({ r, d, saved }: { r: Solve; d: ResultData | null; saved: boolean }) {
  const reads = r.liveReads;
  return (
    <div class="rs-more">
      {d && <PhoneAngle r={r} d={d} saved={saved} />}
      {r.analysis === "partial" && <p>{edgeNote(r)}</p>}
      {(reads || r.settleMs !== undefined) && (
        <p>
          {reads ? `ライブが読んだマス ${reads.cells.toLocaleString()}（1 フレーム平均 ${(reads.cells / Math.max(1, reads.frames)).toFixed(1)}）` : ""}
          {reads && r.settleMs !== undefined ? "・" : ""}
          {r.settleMs !== undefined ? `止めてから ${(r.settleMs / 1000).toFixed(1)} 秒で${r.analysis === "failed" ? "速報値" : "確定"}` : ""}
        </p>
      )}
      {!saved && <DevExport />}
    </div>
  );
}
