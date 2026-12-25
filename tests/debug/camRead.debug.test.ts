// カメラの条件（シャッター・ライト・倍率）ごとに、Swift の読みがどれだけマスを読めたかを比べる。書き出しの記録だけを使うので 1 本 1 秒ほど。
//   CR_FILES="a.mp4,b.mp4"（または CR_DIR=フォルダ CR_MATCH=正規表現）npx vitest run -c vitest.debug.config.ts tests/debug/camRead.debug.test.ts --silent=false
// 出すもの（回し始め〜止めるまで。条件ごとの平均も）:
//   mk = 1 枚に読めたマーカー・few = 3 個以下の枚数の割合・none = 0 個の割合・out = 当てはめから外れたマーカーの割合
//   keep = 読めたマーカーが次のフレーム（4ms 後）でも読めた割合。マーカーの画像の上の速さ（1 秒に一辺の何倍動くか）で 3 つに分ける
//   （速いほどぶれる: 1/250 秒のシャッターで 1 秒に 25 辺動くと、一辺の 1/10 = 1 目盛り（6×6 の 1 マス）の半分ほど流れる）
import { readdirSync } from "node:fs";
import { basename, join } from "node:path";
import { it } from "vitest";
import { decodeLat } from "../../src/track/shape/latticeWire";
import { loadExport, loadNativeReads } from "./lib/recording";

const SPEEDS = [0, 8, 20, Infinity]; // 一辺/秒の区切り

it("カメラの条件ごとの読み", () => {
  const files = process.env.CR_FILES
    ? process.env.CR_FILES.split(",").filter(Boolean)
    : readdirSync(process.env.CR_DIR ?? ".").filter((f) => f.endsWith(".mp4") && new RegExp(process.env.CR_MATCH ?? ".").test(f)).sort().map((f) => join(process.env.CR_DIR ?? ".", f));
  const groups = new Map<string, number[][]>();
  for (const path of files) {
    const meta = loadExport(path) as unknown as {
      native?: { shutter?: number; iso?: number; look?: { bias: number; torch: number } };
      camera?: { lens?: { zoom?: number } };
      nativeReads?: { offsetMs: number };
      analysis: { live?: { startT: number; endT: number } };
    } | null;
    const raw = meta?.nativeReads ? loadNativeReads(path) : null;
    const live = meta?.analysis.live;
    if (!meta || !raw || !live) continue;
    const fr = decodeLat(raw, meta.nativeReads!.offsetMs).filter((f) => f.t >= live.startT && f.t <= live.endT);
    if (fr.length < 2) continue;
    let mk = 0, few = 0, none = 0, out = 0, inn = 0, side = 0;
    const hit = [0, 0, 0], all = [0, 0, 0];
    let prev = new Map<number, [number, number]>();
    fr.forEach((f, i) => {
      mk += f.markers.length;
      few += f.markers.length <= 3 ? 1 : 0;
      none += f.markers.length === 0 ? 1 : 0;
      out += f.out.outliers;
      inn += f.out.inliers;
      const now = new Map<number, [number, number]>();
      const next = i + 1 < fr.length && fr[i + 1].t - f.t < 6 ? new Set(fr[i + 1].markers.map((m) => m.id)) : null;
      for (const m of f.markers) {
        const c = m.corners;
        const at: [number, number] = [(c[0] + c[2] + c[4] + c[6]) / 4, (c[1] + c[3] + c[5] + c[7]) / 4];
        now.set(m.id, at);
        side += m.side;
        const p = prev.get(m.id);
        if (!p || !next || f.t - fr[i - 1].t > 6) continue;
        const v = Math.hypot(at[0] - p[0], at[1] - p[1]) / m.side / ((f.t - fr[i - 1].t) / 1000);
        const b = SPEEDS.findIndex((s, k) => v >= s && v < SPEEDS[k + 1]);
        all[b]++;
        if (next.has(m.id)) hit[b]++;
      }
      prev = now;
    });
    const n = meta.native ?? {};
    const pct = (a: number, b: number) => (b ? (100 * a) / b : NaN);
    const row = [mk / fr.length, pct(few, fr.length), pct(none, fr.length), pct(out, out + inn), ...hit.map((h, k) => pct(h, all[k])), pct(all[2], all[0] + all[1] + all[2]), side / mk, n.iso ?? NaN];
    const key = `1/${Math.round(1 / (n.shutter ?? NaN))} 明るさ${n.look?.bias ?? 0} ライト${(n.look?.torch ?? 0).toFixed(1)} ${meta.camera?.lens?.zoom ?? "?"}倍`;
    groups.set(key, [...(groups.get(key) ?? []), row]);
    console.log(`${basename(path).slice(11, 26)} ${key}: ${show(row)}`);
  }
  for (const [k, rows] of groups) console.log(`平均 ${k}（${rows.length} 本）: ${show(rows[0].map((_, i) => rows.reduce((s, r) => s + r[i], 0) / rows.length))}`);
}, 600000);

const show = (r: number[]): string =>
  `mk ${r[0].toFixed(1)}・few ${r[1].toFixed(1)}%・none ${r[2].toFixed(1)}%・out ${r[3].toFixed(1)}%・keep ${r.slice(4, 7).map((x) => x.toFixed(1)).join("/")}%・速い ${r[7].toFixed(1)}%・一辺 ${r[8].toFixed(0)}px・ISO ${r[9].toFixed(0)}`;
