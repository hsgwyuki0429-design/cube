// Swift に移したマーカーの検出（native/detect）が JS（src/aruco/quadDetect.ts）と同じ結果か照らすための画像を書き出す。
// 合成の場面（tests/arucoScenes.ts: 指・ぶれ・遠さ）と、実機の書き出しの録画のフレームを RGBA のまま（名前.rgba）、JS の検出の結果を名前.json に。
// 半分は切り出し（region）でも検出する（ライブは直前のマーカーの周りだけで検出する）。ID の読めない四角（unread）も書く。
//   NDET_OUT=フォルダ [NDET_N=距離ごとの場面の数（既定 4）] [NDET_REAL=書き出しのファイル,…] [NDET_REAL_EVERY=何フレームおき（既定 30）]
//   npx vitest run -c vitest.debug.config.ts tests/debug/nativeDetect.debug.test.ts --silent=false
// その後: cd native/detect && CUBEDETECT_FIXTURES=フォルダ swift test（照合）・swift run -c release cubedetect-bench フォルダ（1 枚の時間）
import { mkdirSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { it } from "vitest";
import { DESIGNS } from "../../src/aruco/design";
import type { Region } from "../../src/aruco/detect";
import { QuadDetector } from "../../src/aruco/quadDetect";
import { renderArucoCube } from "../arucoCube";
import { H, W, makeScenes } from "../arucoScenes";
import { loadTestOpenCv } from "../cv";
import { loadExport, readExportFrames } from "./lib/recording";

type Img = { data: Uint8ClampedArray | Uint8Array; width: number; height: number };

it("Swift の検出と照らす画像を書き出す", async () => {
  const out = process.env.NDET_OUT;
  if (!out) throw new Error("NDET_OUT=フォルダ");
  mkdirSync(out, { recursive: true });
  const det = new QuadDetector("unique54", { forceJs: true });
  // ID の読めない四角も集める検出（キューブ当てはめに渡す: QuadOptions.unread）。Swift の QuadOptions.unread と照らす
  const detU = new QuadDetector("unique54", { forceJs: true, unread: true });
  let n = 0;
  let markers = 0;
  let ms = 0;
  const write = (name: string, img: Img, region?: Region) => {
    // JS の時間（同じ画像で 3 回の最小）
    let found = det.detect(img, region);
    let best = det.stats.ms;
    for (let k = 0; k < 2; k++) {
      found = det.detect(img, region);
      best = Math.min(best, det.stats.ms);
    }
    ms += best;
    markers += found.length;
    n++;
    writeFileSync(join(out, `${name}.rgba`), img.data);
    detU.detect(img, region);
    // 値は 1 ビットまで照らすので、JSON の数（読み方で最後の桁がずれうる）ではなく Float64 のビットを 16 進で
    const bits = (x: number) => {
      const b = Buffer.alloc(8);
      b.writeDoubleBE(x);
      return b.toString("hex");
    };
    const unread = detU.unread.map((q) => ({ corners: q.corners.map(bits), side: bits(q.side) }));
    writeFileSync(join(out, `${name}.json`), JSON.stringify({ width: img.width, height: img.height, region: region ?? null, jsMs: best, markers: found, unread }));
  };
  // 切り出し: 見つかったマーカーの外接する矩形を辺の 1.5 倍広げたもの（ライブの arucoRegion に近い）
  const regionOf = (img: Img): Region | undefined => {
    const all = det.detect(img);
    if (!all.length) return undefined;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity, side = 0;
    for (const m of all) {
      for (let k = 0; k < 4; k++) {
        x0 = Math.min(x0, m.corners[k * 2]);
        x1 = Math.max(x1, m.corners[k * 2]);
        y0 = Math.min(y0, m.corners[k * 2 + 1]);
        y1 = Math.max(y1, m.corners[k * 2 + 1]);
      }
      side = Math.max(side, m.side);
    }
    const x = Math.max(0, Math.floor(x0 - side * 1.5));
    const y = Math.max(0, Math.floor(y0 - side * 1.5));
    return { x, y, w: Math.min(img.width, Math.ceil(x1 + side * 1.5)) - x, h: Math.min(img.height, Math.ceil(y1 + side * 1.5)) - y };
  };

  const cv = await loadTestOpenCv();
  const design = DESIGNS.find((d) => d.key === "standard")!;
  makeScenes(Number(process.env.NDET_N ?? 4)).forEach((sc, si) => {
    const img = renderArucoCube(cv, { width: W, height: H, stickers: sc.st, orient: sc.orient, eye: sc.eye, noise: 2.5, seed: si + 1, scheme: "unique54", design, fingers: sc.fingers, shake: sc.shake || undefined });
    write(`syn-${String(si).padStart(3, "0")}`, img);
    const r = regionOf(img);
    if (r) write(`syn-${String(si).padStart(3, "0")}-region`, img, r);
  });

  for (const file of (process.env.NDET_REAL ?? "").split(",").filter(Boolean)) {
    const meta = loadExport(file);
    if (!meta) throw new Error(`書き出しではない: ${file}`);
    const every = Number(process.env.NDET_REAL_EVERY ?? 30);
    const tag = basename(file).slice(11, 26);
    await readExportFrames(file, meta, (img, _t, k) => {
      if (k % every) return;
      const copy = { data: Uint8ClampedArray.from(img.data), width: img.width, height: img.height };
      write(`real-${tag}-${String(k).padStart(5, "0")}`, copy);
      const r = regionOf(copy);
      if (r) write(`real-${tag}-${String(k).padStart(5, "0")}-region`, copy, r);
    });
  }
  console.log(`画像 ${n} 枚・マーカー ${markers}・JS の 1 枚 平均 ${(ms / Math.max(1, n)).toFixed(2)}ms（JS の二値化）→ ${out}`);
}, 3600000);
