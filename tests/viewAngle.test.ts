import { describe, expect, it } from "vitest";
import { viewAngle } from "../src/cube/viewAngle";

const turnX = (deg: number) => [Math.sin((deg * Math.PI) / 360), 0, 0, Math.cos((deg * Math.PI) / 360)];
const turnY = (deg: number) => [0, Math.sin((deg * Math.PI) / 360), 0, Math.cos((deg * Math.PI) / 360)];
// まっすぐ持って、左右に少しだけ揺らすソルブ
const body = Array.from({ length: 500 }, (_, i) => [i * 20, ...turnY(8 * Math.sin(i / 20))]);

describe("スマホの角度", () => {
  it("真上寄りなら低く、正面寄りなら上から、45° なら今のまま", () => {
    // カメラが高さ h にある = キューブが手前に h だけ倒れて写る
    const at = (h: number) => viewAngle({ body, tilt: turnX(h) })!;
    const top = at(80);
    expect(top.now).toBeCloseTo(80);
    expect(top.share).toBeLessThan(0.1);
    expect(top.move).toBeLessThan(0);
    expect(top.bestShare).toBeGreaterThan(0.9);
    const front = at(10);
    expect(front.now).toBeCloseTo(10);
    expect(front.move).toBeGreaterThan(0);
    expect(at(45)).toMatchObject({ share: 1, move: 0 });
  });

  it("前後に倒して持つ癖の分、すすめる角度が変わる", () => {
    const lean = body.map(([t]) => [t, ...turnX(20)]); // 手前に 20° 倒して持つ: 上の面がこちらを向く
    const a = viewAngle({ body: lean, tilt: turnX(45) })!;
    const b = viewAngle({ body: lean, tilt: turnX(70) })!;
    expect(a.move).toBe(0);
    expect(b.move).toBeLessThan(0);
    expect(b.best).toBeLessThan(viewAngle({ body, tilt: turnX(70) })!.best);
  });

  it("自分の方を向いたカメラ: 反対側から見下ろしていても、上と下を取り違えない", () => {
    // カメラは解く人の反対側の高さ 75°。解いた人から見た枠では、傾きが逆向きになる
    const a = viewAngle({ body, tilt: turnX(-75) }, true)!;
    expect(a.now).toBeCloseTo(75);
    expect(a.move).toBeLessThan(0);
  });

  it("向きが足りない・カメラの角度が分からないときは決めない", () => {
    expect(viewAngle({ body, tilt: null })).toBeNull();
    expect(viewAngle({ body: body.slice(0, 50), tilt: turnX(45) })).toBeNull();
  });
});
