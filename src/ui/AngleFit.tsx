// 新しいソルブの前に、スマホの角度を合わせる画面（映像の枠の上）。黄色の高さ = 今のスマホの角度、真ん中の線 = 目標の角度
// （src/app/angleTarget.ts）、数字 = あと何度。線に合うと全体が光って消える。キューブの絵は、実物と紛らわしいので使わない。合っていなくても、スクランブルを回し始めれば消える。
// 右上の札（今の角度 → 目標）は回す前はいつも出し、押すと、合っていても画面を出す（もう一度押すまで消えない）
import { useEffect, useRef, useState } from "preact/hooks";
import { FIT_DEG, SHOW_DEG, targetDown } from "../app/angleTarget";
import { controller } from "../app/controller";
import { fitLog, startTilt, stopTilt, tiltStore } from "../app/phoneTilt";
import { settingsStore } from "../app/settings";
import { useStore } from "../app/store";
import { timerStore } from "../app/timer";
import { isNative } from "../native/highFps";

const FIT_MS = 250; // 合ったまま続いたら、決まり
const FAR_MS = 300; // 離れたまま続いたら、出す
const OUT_MS = 700; // 決まってから消えるまで

export function AngleFit() {
  const ready = useStore(timerStore, (t) => t.phase === "idle" || t.phase === "preparing" || (t.phase === "scrambling" && t.guideDone === 0 && !t.guideHalf && !t.guideFix?.length));
  const on = useStore(controller.store, (s) => s.camera === "on" && !s.demo && !s.scan);
  const facing = useStore(settingsStore, (s) => s.viewpoint);
  // 傾きは回す前だけ読む（ソルブ中は止める。最後の値を記録に残す: src/app/timer.ts）
  useEffect(() => {
    if (!ready || !on) return;
    startTilt(facing === "user" ? "user" : "environment");
    return stopTilt;
  }, [ready, on, facing]);
  return ready && on ? <Fit /> : null;
}

// closed: 札だけ・open: ずれているので自動で出した・out: 合って消えるところ・pinned: 札を押して出した・muted: 押して閉じた（合うまで自動では出さない）
type Mode = "closed" | "open" | "out" | "pinned" | "muted";

function Fit() {
  const target = useStore(timerStore, (t) => targetDown(t.solves));
  const auto = useStore(settingsStore, (s) => s.angleFit);
  const down = useStore(tiltStore, (t) => (t.down === null ? null : Math.round(t.down)));
  const [mode, setMode] = useState<Mode>("closed");
  const off = down === null ? 0 : Math.abs(down - target);
  const near = down !== null && off <= FIT_DEG;
  const far = auto && off > SHOW_DEG;
  // 離れたまま続いたら出し、合ったまま続いたら決まって消える。はじめに合っていても・一度合わせた後でも、動かして離れればまた出す
  useEffect(() => {
    const go: Partial<Record<Mode, [boolean, Mode, number]>> = { closed: [far, "open", FAR_MS], open: [near, "out", FIT_MS], out: [true, "closed", OUT_MS], muted: [near, "closed", FIT_MS] };
    const next = go[mode];
    if (!next?.[0]) return;
    const t = window.setTimeout(() => setMode(next[1]), next[2]);
    return () => window.clearTimeout(t);
  }, [mode, near, far]);
  const shown = down !== null && (mode === "open" || mode === "out" || mode === "pinned");
  // 出したかを記録に残す（実機で出ないときに、書き出しから原因を見る）
  useEffect(() => {
    fitLog.target = target;
    fitLog.auto = auto;
  }, [target, auto]);
  useEffect(() => {
    if (!shown) return;
    const t0 = performance.now();
    return () => void (fitLog.ms += Math.round(performance.now() - t0));
  }, [shown]);
  // 傾きを読めないブラウザでは何も出さない。アプリでは、読めていないことが分かるように札は出す
  if (down === null && !isNative()) return null;
  const done = mode === "out" || (mode === "pinned" && near);
  return (
    <>
      {shown && (
        <div class={`angle-fit${mode === "out" ? " out" : ""}${done ? " fit" : ""}`} role="status">
          <Level target={target} out={mode === "out"} />
          <i aria-hidden="true" />
          <b class={down > target || done ? "low" : ""}>{done ? 0 : off}</b>
          <p>{done ? "ぴったり" : down > target ? "スマホを低く" : "スマホを高く"}</p>
        </div>
      )}
      <button class="angle-chip" aria-pressed={shown} disabled={down === null} onClick={() => setMode(shown ? "muted" : "pinned")}>
        {down === null ? "角度を読めません" : shown ? "閉じる" : `角度 ${down}° → ${target}°`}
      </button>
    </>
  );
}

// 黄色の高さ: 目標で真ん中の線、目標より 45° 高ければ枠の上の端まで。傾きは 1 秒に 30 回届き、画面はその間をなめらかにつないで描く
function Level({ target, out }: { target: number; out: boolean }) {
  const fill = useRef<HTMLDivElement>(null);
  const shown = useRef<number | null>(null);
  useEffect(() => {
    let id = 0;
    const draw = () => {
      const goal = out ? 1 : Math.max(0, Math.min(1, 0.5 + ((tiltStore.get().down ?? target) - target) / 90));
      shown.current = shown.current === null ? goal : shown.current + (goal - shown.current) * 0.25;
      if (fill.current) fill.current.style.transform = `scaleY(${shown.current.toFixed(4)})`;
      id = requestAnimationFrame(draw);
    };
    draw();
    return () => cancelAnimationFrame(id);
  }, [target, out]);
  return <div ref={fill} class="fill" aria-hidden="true" />;
}
