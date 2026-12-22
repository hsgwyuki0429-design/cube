// 「見せる動き」の 3D（src/cube/solveShow.ts の組み立てを描く）: 正面を手前に固定し、手は 1 つずつ始まりと終わりをはっきり、持ち替えは
// キューブ全体が 1 つの動きで回る。絵は時刻だけから決まるので、遅れが溜まらず、どの時刻へ飛んでも・どの速さでも同じ。
// path を渡すと、向きはその並びをなぞる（いまそろえているピースを追う「見やすい向き」: src/cube/easyView.ts）
import { useEffect, useRef } from "preact/hooks";
import { Quaternion, Vector3 } from "three";
import { type CubeState, ORIENTATIONS, applyMove } from "../cube/model";
import { EASY_STEP, type Pace } from "../cube/easyView";
import { SWAY_STEP, type SolveShow, showAt } from "../cube/solveShow";
import { CubeScene, type PieceMask, approach, matToQuat } from "./cubeScene";

const EYE_LAT = (30 * Math.PI) / 180; // 上の面・正面・右の面が見える（正面がいちばん大きい）
const EYE_LON = (24 * Math.PI) / 180;
const FIT = 2.5;

// 動き出しと止まりがはっきり分かる進み方（行き過ぎない）
const beat = (u: number) => (u < 0.5 ? 2 * u * u : 1 - 2 * (1 - u) * (1 - u));
const settle = (u: number) => u * u * (3 - 2 * u);

export interface ReplayApi {
  playFrom: (t: number) => void; // 時刻 t（ms、計測開始から）から再生
  seek: (t: number) => void; // 止めて、t の絵にする
  pause: () => void;
}

export interface SolveCubeProps {
  show: SolveShow;
  start: CubeState;
  moves: number[]; // キューブ固定の手
  from: number; // 再生する範囲（ms、計測開始から）
  to: number;
  look?: (k: number) => PieceMask | null; // k 手回した後のピースの見せ方（F2L のペアを目立たせる）
  pace: Pace; // 再生の時間とソルブの時刻の対応（速さ）
  path?: number[][] | null; // 再生の時間 EASY_STEP ごとの、キューブ → 画面の向き
  api?: (a: ReplayApi) => void;
  onStep?: (step: number) => void; // いまの動きの番号（始まる前は −1）
  onClock?: (t: number) => void;
  onPlaying?: (playing: boolean) => void;
  onTurn?: () => void;
}

export function SolveCube(props: SolveCubeProps) {
  const host = useRef<HTMLDivElement>(null);
  const p = useRef(props);
  p.current = props;

  useEffect(() => {
    const scene = new CubeScene({ flat: true, fit: FIT });
    scene.setEyeAt(EYE_LAT, EYE_LON);
    host.current!.appendChild(scene.canvas);
    const ro = new ResizeObserver(() => {
      const r = host.current?.getBoundingClientRect();
      if (r) scene.resize(r.width, r.height);
    });
    ro.observe(host.current!);

    const states = [p.current.start];
    for (const m of p.current.moves) states.push(applyMove(states[states.length - 1], m));
    const holds = ORIENTATIONS.map((m) => matToQuat(m));
    const drag = { on: false, x: 0, y: 0, q: new Quaternion() };
    const none = new Quaternion();
    let run: { wall0: number; w0: number; pace: Pace } | null = null;
    let pathSeen = p.current.path;
    const eye = new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), EYE_LAT).multiply(new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), -EYE_LON)).invert(); // 画面 → 世界
    let t = p.current.from;
    let stepSeen = -2;
    let lookSeen: SolveCubeProps["look"];
    let lookAt = -1;
    let drawn = NaN;

    const sway = (at: number): Quaternion => {
      const s = p.current.show.sway;
      const x = Math.min(s.length - 1.001, Math.max(0, at / SWAY_STEP));
      if (s.length < 2) return none.clone();
      const i = Math.floor(x);
      const v = new Vector3(...([1, 2, 3].map((c) => s[i][c] + (s[i + 1][c] - s[i][c]) * (x - i)) as [number, number, number]));
      const th = v.length();
      return th < 1e-6 ? none.clone() : new Quaternion().setFromAxisAngle(v.divideScalar(th), th);
    };
    const draw = (root: { quaternion: Quaternion }) => {
      const { show, moves } = p.current;
      const { step, active, u } = showAt(show, t);
      const s = show.steps[Math.max(0, step)];
      const q = holds[s ? (step < 0 ? s.hold0 : s.hold1) : 0].clone();
      if (!s || step < 0) scene.showTurn(states[0], null);
      else if (!active) scene.showTurn(states[s.from + s.moves.length], null);
      else {
        const k = (s.moves.length ? beat : settle)(u);
        if (s.hold0 !== s.hold1) q.copy(holds[s.hold0]).slerp(holds[s.hold1], k);
        scene.showTurn(states[s.from], s.moves.length ? { move: moves[s.moves[0]], ...(s.moves.length > 1 ? { with: moves[s.moves[1]] } : {}), k } : null);
      }
      const path = p.current.path;
      if (path?.length) {
        const x = Math.min(path.length - 1.001, Math.max(0, p.current.pace.wall(t) / EASY_STEP));
        const i = Math.floor(x);
        const next = path[Math.min(path.length - 1, i + 1)];
        q.set(...(path[i] as [number, number, number, number])).slerp(new Quaternion(...(next as [number, number, number, number])), x - i).premultiply(eye);
      } else q.premultiply(sway(t));
      // 見え方を切り替えたら、いまの向きからなめらかに移る
      if (path !== pathSeen) {
        pathSeen = path;
        drag.q.copy(root.quaternion).multiply(q.clone().invert());
      }
      root.quaternion.copy(drag.q).multiply(q);
      // ペアは入れ終える手が止まるまで目立たせ、止まったら次のペアに移る
      const k = !s || step < 0 ? 0 : active ? s.from : s.from + s.moves.length;
      if (k !== lookAt || p.current.look !== lookSeen) {
        lookSeen = p.current.look;
        lookAt = k;
        scene.setMask(lookSeen?.(k) ?? null);
      }
      if (step !== stepSeen) {
        if (run && step > stepSeen && s?.moves.length) p.current.onTurn?.();
        stepSeen = step;
        p.current.onStep?.(step);
      }
    };
    scene.onFrame = (now, dt, root) => {
      if (run) {
        t = run.pace.at(run.w0 + now - run.wall0);
        if (t >= p.current.to) {
          t = p.current.to;
          run = null;
          p.current.onPlaying?.(false);
        }
        p.current.onClock?.(t);
      }
      if (!drag.on) approach(drag.q, none, dt, 110);
      const moving = drag.on || drag.q.angleTo(none) > 1e-3;
      if (!run && !moving && drawn === t && p.current.look === lookSeen && p.current.path === pathSeen) return false;
      drawn = t;
      draw(root);
      return true;
    };
    const set = (x: number) => {
      t = Math.min(p.current.to, Math.max(p.current.from, x));
      drawn = NaN;
      p.current.onClock?.(t);
    };
    p.current.api?.({
      playFrom: (x) => {
        set(x);
        run = { wall0: performance.now(), w0: p.current.pace.wall(t), pace: p.current.pace };
        p.current.onPlaying?.(true);
      },
      seek: (x) => {
        run = null;
        set(x);
        p.current.onPlaying?.(false);
      },
      pause: () => {
        run = null;
        p.current.onPlaying?.(false);
      },
    });

    // ドラッグ: 指のとおりに回し、離すと戻る
    const el = host.current!;
    const down = (e: PointerEvent) => {
      Object.assign(drag, { on: true, x: e.clientX, y: e.clientY });
      el.setPointerCapture(e.pointerId);
    };
    const move = (e: PointerEvent) => {
      if (!drag.on) return;
      const turn = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), (e.clientX - drag.x) * 0.012).multiply(new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), (e.clientY - drag.y) * 0.012));
      drag.q.premultiply(turn);
      Object.assign(drag, { x: e.clientX, y: e.clientY });
    };
    const up = () => {
      drag.on = false;
    };
    el.addEventListener("pointerdown", down);
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", up);
    return () => {
      ro.disconnect();
      scene.dispose();
    };
  }, [props.show]);

  return <div class="cube3d live-cube solve-cube" ref={host} />;
}

// 手順の行: いまのまとまり（T-perm など）の手を並べ、いまの手だけを強く見せる。まとまりの間は並びが動かないので、目で追える
export function SolveLine({ show, step }: { show: SolveShow; step: number }) {
  const i = Math.max(0, step);
  const part = show.parts[show.steps[i]?.part ?? 0];
  if (!part) return null;
  return (
    <div class="solve-line" aria-live="off">
      {show.steps.slice(part.from, part.to).map((s, k) => {
        const n = part.from + k;
        return (
          <span key={n} class={`${n === step ? "now" : n < step ? "done" : ""}${s.moves.length ? "" : " grip"}`}>
            {s.label}
          </span>
        );
      })}
    </div>
  );
}
