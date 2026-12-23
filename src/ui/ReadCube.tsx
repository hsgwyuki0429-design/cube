// 録画を読む段の 3D: そのフレームで直接読めたマスだけに色を付け（ほかは黒）、映像に写っているのと同じ角度で描く。
// 状態は「カメラの面 × マス」の並びのまま持ち（ReadShow.ids）、傾き（ReadShow.tilt）だけを掛ける
import { useEffect, useRef } from "preact/hooks";
import { Quaternion } from "three";
import type { ReadShow } from "../vision/showProtocol";
import { CubeScene, UNREAD, approach, matToQuat } from "./cubeScene";

const TAU_MS = 110;

/** 読めた ID（面 5 × 9 マス。-1 = 読めない）→ ステッカー 54 枚の色。写っていない面（奥）は読めない */
export const readState = (ids: readonly number[]): number[] => Array.from({ length: 54 }, (_, i) => ((ids[i] ?? -1) >= 0 ? Math.floor(ids[i] / 9) : UNREAD));

export function ReadCube({ read }: { read: ReadShow | null }) {
  const host = useRef<HTMLDivElement>(null);
  const scene = useRef<CubeScene | null>(null);
  const goal = useRef<Quaternion | null>(null);
  useEffect(() => {
    const s = new CubeScene({ flat: true });
    s.setEye(true);
    s.setState(readState([]));
    scene.current = s;
    host.current!.appendChild(s.canvas);
    const ro = new ResizeObserver(() => {
      const r = host.current?.getBoundingClientRect();
      if (r) s.resize(r.width, r.height);
    });
    ro.observe(host.current!);
    let first = true;
    // 傾きが届くまでは、上と右の面も見える角度で
    const rest = new Quaternion(0.22, -0.2, 0.05, 0.95).normalize();
    s.onFrame = (_, dt, root) => {
      const to = goal.current ?? rest;
      if (first) root.quaternion.copy(to);
      first = false;
      if (root.quaternion.angleTo(to) < 1e-3) return false;
      approach(root.quaternion, to, dt, TAU_MS);
      return true;
    };
    return () => {
      ro.disconnect();
      s.dispose();
      scene.current = null;
    };
  }, []);
  useEffect(() => {
    if (!read) return;
    scene.current?.setState(readState(read.ids));
    if (read.tilt) goal.current = matToQuat(read.tilt);
  }, [read]);
  return <div class="cube3d live-cube" ref={host} />;
}
