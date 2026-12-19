// ライブの読みが精密解析の読みより少ないわけ（ライブの作り直し: 読み落としの原因探し）。
// 実機の書き出し（まとめたファイル）の録画を、アプリのライブが処理したフレーム（ライブの記録の読みの時刻）だけ、本体のライブの認識
// （controller.liveConfig と同じ）に通し、同じフレームの精密解析の読み（realVideo の REAL_FRAMES_OUT）と ID のマスで比べる。
// アプリは Worker 2 つで交互に読む（それぞれ自分の格子を覚える）ので、既定は 2 つの入れ物を交互に使う（LRM_WORKERS=1 で 1 つ）。
// 実機のライブの読み（記録）とも比べて、手元で同じことが起きているか確かめる。読めなかったマスはそのフレームの通り道
// （liveStats.last: grid = 格子で読んで済んだ・partial = 外れた面の範囲だけ検出・detect = 直前の範囲で検出・detect-full = 全体）で分ける。
//   LRM_FILES=書き出しのフォルダ LRM_FRAMES_DIR=フォルダ（frames_<名前>.jsonl.gz） [LRM_LIVE='{"arucoGridTrack":true}'（前の格子で追う形）] [LRM_WORKERS=2]
//   [LRM_ONLY=名前の一部] [LRM_OUT=ファイル（1 行の JSON を足す）] [LRM_LABEL=条件の名前]
//   npx vitest run -c vitest.debug.config.ts tests/debug/liveRead.debug.test.ts --silent=false
import { appendFileSync, readFileSync, readdirSync } from "node:fs";
import { basename, join } from "node:path";
import { gunzipSync } from "node:zlib";
import { it } from "vitest";
import { idFunnel, liveStats, orderedSlotJump } from "../../src/vision/arucoFrame";
import { processFrame } from "../../src/vision/pipeline";
import { exportLayout, loadExport, loadLiveLog, readExportFrames } from "./lib/recording";
import { stickerPipelineOf } from "../../src/aruco/design";

type Face = { slot: number; valid: boolean[]; ids?: number[] };
const cellsOf = (faces: Face[]) => {
  const m = new Map<number, number>(); // ID → slot*9+cell
  for (const f of faces) for (let k = 0; k < 9; k++) if (f.valid[k] && (f.ids?.[k] ?? -1) >= 0) m.set(f.ids![k], f.slot * 9 + k);
  return m;
};
// a と b のマスの重なり: 同じ ID が同じマス・a だけ・b だけ
function overlap(a: Map<number, number>, b: Map<number, number>) {
  let both = 0;
  let aOnly = 0;
  for (const [id, at] of a) {
    if (b.get(id) === at) both++;
    else aOnly++;
  }
  let bOnly = 0;
  for (const [id, at] of b) if (a.get(id) !== at) bOnly++;
  // 同じマスで違う ID（どちらかの読み違い）
  const bAt = new Map([...b].map(([id, at]) => [at, id]));
  let clash = 0;
  for (const [id, at] of a) if ((bAt.get(at) ?? id) !== id) clash++;
  return { both, aOnly, bOnly, clash };
}

it("ライブの読み落とし", async () => {
  const dir = process.env.LRM_FILES;
  const fdir = process.env.LRM_FRAMES_DIR;
  if (!dir || !fdir) return;
  const W = Number(process.env.LRM_WORKERS ?? 2);
  const over = JSON.parse(process.env.LRM_LIVE ?? "{}");
  const total: Record<string, number> = {};
  const add = (k: string, v: number) => {
    total[k] = (total[k] ?? 0) + v;
  };
  for (const n of readdirSync(dir).filter((x) => x.endsWith(".mp4") && (!process.env.LRM_ONLY || x.includes(process.env.LRM_ONLY))).sort()) {
    const file = join(dir, n);
    const name = basename(n, ".mp4");
    const meta = loadExport(file) as any;
    const log = (loadLiveLog(file) as any).log;
    const from = meta.analysis.solvingFrom;
    const to = meta.analysis.input.to;
    const dev = new Map<number, Face[]>();
    for (const s of log.segments) for (const rd of s.readings) if (!rd.dropped && rd.t >= from - 2000 && rd.t <= to) dev.set(Math.round(rd.t), rd.faces);
    const ref = new Map<number, Face[]>();
    for (const l of gunzipSync(readFileSync(join(fdir, `frames_${name}.jsonl.gz`))).toString().trim().split("\n")) {
      const f = JSON.parse(l);
      ref.set(Math.round(f.t), f.faces);
    }
    const near = <T,>(m: Map<number, T>, t: number): T | undefined => {
      for (const d of [0, -1, 1, -2, 2, -3, 3, -4, 4, -5, 5]) {
        const v = m.get(Math.round(t) + d);
        if (v) return v;
      }
      return undefined;
    };
    const cfg = { ...stickerPipelineOf(exportLayout(meta)), arucoRegion: true, arucoTrack: true, arucoTurn: false, arucoGrid: true, arucoGridTrack: false, arucoSlotJump: "ordered", arucoColorFill: false, ...over };
    const order = {};
    const mems = Array.from({ length: W }, () => ({}));
    let turn = 0;
    const c: Record<string, number> = { frames: 0, cells: 0, devCells: 0, refCells: 0, both: 0, refOnly: 0, liveOnly: 0, clash: 0, zero: 0, refInZero: 0, jump: 0, refInJump: 0, devBoth: 0, devOnly: 0, offOnly: 0, ms: 0 };
    const byPath: Record<string, { frames: number; cells: number; refOnly: number; zero: number }> = {};
    await readExportFrames(file, meta, (img, tUs) => {
      const t = tUs / 1000;
      if (t > to) return false;
      const d = near(dev, t);
      if (!d) return;
      Object.assign(idFunnel, { on: true, tag: "L", frames: [] });
      const a = performance.now();
      let r = processFrame(null as never, img, t, cfg as never, mems[turn++ % W]);
      const pre = r;
      if (cfg.arucoSlotJump === "ordered" && orderedSlotJump(order, r.faces, t)) r = { ...r, faces: [] };
      const spent = performance.now() - a;
      if (t < from) return;
      const rf = near(ref, t);
      if (!rf) return;
      const path = liveStats.last.split(":")[0];
      const mine = cellsOf(r.faces as Face[]);
      const theirs = cellsOf(rf);
      const devC = cellsOf(d);
      const o = overlap(mine, theirs);
      const od = overlap(devC, mine);
      c.frames++;
      c.ms += spent;
      c.cells += mine.size;
      c.devCells += devC.size;
      c.refCells += theirs.size;
      c.both += o.both;
      c.liveOnly += o.aOnly;
      c.refOnly += o.bOnly;
      c.clash += o.clash;
      c.devBoth += od.both;
      c.devOnly += od.aOnly;
      c.offOnly += od.bOnly;
      if (idFunnel.frames.at(-1)?.frame === "slotjump" || (cfg.arucoSlotJump === "ordered" && !r.faces.length && idFunnel.frames.at(-1)?.faces.length)) {
        c.jump++;
        c.refInJump += theirs.size;
      }
      if (!r.faces.length) {
        c.zero++;
        c.refInZero += theirs.size;
      }
      // LRM_DUMP=grid など: その通り道のフレームの面ごとの読めた数（ライブ / 精密解析）
      if (process.env.LRM_DUMP === path && o.bOnly >= 3) {
        const desc = (fs: Face[]) => fs.map((f) => `${f.slot}:${f.valid.map((v, k) => (v && (f.ids?.[k] ?? -1) >= 0 ? "x" : ".")).join("")}`).join(" ");
        process.stdout.write(`${((t - from) / 1000).toFixed(3)} ${liveStats.last} live[${desc(r.faces as Face[])}] ref[${desc(rf)}]\n`);
      }
      // LRM_AT=開始-終了（秒）: その間のフレームの通り道・検出したマーカーの数・面（ライブ / 精密解析）
      if (process.env.LRM_AT) {
        const [a0, a1] = process.env.LRM_AT.split("-").map((x) => Number(x) * 1000);
        if (t >= a0 && t <= a1) {
          const desc = (fs: Face[]) => fs.map((f) => `${f.slot}:${f.valid.map((v, k) => (v && (f.ids?.[k] ?? -1) >= 0 ? "x" : ".")).join("")}`).join(" ");
          process.stdout.write(`@${(t / 1000).toFixed(3)} ${liveStats.last} quads ${r.quads.length} why ${idFunnel.frames.at(-1)?.frame ?? ""} built ${idFunnel.frames.at(-1)?.built ?? ""} pre ${pre.faces.map((f) => `${f.slot}${f.held ? "h" : ""}@${f.H[2].toFixed(0)},${f.H[5].toFixed(0)}`).join(" ")} drop ${JSON.stringify(idFunnel.frames.at(-1)?.drop ?? [])} live[${desc(r.faces as Face[])}] ref[${desc(rf)}]\n`);
        }
      }
      const p = (byPath[path] ??= { frames: 0, cells: 0, refOnly: 0, zero: 0 });
      p.frames++;
      p.cells += mine.size;
      p.refOnly += o.bOnly;
      if (!r.faces.length) p.zero++;
    });
    c.ms /= Math.max(1, c.frames);
    process.stdout.write(`${name.slice(11, 26)} ${JSON.stringify(c, (_, v) => (typeof v === "number" ? Math.round(v * 10) / 10 : v))}\n  ${JSON.stringify(byPath)}\n`);
    for (const k in c) if (k !== "ms") add(k, c[k]);
    add("msSum", c.ms);
    add("files", 1);
    for (const [k, p] of Object.entries(byPath)) {
      add(`${k}.frames`, p.frames);
      add(`${k}.cells`, p.cells);
      add(`${k}.refOnly`, p.refOnly);
      add(`${k}.zero`, p.zero);
    }
  }
  const pct = (a: number, b: number) => `${((100 * a) / Math.max(1, b)).toFixed(1)}%`;
  process.stdout.write(
    `合計 ${process.env.LRM_LABEL ?? ""}: フレーム ${total.frames}・ライブ ${total.cells}（実機 ${total.devCells}）・精密解析 ${total.refCells}・精密解析だけ ${total.refOnly}（${pct(total.refOnly, total.refCells)}）・ライブだけ ${total.liveOnly}（同じマスで違う ID ${total.clash}）・何もない ${total.zero}（そこで精密解析 ${total.refInZero}。面の割り当ての入れ替わりで捨てた ${total.jump}・そこで精密解析 ${total.refInJump}）・実機と同じ ${pct(total.devBoth, total.devCells)}・1 フレーム ${(total.msSum / total.files).toFixed(1)}ms\n${JSON.stringify(total)}\n`,
  );
  if (process.env.LRM_OUT) appendFileSync(process.env.LRM_OUT, `${JSON.stringify({ label: process.env.LRM_LABEL ?? "", ...total })}\n`);
}, 3_600_000);
