// 交わる層の手を挟んだ同じ層の 2 手の時刻の順（src/vision/refine.ts の keepLayerOrder）
import { describe, expect, it } from "vitest";
import { parseMoves } from "../src/cube/model";
import { keepLayerOrder } from "../src/vision/refine";

const seq = (s: string, times: number[][]) => parseMoves(s).map((move, i) => ({ move, start: times[i][0], end: times[i][1] }));

describe("keepLayerOrder", () => {
  it("R' U' R' で 2 つ目の R' が 1 つ目と同じ時刻に始まったら、U' の回し終わりからにする", () => {
    // 版 116 の T パーム（アプリの時刻）
    const ms = seq("R' U' R' F", [[13153, 13241], [13251, 13280], [13153, 13372], [13370, 13462]]);
    expect(keepLayerOrder(ms)).toBe(1);
    expect(ms[2]).toMatchObject({ start: 13280, end: 13372 });
    expect(ms[0].start).toBe(13153);
  });
  it("前の同じ面の手が終わった後に始まっていれば変えない（交わる手と少し重なってもよい）", () => {
    const ms = seq("R U R'", [[0, 80], [70, 150], [140, 220]]);
    expect(keepLayerOrder(ms)).toBe(0);
    expect(ms[2].start).toBe(140);
  });
  it("間が平行な面の手だけなら変えない（同時に回せる）", () => {
    const ms = seq("R L R", [[0, 80], [10, 90], [50, 160]]);
    expect(keepLayerOrder(ms)).toBe(0);
  });
  it("最初の手より前は見ない・推定の手は動かさず、間の手にも数えない", () => {
    const ms = seq("R U R", [[0, 80], [90, 130], [0, 200]]);
    expect(keepLayerOrder(ms, 1)).toBe(0);
    const ms2 = [...seq("R U R", [[0, 80], [90, 130], [0, 200]])];
    ms2[1] = { ...ms2[1], inferred: true } as (typeof ms2)[number];
    expect(keepLayerOrder(ms2)).toBe(0);
  });
  it("後の手の回し終わりは越えない", () => {
    const ms = seq("R U R", [[0, 80], [90, 300], [0, 200]]);
    keepLayerOrder(ms);
    expect(ms[2]).toMatchObject({ start: 200, end: 200 });
  });
});
