import { afterEach, describe, expect, it, vi } from "vitest";
import type { ClockSample, NativeStream } from "../src/native/nativeCamera";
import { LatticeTracker } from "../src/track/shape/lattice";
import { decodeLat, encodeLat } from "../src/track/shape/latticeWire";
import { NativeLive } from "../src/track/shape/nativeLive";

const started: unknown[] = [];
vi.mock("../src/native/highFps", () => ({
  isNative: () => true,
  HighFps: { readStart: async (o: unknown) => (started.push(o), { focal: 1000, fov: 70, width: 720, height: 1280, fps: 240 }), readStop: async () => ({}) },
}));

// カメラを始めた直後: Swift の読みは、最初の 1 枚を描く（時刻の組ができる）より先に届くことがある
describe("startNativeReads", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("1 枚も描かないうちに読みが届いても、ライブの読みが止まらない", async () => {
    const { startNativeReads } = await import("../src/native/nativeReads");
    const BOOT = 5e8; // 撮影時刻は端末の起動からの長さ
    const cam = { f: 1000, cx: 360, cy: 640 };
    const tr = new LatticeTracker(cam);
    const t0 = performance.now();
    let sent = t0;
    vi.stubGlobal("fetch", async () => {
      const now = performance.now();
      const ts: number[] = [];
      for (; sent < now; sent += 1000 / 240) ts.push(BOOT + sent);
      if (!ts.length) return new Response(null, { status: 204 });
      const d = encodeLat(ts.map((t) => ({ t, cam, markers: [], quads: [] })), ts.map((t) => tr.step(t, [], [])));
      return new Response(d.buffer as ArrayBuffer, { headers: { "X-Seq": String(Math.round(now)) } });
    });
    // 描き始めは 200ms 後。初めの 0.6 秒は 40ms 遅れ、その後は 10ms 遅れ（実機でも、始めてすぐに決めたずれは 32ms 大きかった）
    const clock = (): ClockSample[] => {
      const out: ClockSample[] = [];
      for (let at = t0 + 200; at <= performance.now(); at += 16) out.push({ at, pts: (BOOT + at - (at < t0 + 800 ? 40 : 10)) / 1000 });
      return out;
    };
    const reads = (await startNativeReads({ base: "", turn: () => 1, clock } as unknown as NativeStream))!;
    const live = new NativeLive(15);
    const got: number[] = [];
    reads.subscribe((d) => got.push(...live.read(decodeLat(d, reads.offsetMs())).map((f) => f.t)));
    await new Promise((r) => setTimeout(r, 600));
    await reads.stop();
    expect(reads.offsetMs() + BOOT).toBeCloseTo(10, 0);
    expect(got.length).toBeGreaterThan(20);
    expect(Math.max(...got)).toBeLessThan(performance.now() + 20);
  });

  it("小さいシールを選んだときだけ、大きさと、ふちのない青の読み方を Swift に伝える", async () => {
    const { startNativeReads } = await import("../src/native/nativeReads");
    const { STICKERS } = await import("../src/aruco/design");
    vi.stubGlobal("fetch", async () => new Response(null, { status: 204 }));
    const ns = { base: "", turn: () => 1, clock: () => [0, 500, 1000].map((at) => ({ at, pts: at / 1000 })) } as unknown as NativeStream;
    const ask = async (design: string) => {
      vi.spyOn(STICKERS, "arucoDesign", "get").mockReturnValue(design);
      started.length = 0;
      await (await startNativeReads(ns))!.stop();
      return started[0] as { markerScale?: number; blueBody?: boolean; bare?: string; learn?: boolean };
    };
    expect((await ask("standard")).blueBody).toBeUndefined();
    const small = await ask("mm67");
    expect(small.blueBody).toBe(true);
    expect(small.bare).toBeUndefined();
    expect(small.markerScale).toBeCloseTo(13.44 / 6.7, 5);
    // 枠なし（模様だけ）
    expect((await ask("mm67n")).bare).toBe("all");
    expect((await ask("mm67a")).bare).toBe("all54");
    const bare = await ask("mm67c");
    expect(bare.bare).toBe("but-centers");
    expect(bare.markerScale).toBeCloseTo(13.44 / 6.7, 5);
    // 「貼った位置を覚える」間だけ、枠なしは角度を限らない読みに替える
    expect(bare.learn).toBeUndefined();
    const { pausePlacement } = await import("../src/aruco/placed");
    pausePlacement(true);
    expect((await ask("mm67n")).learn).toBe(true);
    expect((await ask("mm67")).learn).toBeUndefined();
    pausePlacement(false);
  });
});
