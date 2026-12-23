// 「見せる動き」の 3D（src/cube/solveShow.ts の組み立てを描く）: 向きは映像から読んだキューブの向きを、撮ったカメラと同じ角度でなぞり
// （読みがなければ決めた持ち方のまま）、手は 1 つずつ始まりと終わりをはっきり見せる。絵は時刻だけから決まるので、遅れが溜まらず、どの時刻へ飛んでも・どの速さでも同じ。
// path を渡すと、向きはその並びをなぞる（いまそろえているピースを追う「見やすい向き」: src/cube/easyView.ts）
import { useEffect, useRef } from "preact/hooks";
import { Quaternion, Vector3 } from "three";
import { type CubeState, ORIENTATIONS, applyMove } from "../cube/model";
import { EASY_STEP, type Pace } from "../cube/easyView";
import { BODY_STEP, type SolveShow, beat, showAt } from "../cube/solveShow";
import { settingsStore } from "../app/settings";
import { useStore } from "../app/store";
import { baseColors } from "./accent";
import { CubeScene, type PieceMask, approach, matToQuat } from "./cubeScene";
import { aimTurn, dragAim, isAimed, noAim } from "./viewAim";

const EYE_LAT = (30 * Math.PI) / 180; // 上の面・正面・右の面が見える（正面がいちばん大きい）
const EYE_LON = (24 * Math.PI) / 180;
const FIT = 2.5;

const settle = (u: number) => u * u * (3 - 2 * u);

export interface ReplayApi {
  playFrom: (t: number) => void; // 時刻 t（ms、計測開始から）から再生
  seek: (t: number) => void; // 止めて、t の絵にする
  pause: () => void;
  resetAim: () => void; // 指で決めた見る角度をやめて、元の角度へなめらかに戻す
}

export interface SolveCubeProps {
  show: SolveShow;
  start: CubeState;
  moves: number[]; // キューブ固定の手
  from: number; // 再生する範囲（ms、計測開始から）
  to: number;
  look?: (k: number) => PieceMask | null; // k 手回した後のピースの見せ方（F2L のペアを目立たせる）
  pace: Pace; // 再生の時間とソルブの時刻の対応（速さ）
  clock?: () => number | null; // 再生中の時刻をほかの時計（動画: src/ui/ClipVideo.tsx）に合わせる。null なら自分の時計
  camera?: boolean; // 撮ったカメラと同じ角度から見る（映像と同じ見え方。読んだ向きがなければ、いつもの見下ろす角度）
  path?: number[][] | null; // 再生の時間 EASY_STEP ごとの、キューブ → 画面の向き
  api?: (a: ReplayApi) => void;
  onStep?: (step: number) => void; // いまの動きの番号（始まる前は −1）
  onClock?: (t: number) => void;
  onPlaying?: (playing: boolean) => void;
  onTurn?: (ms: number) => void; // 再生中に手が回り始めた（ms 後に回り終わる）
  onAim?: (aimed: boolean) => void; // 見る角度を指で変えているか
}

export function SolveCube(props: SolveCubeProps) {
  const host = useRef<HTMLDivElement>(null);
  const p = useRef(props);
  p.current = props;
  const sceneRef = useRef<CubeScene | null>(null);
  const dark = useStore(settingsStore, (s) => baseColors(s, s.accent).dark);

  useEffect(() => {
    const scene = new CubeScene({ flat: true, fit: FIT });
    sceneRef.current = scene;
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
    const show0 = p.current.show;
    // 指で決めた見る角度。離しても残る。見え方（手順の向き・見やすい向き）ごとに持つ
    const aims = { show: noAim(), easy: noAim() };
    const aimNow = () => (p.current.path?.length ? aims.easy : aims.show);
    const drag = { id: -1, x: 0, y: 0 };
    let back = false; // 元の角度へ戻している途中
    let aimed = false;
    p.current.onAim?.(false);
    const blend = new Quaternion(); // 見え方を切り替えたときの、前の向きからの残り
    const none = new Quaternion();
    let run: { wall0: number; w0: number; pace: Pace } | null = null;
    let pathSeen = p.current.path;
    const eye = new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), EYE_LAT).multiply(new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), -EYE_LON)).invert(); // 画面 → 世界
    let t = p.current.from;
    let stepSeen = -2;
    let lookSeen: SolveCubeProps["look"];
    let lookAt = -1;
    let drawn = NaN;

    const fromCamera = p.current.camera && show0.tilt ? eye.clone().multiply(new Quaternion(...(show0.tilt as [number, number, number, number]))) : null;

    const UP = new Vector3(0, 1, 0);
    const upCamera = fromCamera ? UP.clone().applyQuaternion(fromCamera) : UP;
    const upNow = () => (p.current.path?.length ? UP : upCamera); // キューブの縦の軸（世界）

    // 向きの並び（間隔 step ごとの四元数）の、x 番目（小数）の向き
    const along = (q: Quaternion, path: number[][], x: number, at: number): Quaternion => {
      const k = Math.min(path.length - 1.001, Math.max(0, x));
      const i = Math.floor(k);
      const of = (p: number[]) => p.slice(at) as [number, number, number, number];
      return q.set(...of(path[i])).slerp(new Quaternion(...of(path[Math.min(path.length - 1, i + 1)])), k - i);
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
      if (path?.length) along(q, path, p.current.pace.wall(t) / EASY_STEP, 0).premultiply(eye);
      else if (show.body.length) {
        along(q, show.body, t / BODY_STEP, 1);
        if (fromCamera) q.premultiply(fromCamera);
      }
      q.premultiply(aimTurn(aimNow(), eye, upNow()));
      // 見え方を切り替えたら、いまの向きからなめらかに移る
      if (path !== pathSeen) {
        pathSeen = path;
        blend.copy(root.quaternion).multiply(q.clone().invert());
      }
      root.quaternion.copy(blend).multiply(q);
      if (isAimed(aimNow()) !== aimed) p.current.onAim?.((aimed = !aimed));
      // ペアは入れ終える手が止まるまで目立たせ、止まったら次のペアに移る
      const k = !s || step < 0 ? 0 : active ? s.from : s.from + s.moves.length;
      if (k !== lookAt || p.current.look !== lookSeen) {
        lookSeen = p.current.look;
        lookAt = k;
        scene.setMask(lookSeen?.(k) ?? null);
      }
      if (step !== stepSeen) {
        // 3D を作り直した直後（−2）に、もう回し終えている手の音をもう一度鳴らさない
        if (run && step > stepSeen && (active || stepSeen > -2) && s?.moves.length) p.current.onTurn?.(Math.max(0, run.pace.wall(s.t1) - run.pace.wall(t)));
        stepSeen = step;
        p.current.onStep?.(step);
      }
    };
    scene.onFrame = (now, dt, root) => {
      if (run) {
        const c = p.current.clock?.() ?? null;
        if (c === null) t = run.pace.at(run.w0 + now - run.wall0);
        else {
          t = c;
          run.wall0 = now;
          run.w0 = run.pace.wall(c);
        }
        if (t >= p.current.to) {
          t = p.current.to;
          run = null;
          p.current.onPlaying?.(false);
        }
        p.current.onClock?.(t);
      }
      approach(blend, none, dt, 110);
      if (back) {
        const a = aimNow();
        const k = Math.exp(-dt / 110);
        Object.assign(a, isAimed(a) ? { yaw: a.yaw * k, pitch: a.pitch * k } : noAim());
        back = isAimed(a);
        drawn = NaN;
      }
      const moving = blend.angleTo(none) > 1e-3;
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
      resetAim: () => {
        // 何周も回していても、近い方から戻る
        const a = aimNow();
        a.yaw = Math.atan2(Math.sin(a.yaw), Math.cos(a.yaw));
        back = true;
      },
    });

    // ドラッグ: 見る角度を変える（離してもそのまま）
    const el = host.current!;
    const down = (e: PointerEvent) => {
      if (drag.id >= 0) return; // 2 本目の指は使わない
      Object.assign(drag, { id: e.pointerId, x: e.clientX, y: e.clientY });
      back = false;
      el.setPointerCapture(e.pointerId);
    };
    const move = (e: PointerEvent) => {
      if (e.pointerId !== drag.id) return;
      dragAim(aimNow(), e.clientX - drag.x, e.clientY - drag.y, eye, upNow());
      Object.assign(drag, { x: e.clientX, y: e.clientY });
      drawn = NaN;
    };
    const up = (e: PointerEvent) => {
      if (e.pointerId === drag.id) drag.id = -1;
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

  useEffect(() => sceneRef.current?.setDark(dark), [dark]);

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
