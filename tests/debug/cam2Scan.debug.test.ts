// 2 台目の端末のカメラアプリで横から撮った動画（cam2-….MOV。1 本に何ソルブか入っている）を、ソルブごとの区間に分ける。
// 本体のライブの認識（格子で追う）で 1 フレームずつ読み、見え方が揃っているか（src/track/homeView.ts の solvedView: 読めたステッカーが全部
// 「揃ったときの自分の場所」にいる。ライブ 1 の停止の判定と同じ）をフレームごとに出し、揃いの続いた所（揃いのまとまり）の間を
// 「スクランブル → インスペクション → ソルブ」の区間とする。区間の中の切れ目（インスペクション = いちばん長い間）は精密解析の手の時刻で
// 決める（scripts/real/cam2-truth.mjs → tests/debug/cam2Truth.debug.test.ts）。
//   CAM2_VIDEO=cam2-….MOV CAM2_OUT=scan.json npx vitest run -c vitest.debug.config.ts tests/debug/cam2Scan.debug.test.ts --silent=false
//   CAM2_STEP=2（何フレームに 1 枚読むか。既定 2 = 1 秒 30 枚）・CAM2_LONG=1280（長辺）・CAM2_DESIGN=quad-half（マーカーの配置）
//   CAM2_SOLVED_MIN=8（揃いとみる、揃ったときの場所にいるステッカーの数。横から撮ると 1〜2 面なので本体の 10 より少なく）
//   CAM2_MIN_GAP=10（区間とみる、揃いのまとまりの間の最短の秒数）
// 書き出し（CAM2_OUT）: { file, step, frames: [t(ms), ok(0/1), home, read, cells][], blocks: [{from,to,n}], segments: [{from,to}]（秒） }
import { spawn, spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { it } from "vitest";
import { STICKERS, stickerPipeline, stickersOf } from "../../src/aruco/design";
import { solvedView } from "../../src/track/homeView";
import { sightFrame } from "../../src/track/sight";
import { processFrame } from "../../src/vision/pipeline";
import { loadTestOpenCv } from "../cv";

export interface Cam2Scan {
  file: string;
  step: number;
  frames: [number, number, number, number, number][]; // t（ms）・揃い（1）・揃ったときの場所にいる数・読み・ID が読めたマス
  blocks: { from: number; to: number; n: number }[]; // 揃いのまとまり（秒）
  segments: { from: number; to: number }[]; // 揃いのまとまりの間（秒。前のまとまりの終わり − 0.5 〜 次のまとまりの始まり + 1.0）
}

// フレームの列 → 揃いのまとまり。揃い（S）・揃いでない読み（N: 読み 4 枚以上で合わない）・分からない（U）。まとまりは S で始まり、
// N が 3 枚続く（間の U は数えない）まで続く。S が 3 枚以上・0.3 秒以上のものだけ
export function solvedBlocks(frames: Cam2Scan["frames"], solvedMin: number): Cam2Scan["blocks"] {
  const blocks: Cam2Scan["blocks"] = [];
  let cur: { from: number; to: number; n: number } | null = null;
  let bad = 0;
  const close = () => {
    if (cur && cur.n >= 3 && cur.to - cur.from >= 300) blocks.push({ from: cur.from / 1000, to: cur.to / 1000, n: cur.n });
    cur = null;
  };
  for (const [t, ok, home, read] of frames) {
    if (ok && home >= solvedMin) {
      if (!cur) cur = { from: t, to: t, n: 0 };
      cur.to = t;
      cur.n++;
      bad = 0;
    } else if (!ok && read >= 4) {
      if (++bad >= 3) close();
    }
  }
  close();
  return blocks;
}

export function segmentsOf(blocks: Cam2Scan["blocks"], minGap: number): Cam2Scan["segments"] {
  const out: Cam2Scan["segments"] = [];
  for (let i = 0; i + 1 < blocks.length; i++) if (blocks[i + 1].from - blocks[i].to >= minGap) out.push({ from: Math.max(0, blocks[i].to - 0.5), to: blocks[i + 1].from + 1.0 });
  return out;
}

it("cam2 の動画をソルブごとの区間に分ける", async () => {
  const file = process.env.CAM2_VIDEO;
  if (!file) return;
  const step = Number(process.env.CAM2_STEP ?? 2);
  const long = Number(process.env.CAM2_LONG ?? 1280);
  const solvedMin = Number(process.env.CAM2_SOLVED_MIN ?? 8);
  const minGap = Number(process.env.CAM2_MIN_GAP ?? 10);
  const cv = await loadTestOpenCv();
  const [sw, sh] = spawnSync("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height", "-of", "csv=p=0", file], { encoding: "utf8" }).stdout.trim().split(",").map(Number);
  const s = long / Math.max(sw, sh);
  const W = Math.round((sw * s) / 2) * 2;
  const H = Math.round((sh * s) / 2) * 2;
  // フレームの時刻: パケットの pts を並べ替える（復号しないので速い。B フレームがあっても表示の順になる）
  const times = spawnSync("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "packet=pts_time", "-of", "csv=p=0", file], { encoding: "utf8", maxBuffer: 1 << 28 })
    .stdout.trim()
    .split("\n")
    .map((l) => Number.parseFloat(l))
    .filter((x) => Number.isFinite(x))
    .sort((a, b) => a - b);
  const layout = process.env.CAM2_DESIGN ?? STICKERS.arucoDesign;
  // 本体のライブの認識（controller.liveConfig と同じ: realVideo の liveCfg）
  const cfg = { ...stickerPipeline(stickersOf(layout)), arucoRegion: true, arucoTrack: true, arucoTurn: false, arucoGrid: true, arucoColorFill: false };
  const mem = {};
  const frames: Cam2Scan["frames"] = [];
  const proc = spawn("ffmpeg", ["-v", "error", "-threads", "1", "-i", file, "-vf", `select=not(mod(n\\,${step})),scale=${W}:${H}`, "-fps_mode", "passthrough", "-f", "rawvideo", "-pix_fmt", "rgba", "-"]);
  const size = W * H * 4;
  let buf = Buffer.alloc(0);
  let k = 0;
  const t0 = performance.now();
  for await (const chunk of proc.stdout) {
    buf = Buffer.concat([buf, chunk as Buffer]);
    while (buf.length >= size) {
      const data = new Uint8ClampedArray(buf.subarray(0, size));
      buf = buf.subarray(size);
      const t = Math.round((times[k * step] ?? (k * step) / 60) * 1000);
      k++;
      const r = processFrame(cv as never, { data, width: W, height: H }, t, cfg, mem);
      const sight = sightFrame(t, r);
      const sv = solvedView(sight);
      const cells = r.faces.reduce((n, f) => n + (f.ids ?? []).filter((x) => x >= 0).length, 0);
      frames.push([t, sv.ok ? 1 : 0, sv.home, sv.read, cells]);
      if (k % 1800 === 0) process.stdout.write(`  ${(t / 1000).toFixed(0)} 秒まで（${((performance.now() - t0) / 1000).toFixed(0)} 秒）\n`);
    }
  }
  const blocks = solvedBlocks(frames, solvedMin);
  const segments = segmentsOf(blocks, minGap);
  const out: Cam2Scan = { file, step, frames, blocks, segments };
  process.stdout.write(`${file}: ${sw}×${sh} → ${W}×${H}・${frames.length} 枚（${step} フレームに 1 枚）・${((performance.now() - t0) / 1000).toFixed(0)} 秒\n`);
  process.stdout.write(`揃いのまとまり ${blocks.length}: ${blocks.map((b) => `${b.from.toFixed(1)}〜${b.to.toFixed(1)}（${b.n}）`).join(" ")}\n`);
  process.stdout.write(`区間 ${segments.length}: ${segments.map((g) => `${g.from.toFixed(1)}〜${g.to.toFixed(1)}`).join(" ")}\n`);
  if (process.env.CAM2_OUT) writeFileSync(process.env.CAM2_OUT, JSON.stringify(out));
}, 36000000);
