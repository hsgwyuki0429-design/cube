// 止めた後の画面（タイマーの done の間）。カメラの映像を隠し（カメラは止めない）:
//   1. 精密解析を待つ間（wait）: いま撮った録画に、当てはめたキューブの線を重ねて流す。よく回している所から始めて最後まで行き、まだ待つなら
//      ソルブの始めから繰り返す。録画が開くまでは止めた時の映像のまま（開けなければずっと）。流すのを待って結果を遅らせることはしない
//   2. 答えが出たら、リザルト画面（src/ui/ResultScreen.tsx。最初から実際の速さで 1 回再生する）
// 速報値（failed）はタイムと速報値の印だけ、一部推定（partial）は端が不確かなことを出す
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import { capClip, looksFrom, recordedStore } from "../app/clips";
import { controller } from "../app/controller";
import { type Solve, effectiveTime, formatTime } from "../app/storage";
import { useStore } from "../app/store";
import { timerStore } from "../app/timer";
import { Band } from "./Band";
import { ClipVideo, type VideoApi } from "./ClipVideo";
import { DevExport } from "./DevExport";
import { ResultScreen, resultData } from "./ResultScreen";
import { clipCrop, clipPlace } from "./clipCrop";

const BUSY_MS = 3000; // 最初に流す所: いちばんよく回しているこの長さの始まり

// 止めた時の映像（録画が開くまで。録画と同じ切り抜きで）
function StillFrame({ startT, endT }: { startT: number; endT: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => {
    const c = ref.current;
    const v = controller.camera.video;
    if (!c || !v.videoWidth) return;
    c.width = c.clientWidth;
    c.height = c.clientHeight;
    const p = clipPlace(clipCrop(looksFrom(startT - 1000, startT), 0, endT - startT), endT - startT, c.width, c.height, v.videoWidth, v.videoHeight);
    c.getContext("2d")!.drawImage(v, p.x, p.y, p.w, p.h);
  }, []);
  return <canvas ref={ref} aria-hidden="true" />;
}

function Replay({ id, startT, endT }: { id: string; startT: number; endT: number }) {
  const recorded = useStore(recordedStore, (s) => s.id === id);
  const [api, setApi] = useState<VideoApi | null>(null);
  const to = endT - startT;
  useEffect(() => {
    if (!api) return;
    const again = setInterval(() => {
      if ((api.now() ?? 0) >= to) api.play(0, 1);
    }, 100);
    return () => clearInterval(again);
  }, [api]);
  return (
    <div class="st-video">
      <ClipVideo
        open={recorded ? () => capClip(id) : null}
        id={id}
        from={0}
        to={to}
        lines
        onReady={(a, clip) => {
          a?.play(clip?.fits?.busiest(0, to, BUSY_MS) ?? 0, 1);
          setApi(a);
        }}
      >
        <StillFrame startT={startT} endT={endT} />
      </ClipVideo>
    </div>
  );
}

function StoppedTop({ r }: { r: Solve }) {
  return (
    <Band
      label={r.quickTime ? "止めた／タイム確定" : "止めた／速報"}
      main={
        <span key={`t-${r.id}`}>
          {formatTime(effectiveTime(r))}
          {r.penalty === "+2" && <small> +2</small>}
        </span>
      }
      side={<span class="st-tag">解析中</span>}
    />
  );
}

// advice: 撮り方の案内（src/app/captureGuide.ts。タイムの下に並べる）
export function StoppedScreen({ advice }: { advice?: preact.ComponentChildren }) {
  const r = useStore(timerStore, (t) => (t.phase === "done" ? t.result : null));
  if (!r) return null;
  return <Stopped key={r.id} advice={advice} />;
}

function Stopped({ advice }: { advice?: preact.ComponentChildren }) {
  const r = useStore(timerStore, (t) => t.result)!;
  const solves = useStore(timerStore, (t) => t.solves);
  // 録画と線の時刻の 0 は、止めた時の開始（解析が終わって直っても動かさない）
  const [span] = useState(() => {
    const startT = timerStore.get().startT;
    return { startT, endT: startT + (r.provisionalMs ?? r.timeMs) };
  });
  const data = useMemo(() => (r.analysis === "pending" ? null : resultData(r)), [r.id, r.analysis, r.moves, r.scramble]);
  const stage = r.analysis === "pending" ? "wait" : "result";
  // 画面の段（E2E・画面録画の確かめ用）
  useEffect(() => {
    (window as unknown as { __cubevisionStopStage?: string }).__cubevisionStopStage = stage;
  }, [stage]);
  if (stage === "result")
    return (
      <div class="stop-screen sp-is-result">
        {advice}
        <ResultScreen r={r} data={data} solves={solves} />
      </div>
    );
  return (
    <div class="stop-screen st-screen">
      <StoppedTop r={r} />
      {advice}
      <Replay id={r.id} {...span} />
      {/* 開発用の書き出し（解析が終わるまで押せない。リザルト画面ではボタンの下に） */}
      <div class="sp-dev">
        <DevExport />
      </div>
    </div>
  );
}
