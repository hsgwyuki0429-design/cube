import { describe, expect, it } from "vitest";
import { LiveReads, directCells } from "../src/app/liveReads";
import { beginFits, onFits, tapeOf } from "../src/app/fitTapes";
import { FitTape, packFit } from "../src/track/shape/fitTape";
import type { LiveFit } from "../src/track/shape/liveFit";
import { FitFeed, type FitsMessage } from "../src/vision/fitFeed";

const fit = (t: number, turn: LiveFit["turn"] = null): LiveFit => ({ t, width: 1280, height: 720, f: 1000, pose: { R: [1, 0, 0, 0, 1, 0, 0, 0, 1], t: [0.5, -0.25, 12] }, turn, held: false });
const row = (t: number, f: LiveFit | null = fit(t)) => packFit(t, f);

describe("録画に重ねる線（フレームごとの当てはめたキューブ）", () => {
  it("書いて戻すと同じ・いちばん近いフレームを出す・当てはまらなかったフレームは出さない", () => {
    const tape = new FitTape();
    const turn = { axis: 1, layer: -1, angle: 0.5 } as NonNullable<LiveFit["turn"]>;
    tape.push(Float64Array.from([...row(1000), ...row(1010, fit(1010, turn))]));
    tape.push(Float64Array.from([...row(1020, null), ...row(1100)]));
    expect(tape.frames).toBe(4);
    expect(tape.at(1003)).toEqual(fit(1000));
    expect(tape.at(1012)).toEqual(fit(1010, turn));
    expect(tape.at(1018)).toBeNull();
    expect(tape.at(1099)?.t).toBe(1100);
    // 離れすぎ
    expect(tape.at(500)).toBeNull();
    expect(tape.at(1600)).toBeNull();
  });

  it("やり直しの解析が送ってきた、もうある時刻は足さない", () => {
    const tape = new FitTape();
    tape.push(Float64Array.from([...row(10), ...row(20)]));
    tape.push(Float64Array.from([...row(10), ...row(20), ...row(30)]));
    tape.push(Float64Array.from(row(15)));
    expect(tape.frames).toBe(3);
  });

  it("ソルブの時刻に直して切り出し、戻しても同じ所に出る（後から足した分も from に見える）", () => {
    const tape = new FitTape();
    const solve = tape.from(5000);
    for (let t = 5000; t < 6000; t += 5) tape.push(Float64Array.from(row(t)));
    expect(solve.at(300)?.t).toBe(300);
    const kept = new FitTape([solve.cut(100, 200)]);
    expect(kept.frames).toBe(21);
    expect(kept.at(150)).toEqual(fit(150));
  });

  it("いちばんよく回している所", () => {
    const tape = new FitTape();
    const turn = { axis: 0, layer: 1, angle: 0.8 } as NonNullable<LiveFit["turn"]>;
    for (let t = 0; t < 10000; t += 10) tape.push(Float64Array.from(row(t, fit(t, (t >= 1000 && t < 1300) || (t >= 6000 && t < 8000) ? turn : null))));
    const s = tape.busiest(0, 10000, 3000);
    expect(s).toBeGreaterThanOrEqual(5000);
    expect(s).toBeLessThanOrEqual(6000);
    expect(new FitTape().busiest(0, 10000, 3000)).toBe(0);
  });

  it("まとめて送り、受けた側は解析ごとに分けて持つ", () => {
    const out: FitsMessage[] = [];
    let now = 1000;
    const feed = new FitFeed((m) => out.push(m), 3, () => now);
    feed.push(1, fit(1));
    now = 1100;
    feed.push(2, fit(2));
    feed.push(3, null);
    expect(out.length).toBe(1);
    feed.flush();
    feed.flush();
    expect(out.length).toBe(2);
    expect(out[1]).toMatchObject({ token: 3 });
    const a = beginFits()!;
    const b = beginFits()!;
    onFits({ token: a.token, data: Float64Array.from(row(1)) });
    expect(tapeOf(a)!.frames).toBe(1);
    expect(tapeOf(b)!.frames).toBe(0);
    beginFits();
    expect(tapeOf(a)).toBeNull(); // 直近の 2 つだけ
  });
});

describe("ライブが読んだマス", () => {
  it("直接読めた（向きのある）マスだけ、開始〜停止の間を足す", () => {
    const sight = { t: 0, faces: [{ slot: 2, ids: [1, 2, 3, -1, 5, 6, 7, 8, 9], rot: [0, 1, -1, 0, -1, -1, -1, -1, -1], quad: [] }] };
    expect(directCells(sight)).toBe(2);
    const lr = new LiveReads();
    lr.push(100, sight);
    lr.push(200, undefined);
    lr.push(300, sight);
    expect(lr.sum(150, 300)).toEqual({ cells: 2, frames: 2 });
  });
});
