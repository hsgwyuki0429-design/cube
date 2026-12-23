// 新しいソルブの前に、スマホの角度を合わせる画面（映像の枠の上）。黄色いキューブ = 今のスマホの角度からの見え方、白い枠 = 目標の角度からの見え方
// （src/app/angleTarget.ts）。重なるとはまって消える。合っていなくても、スクランブルを回し始めれば消える
import { useEffect, useRef, useState } from "preact/hooks";
import { FIT_DEG, SHOW_DEG, targetDown } from "../app/angleTarget";
import { controller } from "../app/controller";
import { startTilt, stopTilt, tiltStore } from "../app/phoneTilt";
import { settingsStore } from "../app/settings";
import { useStore } from "../app/store";
import { timerStore } from "../app/timer";

const FIT_MS = 250; // 合ったまま続いたら、はまる
const OUT_MS = 700; // はまってから消えるまで

export function AngleFit() {
  const ready = useStore(timerStore, (t) => t.phase === "idle" || t.phase === "preparing" || (t.phase === "scrambling" && t.guideDone === 0 && !t.guideHalf && !t.guideFix?.length));
  const on = useStore(controller.store, (s) => s.camera === "on" && !s.demo && !s.scan);
  const want = useStore(settingsStore, (s) => s.captureAdvice);
  const facing = useStore(settingsStore, (s) => s.viewpoint);
  // 傾きは回す前だけ読む（ソルブ中は止める。最後の値を記録に残す: src/app/timer.ts）
  useEffect(() => {
    if (!ready || !on) return;
    startTilt(facing === "user" ? "user" : "environment");
    return stopTilt;
  }, [ready, on, facing]);
  return ready && on && want ? <Fit /> : null;
}

function Fit() {
  const target = useStore(timerStore, (t) => targetDown(t.solves));
  const down = useStore(tiltStore, (t) => (t.down === null ? null : Math.round(t.down)));
  const [open, setOpen] = useState<"wait" | "open" | "out" | "done">("wait");
  const near = down !== null && Math.abs(down - target) <= FIT_DEG;
  useEffect(() => {
    if (open === "wait" && down !== null) setOpen(Math.abs(down - target) > SHOW_DEG ? "open" : "done");
  }, [open, down, target]);
  useEffect(() => {
    if (open !== "open" || !near) return;
    const t = window.setTimeout(() => setOpen("out"), FIT_MS);
    return () => window.clearTimeout(t);
  }, [open, near]);
  useEffect(() => {
    if (open !== "out") return;
    const t = window.setTimeout(() => setOpen("done"), OUT_MS);
    return () => window.clearTimeout(t);
  }, [open]);
  if (down === null || (open !== "open" && open !== "out")) return null;
  const out = open === "out";
  return (
    <div class={`angle-fit${out ? " out" : ""}`} role="status">
      <FitCube target={target} out={out} />
      <p>{out ? "ぴったり" : down > target ? "スマホを低く" : "スマホを高く"}</p>
    </div>
  );
}

const TOP = [[-1, 1, -1], [1, 1, -1], [1, 1, 1], [-1, 1, 1]];
const FRONT = [[-1, 1, 1], [1, 1, 1], [1, -1, 1], [-1, -1, 1]];
const EYE = 7; // カメラの遠さ（キューブの半分の辺を 1 として）
function facePath(face: number[][], deg: number): string {
  const a = (deg * Math.PI) / 180;
  return `M${face
    .map(([x, y, z]) => {
      const k = EYE / (EYE - (y * Math.sin(a) + z * Math.cos(a)));
      return `${(x * k).toFixed(3)} ${(-(y * Math.cos(a) - z * Math.sin(a)) * k).toFixed(3)}`;
    })
    .join("L")}Z`;
}
const cubePath = (deg: number) => facePath(TOP, deg) + facePath(FRONT, deg);

// 傾きは 1 秒に 30 回届く。画面はその間をなめらかにつないで描く（部品は作り直さない）
function FitCube({ target, out }: { target: number; out: boolean }) {
  const path = useRef<SVGPathElement>(null);
  const shown = useRef<number | null>(null);
  useEffect(() => {
    let id = 0;
    const draw = () => {
      const goal = out ? target : Math.max(0, Math.min(90, tiltStore.get().down ?? target));
      shown.current = shown.current === null ? goal : shown.current + (goal - shown.current) * 0.25;
      path.current?.setAttribute("d", cubePath(shown.current));
      id = requestAnimationFrame(draw);
    };
    draw();
    return () => cancelAnimationFrame(id);
  }, [target, out]);
  return (
    <svg viewBox="-2.3 -2.1 4.6 4.6" aria-hidden="true">
      <path ref={path} class="now" />
      <path class="goal" d={cubePath(target)} />
    </svg>
  );
}
