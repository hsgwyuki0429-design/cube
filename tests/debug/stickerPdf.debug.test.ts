// 印刷用 PDF（scripts/aruco-stickers.mjs）を画像にして、アプリの検出器（12 種類）で全部のステッカーが正しく読めるか。
//   node scripts/aruco-stickers.mjs && npx vitest run -c vitest.debug.config.ts tests/debug/stickerPdf.debug.test.ts
// pdftoppm（poppler-utils）が必要
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, expect, it } from "vitest";
import { colorConsistent } from "../../src/aruco/cube";
import { SMALL_MM } from "../../src/aruco/design";
import { ArucoBench, DEFAULT_CONFIGS } from "../../src/aruco/detect";
import { QuadDetector } from "../../src/aruco/quadDetect";
import type { CV } from "../../src/vision/image";
import { loadTestOpenCv } from "../cv";

let cv: CV;
beforeAll(async () => {
  cv = await loadTestOpenCv();
}, 120000);

const PDF = "docs/stickers/cubevision_aruco12_stickers.pdf";

function readPpm(path: string) {
  const buf = readFileSync(path);
  const head = buf.subarray(0, 64).toString("latin1").split(/\s+/);
  const [width, height] = [Number(head[1]), Number(head[2])];
  const off = buf.length - width * height * 3;
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    data[i * 4] = buf[off + i * 3];
    data[i * 4 + 1] = buf[off + i * 3 + 1];
    data[i * 4 + 2] = buf[off + i * 3 + 2];
    data[i * 4 + 3] = 255;
  }
  return { data, width, height };
}

// 1 ページ目・2 ページ目は 2 セット（面ごとにセンター 1 枚 + 8 枚 × 2）、3 ページ目は 12 種類 × 3 つの大きさ
const EXPECT = [
  Array.from({ length: 12 }, (_, id) => (id >= 6 ? 2 : 16)),
  Array.from({ length: 12 }, (_, id) => (id >= 6 ? 2 : 16)),
  new Array(12).fill(3),
];

for (const dpi of [150, 100]) {
  it(`${dpi}dpi で全ページのステッカーを正しく読む`, () => {
    const dir = mkdtempSync(join(tmpdir(), "stickers-"));
    execFileSync("pdftoppm", ["-r", String(dpi), PDF, join(dir, "p")]);
    const bench = new ArucoBench(cv, [DEFAULT_CONFIGS[1]], "aruco12");
    EXPECT.forEach((want, i) => {
      const img = readPpm(join(dir, `p-${i + 1}.ppm`));
      const markers = bench.detect(img)[0].markers;
      const count = new Array(12).fill(0);
      for (const m of markers) {
        count[m.id]++;
        expect(colorConsistent("aruco12", m.id, m.rgb)).toBe(true);
      }
      expect(count, `ページ ${i + 1}`).toEqual(want);
    });
    bench.delete();
  });
}

// マスごとに違う 54 種類: 1・2 ページ目は 2 セット（どの ID も 2 枚）。3 ページ目の展開図（9mm）は 150dpi なら 1 枚ずつ読める
const PDF_U54 = "docs/stickers/cubevision_unique54_stickers.pdf";
for (const dpi of [150, 100]) {
  it(`54 種類: ${dpi}dpi でステッカーのページを正しく読む`, () => {
    const dir = mkdtempSync(join(tmpdir(), "stickers-"));
    execFileSync("pdftoppm", ["-r", String(dpi), "-f", "1", "-l", "2", PDF_U54, join(dir, "p")]);
    const bench = new ArucoBench(cv, [DEFAULT_CONFIGS[1]], "unique54");
    for (const i of [1, 2]) {
      const markers = bench.detect(readPpm(join(dir, `p-${i}.ppm`)))[0].markers;
      const count = new Array(54).fill(0);
      for (const m of markers) count[m.id]++;
      expect(count, `ページ ${i}`).toEqual(new Array(54).fill(2));
      // 印刷した向きのまま（マーカーの上辺が上: 角 0 → 1 が右向き）
      for (const m of markers) expect(Math.abs(m.angle)).toBeLessThan(5);
    }
    bench.delete();
  });
}

// 小さいシール: 大きさごとのページの全部の枚数（6 面 + 青の別案 2 つ）を、本体の専用の検出で読む
const PDF_SMALL = "docs/stickers/cubevision_small_stickers.pdf";
it("小さいシール: 200dpi でどのページも全部読む", () => {
  const dir = mkdtempSync(join(tmpdir(), "stickers-"));
  execFileSync("pdftoppm", ["-r", "200", "-f", "2", PDF_SMALL, join(dir, "p")]);
  SMALL_MM.forEach((mm, i) => {
    const markers = new QuadDetector("unique54").detect(readPpm(join(dir, `p-${i + 2}.ppm`)));
    const count = new Array(54).fill(0);
    for (const m of markers) count[m.id]++;
    expect(count, `${mm}mm`).toEqual(Array.from({ length: 54 }, (_, id) => (id >= 45 ? 3 : 1)));
    for (const m of markers) expect(Math.abs(m.side - (mm * 200) / 25.4)).toBeLessThan(1.5);
  });
});

it("6.7mm・ふちごと切る 1 ページ: 2 組とも全部読む・ふちごとの大きさが 8.3mm おき", () => {
  const dir = mkdtempSync(join(tmpdir(), "stickers-"));
  execFileSync("pdftoppm", ["-r", "200", "docs/stickers/cubevision_small_67_rim.pdf", join(dir, "p")]);
  // 見出しの文字の一部を小さなマーカーと読むことがあるので、大きさの合うものだけ
  const markers = new QuadDetector("unique54").detect(readPpm(join(dir, "p-1.ppm"))).filter((m) => Math.abs(m.side - (6.7 * 200) / 25.4) < 1.5);
  const count = new Array(54).fill(0);
  for (const m of markers) count[m.id]++;
  expect(count).toEqual(new Array(54).fill(2));
  // 1 組目の、となりどうしの間隔
  const at = (id: number) => markers.filter((m) => m.id === id).map((m) => m.corners).sort((a, b) => a[1] - b[1])[0];
  for (let f = 0; f < 6; f++) {
    expect(Math.abs(at(f * 9 + 1)[0] - at(f * 9)[0] - (8.3 * 200) / 25.4)).toBeLessThan(1.5);
    expect(Math.abs(at(f * 9 + 3)[1] - at(f * 9)[1] - (8.3 * 200) / 25.4)).toBeLessThan(1.5);
  }
});
