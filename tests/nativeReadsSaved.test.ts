// 設定から消した切り替え（2026-12-23）: 端末に前の値が残っていても、今の既定で動く
import { afterEach, describe, expect, it, vi } from "vitest";
import { Capacitor } from "@capacitor/core";
import { jsRecOn, liveDelayMs, nativeLiveMode, nativeReadOn } from "../src/native/nativeReads";

const env = (saved: Record<string, string>, search = "") => {
  vi.stubGlobal("localStorage", { getItem: (k: string) => saved[k] ?? null, setItem: () => undefined });
  vi.stubGlobal("location", { search });
};
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("設定から消した切り替え", () => {
  it("端末に残った値は使わない", () => {
    env({ "cv-nativeread": "0", "cv-jsrec": "1", "cv-nativelive": "1" });
    expect([nativeReadOn(), jsRecOn(), nativeLiveMode()]).toEqual([true, false, "off"]);
  });
  it("URL ではまだ切り替えられる", () => {
    env({}, "?nativeread=0&jsrec=1&nativelive=1");
    expect([nativeReadOn(), jsRecOn(), nativeLiveMode()]).toEqual([false, true, "thin"]);
  });
  it("ネイティブ版の既定は、精密解析の途中を 0.3 秒遅れで。Swift が読まないカメラと、選んだ値があるときは変えない", () => {
    env({});
    expect([nativeLiveMode(), liveDelayMs()]).toEqual(["off", 0]); // Web 版
    vi.spyOn(Capacitor, "isNativePlatform").mockReturnValue(true);
    expect([nativeLiveMode(), liveDelayMs(), liveDelayMs(false)]).toEqual(["blend", 300, 0]);
    env({ "cv-nativelive": "0", "cv-livedelay": "100" });
    expect([nativeLiveMode(), liveDelayMs()]).toEqual(["off", 100]);
    env({ "cv-nativelive": "1" });
    expect(nativeLiveMode()).toBe("blend");
  });
  it("残した読み方（team・blend）は端末の値のまま", () => {
    env({ "cv-nativelive": "blend" });
    expect(nativeLiveMode()).toBe("blend");
  });
});
