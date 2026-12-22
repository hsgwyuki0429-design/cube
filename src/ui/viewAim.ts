// 指で決めた見る角度（リザルト画面の 3D）。ろくろのように、左右はキューブの縦の軸のまわり・上下は画面の横の軸のまわりだけに回すので、
// どうなぞっても傾いて（ロールして）しまわず、逆になぞれば元に戻る
import { Quaternion, Vector3 } from "three";

export interface Aim {
  yaw: number; // rad。指を右へ動かすと増える
  pitch: number; // rad。指を下へ動かすと増える（上の面が手前に来る）
}
export const noAim = (): Aim => ({ yaw: 0, pitch: 0 });
export const isAimed = (a: Aim) => Math.hypot(a.yaw, a.pitch) > 0.02;

const PER_PX = 0.012;
const TOP = Math.PI / 2;

// 縦の軸 up（世界）を画面で見たときの、見下ろしている角度
const lookDown = (up: Vector3, eye: Quaternion): number => {
  const v = up.clone().applyQuaternion(eye.clone().invert());
  return Math.atan2(v.z, Math.hypot(v.x, v.y));
};

/** 指が (dx, dy) px 動いた。真上・真下を越えない。eye: 画面 → 世界、up: キューブの縦の軸（世界） */
export function dragAim(a: Aim, dx: number, dy: number, eye: Quaternion, up: Vector3): void {
  const base = lookDown(up, eye);
  a.yaw += dx * PER_PX;
  a.pitch = Math.min(TOP - base, Math.max(-TOP - base, a.pitch + dy * PER_PX));
}

/** 見る角度の分の回転（世界。キューブの向きの左に掛ける） */
export function aimTurn(a: Aim, eye: Quaternion, up: Vector3): Quaternion {
  const x = new Vector3(1, 0, 0).applyQuaternion(eye);
  return new Quaternion().setFromAxisAngle(x, a.pitch).multiply(new Quaternion().setFromAxisAngle(up, a.yaw));
}
