// 枠なしのシールの Web 版の読み（src/aruco/bareRead.ts。WebAssembly）を、枠なしに塗り替えた 240fps の動画（プロジェクトのファイル
// small-stickers/tools/pattern/fbench/bake3.py の出力）で測る。60fps は 4 コマに 1 コマ。
//   BR_IN=bake/s0（.0〜.3 が続く） BR_IMG=画像の番号（0） BR_STEP=4（何コマに 1 コマか） BR_BLUR=1（続けて何コマを平均するか = 露光の長さ）
//   BR_FOCAL=1（焦点距離を教える） BR_SHUTTER= BR_WASM=public/cube-read.wasm BR_LAT=書き出す .lat（cubeBench の CB_READS で手順を見る）
import { closeSync, existsSync, openSync, readFileSync, readSync, writeFileSync } from "node:fs";
import { it } from "vitest";
import { BareReader, setBareModule } from "../../src/aruco/bareRead";
import { decodeLat } from "../../src/track/shape/latticeWire";
import { planesToRgba } from "../../src/vision/framePixels";

const env = process.env;
const W = 1280;
const H = 720;
interface Baked {
  t: number;
  f: number;
  cells: Float32Array; // 1 マス 11 個: ID・動き・見えるか・四隅
  put(): Uint8ClampedArray; // 全体の画像（RGBA）
}
function* baked(path: string, img: number): Generator<Baked> {
  for (let s = 0; existsSync(`${path}.${s}`); s++) {
    const fd = openSync(`${path}.${s}`, "r");
    const head = Buffer.alloc(64);
    let at = 0;
    while (readSync(fd, head, 0, 64, at) === 64) {
      const [, , x0, y0, w, h, ni, nc] = Array.from({ length: 8 }, (_, k) => head.readInt32LE(k * 4));
      const cells = Buffer.alloc(nc * 44);
      readSync(fd, cells, 0, cells.length, at + 64);
      const size = (w * h * 3) / 2;
      const from = at + 64 + cells.length + size * img;
      const here = fd;
      yield {
        t: head.readDoubleLE(32),
        f: head.readDoubleLE(40),
        cells: new Float32Array(cells.buffer, cells.byteOffset, nc * 11),
        put() {
          const yuv = new Uint8Array((W * H * 3) / 2).fill(40, 0, W * H).fill(128, W * H);
          if (ni) {
            const crop = Buffer.alloc(size);
            readSync(here, crop, 0, size, from);
            for (let r = 0; r < h; r++) yuv.set(crop.subarray(r * w, r * w + w), (y0 + r) * W + x0);
            for (let r = 0; r < h / 2; r++) yuv.set(crop.subarray(w * h + r * w, w * h + r * w + w), W * H + (y0 / 2 + r) * W + x0);
          }
          return planesToRgba(yuv, [{ offset: 0, stride: W }, { offset: W * H, stride: W }], "NV12", W, H, "bt709", true);
        },
      };
      at += 64 + cells.length + size * ni;
    }
    closeSync(fd);
  }
}

it("枠なしの Web 版の読み", { timeout: 600_000 }, () => {
  if (!env.BR_IN) return;
  setBareModule(readFileSync(env.BR_WASM ?? "public/cube-read.wasm"));
  const every = Number(env.BR_STEP ?? 4);
  const blur = Number(env.BR_BLUR ?? 1);
  let reader: BareReader | null = null;
  const sum = { n: 0, vis: 0, hit: 0, fast: 0, fastHit: 0, wrong: 0, lost: 0, seen: 0 };
  const ms: number[] = [];
  const lat: Float64Array[] = [];
  let k = 0;
  let last: Baked[] = [];
  for (const f of baked(env.BR_IN, Number(env.BR_IMG ?? 0))) {
    last.push(f);
    if (last.length > blur) last.shift();
    if (k++ % every < every - 1) continue;
    const pics = last.map((x) => x.put());
    const rgba = pics[0];
    if (pics.length > 1) for (let i = 0; i < rgba.length; i++) rgba[i] = pics.reduce((a, p) => a + p[i], 0) / pics.length;
    const truth = last[last.length >> 1]; // 露光の真ん中
    reader ??= new BareReader(W, H, { design: "mm67n", ...(env.BR_FOCAL ? { focal: f.f } : {}), ...(env.BR_SHUTTER ? { shutter: Number(env.BR_SHUTTER) } : {}) });
    const t0 = performance.now();
    const raw = reader.stepRaw({ data: rgba, width: W, height: H }, truth.t)!;
    ms.push(performance.now() - t0);
    lat.push(raw);
    const got = decodeLat(raw)[0].markers.map((m) => ({ id: m.id, x: (m.corners[0] + m.corners[2] + m.corners[4] + m.corners[6]) / 4, y: (m.corners[1] + m.corners[3] + m.corners[5] + m.corners[7]) / 4 }));
    sum.n++;
    let used = 0;
    let vis = 0;
    let hit = 0;
    for (let c = 0; c < truth.cells.length; c += 11) {
      const [id, sp, v, ...q] = truth.cells.subarray(c, c + 11);
      if (id < 0) continue;
      const x = (q[0] + q[2] + q[4] + q[6]) / 4;
      const y = (q[1] + q[3] + q[5] + q[7]) / 4;
      const near = (0.35 * Math.hypot(q[0] - q[4], q[1] - q[5])) / 1.4;
      const ok = got.some((m) => m.id === id && Math.hypot(m.x - x, m.y - y) < near);
      if (ok) used++;
      if (v !== 1) continue;
      vis++;
      if (ok) hit++;
      if (sp >= 8) sum.fast++, (sum.fastHit += +ok);
    }
    sum.vis += vis;
    sum.hit += hit;
    sum.wrong += got.length - used;
    if (vis >= 8) sum.seen++, (sum.lost += +(hit < 0.25 * vis));
  }
  ms.sort((a, b) => a - b);
  const pc = (a: number, b: number) => ((100 * a) / Math.max(1, b)).toFixed(1);
  console.log(`${env.BR_IN}/${env.BR_IMG ?? 0} 1/${every} 露光${blur} ${sum.n}枚 読めた ${pc(sum.hit, sum.vis)} 速い所 ${pc(sum.fastHit, sum.fast)} 違い/コマ ${(sum.wrong / sum.n).toFixed(3)} 見失い ${pc(sum.lost, sum.seen)}% ms 平均 ${(ms.reduce((a, b) => a + b, 0) / ms.length).toFixed(2)} 99% ${ms[Math.floor(ms.length * 0.99)].toFixed(1)} 最大 ${ms[ms.length - 1].toFixed(0)}`);
  if (env.BR_LAT) writeFileSync(env.BR_LAT, Buffer.concat(lat.map((x) => Buffer.from(x.buffer))));
});
