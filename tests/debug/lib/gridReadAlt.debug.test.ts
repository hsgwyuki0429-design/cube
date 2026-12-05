// 格子で読む・明るさの取り方を変えた版（tests/debug/lib/gridReadAlt.ts。調査用）: 何も指定しなければ gridReadCell と同じ結果、
// 指定しても、はっきり写った画像では違う ID を読まない
//   npx vitest run -c vitest.debug.config.ts tests/debug/lib/gridReadAlt.debug.test.ts
import { beforeAll, describe, expect, it } from "vitest";
import { cellH } from "../../../src/aruco/cube";
import { designOf, stickerPipeline, stickersOf } from "../../../src/aruco/design";
import { gridReadCell } from "../../../src/aruco/gridRead";
import { type Vec3, parseMoves } from "../../../src/cube/model";
import type { CV } from "../../../src/vision/image";
import { processFrame } from "../../../src/vision/pipeline";
import { applyMoveStickers, renderArucoCube, solvedStickers } from "../../arucoCube";
import { loadTestOpenCv } from "../../cv";
import { type AltReadOptions, gridReadCellAlt } from "./gridReadAlt";

let cv: CV;
beforeAll(async () => {
  cv = await loadTestOpenCv();
}, 120000);

const SIZE = { width: 1280, height: 960 };
const EYE: Vec3 = [2.4, 2.4, 5.5];

describe.each(["quad-half", "standard"])("配置 %s", (layout) => {
  const STICKERS = stickerPipeline(stickersOf(layout));
  const design = designOf(STICKERS.arucoDesign);
  const frame = (shake = 0) => {
    let st = solvedStickers();
    for (const m of parseMoves("R U F' L2 D B'")) st = applyMoveStickers(st, m);
    const opts = { ...SIZE, stickers: st, orient: 0, eye: EYE, noise: 2.5, seed: 3, scheme: "unique54" as const, design };
    const img = renderArucoCube(cv, opts);
    const r = processFrame(cv, img, 0, { ...STICKERS, arucoThorough: true, arucoReread: 0, arucoColorFill: false, arucoIdTrack: false }, {});
    return { img: shake ? renderArucoCube(cv, { ...opts, shake }) : img, faces: r.faces.filter((f) => !f.held && f.marker) };
  };

  it("何も指定しなければ gridReadCell と同じ", () => {
    const { img, faces } = frame();
    let n = 0;
    for (const f of faces)
      for (let cell = 0; cell < 9; cell++) {
        const S = f.marker! / 0.84;
        const a = gridReadCell(img, cellH(f, cell), cell, "unique54", design, S);
        const b = gridReadCellAlt(img, cellH(f, cell), cell, "unique54", design, S);
        expect(b?.sticker ?? -1).toBe(a?.sticker ?? -1);
        expect(b?.fit ?? -1).toBeCloseTo(a?.fit ?? -1, 6);
        expect(b?.markers.map((m) => m.corners)).toEqual(a?.markers.map((m) => m.corners));
        expect(b?.markers.map((m) => m.rgb)).toEqual(a?.markers.map((m) => m.rgb));
        if (a) n++;
      }
    expect(n).toBeGreaterThan(20);
  }, 120000);

  const alts: [string, AltReadOptions][] = [
    ["R", { channel: "r" }],
    ["輝度", { channel: "luma" }],
    ["差の大きいチャンネル", { channel: "best" }],
    ["ぶれの向きの逆フィルタ", { sharpen: { a: 0.3, dir: [1, 0], step: 2 } }],
    ["非等方（直角の線を甘く）", { aniso: { dir: [1, 0], relax: "perp" } }],
    ["非等方（沿った線を甘く）", { aniso: { dir: [1, 0], relax: "along" } }],
  ];
  it.each(alts)("%s: 読めたマスは gridReadCell と同じ ID（ぶれた画像でも）", (_, alt) => {
    for (const shake of [0, 0.03]) {
      const { img, faces } = frame(shake);
      let n = 0;
      for (const f of faces)
        for (let cell = 0; cell < 9; cell++) {
          const id = f.ids?.[cell] ?? -1;
          if (id < 0) continue;
          const b = gridReadCellAlt(img, cellH(f, cell), cell, "unique54", design, f.marker! / 0.84, undefined, undefined, undefined, alt);
          if (!b) continue;
          expect(b.sticker).toBe(id);
          n++;
        }
      expect(n).toBeGreaterThan(shake ? 5 : 15);
    }
  }, 120000);
});
