// 追跡の作り直し（docs/roadmap.md の「追跡の作り直し」）の材料: 動画の 1 フレームごとに、画像全体で検出したマーカー（ID・四隅）と、今の精密解析の
// 認識（面の組み立て → 格子で読む → 色で補う → ID なし追跡）が面に置いた ID・面から出した姿勢を書き出す。新しい追跡は、この書き出しを読めば
// 動画を復号し直さずに何度でも試せる（tests/debug/trackBase.debug.test.ts が今の方式の数字を出す）。
//   DUMP_VIDEO=動画 DUMP_OUT=書き出し.jsonl.gz [DUMP_FROM=秒 DUMP_TO=秒 DUMP_LONG=1280]
//   npx vitest run -c vitest.debug.config.ts tests/debug/markerDump.debug.test.ts --silent=false
// 動画は ffmpeg で長辺 DUMP_LONG（既定 1280: ライブの workWidth と同じ）に縮める。時刻は動画のフレームの時刻（ms）。
// 1 行目は見出し（{ video, width, height, frames }）、2 行目から 1 フレーム 1 行:
//   t: 時刻（ms）・mk: [ID, 辺(px), 四隅 x0,y0..x3,y3]（画像全体の専用の検出。既定の設定）・q: ID の読めない四角 [辺, 四隅]（QuadOptions.unread）・
//   ms: 検出の時間・cur: 今の精密解析の認識の時間
//   f: 今の精密解析の認識の面 [slot, held(0/1), 9 マスの ID（-1 = なし）]・pose: その面から出した姿勢 { R, t, f(焦点距離), err }（pose.ts の FocalTracker）
// 書き出す時間は Node で 1 フレーム 20〜30ms（1280×720）。ほかの重い処理と並べると ms・cur は当てにならない
import { spawn, spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { it } from "vitest";
import { stickerPipeline } from "../../src/aruco/design";
import { QuadDetector } from "../../src/aruco/quadDetect";
import { DEFAULT_PIPELINE, processFrame } from "../../src/vision/pipeline";
import { FocalTracker } from "../../src/vision/pose";
import { REFINE_PIPELINE } from "../../src/vision/refine";

const r1 = (x: number) => Math.round(x * 10) / 10;
const r4 = (x: number) => Math.round(x * 1e4) / 1e4;

it("マーカーの書き出し", async () => {
  const file = process.env.DUMP_VIDEO;
  const outFile = process.env.DUMP_OUT;
  if (!file || !outFile) return;
  const long = Number(process.env.DUMP_LONG ?? 1280);
  const from = Number(process.env.DUMP_FROM ?? 0) * 1000;
  const to = Number(process.env.DUMP_TO ?? Infinity) * 1000;
  const [sw, sh] = spawnSync("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height", "-of", "csv=p=0", file], { encoding: "utf8" })
    .stdout.trim()
    .split(",")
    .map(Number);
  const s = long / Math.max(sw, sh);
  const W = Math.round((sw * s) / 2) * 2;
  const H = Math.round((sh * s) / 2) * 2;
  const times = spawnSync("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "frame=pts_time", "-of", "csv=p=0", file], { encoding: "utf8", maxBuffer: 1 << 27 })
    .stdout.trim()
    .split("\n")
    .map((l) => Number.parseFloat(l) * 1000);
  const config = { ...DEFAULT_PIPELINE, ...REFINE_PIPELINE, ...stickerPipeline(), arucoThorough: true, arucoRegion: true };
  const det = new QuadDetector("unique54", { unread: true });
  const focal = new FocalTracker();
  const memory = {};
  const lines: string[] = [JSON.stringify({ video: file, width: W, height: H, frames: times.length })];
  const proc = spawn("ffmpeg", ["-v", "error", "-i", file, "-map", "0:v:0", "-vf", `scale=${W}:${H}`, "-fps_mode", "passthrough", "-f", "rawvideo", "-pix_fmt", "rgba", "-"]);
  const size = W * H * 4;
  let buf = Buffer.alloc(0);
  let k = 0;
  const t0 = Date.now();
  for await (const chunk of proc.stdout) {
    buf = Buffer.concat([buf, chunk as Buffer]);
    while (buf.length >= size) {
      const data = new Uint8ClampedArray(buf.subarray(0, size));
      buf = buf.subarray(size);
      const t = times[k++] ?? Number.NaN;
      if (!(t >= from && t <= to)) continue;
      const img = { data, width: W, height: H };
      const a = performance.now();
      const markers = det.detect(img);
      const ms = performance.now() - a;
      const b = performance.now();
      const r = processFrame(null as never, img, t, config, memory);
      const cur = performance.now() - b;
      const pose = r.faces.length ? focal.estimate(r.faces, W, H) : null;
      lines.push(
        JSON.stringify({
          t: r1(t),
          mk: markers.map((m) => [m.id, r1(m.side), ...m.corners.map(r1)]),
          q: det.unread.map((u) => [r1(u.side), ...u.corners.map(r1)]),
          ms: r1(ms),
          cur: r1(cur),
          f: r.faces.map((f) => [f.slot, f.held ? 1 : 0, Array.from(f.ids ?? new Array(9).fill(-1))]),
          ...(pose ? { pose: { R: pose.R.map(r4), t: pose.t.map(r4), f: r1(pose.focal), err: r1(pose.err) } } : {}),
        }),
      );
      if (k % 1000 === 0) process.stdout.write(`# ${k} / ${times.length}（${((Date.now() - t0) / 1000).toFixed(0)} 秒）\n`);
    }
    if ((times[k] ?? 0) > to) {
      proc.kill();
      break;
    }
  }
  writeFileSync(outFile, gzipSync(lines.join("\n")));
  process.stdout.write(`# ${lines.length - 1} フレームを ${outFile} に（${((Date.now() - t0) / 1000).toFixed(0)} 秒）\n`);
}, 3_600_000);
