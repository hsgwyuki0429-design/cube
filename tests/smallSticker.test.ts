// 小さいシール（src/aruco/design.ts の SMALL_DESIGNS。黒い枠の外に余白なし・まわりは本体の色）: 当てはめに渡す前に今のシールの大きさに直す
// （standardSize）。明るいマスが白でも明るめの青でも、キューブ当てはめ（主な読み方）と面の組み立て（予備）が正しい ID を出すこと
import { beforeAll, describe, expect, it } from "vitest";
import { ALL54_CODES, BARE54_CODES } from "../src/aruco/codes";
import { BARE_MM, SMALL_DESIGNS, SMALL_MM, STANDARD_DESIGN, STICKERS, designOf, markerScale, standardSize, stickerPipelineOf } from "../src/aruco/design";
import { QuadDetector } from "../src/aruco/quadDetect";
import { LatticeTracker, cameraSlots } from "../src/track/shape/lattice";
import type { CV } from "../src/vision/image";
import { DEFAULT_PIPELINE, processFrame } from "../src/vision/pipeline";
import { renderArucoCube, solvedStickers } from "./arucoCube";
import { loadTestOpenCv } from "./cv";

let cv: CV;
beforeAll(async () => {
  cv = await loadTestOpenCv();
}, 120000);

// 写真で測った本体の色と、明るいマスの 2 通り（本体と同じ・青だけ明るめ／全部白）
const BODY = [[255, 255, 246], [193, 31, 29], [0, 196, 74], [255, 255, 0], [255, 140, 0], [13, 71, 146]];
const LIGHTS = { 本体の色: [...BODY.slice(0, 5), [91, 136, 210]], 白: BODY.map(() => [250, 250, 248]) };
const W = 1280;
const H = 720;
const scene = (key: string, light: number[][], truth?: { id: number; corners: number[] }[]) =>
  renderArucoCube(cv, { width: W, height: H, stickers: solvedStickers(), orient: 0, eye: [3.2, 3.6, 5.2], noise: 2, seed: 5, scheme: "unique54", sticker: 0.84, tile: 0.97, design: designOf(key), inks: BODY.map((body, f) => ({ body, light: light[f] })), truth });

// 揃った 1 面を 90° ずつ回したもののどれかと、読めた ID（−1 = 読めない）が全部合うか
const solvedFace = (ids: ArrayLike<number>): boolean => {
  const face = Math.floor(Math.max(...Array.from(ids)) / 9);
  if (face < 0) return true;
  let want = Array.from({ length: 9 }, (_, k) => face * 9 + k);
  for (let r = 0; r < 4; r++) {
    if (Array.from(ids).every((id, k) => id < 0 || id === want[k])) return true;
    want = want.map((_, k) => want[(2 - (k % 3)) * 3 + Math.floor(k / 3)]);
  }
  return false;
};

describe("小さいシール", () => {
  it("選ばなければ今のシール（倍率 1 で、マーカーはそのまま）", () => {
    expect(STICKERS.arucoDesign).toBe("standard");
    const ms = [{ corners: [0, 0, 1, 0, 1, 1, 0, 1], side: 1 }];
    expect(standardSize(ms, STANDARD_DESIGN)).toBe(ms);
    expect(markerScale(designOf("mm67"))).toBeCloseTo(13.44 / 6.7, 5);
  });

  it("印刷用スクリプトと同じ大きさ", async () => {
    // @ts-expect-error 型のないスクリプト
    const sheet = await import("../scripts/aruco-stickers.mjs");
    expect(sheet.SMALL_MM).toEqual([...SMALL_MM]);
    expect(sheet.BARE_MM).toBe(BARE_MM);
    expect(sheet.CODES_BARE).toEqual(BARE54_CODES);
    expect(sheet.CODES_ALL54).toEqual(ALL54_CODES);
  });

  it("広げた四隅は、今のシールの四隅とほぼ同じ所に来る（近くて強い遠近でも、辺の 3% 以内）", () => {
    const now: { id: number; corners: number[] }[] = [];
    const small: { id: number; corners: number[] }[] = [];
    scene("standard", LIGHTS.白, now);
    scene("mm67", LIGHTS.白, small);
    const grown = standardSize(small.map((m) => ({ ...m, side: 1 })), designOf("mm67"));
    grown.forEach((m, k) => m.corners.forEach((v, i) => expect(Math.abs(v - now[k].corners[i])).toBeLessThan(0.03 * Math.hypot(now[k].corners[2] - now[k].corners[0], now[k].corners[3] - now[k].corners[1]))));
  });

  it("枠なし: 54 個とも黒いマスは 3〜5 個。大きさは枠ありの 6.7mm と同じ", () => {
    expect(BARE54_CODES.length).toBe(54);
    for (const c of BARE54_CODES) expect([3, 4, 5]).toContain(9 - c.toString(2).replace(/0/g, "").length);
    for (const key of ["mm67c", "mm67n", "mm67a"]) expect(designOf(key).side).toBe(designOf("mm67").side);
  });

  it("54 枚ぜんぶ違う模様: どう回しても、ほかの 53 枚と同じ形にならない", () => {
    const turn = (c: number) => Array.from({ length: 9 }, (_, i) => ((c >> i) & 1) << ((i % 3) * 3 + 2 - Math.floor(i / 3))).reduce((a, b) => a | b, 0);
    const shape = (c: number) => Math.min(c, turn(c), turn(turn(c)), turn(turn(turn(c))));
    expect(new Set(ALL54_CODES.map(shape)).size).toBe(54);
  });

  // 模様だけのシールは Swift だけが読む（native/detect の PatternTests）
  for (const d of SMALL_DESIGNS.filter((x) => !x.bare))
    for (const [name, light] of Object.entries(LIGHTS))
      it(`${d.label}・明るい所が${name}: 当てはめと面の組み立てが正しい ID を出す`, () => {
        const img = scene(d.key, light);
        const ms = new QuadDetector("unique54").detect(img);
        const ids = ms.map((m) => m.id);
        // 見えている 3 面の 27 枚のうち、ほとんど
        expect(ids.length).toBeGreaterThanOrEqual(24);
        const tracker = new LatticeTracker({ f: W * 0.8, cx: W / 2, cy: H / 2 });
        const out = tracker.step(0, standardSize(ms, d), []);
        expect(out.pose).toBeTruthy();
        expect(out.outliers).toBe(0);
        const snap = cameraSlots(out.pose!);
        const seen = Array.from(snap, (from) => out.sight![from]);
        expect(seen.filter((id) => id >= 0).length).toBe(ids.length);
        for (let f = 0; f < 6; f++) expect(solvedFace(seen.slice(f * 9, f * 9 + 9))).toBe(true);
        // キューブの大きさ（姿勢の奥行き）も今のシールと同じに出る
        const now = new LatticeTracker({ f: W * 0.8, cx: W / 2, cy: H / 2 }).step(0, new QuadDetector("unique54").detect(scene("standard", light)), []);
        expect(Math.abs(out.pose!.t[2] / now.pose!.t[2] - 1)).toBeLessThan(0.02);
        // 予備の道（面の組み立て → 格子で読む）: 色で確かめて捨てない
        const r = processFrame(cv, img, 0, { ...DEFAULT_PIPELINE, ...stickerPipelineOf(d.key), arucoGrid: true }, {});
        expect(r.faces.length).toBe(3);
        expect(r.faces.flatMap((f) => f.ids!).filter((id) => id >= 0).length).toBeGreaterThanOrEqual(24);
        for (const f of r.faces) expect(solvedFace(f.ids!)).toBe(true);
      });
});
