// アプリから送られたソルブ（非公開の cube-videos のリリース uploads）のうち、まだ見ていないものだけを軽く見分ける。
// 録画の MP4 だけを取り、入っている要約とメタデータを読む（解き直しはしない。1 本数秒）。
//
//   node scripts/real/triage.mjs 見終わった一覧.tsv [--all]
//     一覧: 1 行 1 ソルブ（ファイル名 <タブ> 結果）。ここにないものを「悪い」「ふつう」に分けて出す。書き足すのは見終わってから手で
//     --all: 見終わったものも出す
//   REPO・TAG・REAL は fetch.sh と同じ考え（既定 hsgwyuki0429-design/cube-videos・uploads・/home/user/real）
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { oddWhy } from "../../src/app/sendQueue.ts";
import { readRecordingMeta } from "../../src/vision/mp4Mux.ts";

const [list, flag] = process.argv.slice(2);
if (!list) {
  console.error("使い方: node scripts/real/triage.mjs 見終わった一覧.tsv [--all]");
  process.exit(1);
}
const REPO = process.env.REPO ?? "hsgwyuki0429-design/cube-videos";
const TAG = process.env.TAG ?? "uploads";
const dir = join(process.env.REAL ?? "/home/user/real", TAG);
const seen = new Set(existsSync(list) ? readFileSync(list, "utf8").split("\n").map((l) => l.split("\t")[0]).filter(Boolean) : []);
const gh = (args, o = {}) => execFileSync("gh", ["api", ...args], { maxBuffer: 1 << 30, ...o });

const rel = JSON.parse(gh([`repos/${REPO}/releases/tags/${TAG}`]).toString());
const assets = [];
for (let page = 1; ; page++) {
  const a = JSON.parse(gh([`repos/${REPO}/releases/${rel.id}/assets?per_page=100&page=${page}`]).toString());
  assets.push(...a);
  if (a.length < 100) break;
}
const todo = assets.filter((a) => a.state === "uploaded" && a.name.endsWith(".mp4") && (flag === "--all" || !seen.has(a.name))).sort((a, b) => (a.name < b.name ? -1 : 1));
console.log(`届いている ${assets.filter((a) => a.name.endsWith(".mp4")).length} 本・まだ見ていない ${assets.filter((a) => a.name.endsWith(".mp4") && !seen.has(a.name)).length} 本`);
mkdirSync(dir, { recursive: true });
for (const a of todo) {
  const f = join(dir, a.name);
  if (!existsSync(f) || statSync(f).size !== a.size) {
    writeFileSync(`${f}.part`, gh(["-H", "Accept: application/octet-stream", `repos/${REPO}/releases/assets/${a.id}`]));
    renameSync(`${f}.part`, f);
  }
  const meta = readRecordingMeta(new Uint8Array(readFileSync(f)));
  const s = meta?.summary;
  if (!s) {
    console.log(`? ${a.name}: 要約がない`);
    continue;
  }
  const why = oddWhy(s);
  if (s.inferred) why.push(`推定の手 ${s.inferred}`);
  if (s.solved === false) why.push("完成しない");
  // Swift の読みの抜け（計測中）。60fps の録画の 1 枚分（17ms）の 3 倍より長く途切れたら
  const r = meta.nativeReads?.solve;
  if (r?.maxGapMs > 50) why.push(`読みの抜け 最長 ${r.maxGapMs}ms`);
  if (r?.perSec < 200) why.push(`読み ${r.perSec} 枚/秒`);
  // ライブの 3D が、手を回して見せるのではなく別の状態に塗り替わった回数（計測中。初めの 1 回は除く）
  const jumps = (meta.liveShown?.shown ?? []).slice(1).filter((x) => x.state && x.t >= meta.pair?.startT && x.t <= meta.pair?.endT).length;
  if (jumps >= 3) why.push(`ライブの 3D が飛んだ ${jumps} 回`);
  const d = meta.native?.drops;
  const info = [`${s.moves ?? "?"} 手`, `待ち ${s.waitMs ?? "?"}ms`, s.stage ?? "", `${s.analysis}`, `読み ${r?.perSec ?? "?"} 枚/秒`, `抜け ${d ? JSON.stringify(d) : "?"}`, `熱 ${meta.native?.thermal?.join("→") ?? "?"}`];
  console.log(`${why.length ? "悪い" : "ふつう"}\t${a.name}\t${why.join("・")}\t${info.join("・")}`);
}
