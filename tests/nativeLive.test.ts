import { describe, expect, it } from "vitest";
import { LatticeTracker } from "../src/track/shape/lattice";
import { decodeLat, encodeLat } from "../src/track/shape/latticeWire";
import { NativeLive } from "../src/track/shape/nativeLive";

// ライブも Swift の読みで回す（?nativelive=1）: 240fps の読みを 15ms 以上あけて間引く
describe("NativeLive", () => {
  it("撮った順に gapMs 以上あけて間引き、大きさは cx・cy から", () => {
    const cam = { f: 1000, cx: 360, cy: 640 };
    const tr = new LatticeTracker(cam);
    const frames = Array.from({ length: 48 }, (_, i) => ({ t: 1000 + (i * 1000) / 240, cam, markers: [], quads: [] }));
    const outs = frames.map((f) => tr.step(f.t, [], []));
    const nl = new NativeLive(15);
    const a = nl.read(decodeLat(encodeLat(frames.slice(0, 24), outs.slice(0, 24))));
    const b = nl.read(decodeLat(encodeLat(frames.slice(24), outs.slice(24))));
    const ts = [...a, ...b].map((f) => f.t);
    // 0.2 秒分（48 枚）から 15ms おき: 4.17ms × 4 = 16.7ms ごとに 1 枚 → 12 枚
    expect(ts.length).toBe(12);
    for (let i = 1; i < ts.length; i++) expect(ts[i] - ts[i - 1]).toBeGreaterThanOrEqual(15);
    expect(a[0].width).toBe(720);
    expect(a[0].height).toBe(1280);
    expect(a[0].result.faces).toEqual([]);
  });
});
