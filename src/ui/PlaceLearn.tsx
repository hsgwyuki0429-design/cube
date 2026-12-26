// 設定の「貼った位置を覚える」: キューブをゆっくり全部の面が見えるように見せてもらい、シールごとの、マスの真ん中からのずれと傾きを覚える
// （src/track/shape/placement.ts。残すのは src/aruco/placed.ts）。Swift の読みのとき（iPhone アプリと、Web 版の枠なしのシール）だけ。覚えるのは押したときだけで、
// 解いている間に勝手に覚え直すことはしない
import { useEffect, useRef, useState } from "preact/hooks";
import { controller } from "../app/controller";
import { PRINT_COLORS } from "../aruco/palette";
import { chosenSticker, designOf } from "../aruco/design";
import { type Placed, savePlacement, savedPlacement } from "../aruco/placed";
import { decodeLat } from "../track/shape/latticeWire";
import { LEARN_NEED, type LearnFrame, PlacementCollector, learnPlacement } from "../track/shape/placement";
import { isNative } from "../native/highFps";
import { Field } from "./settingsParts";

const MIN_READY = 40; // ここまで集まれば、途中で終えてよい
const MIN_USED = 0.5; // キューブがうまく当てはまったフレームがこれより少なければ、覚えたことにしない
const CELL_MM = 19;
// 展開図の面の置き場所（マスの列・行。U R F D L B）
const NET_AT = [[3, 0], [6, 3], [3, 3], [3, 6], [0, 3], [9, 3]];

const offsets = (p: Placed): number[] =>
  Array.from({ length: 54 }, (_, id) => Math.hypot(p.table[id * 3], p.table[id * 3 + 1]) * CELL_MM).sort((a, b) => a - b);
const placedText = (p: Placed): string => `${p.learned} / 54 枚を覚えています。真ん中からのずれは、ふつう ${offsets(p)[27].toFixed(1)}mm・いちばん大きいもので ${offsets(p)[53].toFixed(1)}mm`;

// 左: 今読めているシール（カメラから見たまま）。右: 展開図（集まったシールほど濃い）
function draw(c: HTMLCanvasElement, f: LearnFrame | null, counts: Int32Array): void {
  const ctx = c.getContext("2d")!;
  const { width: W, height: H } = c;
  ctx.fillStyle = "#111";
  ctx.fillRect(0, 0, W, H);
  if (f) {
    const s = Math.min((W * 0.42) / (2 * f.cam.cx), H / (2 * f.cam.cy));
    const x0 = W * 0.21 - f.cam.cx * s;
    const y0 = H / 2 - f.cam.cy * s;
    ctx.strokeStyle = "#555";
    ctx.strokeRect(x0, y0, 2 * f.cam.cx * s, 2 * f.cam.cy * s);
    for (const m of f.markers) {
      ctx.fillStyle = PRINT_COLORS[Math.floor(m.id / 9)];
      ctx.beginPath();
      for (let k = 0; k < 4; k++) ctx.lineTo(x0 + m.corners[2 * k] * s, y0 + m.corners[2 * k + 1] * s);
      ctx.fill();
    }
  }
  const u = Math.min((W * 0.54) / 12, H / 9.5);
  const nx = W * 0.44;
  const ny = (H - 9 * u) / 2;
  for (let id = 0; id < 54; id++) {
    const [fx, fy] = NET_AT[Math.floor(id / 9)];
    const x = nx + (fx + (id % 3)) * u;
    const y = ny + (fy + Math.floor((id % 9) / 3)) * u;
    ctx.fillStyle = PRINT_COLORS[Math.floor(id / 9)];
    ctx.globalAlpha = 0.12 + 0.88 * Math.min(1, counts[id] / LEARN_NEED);
    ctx.fillRect(x + 1, y + 1, u - 2, u - 2);
  }
  ctx.globalAlpha = 1;
}

// 枠なしのシールは、どこに何があるかを揃った形から知る（native/detect の PatternLearn.swift）ので、揃えて見せてもらう
const bareNow = (): boolean => !!designOf(chosenSticker()).bare;

type Step = { at: "idle"; note?: string } | { at: "starting" } | { at: "show"; ready: number } | { at: "fit"; pct: number };

export function PlaceLearn() {
  const [saved, setSaved] = useState(savedPlacement());
  const [step, setStep] = useState<Step>({ at: "idle" });
  const canvas = useRef<HTMLCanvasElement>(null);
  const run = useRef<{ off: () => void; got: PlacementCollector; live: boolean } | null>(null);

  const stop = () => {
    const r = run.current;
    run.current = null;
    if (r) r.live = false;
    r?.off();
  };
  // 設定の画面から離れたらやめる（前に覚えた位置に戻る）
  useEffect(() => stop, []);

  const start = async () => {
    const r = { off: () => {}, got: new PlacementCollector(), live: true };
    run.current = r;
    setStep({ at: "starting" });
    const raw = await controller.rawReads();
    if (!raw) {
      if (run.current === r) run.current = null;
      if (r.live) setStep({ at: "idle", note: `始められませんでした。${isNative() ? "背面カメラ（240fps）" : "カメラ"}が動いていて、前のソルブの解析が終わっているときに押してください` });
      return;
    }
    // 待っている間にやめた
    if (!r.live) return raw.end();
    let shown = 0;
    const unread = raw.reads.subscribe((d) => {
      if (run.current !== r) return; // 決めている間は足さない
      const fs = decodeLat(d, raw.reads.offsetMs());
      for (const f of fs) r.got.add({ t: f.t, cam: { ...f.cam }, markers: f.markers, ...(bareNow() && f.out.pose ? { body: f.out.pose } : {}) });
      const now = performance.now();
      const seen = fs.findLast((f) => f.markers.length); // 枠なしの読みは間を空けるので、読んでいないフレームが混じる
      if (now - shown < 60 || !seen || !canvas.current) return;
      shown = now;
      draw(canvas.current, seen, r.got.counts);
      const ready = r.got.ready;
      setStep((s) => (s.at === "show" && s.ready === ready ? s : { at: "show", ready }));
      if (ready === 54) void finish();
    });
    r.off = () => {
      unread();
      raw.end();
    };
    setStep({ at: "show", ready: 0 });
  };

  // 集めたフレームから決める（画面を止めないよう、少しずつ）
  const finish = async () => {
    const r = run.current;
    if (!r?.live) return;
    run.current = null;
    setStep({ at: "fit", pct: 0 });
    const g = learnPlacement(r.got.frames, 5);
    let s = g.next();
    while (!s.done && r.live) {
      const pct = Math.round(s.value * 100);
      setStep({ at: "fit", pct });
      await new Promise((f) => setTimeout(f, 0));
      s = g.next();
    }
    if (!s.done) return;
    const { placement, seen, used } = s.value;
    const learned = seen.reduce((n, c) => n + (c >= 3 ? 1 : 0), 0);
    if (used < MIN_USED || learned < MIN_READY) {
      setStep({ at: "idle", note: `うまく覚えられませんでした（前のままです）。シールの大きさの選び方を確かめて、${bareNow() ? "揃えたキューブを、" : ""}明るい所でゆっくり見せてください` });
    } else {
      const p: Placed = { sticker: chosenSticker(), table: Array.from(placement), learned, date: new Date().toISOString() };
      savePlacement(p);
      setSaved(p);
      setStep({ at: "idle" });
    }
    r.off(); // 覚えた位置を使って、カメラを始め直す
  };

  const cancel = () => {
    stop();
    setStep({ at: "idle" });
  };
  const forget = () => {
    savePlacement(null);
    setSaved(null);
    setStep({ at: "idle" });
    controller.applyStickers();
    if (controller.store.get().camera === "on") void controller.startCamera();
  };

  if (step.at === "idle")
    return (
      <Field group label="貼った位置を覚える" desc={step.note ?? (saved ? placedText(saved) : "シールが真ん中からずれていても、どんな角度に貼ってあっても読めるように、1 枚ずつの位置と角度を覚えます（貼るマスは決まりどおりに）。" + (bareNow() ? "先にキューブを揃えてください。" : "") + "押したら、キューブをゆっくり回して全部の面をカメラに見せてください（層は回さない）")}>
        <span class="btn-row">
          {saved && (
            <button class="btn" onClick={forget}>
              消す
            </button>
          )}
          <button class="btn" onClick={() => void start()}>
            {saved ? "覚え直す" : "覚える"}
          </button>
        </span>
      </Field>
    );
  return (
    <>
    <Field
      group
      label="貼った位置を覚える"
      desc={step.at === "starting" ? "カメラを始めています…" : step.at === "fit" ? `位置を決めています… ${step.pct}%` : `${step.ready} / 54 枚。${bareNow() ? "揃えたキューブで、" : ""}右の図が全部濃くなるまで、ゆっくり向きを変えて見せてください（層は回さない）`}
    >
      <span class="btn-row">
        {step.at === "show" && step.ready >= MIN_READY && (
          <button class="btn" onClick={() => void finish()}>
            ここまでで覚える
          </button>
        )}
        {step.at !== "fit" && (
          <button class="btn" onClick={cancel}>
            やめる
          </button>
        )}
      </span>
    </Field>
    {step.at !== "fit" && <canvas ref={canvas} class="place-learn" width={640} height={300} aria-hidden="true" />}
    </>
  );
}
