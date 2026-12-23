// 設定から消した切り替え（2026-12-23）: 端末に前の値が残っていても、今の既定で動く
import { afterEach, describe, expect, it, vi } from "vitest";
import { jsRecOn, nativeLiveMode, nativeReadOn } from "../src/native/nativeReads";

const env = (saved: Record<string, string>, search = "") => {
  vi.stubGlobal("localStorage", { getItem: (k: string) => saved[k] ?? null, setItem: () => undefined });
  vi.stubGlobal("location", { search });
};
afterEach(() => vi.unstubAllGlobals());

describe("設定から消した切り替え", () => {
  it("端末に残った値は使わない", () => {
    env({ "cv-nativeread": "0", "cv-jsrec": "0", "cv-nativelive": "1" });
    expect([nativeReadOn(), jsRecOn(), nativeLiveMode()]).toEqual([true, true, "off"]);
  });
  it("URL ではまだ切り替えられる", () => {
    env({}, "?nativeread=0&jsrec=0&nativelive=1");
    expect([nativeReadOn(), jsRecOn(), nativeLiveMode()]).toEqual([false, false, "thin"]);
  });
  it("残した読み方（team・blend）は端末の値のまま", () => {
    env({ "cv-nativelive": "blend" });
    expect(nativeLiveMode()).toBe("blend");
  });
});
