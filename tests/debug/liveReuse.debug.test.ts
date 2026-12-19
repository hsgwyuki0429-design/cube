// ライブの読みを精密解析で使い回したら答えがどう変わるか（設計メモの高速化の案 7「ライブの読みを精密解析で使い回す」の下調べ）。
// 実機の書き出し（まとめたファイル）に入っているライブの記録の読み（認識の Worker が追跡に渡した FrameReading: ライブの軽い認識）を、
// 精密解析（Refiner）に画像なしでそのまま通して解き直す。比べる相手は LR2_REF_DIR の答え（realVideo の REAL_REF）か、LR2_FRAMES_DIR の
// 精密解析の認識の結果（realVideo の REAL_FRAMES_OUT）を同じやり方で通したもの。どちらも画素のパッチ・キューブ当てはめなし（画像がないので）。
//   [LR2_READINGS_DIR=手元のライブの読み（realVideo の REAL_READINGS）]
//   LR2_FILES=書き出しのフォルダ [LR2_REF_DIR=答えのフォルダ（ans_<名前>.json）] [LR2_FRAMES_DIR=フォルダ（frames_<名前>.jsonl.gz）] [LR2_RICH=off] [LR2_OUT=フォルダ]
//   npx vitest run -c vitest.debug.config.ts tests/debug/liveReuse.debug.test.ts --silent=false
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { gunzipSync } from "node:zlib";
import { it } from "vitest";
import { MOVE_NAMES } from "../../src/cube/model";
import type { Mat3 } from "../../src/vision/homography";
import type { FrameResult } from "../../src/vision/pipeline";
import { type RefineResult, Refiner, mergeLiveFaces } from "../../src/vision/refine";
import { loadExport, loadLiveLog } from "./lib/recording";

// 読みの spin（格子の向き）だけを持つ格子（gridSpin がその角を返す回転。ID の位置は使わない）
function spinH(deg: number): Mat3 {
  const a = (deg * Math.PI) / 180;
  const c = Math.cos(a);
  const s = Math.sin(a);
  return [c, -s, 0, s, c, 0, 0, 0, 1] as unknown as Mat3;
}

function resultOf(file: string, frames: { t: number; r: FrameResult }[], rich: boolean): { res: RefineResult; ms: number; ids: number; feedMs: number } {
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
  const f0 = performance.now();
  for (const f of frames) {
    if (f.t < input.from || f.t > input.to) continue;
    for (const fc of f.r.faces) for (let k = 0; k < 9; k++) if ((fc.ids?.[k] ?? -1) >= 0 && fc.valid[k]) ids++;
    refiner.replay(f.t, f.r);
  }
  const t0 = performance.now();
  const feedMs = (t0 - f0) / Math.max(1, refiner.frames);
  const res = refiner.result(Uint8Array.from(a.target));
  if (process.env.LR2_INFO) process.stdout.write(`passes ${JSON.stringify(refiner.passes)}\n`);
  return { res, ms: performance.now() - t0, ids: ids / Math.max(1, refiner.frames), feedMs };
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
    // LR2_READINGS_DIR=フォルダ: 実機の記録の代わりに、手元でライブの認識に通した読み（realVideo の REAL_READINGS の <名前>.json）
    const rdir = process.env.LR2_READINGS_DIR;
    const log = rdir ? { segments: [{ readings: JSON.parse(readFileSync(join(rdir, `${name}.json`), "utf8")).readings }] } : (loadLiveLog(file) as any).log;
    const live: { t: number; r: FrameResult }[] = [];
    for (const s of log.segments)
      for (const rd of s.readings) {
        // LR2_DROPPED=1: ライブがスロットがありえないとして捨てたフレームも入れる（精密解析は反対の面だけを確かめる）
        if (rd.dropped && !process.env.LR2_DROPPED) continue;
        const faces = rd.faces.map((f: any) => ({ ...f, rot: 0, H: spinH(f.spin ?? 0), found: f.valid.filter(Boolean).length }));
        live.push({ t: rd.t, r: { faces, quads: [] } as unknown as FrameResult });
      }
    live.sort((p, q) => p.t - q.t);
    // LR2_HEAD=ms: アプリの ?livefeed=1 と同じ形。回し始め（solvingFrom）から ms までは精密解析の読み（LR2_FRAMES_DIR）、その後はライブの読み
    const head = process.env.LR2_HEAD ? Number(process.env.LR2_HEAD) : null;
    const fdir = process.env.LR2_FRAMES_DIR;
    const fullOf = (nm: string) => {
      const ff = fdir ? join(fdir, `frames_${nm}.jsonl.gz`) : "";
      if (!ff || !existsSync(ff)) return null;
      return gunzipSync(readFileSync(ff))
        .toString("utf8")
        .split("\n")
        .filter(Boolean)
        .map((l) => {
          const f = JSON.parse(l) as { t: number; faces: FrameResult["faces"]; turn?: FrameResult["turn"] };
          // LR2_STRIP=turn,color: 精密解析の読みから回転途中の形（turn）・ID のない色だけのマス（color）を外す（ライブの読みとの違いのどれが効くか）
          const strip = (process.env.LR2_STRIP ?? "").split(",");
          if (strip.includes("color")) for (const fc of f.faces) fc.valid = fc.valid.map((v, k) => v && (fc.ids?.[k] ?? -1) >= 0);
          return { t: f.t, r: { faces: f.faces, quads: [], ...(f.turn && !strip.includes("turn") ? { turn: f.turn } : {}) } as FrameResult };
        });
    };
    if (head !== null) {
      const full = fullOf(name);
      const sf = (loadExport(file) as any).analysis.solvingFrom as number;
      if (full && Number.isFinite(sf)) {
        const cut = sf + head;
        // LR2_TAIL=ms: 止めた時刻（解析の終わり）の ms 前からも精密解析の読み
        const tail = Number(process.env.LR2_TAIL ?? 0);
        const end = tail ? ((loadExport(file) as any).analysis.input.to as number) - tail : Infinity;
        const mixed = [...full.filter((f) => f.t < cut || f.t >= end), ...live.filter((f) => f.t >= cut && f.t < end)].sort((p, q) => p.t - q.t);
        live.splice(0, live.length, ...mixed);
      }
    }
    // LR2_SRC=full: 精密解析の読みだけ（LR2_FRAMES_DIR）・merge: 精密解析の読みに、同じ時刻のライブの読みで足りないマスを足す
    // （同じスロットの面で ID が食い違わなければ空いたマスを、精密解析にないスロットの面は ID がほかの面と重ならなければ面ごと）
    const src = process.env.LR2_SRC;
    if (src === "full" || src === "merge") {
      const full = fullOf(name) ?? [];
      if (src === "merge") {
        const byT = new Map(live.map((f) => [Math.round(f.t), f.r]));
        for (const f of full) {
          const l = byT.get(Math.round(f.t));
          if (l) f.r = mergeLiveFaces(f.r, l.faces);
        }
      }
      live.splice(0, live.length, ...full);
    }
    // LR2_SAMET=1: ライブの読みを精密解析が読んだフレーム（LR2_FRAMES_DIR の時刻）だけに絞る（読む枚数の違いを外す）
    if (process.env.LR2_SAMET) {
      const ts = new Set((fullOf(name) ?? []).map((f) => Math.round(f.t)));
      const kept = live.filter((f) => [0, -1, 1, -2, 2].some((d) => ts.has(Math.round(f.t) + d)));
      live.splice(0, live.length, ...kept);
    }
    // LR2_WIN=開始-終了（秒）: その区間だけ精密解析の読み（LR2_FRAMES_DIR）に入れ替える（どこの読みの違いが効くかを区間で探す）
    if (process.env.LR2_WIN) {
      const [a, b] = process.env.LR2_WIN.split("-").map((x) => Number(x) * 1000);
      const full = fullOf(name) ?? [];
      const mixed = [...live.filter((f) => f.t < a || f.t >= b), ...full.filter((f) => f.t >= a && f.t < b)].sort((p, q) => p.t - q.t);
      live.splice(0, live.length, ...mixed);
    }
    const L = resultOf(file, live, rich);
    // LR2_OUT=フォルダ: 答えを live_<名前>.json に（ansCompare で読みと照らす。始まりの状態つき）
    if (process.env.LR2_OUT) writeFileSync(join(process.env.LR2_OUT, `live_${name}.json`), JSON.stringify({ ...L.res, startState: Array.from((loadExport(file) as any).analysis.input.state ?? []) }));
    const lines = [`## ${name}`, `ライブの読み: ${L.res.frames} フレーム・ID ${L.ids.toFixed(2)}/フレーム → ${fmt(L.res)}・ソルブ中の 1 フレーム ${L.feedMs.toFixed(2)}ms・解き直し ${(L.ms / 1000).toFixed(1)} 秒`];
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
          // LR2_STRIP=turn,color: 精密解析の読みから回転途中の形（turn）・ID のない色だけのマス（color）を外す（ライブの読みとの違いのどれが効くか）
          const strip = (process.env.LR2_STRIP ?? "").split(",");
          if (strip.includes("color")) for (const fc of f.faces) fc.valid = fc.valid.map((v, k) => v && (fc.ids?.[k] ?? -1) >= 0);
          return { t: f.t, r: { faces: f.faces, quads: [], ...(f.turn && !strip.includes("turn") ? { turn: f.turn } : {}) } as FrameResult };
        });
      const F = resultOf(file, full, rich);
      lines.push(`  精密解析の読み: ${F.res.frames} フレーム・ID ${F.ids.toFixed(2)}/フレーム・ソルブ中の 1 フレーム ${F.feedMs.toFixed(2)}ms・解き直し ${(F.ms / 1000).toFixed(1)} 秒`);
      cmp("精密解析の読み", F.res);
    }
    const rd = process.env.LR2_REF_DIR;
    const rf = rd ? join(rd, `ans_${name}.json`) : "";
    if (rf && existsSync(rf)) cmp("答え（当てはめあり）", JSON.parse(readFileSync(rf, "utf8")) as RefineResult);
    process.stdout.write(`${lines.join("\n")}\n`);
  }
}, 3_600_000);
