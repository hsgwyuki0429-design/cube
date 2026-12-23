// 止めた後の画面（タイマーの done の間）: カメラの映像を隠し（カメラは止めない）、真ん中にキューブを出して、精密解析の待ちを見せ場にする。
// 画面録画がそのまま縦動画になる。3 つの段:
//   1. 録画を読む: ソルブ中と同じ 2 つの枠。上は読めたマスだけに色の付いた 3D（映像と同じ角度: src/ui/ReadCube.tsx）、下は読めたマスの
//      合計と時間ごとの読めた量のグラフ
//   2. 解き直し: 「太い道」（src/ui/searchRoad.ts）。崩した状態と揃った状態から手の箱の道が伸び、外れた枝は × で切れ、つながったら
//      1 本の道と「つながった」。下に調べた仮説の数
//   3. 答えが出たら、リザルト画面（src/ui/ResultScreen.tsx。タイムラインを中心に、最初から実際の速さで 1 回再生する）
// 知らせは精密解析の Worker から（src/app/stopShow.ts・src/vision/showFeed.ts）。途中の前向きだけの答えは出さない（巻き戻しが起きる）。
// 速報値（failed）はタイムと速報値の印だけ、一部推定（partial）は端が不確かなことを出す
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { controller } from "../app/controller";
import { type Solve, effectiveTime, formatTime } from "../app/storage";
import { readBins, showStore } from "../app/stopShow";
import { useStore } from "../app/store";
import { timerStore } from "../app/timer";
import type { SearchShow } from "../vision/showProtocol";
import { Band } from "./Band";
import { DevExport } from "./DevExport";
import { ReadCube } from "./ReadCube";
import { ResultScreen, resultData } from "./ResultScreen";
import { type Size, watchSize } from "./stopDraw";
import { Road, roadGoal } from "./searchRoad";

const BINS = 40;
const MET_MS = 700; // 「つながった」を見せる時間

type Stage = "read" | "search" | "result";

// ---- 1. 録画を読む: 読めたマスの 3D・読めたマスの合計・時間ごとの読めた量 ----

// 数字をなめらかに数え上げる
function useCountUp(target: number): number {
  const [v, setV] = useState(target);
  const cur = useRef(target);
  useEffect(() => {
    let raf = 0;
    const from = cur.current;
    const t0 = performance.now();
    const tick = (now: number) => {
      const a = Math.min(1, (now - t0) / 300);
      cur.current = Math.round(from + (target - from) * a);
      setV(cur.current);
      if (a < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [target]);
  return v;
}

function ReadStage({ startT, endT }: { startT: number; endT: number }) {
  const read = useStore(showStore, (s) => s.read);
  const chunks = useStore(showStore, (s) => s.chunks);
  const dur = Math.max(1, endT - startT);
  const pos = read ? Math.min(dur, Math.max(0, read.t - startT)) : 0;
  const bins = useMemo(() => readBins(chunks, startT, endT, BINS), [chunks, startT, endT]);
  const total = useMemo(() => chunks.reduce((a, c) => a + c.sum, 0), [chunks]);
  const shown = useCountUp(total);
  const top = Math.max(6, ...bins.map((v) => v ?? 0));
  return (
    <div class="pl-halves">
      <div class="pl-3d">
        <ReadCube read={read} />
      </div>
      <div class="pl-rule" aria-hidden="true" />
      <section class="st-count" aria-label="録画を読んでいます">
        <div class="st-big">
          <b>{shown.toLocaleString()}</b>
          <span>マス読めた</span>
        </div>
        <div class="st-strip" aria-hidden="true">
          {bins.map((v, i) => (
            <i key={i} class={v === null ? "none" : (i + 0.5) / BINS > pos / dur ? "later" : ""} style={{ height: `${v === null ? 1 : Math.max(3, (v / top) * 100)}%` }} />
          ))}
          <em style={{ left: `${(pos / dur) * 100}%` }} />
        </div>
        <p class="st-sub">
          {read ? `${read.source === "swift" ? "Swift で" : "録画を"} ${read.done.toLocaleString()} / ${read.total.toLocaleString()} 枚${read.fps ? `（${read.fps}fps）` : ""}` : "—"}
        </p>
      </section>
    </div>
  );
}

// ---- 2. 解き直し: 太い道・調べた数 ----

const STAGE_NAME: Record<SearchShow["stage"], string> = { first: "手順を探す", deep: "深く探し直す", stop: "止めた所で解き直す" };

function SearchStage({ startT, endT }: { startT: number; endT: number }) {
  const s = useStore(showStore, (x) => x.search);
  const ref = useRef<HTMLCanvasElement>(null);
  const size = useRef<Size>({ w: 0, h: 0 });
  const met = !!s && s.meetT !== null;
  const sRef = useRef(s); // 毎フレームの描画から読む今の知らせ
  sRef.current = s;
  useEffect(() => {
    const c = ref.current;
    if (!c) return;
    const css = getComputedStyle(c);
    const colors = { ink: "#000", paper: "#fff", accent: css.getPropertyValue("--stage-accent").trim() || "#ffd60a" };
    const font = css.getPropertyValue("--pl-num").trim() || "sans-serif";
    const road = new Road();
    let raf = 0;
    const off = watchSize(c, size.current, () => undefined);
    const tick = (now: number) => {
      raf = requestAnimationFrame(tick);
      const s = sRef.current;
      if (s) road.draw(c, size.current, s, roadGoal(s, startT, endT), font, colors, now);
    };
    raf = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(raf);
      off();
    };
  }, [startT, endT]);
  const seen = useCountUp(s ? s.f.seen + s.b.seen : 0).toLocaleString();
  return (
    <>
      <div class="st-media st-road">
        <canvas ref={ref} aria-hidden="true" />
        <span class="st-road-end start">崩した状態</span>
        <span class="st-road-end goal">揃った</span>
      </div>
      <section class={`st-road-count ${met ? "is-met" : ""}`} aria-label="手順を探しています">
        <b>{met ? "つながった" : seen}</b>
        <span>{met ? `${seen} 通りから 1 つ` : "通り調べた"}</span>
      </section>
    </>
  );
}

// ---- 上: 速報のタイムと段の札 ----

function StoppedTop({ r, stage }: { r: Solve; stage: Stage }) {
  const search = useStore(showStore, (s) => s.search?.stage ?? "first");
  const tag = stage === "read" ? "① 録画を読む" : `② ${STAGE_NAME[search]}`;
  return (
    <Band
      label={r.quickTime ? "止めた／タイム確定" : "止めた／速報"}
      main={
        <span key={`t-${r.id}`}>
          {formatTime(effectiveTime(r))}
          {r.penalty === "+2" && <small> +2</small>}
        </span>
      }
      side={
        <span class="st-tag" key={stage}>
          {tag}
        </span>
      }
    />
  );
}

// ---- 全体 ----

// advice: 撮り方の案内（src/app/captureGuide.ts。タイムの下に並べる）
export function StoppedScreen({ advice }: { advice?: preact.ComponentChildren }) {
  const r = useStore(timerStore, (t) => (t.phase === "done" ? t.result : null));
  if (!r) return null;
  return <Stopped key={r.id} advice={advice} />;
}

function Stopped({ advice }: { advice?: preact.ComponentChildren }) {
  const r = useStore(timerStore, (t) => t.result)!;
  const startT = useStore(timerStore, (t) => t.startT);
  const solves = useStore(timerStore, (t) => t.solves);
  const searching = useStore(showStore, (s) => s.search !== null);
  const endT = startT + (r.provisionalMs ?? r.timeMs);
  const data = useMemo(() => (r.analysis === "pending" ? null : resultData(r)), [r.id, r.analysis, r.moves, r.scramble]);
  // つながったら、1 本の道になった所を見せてからリザルト画面へ（答えが先に来ても MET_MS は見せる）
  const met = useStore(showStore, (s) => !!s.search && s.search.meetT !== null);
  const [showMet, setShowMet] = useState(false);
  const wasPending = useRef(r.analysis === "pending");
  useEffect(() => {
    if (!met || !wasPending.current) return;
    setShowMet(true);
    const id = setTimeout(() => setShowMet(false), MET_MS);
    return () => clearTimeout(id);
  }, [met]);
  const stage: Stage = r.analysis === "pending" ? (searching ? "search" : "read") : showMet ? "search" : "result";
  // 画面の段（E2E・画面録画の確かめ用）
  useEffect(() => {
    (window as unknown as { __cubevisionStopStage?: Stage }).__cubevisionStopStage = stage;
  }, [stage]);
  // リザルトの再生が最初の手から鳴るように、待っている間に音を読んでおく
  useEffect(() => controller.loadTurnSound(), []);
  if (stage === "result")
    return (
      <div class="stop-screen sp-is-result">
        {advice}
        <ResultScreen r={r} data={data} solves={solves} />
      </div>
    );
  return (
    <div class={`stop-screen st-screen sp-is-${stage}`}>
      <StoppedTop r={r} stage={stage} />
      {advice}
      {stage === "read" && <ReadStage startT={startT} endT={endT} />}
      {stage === "search" && <SearchStage startT={startT} endT={endT} />}
      {/* 開発用の書き出し（解析が終わるまで押せない。リザルト画面ではボタンの下に） */}
      <div class="sp-dev">
        <DevExport />
      </div>
    </div>
  );
}
