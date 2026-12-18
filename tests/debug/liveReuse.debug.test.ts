// ライブの読みを精密解析で使い回したら答えがどう変わるか（設計メモの高速化の案 7「ライブの読みを精密解析で使い回す」の下調べ）。
// 実機の書き出し（まとめたファイル）に入っているライブの記録の読み（認識の Worker が追跡に渡した FrameReading: ライブの軽い認識）を、
// 精密解析（Refiner）に画像なしでそのまま通して解き直す。比べる相手は LR2_REF_DIR の答え（realVideo の REAL_REF）か、LR2_FRAMES_DIR の
// 精密解析の認識の結果（realVideo の REAL_FRAMES_OUT）を同じやり方で通したもの。どちらも画素のパッチ・キューブ当てはめなし（画像がないので）。
//   LR2_FILES=書き出しのフォルダ [LR2_REF_DIR=答えのフォルダ（ans_<名前>.json）] [LR2_FRAMES_DIR=フォルダ（frames_<名前>.jsonl.gz）] [LR2_RICH=off]
//   npx vitest run -c vitest.debug.config.ts tests/debug/liveReuse.debug.test.ts --silent=false
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { basename, join } from "node:path";
import { gunzipSync } from "node:zlib";
import { it } from "vitest";
import { MOVE_NAMES } from "../../src/cube/model";
import type { Mat3 } from "../../src/vision/homography";
import type { FrameResult } from "../../src/vision/pipeline";
import { type RefineResult, Refiner } from "../../src/vision/refine";
import { loadExport, loadLiveLog } from "./lib/recording";

// 読みの spin（格子の向き）だけを持つ格子（gridSpin がその角を返す回転。ID の位置は使わない）
function spinH(deg: number): Mat3 {
  const a = (deg * Math.PI) / 180;
  const c = Math.cos(a);
  const s = Math.sin(a);
  return [c, -s, 0, s, c, 0, 0, 0, 1] as unknown as Mat3;
}

function resultOf(file: string, frames: { t: number; r: FrameResult }[], rich: boolean): { res: RefineResult; ms: number; ids: number } {
  const meta = loadExport(file) as any;
  const a = meta.analysis;
  const input = a.input;
  const refiner = new Refiner(null as never, {
    ...input,
    inspectUntil: input.inspectUntil ?? a.solvingFrom,
    lattice: false,
    seenApart: undefined,
    slotCheck: true,
    rich: rich ? undefined : false,
    confirmCheck: input.confirmCheck ?? "off",
    meetLost: input.meetLost ?? "off",
    thin: input.thin ?? false,
    firstDeepAlways: input.firstDeepAlways ?? 0,
  });
  let ids = 0;
  for (const f of frames) {
    if (f.t < input.from || f.t > input.to) continue;
    for (const fc of f.r.faces) for (let k = 0; k < 9; k++) if ((fc.ids?.[k] ?? -1) >= 0 && fc.valid[k]) ids++;
    refiner.replay(f.t, f.r);
  }
  const t0 = performance.now();
  const res = refiner.result(Uint8Array.from(a.target));
  return { res, ms: performance.now() - t0, ids: ids / Math.max(1, refiner.frames) };
}

const names = (r: { moves: { move: number }[] }) => r.moves.map((m) => MOVE_NAMES[m.move]).join(" ");
const fmt = (r: RefineResult) =>
  `${r.moves.length} 手（推定 ${r.moves.filter((m) => m.inferred).length}）・${r.method}・完成 ${r.solved ? "○" : "×"}・開始 ${((r.start ?? Number.NaN) / 1000).toFixed(3)}・終了 ${((r.end ?? Number.NaN) / 1000).toFixed(3)}`;
// 同じ手の並びでの一致（最長共通部分列の長さ / 長い方）
function lcs(a: number[], b: number[]): number {
  const d = new Array<number>(b.length + 1).fill(0);
  for (let i = 1; i <= a.length; i++) {
    let prev = 0;
    for (let j = 1; j <= b.length; j++) {
      const tmp = d[j];
      d[j] = a[i - 1] === b[j - 1] ? prev + 1 : Math.max(d[j], d[j - 1]);
      prev = tmp;
    }
  }
  return d[b.length];
}

it("ライブの読みで精密解析", () => {
  const dir = process.env.LR2_FILES;
  if (!dir) return;
  const rich = process.env.LR2_RICH !== "off";
  for (const n of readdirSync(dir).filter((x) => x.endsWith(".mp4")).sort()) {
    const file = join(dir, n);
    const name = basename(n, ".mp4");
    const log = (loadLiveLog(file) as any).log;
    const live: { t: number; r: FrameResult }[] = [];
    for (const s of log.segments)
      for (const rd of s.readings) {
        if (rd.dropped) continue;
        const faces = rd.faces.map((f: any) => ({ ...f, rot: 0, H: spinH(f.spin ?? 0), found: f.valid.filter(Boolean).length }));
        live.push({ t: rd.t, r: { faces, quads: [] } as unknown as FrameResult });
      }
    live.sort((p, q) => p.t - q.t);
    const L = resultOf(file, live, rich);
    const lines = [`## ${name}`, `ライブの読み: ${L.res.frames} フレーム・ID ${L.ids.toFixed(2)}/フレーム → ${fmt(L.res)}・解き直し ${(L.ms / 1000).toFixed(1)} 秒`];
    const cmp = (label: string, other: RefineResult) => {
      const a = L.res.moves.map((m) => m.move);
      const b = other.moves.map((m) => m.move);
      const same = names(L.res) === names(other);
      lines.push(`  ${label}: ${fmt(other)} → ${same ? "手順 同じ" : `手順 違う（共通 ${lcs(a, b)}/${Math.max(a.length, b.length)} 手）`}`);
    };
    const fd = process.env.LR2_FRAMES_DIR;
    const ff = fd ? join(fd, `frames_${name}.jsonl.gz`) : "";
    if (ff && existsSync(ff)) {
      const full = gunzipSync(readFileSync(ff))
        .toString("utf8")
        .split("\n")
        .filter(Boolean)
        .map((l) => {
          const f = JSON.parse(l) as { t: number; faces: FrameResult["faces"]; turn?: FrameResult["turn"] };
          return { t: f.t, r: { faces: f.faces, quads: [], ...(f.turn ? { turn: f.turn } : {}) } as FrameResult };
        });
      const F = resultOf(file, full, rich);
      lines.push(`  精密解析の読み: ${F.res.frames} フレーム・ID ${F.ids.toFixed(2)}/フレーム・解き直し ${(F.ms / 1000).toFixed(1)} 秒`);
      cmp("精密解析の読み", F.res);
    }
    const rd = process.env.LR2_REF_DIR;
    const rf = rd ? join(rd, `ans_${name}.json`) : "";
    if (rf && existsSync(rf)) cmp("答え（当てはめあり）", JSON.parse(readFileSync(rf, "utf8")) as RefineResult);
    process.stdout.write(`${lines.join("\n")}\n`);
  }
}, 3_600_000);
