// 解析の Worker が落ちた後、取っておいた Swift の読みで最初から解き直す（JS の録画を撮らないときの控え）
import { describe, expect, it, vi } from "vitest";
import { RefineClient } from "../src/vision/visionClient";
import type { RefineInput } from "../src/vision/refine";

const empty = { config: { codec: "none" }, chunks: [], width: 1280, height: 720 };
const input = { native: true } as unknown as RefineInput;

function client() {
  const c = new RefineClient();
  const sent: { type: string; id: number; data?: Float64Array; from?: number; input?: RefineInput }[] = [];
  // 本物の Worker と同じく、transfer した配列は使えなくする
  const worker = { postMessage: (m: (typeof sent)[number], transfer: Transferable[] = []) => sent.push(structuredClone(m, { transfer })) };
  vi.spyOn(c as unknown as { ensure: () => Promise<unknown> }, "ensure").mockImplementation(async () => {
    (c as unknown as { worker: unknown }).worker = worker;
    return "ok";
  });
  vi.stubGlobal("window", { setTimeout, clearTimeout });
  return { c, sent };
}

describe("replayNative", () => {
  it("入力 → 回し始め → 読みの順に渡し、手元の読みはそのまま残る（もう一度解き直せる）", async () => {
    const { c, sent } = client();
    const reads = [Float64Array.of(1, 2), Float64Array.of(3)];
    const id = await c.replayNative(empty, input, 500, reads, 7);
    expect(sent.map((m) => m.type)).toEqual(["stream-feed", "stream-solving", "stream-native", "stream-native"]);
    expect(sent.every((m) => m.id === id)).toBe(true);
    expect(sent.slice(2).map((m) => [...m.data!])).toEqual([[1, 2], [3]]);
    expect(reads.map((d) => [...d])).toEqual([[1, 2], [3]]);
  });
  it("Worker を作れなければ失敗にする", async () => {
    const { c } = client();
    vi.spyOn(c, "startStream").mockResolvedValue(null);
    await expect(c.replayNative(empty, input, undefined, [], 0)).rejects.toThrow();
  });
});
