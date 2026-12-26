// 枠なしのシール（design.bare）の読み。iPhone アプリの Swift の読み（native/detect の PatternFollow.swift など）を、そのまま WebAssembly に
// したもの（native/web。public/cube-read.wasm）を動かす。JS には写さないので、Swift を直せば Web 版も同じ読みになる（符号も Swift の Codes.swift）。
// 答えの書き方は iPhone アプリの Swift の読みと同じ（src/track/shape/latticeWire.ts）。DOM を使わない（Worker・Node で動く）
import type { PixelSource } from "../vision/image";
import { FocalTracker } from "../vision/pose";
import { type LatFrame, decodeLat } from "../track/shape/latticeWire";
import { reconstructFaces } from "./cube";
import type { Marker } from "./detect";
import { STANDARD_DESIGN, type StickerDesign, designOf, hexRgb, markerScale } from "./design";
import { PRINT_COLORS } from "./palette";

/** 認識の設定（PipelineConfig.bare）: WebAssembly の場所と、貼った位置を覚える間か */
export interface BareConfig {
  url: string;
  learn?: boolean;
}

interface Exports {
  memory: WebAssembly.Memory;
  _initialize(): void;
  placement(): number;
  start(w: number, h: number, focal: number, kind: number, markerScale: number, shutter: number, placed: number, learn: number): number;
  step(t: number, focal: number): number;
  result(): number;
}

let module: WebAssembly.Module | null = null;
let loading: Promise<void> | null = null;

/** 1 回だけ読み込む（失敗したら、次に呼んだときにもう一度） */
export function loadBare(url: string): Promise<void> {
  if (module) return Promise.resolve();
  loading ??= (async () => {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`枠なしのシールの読みを読み込めませんでした（${res.status}）`);
    module = await WebAssembly.compile(await res.arrayBuffer());
  })().finally(() => (loading = null));
  return loading;
}
export const bareLoaded = (): boolean => !!module;
/** テスト・計測用（ファイルから） */
export const setBareModule = (bytes: BufferSource): void => void (module = new WebAssembly.Module(bytes));

// Swift の標準ライブラリが使う WASI の口。ファイルや時計は使わないので、ほとんどは「ない」（52 = ENOSYS）と答える
function wasi(mem: () => WebAssembly.Memory): Record<string, (...a: number[]) => number> {
  const view = () => new DataView(mem().buffer);
  const own: Record<string, (...a: number[]) => number> = {
    // Set・Dictionary のハッシュの種
    random_get: (at, n) => {
      new Uint8Array(mem().buffer, at, n).fill(7);
      return 0;
    },
    environ_sizes_get: (a, b) => (view().setUint32(a, 0, true), view().setUint32(b, 0, true), 0),
    environ_get: () => 0,
    args_sizes_get: (a, b) => (view().setUint32(a, 0, true), view().setUint32(b, 0, true), 0),
    args_get: () => 0,
    // 止まるときの理由だけ出る
    fd_write: (_fd, iov, n, wrote) => {
      const v = view();
      let sum = 0;
      let text = "";
      for (let k = 0; k < n; k++) {
        const len = v.getUint32(iov + k * 8 + 4, true);
        text += new TextDecoder().decode(new Uint8Array(mem().buffer, v.getUint32(iov + k * 8, true), len).slice());
        sum += len;
      }
      console.error("cube-read:", text);
      v.setUint32(wrote, sum, true);
      return 0;
    },
    proc_exit: (code) => {
      throw new Error(`枠なしのシールの読みが止まりました（${code}）`);
    },
  };
  return new Proxy(own, { get: (o, k: string) => o[k] ?? (() => 52) });
}

// 露光がコマの間隔に占める割合（PatternOptions.shutter）。ブラウザのカメラでは分からないので、明るい部屋の 60fps（1/120 秒前後）とみなす
const SHUTTER = 0.5;
const FOCAL_EVERY = 30;
const KIND = { "but-centers": 0, all: 1, all54: 2 }; // CubeWeb.swift の start の kind

// 読めたシールを、面の組み立て（cube.ts）に渡す形に。大きさは Swift が今のシール（13.4mm）に直してある。色は確かめない（番号の色のまま渡す）
const SAME_SIZE: StickerDesign = { ...STANDARD_DESIGN, anyLight: true };
const asMarker = ({ id, side, corners: c }: { id: number; side: number; corners: number[] }): Marker => ({
  id,
  side,
  corners: c,
  angle: (Math.atan2(c[3] - c[1], c[2] - c[0]) * 180) / Math.PI,
  rgb: hexRgb(PRINT_COLORS[Math.floor(id / 9)]),
  contrastGray: 100,
  contrastMax: 100,
  fit: 1,
});

/** 1 本の映像を、撮った順に読む */
export class BareReader {
  private readonly x: Exports;
  private readonly at: number;
  private readonly focal = new FocalTracker();
  private f: number;
  private n = 0;
  private lastT = -Infinity;
  constructor(
    readonly width: number,
    readonly height: number,
    readonly opts: { design: string; placement?: number[]; learn?: boolean; focal?: number; lens?: number; shutter?: number },
  ) {
    if (!module) throw new Error("枠なしのシールの読みが、まだ読み込めていません");
    let mem: WebAssembly.Memory;
    const imports = Object.fromEntries(WebAssembly.Module.imports(module).map((i) => [i.module, wasi(() => mem)]));
    // 実体は映像ごと（いらなくなれば記憶ごと消える）
    this.x = new WebAssembly.Instance(module, imports).exports as unknown as Exports;
    mem = this.x.memory;
    this.x._initialize();
    const d = designOf(opts.design);
    // 貼った位置を覚える間は焦点距離を決められない（どんな角度に貼ってあるか分からない）ので、スマホの 1 倍のふつうの値で。lens: 分かっているレンズの値（長辺 = 1。PipelineConfig.lensFocal）
    this.f = opts.focal ?? (opts.lens ?? (opts.learn ? 0.76 : 0.85)) * Math.max(width, height);
    if (opts.placement) new Float64Array(mem.buffer, this.x.placement(), 162).set(opts.placement);
    this.at = this.x.start(width & ~1, height & ~1, this.f, KIND[d.bare ?? "all"], markerScale(d), opts.shutter ?? SHUTTER, opts.placement ? 1 : 0, opts.learn ? 1 : 0);
  }

  step(img: PixelSource, t: number): LatFrame | null {
    const d = this.stepRaw(img, t);
    return d && decodeLat(d)[0];
  }

  /** 答えを並べたまま（latticeWire.ts）。時刻が戻ったコマは読まない */
  stepRaw(img: PixelSource, t: number): Float64Array | null {
    if (t <= this.lastT) return null;
    this.lastT = t;
    const w = this.width & ~1;
    const h = this.height & ~1;
    const to = new Uint8Array(this.x.memory.buffer, this.at, w * h * 4);
    if (w === this.width) to.set(img.data.subarray(0, w * h * 4));
    else for (let y = 0; y < h; y++) to.set(img.data.subarray(y * this.width * 4, (y * this.width + w) * 4), y * w * 4);
    const len = this.x.step(t, this.f);
    const out = new Float64Array(this.x.memory.buffer, this.x.result(), len).slice();
    if (this.opts.focal === undefined && !this.opts.learn) this.learnFocal(out, img);
    return out;
  }

  // 焦点距離は、読めたシールで面を組んだときの遠近から（LatticeReader.read と同じ 30 フレームに 1 回）
  private learnFocal(d: Float64Array, img: PixelSource): void {
    if (d[4] < 6 || this.n++ % FOCAL_EVERY) return;
    const [fr] = decodeLat(d);
    const faces = reconstructFaces(fr.markers.map(asMarker), img, null, "unique54", undefined, true, SAME_SIZE).faces;
    if (!faces.length) return;
    this.focal.estimate(faces.map((f) => ({ ...f, rot: 0 })), this.width, this.height);
    this.f = this.focal.focal;
  }
}
