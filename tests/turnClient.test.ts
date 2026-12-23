// 録画に足すフレームの向きを直す Worker の受け渡し（src/vision/turnClient.ts）: 準備・順番・失敗したら使うのをやめること
import { describe, expect, it, vi } from "vitest";
import type { TurnReply, TurnRequest } from "../src/vision/turn.worker";
import { TurnClient, type TurnPort } from "../src/vision/turnClient";

const frame = (timestamp: number) => ({ timestamp, close: vi.fn() }) as unknown as VideoFrame & { close: ReturnType<typeof vi.fn> };
function setup() {
  const got: TurnRequest[] = [];
  const port: TurnPort = { postMessage: (m) => got.push(m), onmessage: null, onerror: null, terminate: vi.fn() };
  let now = 0;
  const c = new TurnClient(() => port, () => now);
  const out: number[] = [];
  c.onFrame = (f) => out.push(f.timestamp);
  return { got, port, c, out, reply: (m: TurnReply) => port.onmessage!({ data: m } as MessageEvent<TurnReply>), at: (t: number) => (now = t) };
}

describe("TurnClient", () => {
  it("準備ができるまでは使わない。返ってきたフレームを渡す", () => {
    const { c, got, out, reply } = setup();
    expect(c.usable()).toBe(false);
    reply({ type: "ready" });
    expect(c.usable()).toBe(true);
    expect(c.send(frame(10), 1, 720, 1280)).toBe(true);
    expect(c.pending).toBe(1);
    expect(got[0]).toMatchObject({ turn: 1, width: 720, height: 1280 });
    reply({ type: "frame", id: got[0].id, frame: frame(10) });
    expect(out).toEqual([10]);
    expect(c.pending).toBe(0);
  });

  it("録画をやめた後に返ってきたフレームは閉じて捨てる", () => {
    const { c, got, out, reply } = setup();
    c.usable();
    reply({ type: "ready" });
    c.send(frame(10), 1, 720, 1280);
    c.forget();
    const f = frame(10);
    reply({ type: "frame", id: got[0].id, frame: f });
    expect(out).toEqual([]);
    expect(f.close).toHaveBeenCalled();
  });

  it("エラー・返ってこないときは、使うのをやめて知らせる", () => {
    for (const how of ["error", "stall"]) {
      const { c, port, reply, at } = setup();
      const failed = vi.fn();
      c.onFail = failed;
      vi.spyOn(console, "warn").mockImplementation(() => undefined);
      c.usable();
      reply({ type: "ready" });
      c.send(frame(10), 1, 720, 1280);
      if (how === "error") reply({ type: "error", message: "描けない" });
      else at(2000);
      expect(c.usable()).toBe(false);
      expect(failed).toHaveBeenCalledTimes(1);
      expect(c.pending).toBe(0);
      expect(port.terminate).toHaveBeenCalled();
    }
  });
});
