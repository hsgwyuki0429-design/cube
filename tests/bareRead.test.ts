// Web 版の枠なしのシールの読み（src/aruco/bareRead.ts。Swift の読みを WebAssembly にしたもの）が、写ったシールを読み、貼った位置を覚えられるか。
// public/cube-read.wasm は native/web/build.sh で作る（CI は必ず作ってから通す。手元になければ飛ばす）
import { existsSync, readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import { BareReader, setBareModule } from "../src/aruco/bareRead";
import { type Pose, expRot, mulRR, orthonormal } from "../src/track/shape/fit";
import { ALL54_CODES, BARE54_CODES } from "../src/aruco/codes";
import { drawBare } from "./bareCube";

const WASM = "public/cube-read.wasm";
const W = 480;
const H = 640;
const F = 0.76 * H;
// 3 つの面が見える向き（カメラの座標は y が下）
const pose = (k: number): Pose => ({ R: orthonormal(mulRR(expRot([0.6 + 0.01 * k, 0, 0]), mulRR(expRot([0, 0.75 + 0.015 * k, 0]), [1, 0, 0, 0, -1, 0, 0, 0, -1]))), t: [0.1 + 0.01 * k, 0, 8.5] });

describe.skipIf(!existsSync(WASM) && !process.env.CI)("枠なしのシール（Web 版）", () => {
  beforeAll(() => setBareModule(readFileSync(WASM)));
  it("まっすぐ貼ったシールを読む", () => {
    const r = new BareReader(W, H, { design: "mm67n" });
    let last = r.step(drawBare(W, H, F, pose(0)), 0);
    for (let k = 1; k < 6; k++) last = r.step(drawBare(W, H, F, pose(k)), k * 16.7);
    const ids = last!.markers.map((m) => m.id);
    expect(ids.length).toBeGreaterThan(20);
    expect(new Set(ids.map((id) => Math.floor(id / 9))).size).toBe(3);
    expect(last!.out.pose).toBeTruthy();
    expect(r.step(drawBare(W, H, F, pose(5)), 0)).toBeNull(); // 時刻が戻ったコマ
  });
  it.each([["mm67n", BARE54_CODES], ["mm67a", ALL54_CODES]] as const)("%s: ばらばらの角度に貼ったシールは、覚える間の読みで読め、位置を渡せばふだんの読みでも読める", (design, codes) => {
    const at = Array.from({ length: 54 }, (_, id) => [0.03 * Math.sin(id * 7), 0.03 * Math.cos(id * 5), ((((id * 47) % 360) - 180) * Math.PI) / 180]).flat();
    const learn = new BareReader(W, H, { design, learn: true });
    const read = new BareReader(W, H, { design, placement: at });
    let got = 0;
    let used = 0;
    for (let k = 0; k < 8; k++) {
      const img = drawBare(W, H, F, pose(k), at, codes);
      got = learn.step(img, k * 40)!.markers.length || got; // 間を空けて読む
      used = read.step(img, k * 40)!.markers.length;
    }
    expect(got).toBeGreaterThan(15);
    expect(used).toBeGreaterThan(18);
  });
});
