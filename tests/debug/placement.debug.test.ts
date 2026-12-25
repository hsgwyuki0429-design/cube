// シールの貼り方のずれ（src/track/shape/placement.ts）: 書き出しの Swift の読みに、ID ごとに決まったずれと傾きをわざと付け、そのまま・覚えて直したものを
// .lat に書く（CB_READS のフォルダ）。cubeBench で手順を比べる。覚えるのに使うのは回し始めの前だけ（PL_LEARN=before）か、前のソルブ（別の書き出し: PL_FROM）
//   PL_SETS="書き出し.mp4,…" PL_OUT=フォルダ PL_OFF=0.1（ずれの標準偏差。マスの間隔 = 1）PL_TURN=5（傾きの標準偏差・度）PL_NOISE=0.3（四隅に足す揺れ px）PL_PIN=31:0.27:0（1 枚だけ決まったずれ）PL_ANGLE=30・any・quarter（大きな角度）
//   npx vitest run -c vitest.debug.config.ts tests/debug/placement.debug.test.ts --silent=false
//   → CB_READS=$PL_OUT/raw・$PL_OUT/fix  CB_REFIT=. CB_PAIR=1 CB_SETS=… cubeBench
import { mkdirSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { it } from "vitest";
import { type LatFrame, decodeLat, encodeLat } from "../../src/track/shape/latticeWire";
import { MARKER_SIDE } from "../../src/track/shape/model";
import { type Placement, learnPlacement, noPlacement, straightenAll } from "../../src/track/shape/placement";
import { loadExport, loadNativeReads } from "./lib/recording";

const rng = (seed: number) => () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
const gauss = (r: () => number) => Math.sqrt(-2 * Math.log(r() + 1e-12)) * Math.cos(2 * Math.PI * r());
const H = MARKER_SIDE / 2;
// まっすぐ貼ったマーカーの四隅 → ずらして貼ったときの四隅（straighten の逆）
function misplace(c: number[], dx: number, dy: number, th: number): number[] {
  const x = (c[0] + c[2] + c[4] + c[6]) / 4, y = (c[1] + c[3] + c[5] + c[7]) / 4;
  const k = 1 / (2 * MARKER_SIDE);
  const r = [(c[2] - c[0] + c[4] - c[6]) * k, (c[3] - c[1] + c[5] - c[7]) * k];
  const b = [(c[6] - c[0] + c[4] - c[2]) * k, (c[7] - c[1] + c[5] - c[3]) * k];
  const cs = Math.cos(th), sn = Math.sin(th);
  return [[-H, -H], [H, -H], [H, H], [-H, H]].flatMap(([p, q]) => {
    const u = dx + cs * p - sn * q, v = dy + sn * p + cs * q;
    return [x + r[0] * u + b[0] * v, y + r[1] * u + b[1] * v];
  });
}

it("ずれを付けて、覚えて直す", () => {
  const out = process.env.PL_OUT!;
  const sd = Number(process.env.PL_OFF ?? 0.1);
  const td = (Number(process.env.PL_TURN ?? 5) * Math.PI) / 180;
  const noise = Number(process.env.PL_NOISE ?? 0);
  for (const d of ["raw", "fix"]) mkdirSync(join(out, d), { recursive: true });
  const r = rng(Number(process.env.PL_SEED ?? 1));
  const truth: Placement = noPlacement();
  // 端から出ないように 2 倍で止める
  for (let i = 0; i < 162; i++) truth[i] = Math.max(-2, Math.min(2, gauss(r))) * (i % 3 === 2 ? td : sd);
  // 大きな角度: PL_ANGLE=30 なら 1 枚ごとに +30° か −30° か 0°・any なら 0〜360° のどれか・quarter なら 90° の倍数のどれか（傾きの標準偏差に足す）
  const big = process.env.PL_ANGLE;
  if (big)
    for (let id = 0; id < 54; id++) truth[id * 3 + 2] += big === "any" ? r() * 2 * Math.PI : big === "quarter" ? (Math.floor(r() * 4) * Math.PI) / 2 : ((Math.floor(r() * 3) - 1) * Number(big) * Math.PI) / 180;
  // 決まった 1 枚だけ大きくずらす（充電穴を避けて端に寄せる）: PL_PIN=番号:右:下:度,…（マスの間隔 = 1）
  for (const p of (process.env.PL_PIN ?? "").split(",").filter(Boolean)) {
    const [id, dx, dy, deg = 0] = p.split(":").map(Number);
    truth.set([dx, dy, (deg * Math.PI) / 180], id * 3);
  }
  let learned: Placement | null = null;
  const files = process.env.PL_SETS!.split(",");
  for (const file of files) {
    const meta = loadExport(file) as unknown as { nativeReads: { offsetMs: number } };
    const lat = decodeLat(loadNativeReads(file)!, meta.nativeReads.offsetMs);
    for (const f of lat)
      f.markers = f.markers.map((m) => ({ ...m, corners: misplace(m.corners, truth[m.id * 3], truth[m.id * 3 + 1], truth[m.id * 3 + 2]).map((v) => v + (noise ? gauss(r) * noise : 0)) }));
    const write = (d: string, fr: LatFrame[]) => {
      const v = encodeLat(fr, fr.map((f) => f.out));
      // cubeBench の CB_READS は書き出しと同じ時刻のずれを足すので、引いて書く
      let i = 0;
      while (i < v.length) {
        v[i] -= meta.nativeReads.offsetMs;
        i += 6 + v[i + 4] * 10 + v[i + 5] * 9 + 81;
      }
      writeFileSync(join(out, d, `${basename(file, ".mp4")}.lat`), Buffer.from(v.buffer));
    };
    write("raw", lat);
    if (!learned) {
      // 1 本目の全体から、20fps ほどで覚える
      let last = -Infinity;
      const pick = lat.filter((f) => f.markers.length >= 6 && f.t - last >= Number(process.env.PL_STEP ?? 50) && ((last = f.t), true)).slice(0, Number(process.env.PL_MAX ?? 400));
      const t0 = performance.now();
      const g = learnPlacement(pick, Number(process.env.PL_ROUNDS ?? 6));
      let s = g.next();
      while (!s.done) s = g.next();
      learned = s.value.placement;
      const err: number[] = [], ang: number[] = [], raw: number[] = [];
      for (let id = 0; id < 54; id++) {
        if (s.value.seen[id] < 3) continue;
        const e = [0, 1, 2].map((j) => learned![id * 3 + j] - truth[id * 3 + j]);
        err.push(Math.hypot(e[0], e[1]));
        // センターは 90° ごとの違いが分からない
        const n = id % 9 === 4 ? 4 : 1;
        ang.push((Math.abs(Math.atan2(Math.sin(n * e[2]), Math.cos(n * e[2]))) * 180) / Math.PI / n);
        raw.push(Math.hypot(truth[id * 3], truth[id * 3 + 1]));
        if (process.env.PL_PIN?.split(",").some((p) => p.startsWith(`${id}:`))) console.log(`覚えた ${id}: ${[0, 1].map((j) => (learned![id * 3 + j] * 19).toFixed(2)).join("・")}mm（${s.value.seen[id]} フレーム）`);
      }
      const q = (a: number[], p: number) => [...a].sort((x, y) => x - y)[Math.floor((a.length - 1) * p)];
      const mm = (v: number) => (v * 19).toFixed(2);
      console.log(`覚えた ${err.length}/54 枚（${pick.length} フレーム・${Math.round(performance.now() - t0)}ms）・付けたずれ 真ん中 ${mm(q(raw, 0.5))}mm 最大 ${mm(q(raw, 1))}mm → 残り 真ん中 ${mm(q(err, 0.5))}mm 9 割 ${mm(q(err, 0.9))}mm 最大 ${mm(q(err, 1))}mm・傾き 真ん中 ${q(ang, 0.5).toFixed(1)}° 最大 ${q(ang, 1).toFixed(1)}°`);
    }
    write("fix", lat.map((f) => ({ ...f, markers: straightenAll(f.markers, learned) })));
  }
});
