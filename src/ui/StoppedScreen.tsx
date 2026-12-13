// 止めた後の画面（タイマーの done の間）: カメラの映像を隠し（カメラは止めない）、真ん中にキューブを出して、精密解析の待ちを見せ場にする。
// 画面録画がそのまま縦動画になる。3 つの段:
//   1. 録画を読む: 精密解析の Worker が処理したフレームで直接読めたマスを、2D の等角のキューブで（左と下の面は鏡に映して）。下に時間軸の
//      どこまで読んだか・区間ごとの読めた量・いま読めたマス・読み終えたフレーム
//   2. 解き直し: 「探索の枝」。左（スクランブル）から前向き、右（揃い）から後ろ向き。合わない枝は消え、つないだら決まる。真ん中に止めた
//      ときのキューブを薄く
//   3. 答えが出たら、リザルト画面（src/ui/ResultScreen.tsx。タイムラインを中心に、最初から実際の速さで 1 回再生する）
// 知らせは精密解析の Worker から（src/app/stopShow.ts・src/vision/showFeed.ts）。途中の前向きだけの答えは出さない（巻き戻しが起きる）。
// 速報値（failed）はタイムと速報値の印だけ、一部推定（partial）は端が不確かなことを出す
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { controller, displayColors } from "../app/controller";
import { type Solve, effectiveTime, formatTime } from "../app/storage";
import { readBins, showStore } from "../app/stopShow";
import { useStore } from "../app/store";
import { timerStore } from "../app/timer";
import { ARUCO_NAMES } from "../aruco/palette";
import { solvedState } from "../cube/model";
import type { SearchShow } from "../vision/showProtocol";
import { DevExport } from "./DevExport";
import { ResultScreen, resultData } from "./ResultScreen";
import { type LabelAt, type Size, drawBranches, drawIsoCube, watchSize } from "./stopDraw";

const STICKER = displayColors(ARUCO_NAMES); // 面ごとの表示色（揃った状態の facelet の面 → 色）
const BINS = 16;

type Stage = "read" | "search" | "result";

const sec1 = (ms: number) => (Math.max(0, ms) / 1000).toFixed(1);

// ---- 2D の等角のキューブ（canvas） ----

function IsoCanvas({ colors, mirrors, dim, cls }: { colors: (string | null)[]; mirrors: boolean; dim?: number; cls: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const size = useRef<Size>({ w: 0, h: 0 });
  const key = colors.join();
  const [labels, setLabels] = useState<{ left: LabelAt; down: LabelAt }>({ left: null, down: null });
  useEffect(() => {
    const c = ref.current;
    if (!c) return;
    const draw = () => {
      const at = drawIsoCube(c, size.current, { colors, mirrors, dim });
      // 札の位置は大きさが変わったときだけ変わる
      setLabels((p) => (p.left?.x === at.left?.x && p.left?.y === at.left?.y && p.down?.x === at.down?.x && p.down?.y === at.down?.y ? p : at));
    };
    draw();
    return watchSize(c, size.current, draw);
  }, [key, mirrors, dim]);
  // 鏡の札は DOM で（canvas に日本語の文字を描くと、初めの 1 回が 10ms を超えた）
  return (
    <div class={`sp-canvas ${cls}`}>
      <canvas ref={ref} aria-hidden="true" />
      {labels.left && (
        <span class="sp-label" style={{ left: `${labels.left.x}px`, top: `${labels.left.y}px`, transform: "translateX(-50%)" }}>
          左（鏡）
        </span>
      )}
      {labels.down && (
        <span class="sp-label" style={{ left: `${labels.down.x}px`, top: `${labels.down.y}px`, transform: "translateY(-50%)" }}>
          下（鏡）
        </span>
      )}
    </div>
  );
}

// 状態の上・右・正面（白上・緑前）の色
const stateColors = (s: ArrayLike<number>): (string | null)[] => Array.from({ length: 45 }, (_, i) => (i < 27 ? STICKER[s[i] ?? 0] : null));

// ---- 1. 録画を読む ----

function ReadStage({ startT, endT }: { startT: number; endT: number }) {
  const read = useStore(showStore, (s) => s.read);
  const chunks = useStore(showStore, (s) => s.chunks);
  const dur = Math.max(1, endT - startT);
  const pos = read ? Math.min(dur, Math.max(0, read.t - startT)) : 0;
  const colors = useMemo(() => (read ? read.ids.map((id) => (id >= 0 ? STICKER[Math.floor(id / 9)] : null)) : new Array<string | null>(45).fill(null)), [read]);
  const bins = useMemo(() => readBins(chunks, startT, endT, BINS), [chunks, startT, endT]);
  const top = Math.max(6, ...bins.map((v) => v ?? 0));
  return (
    <>
      <div class="sp-stage">
        <IsoCanvas cls="sp-iso" colors={colors} mirrors />
      </div>
      <section class="sp-card" aria-label="録画を読んでいます">
        <div class="sp-head">
          <b>録画を読んでいます</b>
          <span>
            {sec1(pos)} / {sec1(dur)} 秒
          </span>
        </div>
        <div class="sp-bins" aria-hidden="true">
          {bins.map((v, i) => (
            <i key={i} class={v === null ? "none" : (i + 0.5) / BINS > pos / dur ? "later" : ""} style={{ height: `${v === null ? 6 : Math.max(8, (v / top) * 100)}%` }} />
          ))}
        </div>
        <div class="sp-progress" aria-hidden="true">
          <div style={{ width: `${(pos / dur) * 100}%` }} />
        </div>
        <div class="sp-stats">
          <div>
            <small>いま読めたマス</small>
            <b>{read ? read.cells : "—"}</b>
          </div>
          <div>
            <small>読み終えたフレーム</small>
            <b>{read ? `${read.done} / ${read.total}` : "—"}</b>
          </div>
        </div>
        <p class="sp-note">色は読めたマス、黒は読めていないマス。左と下の面は鏡に映して見せています。</p>
      </section>
    </>
  );
}

// ---- 2. 解き直し: 探索の枝 ----

const STAGE_NAME: Record<SearchShow["stage"], string> = { first: "1 回目", deep: "深く探し直し", stop: "止めた所で解き直し" };
const log2 = (n: number) => Math.log2(Math.max(1, n));

function SearchStage({ startT, endT, stopColors }: { startT: number; endT: number; stopColors: (string | null)[] }) {
  const s = useStore(showStore, (x) => x.search);
  const ref = useRef<HTMLCanvasElement>(null);
  const size = useRef<Size>({ w: 0, h: 0 });
  const [labelAt, setLabelAt] = useState<LabelAt>(null);
  const dur = Math.max(1, endT - startT);
  const at = (t: number | null) => (t === null ? null : Math.min(1, Math.max(0, (t - startT) / dur)));
  const label = !s ? "" : s.meetT !== null ? "つながった" : s.step === "bridge" ? "隠れた区間を橋渡し" : s.step === "finish" ? "見えない手を補う" : "ここをつなぐ";
  useEffect(() => {
    const c = ref.current;
    if (!c || !s) return;
    const draw = () => {
      const p = drawBranches(c, size.current, {
        fwd: { x: at(s.f.t), alive: Math.min(6, Math.round(log2(s.f.near)) + 1), dead: Math.min(14, Math.round(log2(s.f.dropped + 1) * 1.4)) },
        bwd: { x: at(s.b.t), alive: Math.min(6, Math.round(log2(s.b.near)) + 1), dead: Math.min(14, Math.round(log2(s.b.dropped + 1) * 1.4)) },
        meet: at(s.meetT),
        color: "#4f8cff",
      });
      setLabelAt((q) => (q?.x === p?.x && q?.y === p?.y ? q : p));
    };
    draw();
    return watchSize(c, size.current, draw);
  }, [s, startT, endT]);
  const dir = (d: SearchShow["f"], arrow: string) => (
    <div>
      <small>
        {arrow} {d.t === null ? "これから" : `${sec1(Math.max(0, d.t - startT))} 秒まで`}
      </small>
      <b>
        仮説 {d.hyps}
        <em>（有力 {d.near}）</em>
      </b>
      <small>落とした {d.dropped.toLocaleString()}</small>
    </div>
  );
  return (
    <>
      <div class="sp-stage">
        <IsoCanvas cls="sp-iso small" colors={stopColors} mirrors={false} dim={0.35} />
        <p class="sp-caption">答えが決まったら、このキューブで再現します</p>
      </div>
      <section class="sp-card" aria-label="手順を探しています">
        <div class="sp-head">
          <b>手順を探しています</b>
          <span>{s ? STAGE_NAME[s.stage] : ""}</span>
        </div>
        <div class="sp-canvas sp-branches">
          <canvas ref={ref} aria-hidden="true" />
          {labelAt && label && (
            <span class={`sp-label${s?.meetT !== null ? " ok" : ""}`} style={{ left: `${labelAt.x}px`, top: `${labelAt.y}px`, transform: "translateX(-50%)" }}>
              {label}
            </span>
          )}
        </div>
        <div class="sp-axis" aria-hidden="true">
          <span>スクランブル・0 秒</span>
          <span>{sec1(dur / 2)} 秒</span>
          <span>{sec1(dur)} 秒・揃い</span>
        </div>
        {s && (
          <div class="sp-stats">
            {dir(s.f, "前向き →")}
            {dir(s.b, "← 後ろ向き")}
          </div>
        )}
        <p class="sp-note">合わない枝は消えていき、真ん中でつながったら答えが決まります。</p>
      </section>
    </>
  );
}

// ---- 上: タイムと段の札（録画を読む段・解き直しの段） ----

function StoppedTop({ r, stage }: { r: Solve; stage: Stage }) {
  return (
    <div class="sp-top">
      <div class="time-value" key={`t-${r.id}`}>
        {formatTime(effectiveTime(r))}
        {r.penalty === "+2" && <small> +2</small>}
      </div>
      <div class="sp-chips" key={stage}>
        {/* 2 回目（深い解き直し）の前にタイムの両端が決まった: タイムは確定、手順はまだ確かめている（Solve.quickTime） */}
        {r.quickTime && <span class="sp-chip ok">タイム確定</span>}
        <span class="sp-chip live">{stage === "read" ? "録画を読んでいます" : "手順を確かめています"}</span>
      </div>
    </div>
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
  // 止めたときのキューブ（解き直しの段に薄く）
  const [stopColors] = useState(() => stateColors(controller.store.get().track?.state ?? solvedState()));
  const endT = startT + (r.provisionalMs ?? r.timeMs);
  const data = useMemo(() => (r.analysis === "pending" ? null : resultData(r)), [r.id, r.analysis, r.moves, r.scramble]);
  const stage: Stage = r.analysis === "pending" ? (searching ? "search" : "read") : "result";
  // 画面の段（E2E・画面録画の確かめ用）
  useEffect(() => {
    (window as unknown as { __cubevisionStopStage?: Stage }).__cubevisionStopStage = stage;
  }, [stage]);
  if (stage === "result")
    return (
      <div class="stop-screen sp-is-result">
        {advice}
        <ResultScreen r={r} data={data} solves={solves} />
      </div>
    );
  return (
    <div class={`stop-screen sp-is-${stage}`}>
      <StoppedTop r={r} stage={stage} />
      {advice}
      {stage === "read" && <ReadStage startT={startT} endT={endT} />}
      {stage === "search" && <SearchStage startT={startT} endT={endT} stopColors={stopColors} />}
      {/* 開発用の書き出し（解析が終わるまで押せない。リザルト画面ではボタンの下に） */}
      <div class="sp-dev">
        <DevExport />
      </div>
    </div>
  );
}
