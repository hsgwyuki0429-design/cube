// プレイ画面（2026-12 のデザインの一新: ブルータリズム）: 上に薄い帯（タイム・今の手）、その下を 2 つに分けて、カメラから
// キューブの所だけを切り抜いた映像と、同じ大きさ・同じ向きのライブの 3D を並べる（縦持ちは上下・横持ちは左右）。画面録画がそのまま縦動画になる。
// 2 つはいつも同じ大きさの正方形（src/split.css の --sq）。成績・残りの手・戻し方は映像の下の端に黒地の白い文字で重ねる。
// タイマーの計測中はその行・下のバーを隠す（`focus`。下のバーはインスペクションでも隠す）
import { useEffect, useMemo } from "preact/hooks";
import { controller } from "../app/controller";
import { settingsStore } from "../app/settings";
import { liveDelayMs } from "../native/nativeReads";
import { averageOf, effectiveTime, formatTime } from "../app/storage";
import { padStore } from "../app/ganTimer";
import { useStore } from "../app/store";
import { inspectionTick, newScramble, stopManually, timerStore } from "../app/timer";
import { MOVE_NAMES } from "../cube/model";
import { mergeQuickRepeats, simplifyMoves } from "../track/merge";
import { Band } from "./Band";
import { CameraView } from "./CameraView";
import { LiveCube3D } from "./LiveCube3D";
import { seenMoves } from "./liveShow";
import { StartCard } from "./playParts";
import { moveLabel } from "./notation";
import { ScanPanel } from "./ScanPanel";
import { openSolve, useTicker } from "./solveUi";
import { AngleFit } from "./AngleFit";
import { ADVICE_TEXT } from "../app/captureAdvice";
import { StoppedScreen } from "./StoppedScreen";
import { adviceStore } from "../app/captureGuide";

// タイマーで計測している間（下のバー・切り替え・記録を隠す）
export const useFocus = () => useStore(timerStore, (t) => t.phase === "solving");
// 下のバーを隠す（インスペクション・ソルブ中）
export const useNavHidden = () => useStore(timerStore, (t) => t.phase === "solving" || t.phase === "inspection");
// 止めた後（done の間）: カメラの映像を隠し、真ん中にキューブを出す画面（src/ui/StoppedScreen.tsx）。カメラは止めない
const useStopped = () => useStore(timerStore, (t) => t.phase === "done" && !!t.result);

// ---- 上: 薄い帯（タイム・今の手） ----

// 認識の様子（カメラの fps・追跡の状態・精密解析の遅れ）。帯の右上に小さく
function StatusDot() {
  const s = useStore(controller.store, (x) => ({ camera: x.camera, fps: x.stats.camFps, proc: x.stats.procFps, status: x.track?.status, cube: !!x.cube, demo: x.demo, analysis: x.analysis }));
  const pad = useStore(padStore, (p) => p.status === "connected");
  const level = s.camera !== "on" ? "" : s.cube && s.status === "lost" ? "bad" : s.cube && s.status === "uncertain" ? "warn" : "ok";
  const text = s.camera !== "on" ? "カメラ停止" : `${s.demo ? "デモ・" : ""}${pad ? "タイマー・" : ""}${s.fps}fps・認識 ${s.proc}fps${s.analysis ? `・解析 ${s.analysis.behindMs < 500 ? "追従" : `${(s.analysis.behindMs / 1000).toFixed(1)}秒遅れ`}` : ""}`;
  return (
    <span class={`pl-status ${level}`} title={text}>
      <span class="dot" />
      <span class="txt">{text}</span>
    </span>
  );
}

// スクランブル: 今の手の後に出す手の数（帯の右。残りの全部は映像の下の行に小さく）
const SCRAMBLE_NEAR = 2;

// 帯の右: スクランブルなら 1 つ前・今の手（大きく黄色）・続く手、インスペクションなら始め方、ソルブ中なら回した手
function BandSide() {
  const t = useStore(timerStore, (s) => s);
  const pad = useStore(padStore, (p) => p.status === "connected");
  if (t.phase === "scrambling") {
    const fix = t.guideFix;
    // ずれたら戻す手を先に（今の手として黄色に）
    if (fix?.length)
      return (
        <div class="pl-moves fix" title="ずれています。先にこれを回して戻してください">
          {fix.slice(0, 1 + SCRAMBLE_NEAR).map((m, i) => (
            <span key={`f${i}`} class={`mv ${i === 0 ? "next" : "after"}`}>
              {MOVE_NAMES[m]}
            </span>
          ))}
        </div>
      );
    const from = Math.max(0, t.guideDone - 1);
    return (
      <div class="pl-moves">
        {t.guide.slice(from, t.guideDone + 1 + SCRAMBLE_NEAR).map((m, j) => {
          const k = from + j - t.guideDone;
          const state = k < 0 ? "gone" : k === 0 ? (t.guideHalf ? "next half" : "next") : "after";
          return (
            <span key={from + j} class={`mv ${state}`} title={state.includes("half") ? "半分（90°）回しました。もう 90°" : undefined}>
              {MOVE_NAMES[m]}
            </span>
          );
        })}
      </div>
    );
  }
  if (t.phase === "inspection") return <div class="pl-side-note">{pad ? <>タイマーから手を離すと<br />スタート</> : <>最初の 1 手で<br />スタート</>}</div>;
  if (t.phase === "solving") return <LiveMoves from={t.startIndex} />;
  return null;
}

// ライブで回した手（確かになった手だけ）。最後の 4 手を、いちばん新しい手を大きく
function LiveMoves({ from }: { from: number }) {
  const track = useStore(controller.store, (s) => s.track);
  const settings = useStore(settingsStore, (s) => ({ notation: s.notation, viewpoint: s.viewpoint }));
  const moves = simplifyMoves(mergeQuickRepeats((track?.moves ?? []).slice(from, Math.max(from, track?.confirmed ?? 0)))).slice(-4);
  return (
    <div class="pl-moves live">
      {moves.map((m, i) => (
        <span key={i} class={`mv ${i === moves.length - 1 ? "next" : "after"}`}>
          {moveLabel(m, settings)}
        </span>
      ))}
    </div>
  );
}

// 映像の下の端に重ねる黒い行: 回す前は best・ao5・ao12 と前回（押すとリザルト）。スクランブルを回し始めたら残りの手、ずれたら戻し方
function CamLine() {
  const t = useStore(timerStore, (s) => s);
  const solves = t.solves;
  if (t.phase === "scrambling" && t.guideFix === null) return <div class="pl-line warn">案内からずれました。キューブを案内の状態に戻してください</div>;
  if (t.phase === "scrambling" && t.guideFix?.length) return <div class="pl-line warn">ずれています。右上の手を回して戻してください</div>;
  if (t.phase === "scrambling" && (t.guideDone > 0 || t.guideHalf)) return null;
  if (t.phase === "inspection" || t.phase === "solving" || t.phase === "done") return null;
  const valid = solves.filter((s) => Number.isFinite(effectiveTime(s)));
  const best = valid.length ? Math.min(...valid.map(effectiveTime)) : null;
  const last = solves[0];
  return (
    <div class="pl-line">
      <span>best {formatTime(best)}</span>
      <span>ao5 {formatTime(averageOf(solves, 5))}</span>
      <span>ao12 {formatTime(averageOf(solves, 12))}</span>
      {last && (
        <button class="pl-last" onClick={() => openSolve(last.id)} title={`${new Date(last.date).toLocaleString()}`}>
          前回 {formatTime(effectiveTime(last))}
          {last.penalty === "+2" ? "+" : ""} ›
        </button>
      )}
    </div>
  );
}

function PlayBand() {
  const t = useStore(timerStore, (s) => s);
  const inspection = useStore(settingsStore, (s) => s.inspection);
  const now = useTicker(t.phase === "inspection" || t.phase === "solving");
  let main = "0.00";
  let label = "";
  if (t.phase === "preparing") label = "スクランブルを作っています…";
  else if (t.phase === "scrambling") label = t.recomputing ? "手順を計算しています…" : `スクランブル　残り ${Math.max(0, t.guide.length - t.guideDone)}`;
  else if (t.phase === "inspection") {
    main = inspection ? String(Math.max(0, 15 - Math.floor(inspectionTick(now) / 1000))) : "Ready";
    label = "インスペクション";
  } else if (t.phase === "solving") {
    main = formatTime(now - t.startT);
    label = `ソルブ中　${t.liveMoves} 手`;
  } else if (t.phase === "done" && t.result) {
    main = formatTime(effectiveTime(t.result));
    label = `${t.result.moves.length} 手・${t.result.tps.toFixed(2)} TPS`;
  }
  return (
    <Band
      cls={t.phase}
      label={label}
      right={
        t.phase === "solving" ? (
          <button class="pl-stop" onClick={stopManually}>
            止める <span class="kbd">Space</span>
          </button>
        ) : (
          <StatusDot />
        )
      }
      main={main}
      side={<BandSide />}
    />
  );
}

// 撮り方の案内（src/app/captureGuide.ts）: 直してほしいことを短い文 1 行で。映像の上には何も描かない
function CaptureAdvice() {
  const key = useStore(adviceStore, (a) => a.key);
  // 240fps のカメラが動いていない知らせ（src/app/cameraPick.ts）は、直るまで撮り方の案内より先に出す。計っている間は出さない
  const note = useStore(controller.store, (s) => s.cameraNote);
  const timing = useStore(timerStore, (t) => t.phase === "inspection" || t.phase === "solving");
  if (note && !timing)
    return (
      <p class="capture-advice" role="status" key="camera">
        {note}
      </p>
    );
  if (!key) return null;
  return (
    <p class="capture-advice" role="status" key={key}>
      {ADVICE_TEXT[key]}
    </p>
  );
}

// ---- カメラの上の「見失いました」「確認中…」は出さない（2026-11 にやめた。追跡の様子は上の点の色だけ） ----

// ---- 右下: 3D キューブ（完成したら光の輪と 6 色の欠片） ----

const BURST_COLORS = ["#f5f5f7", "#1fb35f", "#e8323e", "#ff7b1c", "#2a66e0", "#ffd60a"];

function Celebrate() {
  return (
    <div class="celebrate" aria-hidden="true">
      <span class="ring" />
      {Array.from({ length: 14 }, (_, i) => (
        <span key={i} class="spark" style={{ transform: `rotate(${(i * 360) / 14 + (i % 2) * 9}deg)` }}>
          <i class={i % 2 ? "far" : "near"} style={{ background: BURST_COLORS[i % 6], animationDelay: `${0.15 + (i % 3) * 0.05}s` }} />
        </span>
      ))}
    </div>
  );
}

function CubeInset() {
  const cube = useStore(controller.store, (s) => s.cube);
  const track = useStore(controller.store, (s) => s.track);
  const settings = useStore(settingsStore, (s) => ({ view: s.cube3dView }));
  const mirror = useStore(controller.store, (s) => s.mirror);
  const demo = useStore(controller.store, (s) => s.demo);
  const doneId = useStore(timerStore, (t) => (t.phase === "done" ? (t.result?.id ?? null) : null));
  // 計測中だけ、決まった遅れで流す（?livedelay=・設定「ライブの 3D の遅れ」）
  const solving = useStore(timerStore, (t) => t.phase === "solving");
  const delayMs = useMemo(() => (solving ? liveDelayMs() : 0), [solving]);
  if (!cube) return null;
  // 見えているキューブと同じ状態にする: いまの見え方に一番合う仮説の手順（確定を待つと、その間 3D が見えているキューブとずれた）。
  // 足された手は回して見せ、解釈が変わったら回さずにその状態へ切り替える（LiveCube3D）。手順を追えずに見えている色に合わせて
  // 作り変えたら（track.base）、その場でその状態にする
  const moves = (track?.moves ?? []).map((m) => m.move);
  // 層が動いたのをフレームで見た手だけ回して見せる（見ていない手は回さずに塗り替える: src/ui/liveShow.ts）
  const moveSeen = seenMoves(track?.moves ?? [], track?.timings);
  const shownOrient = track?.view?.orient ?? track?.orient ?? 0; // 表示だけの作り変えの間は、その状態の姿勢
  const follow = settings.view !== "fixed";
  const orient = !follow || !track ? null : shownOrient;
  // 完成の演出: タイマーが止まったとき
  const party = doneId;
  return (
    <div class={`cube-inset${party ? " party" : ""}`}>
      {party && <Celebrate key={party} />}
      <LiveCube3D epoch={cube.epoch} setupMoves={cube.setupMoves} moves={moves} moveSeen={moveSeen} orient={orient} follow={follow} mirror={mirror && !demo} base={track?.base ?? null} seen={track?.view ?? null} agreed={track?.agreed} delayMs={delayMs} track={track} />
    </div>
  );
}

// ---- 3D の半分: 始め方・スキャンの板 ----

function Sheet() {
  const app = useStore(controller.store, (s) => ({ scan: !!s.scan, cube: !!s.cube, camera: s.camera }));
  const idle = useStore(timerStore, (t) => t.phase === "idle");
  // スクランブルは最初から出す（「スクランブルを出す」を押さなくてよい）: キューブがあってタイマーが何もしていなければ作る
  useEffect(() => {
    if (idle && app.cube && !app.scan && app.camera === "on") newScramble();
  }, [idle, app.cube, app.scan, app.camera]);
  // カメラを開始する前は、カメラの「カメラを開始」だけ。キューブを始めたら板はない
  if (app.camera !== "on" && !app.scan) return null;
  if (!app.scan && app.cube) return null;
  return <section class="pl-sheet">{app.scan ? <ScanPanel /> : <StartCard />}</section>;
}

// プレイ画面: 上に薄い帯、その下を 2 つに分ける（縦持ちは上下・横持ちは左右）。片方はカメラからキューブの所だけを切り抜いた映像、
// もう片方は同じ大きさ・同じ向きのライブの 3D（src/ui/cubeCrop.ts）。下のバー（プレイ・データ・設定）は 3D の上に文字だけ（横持ちは左の列）。
// インスペクション・ソルブ中はバーを隠す
export function PlayScreen() {
  const focus = useFocus();
  const stopped = useStopped();
  const scanning = useStore(controller.store, (s) => !!s.scan);
  // Space で手動停止（タイマーの計測中）
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.code === "Space" && timerStore.get().phase === "solving") {
        e.preventDefault();
        stopManually();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  return (
    <div class={`play stage split${focus ? " focus" : ""}${scanning ? " scanning" : ""}${stopped ? " stopped" : ""}`}>
      {!stopped && <PlayBand />}
      <div class="pl-halves" aria-hidden={stopped ? "true" : undefined}>
        <div class="pl-cam">
          <CameraView crop={!scanning} />
          {!stopped && <AngleFit />}
          {!stopped && <CaptureAdvice />}
          {!stopped && !scanning && <CamLine />}
        </div>
        <div class="pl-rule" aria-hidden="true" />
        <div class="pl-3d">
          <CubeInset />
          <Sheet />
        </div>
      </div>
      {stopped && <StoppedScreen advice={<CaptureAdvice />} />}
    </div>
  );
}
