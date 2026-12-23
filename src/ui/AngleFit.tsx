// 新しいソルブの前に、スマホの角度を合わせる画面（映像の枠の上）。黄色の高さ = 今のスマホの角度、真ん中の線 = 目標の角度
// （src/app/angleTarget.ts）、数字 = あと何度。線に合うと全体が光って消える。キューブの絵は、実物と紛らわしいので使わない。合っていなくても、スクランブルを回し始めれば消える
import { useEffect, useRef, useState } from "preact/hooks";
import { FIT_DEG, SHOW_DEG, targetDown } from "../app/angleTarget";
import { controller } from "../app/controller";
import { startTilt, stopTilt, tiltStore } from "../app/phoneTilt";
import { settingsStore } from "../app/settings";
import { useStore } from "../app/store";
import { timerStore } from "../app/timer";

const FIT_MS = 250; // 合ったまま続いたら、決まり
const OUT_MS = 700; // 決まってから消えるまで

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
      <Level target={target} out={out} />
      <i aria-hidden="true" />
      <b class={down > target || out ? "low" : ""}>{out ? 0 : Math.abs(down - target)}</b>
      <p>{out ? "ぴったり" : down > target ? "スマホを低く" : "スマホを高く"}</p>
    </div>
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
