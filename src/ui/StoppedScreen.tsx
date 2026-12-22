// 止めた後の画面（タイマーの done の間）: カメラの映像を隠し（カメラは止めない）、真ん中にキューブを出して、精密解析の待ちを見せ場にする。
// 画面録画がそのまま縦動画になる。3 つの段:
//   1. 録画を読む: 録画を早送りで流し（精密解析が読んだ時刻に合わせて送る。キューブの所を切り抜く）、直接読めたマーカーに枠。読めたマスの
//      合計のカウンター・時間ごとの読めた量の帯。録画が大きすぎる・まだないときは 2D の等角のキューブ（左と下の面は鏡に映して）
//   2. 解き直し: 「挟み撃ち」（src/ui/searchWalls.ts）。前からと後ろからの壁が迫り、すき間の「調べた数」がつぶれていき、つながったら
//      ぶつかって「つながった」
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
import type { ReadShow, SearchShow } from "../vision/showProtocol";
import { DevExport } from "./DevExport";
import { ResultScreen, resultData } from "./ResultScreen";
import { type LabelAt, type Size, drawIsoCube, drawTimed, fitCanvas, watchSize } from "./stopDraw";
import { CropFollower, cropFor } from "./cubeCrop";
import { Walls, wallGoal } from "./searchWalls";
import { muxRecording } from "../vision/mp4Mux";

const STICKER = displayColors(ARUCO_NAMES); // 面ごとの表示色（揃った状態の facelet の面 → 色）
const BINS = 40;
const MET_MS = 700; // 「つながった」を見せる時間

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


// ---- 1. 録画を読む: 録画の早送り（読めたマーカーに枠）・読めたマスの合計・時間ごとの読めた量 ----

const FF_MAX_BYTES = 48 * 1024 * 1024; // これより大きい録画は早送りを見せない（MP4 に組み直す写しを持つため。2D のキューブにする）

// 直近のソルブの録画（止めた後に圧縮し終えたら controller.lastRecording に入る）を MP4 にして video で開く。読んだ時刻に合わせて送る
function useRecordingUrl(): { url: string; originUs: number; w: number; h: number } | null | "none" {
  const [v, setV] = useState<{ url: string; originUs: number; w: number; h: number } | null | "none">(null);
  useEffect(() => {
    let url = "";
    let tries = 0;
    let timer = 0;
    const look = () => {
      const cap = controller.lastRecording;
      if (!cap) {
        if (++tries < 40) timer = window.setTimeout(look, 250);
        else setV("none");
        return;
      }
      const rec = cap.recording;
      const bytes = rec.chunks.reduce((a, c) => a + c.data.byteLength, 0);
      if (!rec.chunks.length || bytes > FF_MAX_BYTES) return setV("none");
      try {
        const m = muxRecording(rec);
        url = URL.createObjectURL(new Blob(m.parts as BlobPart[], { type: "video/mp4" }));
        setV({ url, originUs: m.timeOriginUs, w: rec.width, h: rec.height });
      } catch {
        setV("none");
      }
    };
    look();
    return () => {
      clearTimeout(timer);
      if (url) URL.revokeObjectURL(url);
    };
  }, []);
  return v;
}

const CUBE_IN_MARKS = 5; // 画面のキューブの幅は、マーカーの 1 辺のおよそ何個分か（切り抜きの大きさの下限）
const PAINT_WAIT_MS = 2500; // 録画の絵がこれだけ待っても出なければ、2D のキューブに切り替える

// video に絵が出ているか（真っ黒でないか）を小さく描いて確かめる。iPhone は一度も再生していない video を送っても絵を出さないことがある
let probe: CanvasRenderingContext2D | null = null;
function painted(v: HTMLVideoElement): boolean {
  if (v.readyState < 2 || !v.videoWidth) return false;
  if (!probe) {
    const c = document.createElement("canvas");
    c.width = c.height = 8;
    probe = c.getContext("2d", { willReadFrequently: true });
  }
  if (!probe) return true;
  try {
    probe.clearRect(0, 0, 8, 8);
    probe.drawImage(v, 0, 0, 8, 8);
    return probe.getImageData(0, 0, 8, 8).data.some((x, i) => i % 4 !== 3 && x > 24);
  } catch {
    return false;
  }
}

function FastForward({ rec, read, speed, fallback }: { rec: { url: string; originUs: number; w: number; h: number }; read: ReadShow | null; speed: number; fallback: preact.ComponentChildren }) {
  const video = useRef<HTMLVideoElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const view = useRef<HTMLDivElement>(null);
  const host = useRef<HTMLDivElement>(null);
  const size = useRef<Size>({ w: 0, h: 0 });
  const crop = useRef(new CropFollower());
  const readRef = useRef(read);
  readRef.current = read;
  // 絵が出るまでは 2D のキューブを見せる（真っ黒な枠を見せない）。待っても出なければ、そのまま 2D にする
  const [state, setState] = useState<"wait" | "ok" | "none">("wait");
  useEffect(() => {
    const v = video.current;
    if (!v) return;
    let done = false;
    const check = () => {
      if (done || !painted(v)) return;
      done = true;
      setState("ok");
    };
    // 音なしで一度だけ再生して止める: iPhone の video に最初の絵を出させる
    const prime = () => {
      void v.play().then(
        () => {
          v.pause();
          check();
        },
        () => undefined,
      );
    };
    v.addEventListener("loadeddata", prime, { once: true });
    v.addEventListener("seeked", check);
    const poll = window.setInterval(check, 200);
    const limit = window.setTimeout(() => {
      if (!done) setState("none");
      done = true;
    }, PAINT_WAIT_MS);
    const fail = () => {
      done = true;
      setState("none");
    };
    v.addEventListener("error", fail);
    v.load();
    return () => {
      done = true;
      clearInterval(poll);
      clearTimeout(limit);
      v.removeEventListener("loadeddata", prime);
      v.removeEventListener("seeked", check);
      v.removeEventListener("error", fail);
    };
  }, [rec.url]);
  // 読んだ時刻へ送る（前の送りが終わってから）
  useEffect(() => {
    const v = video.current;
    if (!v || !read) return;
    const at = Math.max(0, (read.t * 1000 - rec.originUs) / 1e6);
    if (!v.seeking && Math.abs(v.currentTime - at) > 0.03) v.currentTime = at;
  }, [read?.t]);
  // 枠と切り抜き（毎フレーム。切り抜きはなめらかに）
  useEffect(() => {
    let raf = 0;
    let last = performance.now();
    const off = canvas.current ? watchSize(canvas.current, size.current, () => undefined) : () => undefined;
    const tick = (now: number) => {
      raf = requestAnimationFrame(tick);
      const c = canvas.current;
      const el = host.current;
      if (!c || !el) return;
      const dt = Math.min(100, now - last);
      last = now;
      drawTimed(() => {
        const f = fitCanvas(c, size.current);
        if (!f) return;
        const { ctx, w, h } = f;
        // 録画の画素 → 表示（object-fit: contain）
        const k = Math.min(w / rec.w, h / rec.h);
        const ox = (w - rec.w * k) / 2;
        const oy = (h - rec.h * k) / 2;
        const m = readRef.current?.marks ?? [];
        const pts: [number, number][] = [];
        let side = 0; // いちばん大きいマーカーの 1 辺
        for (let i = 0; i + 8 < m.length; i += 9) {
          for (let j = 0; j < 4; j++) pts.push([ox + m[i + 1 + j * 2] * k, oy + m[i + 2 + j * 2] * k]);
          const q = pts.slice(-4);
          for (let j = 0; j < 4; j++) side = Math.max(side, Math.hypot(q[j][0] - q[(j + 1) % 4][0], q[j][1] - q[(j + 1) % 4][1]));
        }
        crop.current.see(cropFor(pts, w, h, Math.max(1, side * CUBE_IN_MARKS)), now);
        crop.current.step(now, dt, w, h);
        // 枠は切り抜いた後の画面の画素で描く（拡大しても線が太く・ぼやけない）
        const cc = crop.current.shown;
        const at = ([x, y]: [number, number]): [number, number] => [(x - w / 2) * cc.k + w / 2 + cc.tx, (y - h / 2) * cc.k + h / 2 + cc.ty];
        ctx.lineWidth = 2.5;
        for (let i = 0; i * 9 + 8 < m.length; i++) {
          ctx.strokeStyle = STICKER[Math.floor(m[i * 9] / 9)] ?? "#fff";
          ctx.beginPath();
          for (let j = 0; j < 4; j++) {
            const [x, y] = at(pts[i * 4 + j]);
            if (j) ctx.lineTo(x, y);
            else ctx.moveTo(x, y);
          }
          ctx.closePath();
          ctx.stroke();
        }
      });
      const cc = crop.current.shown;
      if (view.current) view.current.style.transform = `translate(${cc.tx.toFixed(1)}px, ${cc.ty.toFixed(1)}px) scale(${cc.k.toFixed(4)})`;
    };
    raf = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(raf);
      off();
    };
  }, [rec.url]);
  if (state === "none") return <>{fallback}</>;
  return (
    <div class={`st-ff${state === "ok" ? "" : " wait"}`} ref={host}>
      <div class="st-ff-view" ref={view}>
        <video ref={video} src={rec.url} muted playsInline preload="auto" />
      </div>
      <canvas ref={canvas} aria-hidden="true" />
      {state === "wait" && fallback}
      <span class="st-ff-tag">
        ▶▶ ×{Math.max(1, Math.round(speed))}　録画 {read ? sec1(Math.max(0, read.t * 1000 - rec.originUs) / 1000) : "0.0"} 秒
      </span>
    </div>
  );
}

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
  const rec = useRecordingUrl();
  const dur = Math.max(1, endT - startT);
  const pos = read ? Math.min(dur, Math.max(0, read.t - startT)) : 0;
  const colors = useMemo(() => (read ? read.ids.map((id) => (id >= 0 ? STICKER[Math.floor(id / 9)] : null)) : new Array<string | null>(45).fill(null)), [read]);
  const bins = useMemo(() => readBins(chunks, startT, endT, BINS), [chunks, startT, endT]);
  const total = useMemo(() => chunks.reduce((a, c) => a + c.sum, 0), [chunks]);
  const frames = useMemo(() => chunks.reduce((a, c) => a + c.n, 0), [chunks]);
  const shown = useCountUp(total);
  const top = Math.max(6, ...bins.map((v) => v ?? 0));
  // 早送りの速さ: 録画の時刻の進み ÷ かかった時間
  const began = useRef<{ at: number; t: number } | null>(null);
  if (read && !began.current) began.current = { at: performance.now(), t: read.t };
  const speed = read && began.current ? (read.t - began.current.t) / Math.max(1, performance.now() - began.current.at) : 1;
  const iso = <IsoCanvas cls="sp-iso" colors={colors} mirrors />;
  return (
    <>
      <div class="st-media">{rec && rec !== "none" ? <FastForward rec={rec} read={read} speed={speed} fallback={iso} /> : iso}</div>
      <section class="st-count" aria-label="録画を読んでいます">
        <div class="st-big">
          <b>{shown.toLocaleString()}</b>
          <span>マス読めた</span>
        </div>
        <p class="st-sub">
          フレーム {read ? `${read.done} / ${read.total}` : "—"}
          {frames ? `・1 フレーム平均 ${(total / frames).toFixed(1)} マス` : ""}
        </p>
        <div class="st-strip-head">時間ごとに読めた量（へこみ = 指で隠れた所）</div>
        <div class="st-strip" aria-hidden="true">
          {bins.map((v, i) => (
            <i key={i} class={v === null ? "none" : (i + 0.5) / BINS > pos / dur ? "later" : ""} style={{ height: `${v === null ? 4 : Math.max(6, (v / top) * 100)}%` }} />
          ))}
          <em style={{ left: `${(pos / dur) * 100}%` }} />
        </div>
        <div class="st-axis">
          <span>0.0</span>
          <span>{sec1(dur)}</span>
        </div>
      </section>
    </>
  );
}

// ---- 2. 解き直し: 探索の木・調べた数 ----

const STAGE_NAME: Record<SearchShow["stage"], string> = { first: "手順を探す", deep: "深く探し直す", stop: "止めた所で解き直す" };

function SearchStage({ startT, endT }: { startT: number; endT: number }) {
  const s = useStore(showStore, (x) => x.search);
  const ref = useRef<HTMLCanvasElement>(null);
  const label = useRef<HTMLSpanElement>(null);
  const backTag = useRef<HTMLSpanElement>(null);
  const size = useRef<Size>({ w: 0, h: 0 });
  const meet = !!s && s.meetT !== null;
  const seen = useCountUp(s ? s.f.seen + s.b.seen : 0);
  // 毎フレームの描画から読む今の値
  const now = useRef({ s, seen });
  now.current = { s, seen };
  useEffect(() => {
    const c = ref.current;
    if (!c) return;
    const css = getComputedStyle(c);
    const colors = { ink: "#000", paper: "#fff", accent: css.getPropertyValue("--stage-accent").trim() || "#ffd60a" };
    const font = css.getPropertyValue("--pl-num").trim() || "sans-serif";
    const walls = new Walls();
    let edge = 0;
    let raf = 0;
    const off = watchSize(c, size.current, () => {
      // 横持ちの右端の切り欠き: 右の札の位置（CSS の env）から
      edge = backTag.current ? parseFloat(getComputedStyle(backTag.current).right) || 0 : 0;
    });
    const tick = () => {
      raf = requestAnimationFrame(tick);
      const { s, seen } = now.current;
      if (!s) return;
      const at = walls.draw(c, size.current, s, (tall) => wallGoal(s, startT, endT, tall), edge, seen, font, colors);
      if (at && label.current) label.current.style.transform = `translate(${at.x}px, ${at.y}px)`;
    };
    raf = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(raf);
      off();
    };
  }, [startT, endT]);
  const sec = (ms: number) => `${sec1(ms)} 秒`;
  return (
    <section class={`st-media st-walls ${meet ? "is-met" : ""}`} aria-label="手順を探しています">
      <canvas ref={ref} aria-hidden="true" />
      <span class="st-wall-tag front">前から{s && s.f.t !== null ? ` ${sec(s.f.t - startT)}` : ""}</span>
      <span ref={backTag} class="st-wall-tag back">後ろから{s && s.b.t !== null ? ` ${sec(endT - s.b.t)}` : ""}</span>
      {!meet && (
        <span ref={label} class="st-wall-count">
          通り調べた
        </span>
      )}
      {meet && (
        <div class="st-met" role="status" style={{ "--met": wallGoal(s!, startT, endT).f }}>
          <b>つながった</b>
          <span>{seen.toLocaleString()} 通りから 1 つ</span>
        </div>
      )}
    </section>
  );
}

// ---- 上: 速報のタイムと段の札 ----

function StoppedTop({ r, stage }: { r: Solve; stage: Stage }) {
  const search = useStore(showStore, (s) => s.search?.stage ?? "first");
  const tag = stage === "read" ? "① 録画を読む" : `② ${STAGE_NAME[search]}`;
  return (
    <header class="st-band">
      <div class="st-band-top">
        <span>{r.quickTime ? "止めた／タイム確定" : "止めた／速報"}</span>
      </div>
      <div class="st-band-row">
        <div class="st-time" key={`t-${r.id}`}>
          {formatTime(effectiveTime(r))}
          {r.penalty === "+2" && <small> +2</small>}
        </div>
        <span class="st-tag" key={stage}>
          {tag}
        </span>
      </div>
    </header>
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
  // つながったら、ぶつかって決まった所を見せてからリザルト画面へ（答えが先に来ても MET_MS は見せる）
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
