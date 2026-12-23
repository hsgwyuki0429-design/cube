import { describe, expect, it } from "vitest";
import { PlayLog } from "../src/app/clipLog";

describe("動画と比べるの再生のようす", () => {
  it("動画が飛んだ所と止まった所を、ソルブの時刻で残す", () => {
    const l = new PlayLog({ fps: 240, duration: 27, end: 25, slow: 1 });
    for (let i = 0; i <= 10; i++) l.frame(i * 16, 1000 + i * 16);
    l.frame(160 + 700, 1160 + 16); // 1 コマの間に 0.7 秒進んだ
    l.frame(160 + 716, 1176 + 300); // 0.3 秒止まった
    expect(l.play.jumps).toEqual([[160, 684]]);
    expect(l.play.stalls).toEqual([[860, 300]]);
    expect(l.play.last).toBe(876);
  });

  it("ゆっくり再生は、その速さで比べる", () => {
    const l = new PlayLog({ fps: 240, duration: 27, end: 25, slow: 4 });
    for (let i = 0; i <= 50; i++) l.frame(i * 4, i * 16);
    expect(l.play.jumps).toEqual([]);
  });
});
