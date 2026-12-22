import { describe, expect, it } from "vitest";
import { buildLabel, releaseNumber } from "../src/app/version";

describe("アプリの版", () => {
  it("リリースの名前から番号を読む（前の名前・変な値は分からない）", () => {
    expect(releaseNumber("iOS 版 62（12/22 16:30）")).toBe(62);
    expect(releaseNumber("iOS（ネイティブ版・最新）")).toBeNull();
    expect(releaseNumber(undefined)).toBeNull();
  });
  it("番号・日時・コミットを並べる", () => {
    const date = new Date(2026, 11, 22, 16, 5).toISOString();
    expect(buildLabel({ number: 62, sha: "abc1234", date })).toBe("版 62・12/22 16:05・abc1234");
    expect(buildLabel({ number: null, sha: "abc1234", date })).toBe("Web 版・12/22 16:05・abc1234");
  });
});
