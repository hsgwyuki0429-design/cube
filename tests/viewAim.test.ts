import { Quaternion, Vector3 } from "three";
import { describe, expect, it } from "vitest";
import { aimTurn, dragAim, isAimed, noAim } from "../src/ui/viewAim";

// 30° 見下ろす目（画面 → 世界）
const eye = new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), -Math.PI / 6);
const up = new Vector3(0, 1, 0);
const onScreen = (v: Vector3, a = noAim()) => v.clone().applyQuaternion(aimTurn(a, eye, up)).applyQuaternion(eye.clone().invert());

describe("指で決める見る角度", () => {
  it("右へなぞると手前の面が右へ、下へなぞると上の面が手前へ", () => {
    const a = noAim();
    dragAim(a, 40, 0, eye, up);
    expect(onScreen(new Vector3(0, 0, 1), a).x).toBeGreaterThan(0.3);
    const b = noAim();
    dragAim(b, 0, 40, eye, up);
    expect(onScreen(up, b).z).toBeGreaterThan(onScreen(up).z + 0.2);
  });
  it("どうなぞっても傾かず、逆になぞれば元に戻る", () => {
    const a = noAim();
    for (const [x, y] of [[50, 20], [-90, 30], [10, -60], [200, -10]]) dragAim(a, x, y, eye, up);
    expect(isAimed(a)).toBe(true);
    expect(onScreen(up, a).x).toBeCloseTo(0, 6);
    dragAim(a, -170, 20, eye, up);
    expect(isAimed(a)).toBe(false);
  });
  it("真上・真下を越えて裏返らない", () => {
    for (const dy of [5000, -5000]) {
      const a = noAim();
      dragAim(a, 0, dy, eye, up);
      expect(onScreen(up, a).z).toBeCloseTo(Math.sign(dy), 6);
      expect(onScreen(up, a).y).toBeGreaterThan(-1e-6);
    }
  });
});
