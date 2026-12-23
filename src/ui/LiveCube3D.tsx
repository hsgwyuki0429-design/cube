// プレイ画面のライブの 3D キューブ。見えているキューブと同じ状態・同じ傾きを、自分の目線（少し上・右から見下ろす）で描く。
//
// - 状態: 一番合う仮説の手順を受け取り、足された手は 1 手ずつ回して見せる。回して見せるのは、その手の層が動いたのをフレームで
//   見た手だけ（moveSeen）で、見ていない手（傾けただけで面の割り当てが一瞬入れ替わったのを手で説明したものなど）は回さずに塗り替える。
//   前の手の解釈が変わった・手が溜まったら、回さずにその状態へ切り替える（見えているキューブとずれたまま回し続けない）。
//   作り変え（base・seen）はその場でその状態にする。見せ方の決まりは src/ui/liveShow.ts
// - 傾き（ジャイロ）: 認識の毎フレームの姿勢（キューブ固定 → カメラ）を、インカメラなら自分の側から見た向き（y2）に直し、
//   揺れをならして（src/ui/gyro.ts）なめらかに追う。姿勢が届かなくなったら、持ち方の向き（90° ごと）に戻す
import { useEffect, useRef } from "preact/hooks";
import { Quaternion } from "three";
import { LIVE_FIX, controller } from "../app/controller";
import { ORIENTATIONS, applyMoves, mul, solvedState, type Mat3 } from "../cube/model";
import { CubeScene, approach, matToQuat } from "./cubeScene";
import { DEFAULT_GYRO, GyroFilter } from "./gyro";
import type { TrackUpdate } from "../track/engine";
import { nativeLiveMode } from "../native/nativeReads";
import { AHEAD_MIN_DELAY, AheadShowing, flowEase } from "./liveAhead";
import { LiveBlend } from "./liveBlend";
import { DelayedShow } from "./liveDelay";
import { AGREE_WAIT_MS, LiveShow } from "./liveShow";
import { LiveFix } from "./liveFix";

export interface LiveCube3DProps {
  epoch: number;
  setupMoves: number[] | null;
  moves: number[];
  moveSeen: boolean[]; // moves と同じ並び: その手の層が動いたのをフレームで見た（回して見せる。見ていない手は回さずに塗り替える）
  orient: number | null; // 持ち方の向き（カメラフレーム）。null なら白上・緑前
  mirror: boolean; // 鏡像で描く（カメラのプレビューが鏡像のとき: インカメラ）
  base?: { n: number; at: number; state: number[] } | null;
  seen?: { n: number; state: number[] } | null;
  // ソルブ中のライブの状態の推定（TrackUpdate.agreed）: 候補の状態がどれも同じ手順で説明できる手の数。それより後の手は少し待って確かめる
  agreed?: number;
  // 0 より大きければ、3D（状態と傾き）をこの長さ（ms）だけ遅らせて流す（src/ui/liveDelay.ts）
  delayMs?: number;
  track?: TrackUpdate | null;
}

const NO_POSE_MS = 700; // これより姿勢が届かなければ持ち方の向きに戻す
const POSE_TAU = 85; // 傾きを追う時定数
const HOLD_TAU = 140; // 持ち方の向きへ戻る時定数
// 揺れを除く設定: 止まっているときは強くならし、先読みはしない（行き過ぎて戻るのが「よく分からない」動きに見えた）
const GYRO = { ...DEFAULT_GYRO, minCutoff: 0.5, beta: 2.2, predictMs: 0 };

export function LiveCube3D(props: LiveCube3DProps) {
  const host = useRef<HTMLDivElement>(null);
  const scene = useRef<CubeScene | null>(null);
  const show = useRef(new LiveShow());
  const holdTimer = useRef(0);
  // ?livefix=1: 3D が直接読めた ID と食い違い続けたら読みに合わせて塗り替える（表示だけ: src/ui/liveFix.ts）
  const fix = useRef(LIVE_FIX ? new LiveFix() : null);
  const propsRef = useRef(props);
  propsRef.current = props;

  // 向き
  const shownQ = useRef(new Quaternion());
  const targetQ = useRef(new Quaternion());
  const lastPoseAt = useRef(-1e9);
  const gyro = useRef(new GyroFilter(GYRO));

  const toView = (m: Mat3) => matToQuat(m);
  const holdQ = () => {
    const o = propsRef.current.orient;
    return o !== null ? toView(ORIENTATIONS[o]) : new Quaternion();
  };

  useEffect(() => {
    const s = new CubeScene();
    s.setEye(true);
    scene.current = s;
    host.current!.appendChild(s.canvas);
    const ro = new ResizeObserver(() => {
      const r = host.current?.getBoundingClientRect();
      if (r) s.resize(r.width, r.height);
    });
    ro.observe(host.current!);
    shownQ.current.copy(holdQ());
    // デモ（合成カメラ）では、回して見せた手・塗り替えた手を残す（scripts/e2e.mjs が本当の手と比べる）
    s.onTurn = (move, instant) => {
      if (controller.synthetic) (window.__cubevisionTurns ??= []).push({ move, t: performance.now(), instant });
    };
    s.onFrame = (now, dt, root) => {
      const a = delayed.current;
      if (a instanceof AheadShowing) {
        // 遅らせて流すときは、先の読みを使って手と傾きをつなぐ（src/ui/liveAhead.ts）
        const f = a.frame(performance.now(), dt, shownQ.current);
        const key = `${f.turn?.move}:${f.turn?.k}`;
        const moved = f.state !== drawn.current.state || key !== drawn.current.key;
        if (moved) s.showTurn(f.state, f.turn && { move: f.turn.move, k: flowEase(f.turn.k) });
        drawn.current = { state: f.state, key };
        if (f.began) s.onTurn?.(f.turn!.move, false);
        const was = root.quaternion.clone();
        if (f.q) shownQ.current.copy(f.q);
        else if (now - lastPoseAt.current > NO_POSE_MS + delayMsRef.current) approach(shownQ.current, holdQ(), dt, HOLD_TAU);
        root.quaternion.copy(shownQ.current);
        return moved || was.angleTo(root.quaternion) > 1e-4;
      }
      const live = now - lastPoseAt.current < NO_POSE_MS;
      const target = live ? (gyro.current.target(now) ?? targetQ.current) : holdQ();
      const before = shownQ.current.clone();
      approach(shownQ.current, target, dt, live ? POSE_TAU : HOLD_TAU);
      root.quaternion.copy(shownQ.current);
      return before.angleTo(shownQ.current) > 1e-4 || shownQ.current.angleTo(target) > 1e-3;
    };
    apply();
    return () => {
      ro.disconnect();
      s.dispose();
      scene.current = null;
      show.current.reset();
      fix.current?.reset();
    };
  }, []);

  // 表示の手当て（?livefix=1）: 毎フレームの読みで 3D を確かめる
  useEffect(() => {
    if (!fix.current) return;
    return controller.onFrameResult((m) => {
      const s = scene.current;
      if (s && propsRef.current.setupMoves !== null) fix.current!.frame(s, m.sight?.faces, performance.now());
    });
  }, []);

  // 決まった遅れで流す: 追跡の答えをためて、毎フレーム「遅れの分だけ前の時刻の状態」を出す
  const delayed = useRef<DelayedShow | AheadShowing | null>(null);
  const delayMs = props.delayMs ?? 0;
  const drawn = useRef<{ state: Uint8Array | null; key: string }>({ state: null, key: "" }); // AheadShowing で最後に描いたもの
  const delayMsRef = useRef(delayMs);
  delayMsRef.current = delayMs;
  useEffect(() => {
    const setup = propsRef.current.setupMoves;
    if (!delayMs || setup === null) return;
    const start = applyMoves(solvedState(), setup);
    const blend = nativeLiveMode() === "blend" ? new LiveBlend(start, delayMs) : null;
    const d = new (delayMs >= AHEAD_MIN_DELAY ? AheadShowing : DelayedShow)(start, delayMs, performance.now(), blend ?? undefined);
    controller.liveShown = d.log;
    if (blend) {
      d.log.lost = [];
      d.log.lag = [];
      controller.onForward = (f, state) => {
        const was = blend.lost;
        blend.pushForward(f, state);
        d.log.lag!.push(Math.round(performance.now() - f.t));
        if (blend.lost !== was) d.log.lost!.push({ t: Math.round(f.t), lost: blend.lost });
      };
    }
    if (propsRef.current.track) d.push(propsRef.current.track, performance.now());
    delayed.current = d;
    clearTimeout(holdTimer.current);
    let raf = 0;
    const tick = () => {
      if (scene.current && d instanceof DelayedShow) d.apply(scene.current, performance.now());
      raf = requestAnimationFrame(tick);
    };
    if (d instanceof DelayedShow) tick();
    return () => {
      cancelAnimationFrame(raf);
      if (blend) controller.onForward = null;
      delayed.current = null;
      if (d instanceof AheadShowing) scene.current?.showTurn(scene.current.getState(), null); // 回している途中の層を戻す
      // 傾きは、いま見せている向きから続ける
      gyro.current.reset();
      targetQ.current = shownQ.current.clone();
      show.current.reset();
      apply();
    };
  }, [delayMs, props.epoch, props.setupMoves]);
  useEffect(() => {
    if (props.track) delayed.current?.push(props.track, performance.now());
  }, [props.track]);

  // 毎フレームの姿勢
  useEffect(() => {
    let cur = -1;
    let pending = -1;
    let count = 0;
    const waits = new Set<number>();
    const off = controller.onFrameResult((m) => {
      if (!m.pose) return;
      const a = delayed.current;
      if (a instanceof AheadShowing) {
        lastPoseAt.current = performance.now();
        a.pushPose({ t: m.t, R: m.pose.R, marks: (m.sight?.faces ?? []).flatMap((f) => f.ids.flatMap((id, c): [number, number][] => (id >= 0 ? [[f.slot * 9 + c, id]] : []))) });
        return;
      }
      const o = m.pose.orient;
      // 持ち替えは 2 フレーム続いてから（1 フレームの誤読で 90° 跳ねない）
      if (cur >= 0 && o !== cur) {
        count = o === pending ? count + 1 : 1;
        pending = o;
        if (count < 2) return;
      }
      cur = o;
      // カメラに映っているのと同じ向き: キューブ固定 → カメラ = 傾き R · 持ち方
      const q = toView(mul(m.pose.R, ORIENTATIONS[o]));
      const put = () => {
        const now = performance.now();
        if (now - lastPoseAt.current > 600) gyro.current.reset();
        gyro.current.push(q, now);
        targetQ.current = q;
        lastPoseAt.current = now;
        scene.current?.invalidate();
      };
      // 遅らせて流すときは、傾きも手と同じ時刻に
      const wait = delayMs ? m.t + delayMs - performance.now() : 0;
      if (wait <= 0) return put();
      const id = window.setTimeout(() => {
        waits.delete(id);
        put();
      }, wait);
      waits.add(id);
    });
    return () => {
      off();
      for (const id of waits) clearTimeout(id);
    };
  }, [delayMs]);

  // 追従するときは真正面から（カメラと同じ見え方）、固定は少し上・右から
  useEffect(() => scene.current?.invalidate(), [props.orient]);

  const apply = () => {
    const s = scene.current;
    const p = propsRef.current;
    if (!s || delayed.current) return;
    const run = () =>
      show.current.apply(s, { epoch: p.epoch, setupMoves: p.setupMoves, moves: p.moves, moveSeen: p.moveSeen, base: p.base, view: p.seen, ...(p.agreed !== undefined ? { agreed: p.agreed, now: performance.now() } : {}) });
    if (fix.current) fix.current.wrap(s, run);
    else run();
    // 待っている手は、待ち終わったときにもう一度（新しい追跡の更新が来なくても出す）
    clearTimeout(holdTimer.current);
    if (show.current.held) holdTimer.current = window.setTimeout(apply, AGREE_WAIT_MS + 10);
  };

  useEffect(apply, [props.epoch, props.setupMoves, props.moves, props.moveSeen, props.base?.n, props.seen?.n, props.agreed]);
  useEffect(() => () => clearTimeout(holdTimer.current), []);

  return (
    <div class={`cube3d live-cube${props.mirror ? " mirrored" : ""}`} ref={host}>
      {props.setupMoves === null && <div class="loading">3D表示を準備中…</div>}
    </div>
  );
}
