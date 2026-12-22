// リザルト画面（止めた後の画面で精密解析の答えが出たら。src/ui/StoppedScreen.tsx から）: タイムラインを中心に、ソルブを再生しながら見る。
//   上: タイム（自己ベストなら札と演出）・手数・TPS
//   キューブを大きく（src/ui/SolveCube.tsx。答えが出た時点で 1 回、最初から実際の速さで再生する）、その横にタイム
//   タイムライン（ソルブ全体を 1 本）: ブロックの帯（クロス・間・F2L 1・間…。フェーズと、フェーズの間で手を回していなかった時間を色分けして。
//     押すとその始めへ）・TPS の曲線・再生位置の線と丸。帯の上に、いまの手順のまとまり（SolveLine）。なぞると再生位置が動く
//   再生・一時停止・速さ（1×・½・¼）・F2L のペアを目立たせる・再生位置の秒数。3D の向きは「手順の向き」（既定。正面を固定した見せる動き:
//     src/cube/solveShow.ts）と
//   「見やすい向き」（手はスローで、いまそろえているピースをずっと追う: src/cube/easyView.ts）を切り替える（端末に覚える）
//   下: 今いるブロックの名前・一言・時間・手数・TPS・止まり（間は時間だけ。クロスはおすすめの X クロスも）
//   動画と比べる（残した動画があるとき: src/app/clips.ts）: ソルブ中のような 2 分割（実際の動画の切り抜き・同じ角度の 3D）と
//     タイムラインだけの画面に、同じ部品のまま並べ替える（.rs-cmp）。時計は動画（src/ui/CompareVideo.tsx）
//   次のソルブ（形のあるボタンはこれだけ）・共有・+2・DNF・削除（PenaltyRow）・開発用の書き出し
// データの画面から記録を開いたとき（src/ui/SolveScreen.tsx）も同じ画面（saved: 次のソルブ・開発用の書き出しの代わりに戻る。ライブは休ませない）
// 数字は src/cube/solveStats.ts から。再生している間はライブの認識を休ませる（controller.liveRest.replay。止めたら解く）。
// 速報値（failed）はタイムと速報値の印だけ（タイムラインは出さない）。一部推定（partial）は端が不確かなことを出す
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import { requestedFacing } from "../app/cameraPick";
import { clipStore, compareStore } from "../app/clips";
import { controller } from "../app/controller";
import { settingsStore } from "../app/settings";
import { type Solve, averageOf, effectiveTime, formatTime } from "../app/storage";
import { useStore } from "../app/store";
import { newScramble } from "../app/timer";
import { easyEyes, easyPace, easyPath, evenPace, type Pace } from "../cube/easyView";
import { statesOf } from "../cube/stages";
import { crossLook, f2lLook, f2lPlan } from "../cube/f2l";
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
import { countMoves } from "../cube/wideMoves";
import { CompareVideo, type VideoApi } from "./CompareVideo";
import { DevExport } from "./DevExport";
import { FACE_COLORS } from "./cubeScene";
import { type ShowPart, type SolveShow, shownTimes, solveShow } from "../cube/solveShow";
import { type ReplayApi, SolveCube, SolveLine } from "./SolveCube";
import { replayMoves } from "./replayMoves";
import { type ResultInk, drawTrack } from "./resultDraw";
import { shareSolve } from "./shareCard";
import { PenaltyRow, bestGain } from "./solveUi";
import { type Size, watchSize } from "./stopDraw";

const FACE_COLOR = ["白", "赤", "緑", "黄", "橙", "青"];
const STEP_MS = 100; // TPS の曲線の区間
const CMP_MS = 420; // 動画と比べる画面への切り替えの動き
const GAP_MIN_MS = 150; // フェーズの間をブロックにする長さ

const sec = (ms: number) => (Math.max(0, ms) / 1000).toFixed(2);

// タイムラインの絵の色（白い地に黒: src/split.css）
const INK: ResultInk = { line: "#000", fill: "#000" };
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
  const [cmp, setCmp] = useState(false); // 動画と比べる
  useEffect(() => {
    compareStore.set({ on: cmp });
    return () => compareStore.set({ on: false });
  }, [cmp]);
  return (
    <div class={`rs${failed ? " rs-failed" : ""}${cmp ? " rs-cmp" : ""}`}>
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
          cmp={cmp}
          setCmp={setCmp}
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
  const hold = holdWithDown(d.face);
  const [view, setView] = usePref<"show" | "easy">("view3", "show");
  const easy = view === "easy" && !cmp;
  // 再生の速さ（1 = 実際・2 = ½・4 = ¼）。見やすい向きははじめから ¼（向きごとに持つ）
  const [speeds, setSpeeds] = useState({ show: 1, easy: 4, cmp: 1 });
  const speedOf = cmp ? "cmp" : view;
  const speed = speeds[speedOf];
  const setSpeed = (slow: number) => setSpeeds((s) => ({ ...s, [speedOf]: slow }));
  const hasClip = useStore(clipStore, (s) => s.ids.includes(r.id));
  const vid = useRef<VideoApi | null>(null); // 動画と比べているときの動画
  const clock = () => vid.current?.now() ?? null;
  // F2L の間、いま入れているペアを目立たせる（ほかを白っぽくする: src/ui/cubeScene.ts）
  const [glow, setGlow] = usePref<boolean>("f2lPair", true);
  const plan = useMemo(() => f2lPlan(d.stats.stages, d.ids.length), [r.id]);
  const rmoves = useMemo(() => replayMoves(r.moves, d.ids), [r.id, r.moves]);
  // 手順の向き（既定）: 手順のまとまりの間は正面を固定し、読んだ向きのとおりに傾き・持ち替える「見せる動き」（src/cube/solveShow.ts）
  const shown = useMemo(
    () =>
      solveShow(
        { start: d.start, moves: rmoves, timeMs: d.to, crossFace: d.stats.crossFace, poses: r.motion?.poses ?? r.poses, flip: selfView, wide: r.motion?.wide },
        (d.stats.phases ?? []).map((p) => p.to),
      ),
    [r.id, r.moves, selfView],
  );
  // 動画と比べるときは、いつもカメラから見た向きで（自分の方を向いたカメラでも、映像と同じ側から）
  const onCube = useMemo(
    () => (cmp && selfView ? solveShow({ start: d.start, moves: rmoves, timeMs: d.to, crossFace: d.stats.crossFace, poses: r.motion?.poses ?? r.poses, flip: false, wide: r.motion?.wide }, (d.stats.phases ?? []).map((p) => p.to)) : shown),
    [shown, cmp],
  );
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

  // TPS の曲線（大きさが変わったときだけ描く）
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
  const toggle = () => {
    if (playing) pause();
    else playFrom(tRef.current >= d.to - 1 ? d.from : tRef.current);
  };
  const seekTo = (t: number, play: boolean) => {
    if (play) playFrom(t);
    else {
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

  // 動画と比べる画面との行き来: 同じ部品（3D・タイムライン）が、前の場所から次の場所へ動く。動画は上（横持ちは左）から開く
  const hero = useRef<HTMLDivElement>(null);
  const line = useRef<HTMLElement>(null);
  const cmpBand = useRef<HTMLElement>(null);
  const was = useRef<{ hero: DOMRect; line: DOMRect } | null>(null);
  const move = (on: boolean) => {
    if (hero.current && line.current) was.current = { hero: hero.current.getBoundingClientRect(), line: line.current.getBoundingClientRect() };
    pause();
    vid.current = null;
    if (on && tRef.current >= d.to - 1) seekTo(d.from, false);
    setCmp(on);
  };
  useLayoutEffect(() => {
    show(tRef.current);
    const w = was.current;
    was.current = null;
    if (!w || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const opt = { duration: CMP_MS, easing: "cubic-bezier(0.2, 0.9, 0.25, 1)" };
    const from = (el: HTMLElement | null, a: DOMRect) => {
      if (!el) return;
      const b = el.getBoundingClientRect();
      const k = Math.min(a.width / Math.max(1, b.width), a.height / Math.max(1, b.height));
      const dx = a.left + a.width / 2 - b.left - b.width / 2;
      const dy = a.top + a.height / 2 - b.top - b.height / 2;
      el.animate([{ transform: `translate(${dx}px, ${dy}px) scale(${k})` }, { transform: "none" }], opt);
    };
    from(hero.current, w.hero);
    from(line.current, w.line);
    cmpBand.current?.animate([{ transform: "translateY(-100%)" }, { transform: "none" }], opt);
  }, [cmp]);
  // 動画が開いたら、切り替えの動きが終わってから再生する
  const openedAt = useRef(0);
  useEffect(() => {
    openedAt.current = performance.now();
  }, [cmp]);
  const later = useRef(0);
  useEffect(() => () => clearTimeout(later.current), [cmp]);
  const onVideo = (a: VideoApi | null) => {
    vid.current = a;
    a?.seek(tRef.current);
    later.current = window.setTimeout(() => {
      if (!steady.current && !dragging.current) playFrom(tRef.current);
    }, Math.max(0, openedAt.current + CMP_MS + 80 - performance.now()));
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
          <header class="pl-band rs-cmp-band" ref={cmpBand}>
            <div class="pl-band-top">
              <button type="button" class="rs-cmp-back" onClick={() => move(false)}>
                ‹ リザルトに戻る
              </button>
              <span class="pl-label">{b ? (b.kind === "gap" ? "回していない間" : phaseTitle(b.name)) : ""}</span>
            </div>
            <div class="pl-band-row">
              <div class="pl-time">
                <span ref={clockEl}>0.00</span>
              </div>
              <div class="pl-moves live">
                {onCube.steps.slice(Math.max(0, step - 3), step + 1).map((s, i, a) => (
                  <span key={step - a.length + 1 + i} class={`mv ${i === a.length - 1 ? "next" : "after"}`}>
                    {s.label}
                  </span>
                ))}
              </div>
            </div>
          </header>
          <CompareVideo id={r.id} from={d.from} to={d.to} onReady={onVideo} onTap={toggle} />
        </>
      )}
      <div class="rs-hero" ref={hero}>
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
            onTurn={() => controller.turnSound()}
            onAim={setAimed}
            onPlaying={(p) => {
              setPlaying(p);
              if (!p && !steady.current) show(tRef.current);
            }}
          />
          <span class="rs-now" aria-hidden="true">
            {shown.steps[step]?.label ?? ""}
          </span>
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
                  ["easy", "見やすい向き"],
                ] as const
              ).map(([id, label]) => (
                <button key={id} type="button" role="radio" aria-checked={view === id} onClick={() => setView(id)}>
                  {label}
                </button>
              ))}
            </div>
            {hasClip && (
              <button type="button" class="rs-tocmp" onClick={() => move(true)}>
                動画と比べる ›
              </button>
            )}
          </div>
          <span class="rs-clock">
            <span ref={cmp ? undefined : clockEl}>0.00</span>
          </span>
          {aimed && (
            <button type="button" class="rs-aim" onClick={() => api.current?.resetAim()} aria-label="見る角度を元に戻す">
              ↺ 元に戻す
            </button>
          )}
        </div>

      </div>
      <div class="rs-right">
        <section class="rs-timeline" aria-label="タイムライン" ref={line}>
          {!cmp && <SolveLine show={shown} step={step} />}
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
          {cmp && (
            <div class="rs-cmp-ctl">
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
        {!cmp && r.analysis === "partial" && <p class="rs-note warn">{edgeNote(r)}</p>}
        {b && !cmp && (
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
        {!cmp && actions}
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
