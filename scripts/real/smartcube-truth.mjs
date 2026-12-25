// スマートキューブ（MoYu）をつないだまま計測した書き出しから、精密解析を通らない正解を作り、アプリの答えと比べる（docs/native.md の「スマートキューブ」）。
//
//   node scripts/real/smartcube-truth.mjs [材料のフォルダ] [--out フォルダ] [--redo] [--only 正規表現] [--jobs 3]
//     材料のフォルダ: 既定 /home/user/real/smartcube（scripts/real/fetch.sh <タグ> で取ったもの）。スマートキューブの記録が入った書き出し
//       （cubevision-….mp4。メタデータに smartcube がある）だけを使う
//     --out: 既定 /home/user/real/out/smartcube。正解は <out>/truth/<名前>.ref.json（planTruth と同じ形）、1 行ずつ <out>/rows.jsonl、表は <out>/smartcube.md
//
// しくみ（1 本ずつ別のプロセスで）:
//   1. 読み: realVideo（REAL_STILL=0・REAL_REFINE_GATE=0 で全部のフレーム。REAL_OBS_ONLY=1）→ REAL_RREADINGS。書き出しに Swift の読み（240fps）があれば
//      それで（REAL_NATIVE_READS=1）。なければ 60fps の録画を JS で読む
//   2. tests/debug/smartcubeTruth.debug.test.ts: キューブの手の順番のまま、映像の読みで手ごとの範囲を出し、キューブの時計を 1 つのずらしで合わせる
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { readRecordingMeta } from "../../src/vision/mp4Mux.ts";

const args = process.argv.slice(2);
const opt = (k) => {
  const i = args.indexOf(k);
  return i >= 0 ? args[i + 1] : undefined;
};
const valued = ["--out", "--only", "--jobs"];
const dir = args.find((a, i) => !a.startsWith("--") && !valued.includes(args[i - 1])) ?? "/home/user/real/smartcube";
const outDir = opt("--out") ?? "/home/user/real/out/smartcube";
const redo = args.includes("--redo");
const only = opt("--only") ? new RegExp(opt("--only")) : null;
for (const d of ["read", "truth", "log"]) mkdirSync(join(outDir, d), { recursive: true });

function vitest(test, env, log) {
  return new Promise((resolve) => {
    const p = spawn("npx", ["vitest", "run", "-c", "vitest.debug.config.ts", test, "--silent=false"], { env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"] });
    let text = "";
    p.stdout.on("data", (d) => (text += d));
    p.stderr.on("data", (d) => (text += d));
    p.on("close", (code) => {
      writeFileSync(log, text);
      resolve({ code, text });
    });
  });
}
const withCube = (f) => {
  const m = readRecordingMeta(new Uint8Array(readFileSync(f)));
  return !!m && m.kind === "cubevision-recording" && !!m.smartcube;
};
const withReads = (f) => !!readRecordingMeta(new Uint8Array(readFileSync(f)))?.nativeReads;

const files = readdirSync(dir)
  .filter((n) => /\.mp4$/i.test(n) && (!only || only.test(n)))
  .sort()
  .filter((n) => withCube(join(dir, n)));
if (!files.length) console.error(`スマートキューブの記録が入った書き出しがない: ${dir}`);
const rowsFile = join(outDir, "rows.jsonl");
writeFileSync(rowsFile, "");
async function one(n) {
  const file = join(dir, n);
  const name = n.replace(/\.[^.]+$/, "");
  const read = join(outDir, "read", `${name}.read.json`);
  if (redo || !existsSync(read)) {
    const env = { REAL_VIDEO: file, REAL_NOLIVE: "1", REAL_STILL: "0", REAL_REFINE_GATE: "0", REAL_RREADINGS: read, REAL_OBS: join(outDir, "log", `${name}.obs.json`), REAL_OBS_ONLY: "1", ...(withReads(file) ? { REAL_NATIVE_READS: "1" } : {}) };
    const r = await vitest("tests/debug/realVideo.debug.test.ts", env, join(outDir, "log", `${name}.read.log`));
    if (r.code || !existsSync(read)) {
      console.error(`  読みに失敗（${r.code}）: ${join(outDir, "log", `${name}.read.log`)}`);
      return;
    }
  }
  const r = await vitest("tests/debug/smartcubeTruth.debug.test.ts", { SC_READ: read, SC_EXPORT: file, SC_NAME: name, SC_OUT: join(outDir, "truth", `${name}.ref.json`), SC_ROW: rowsFile }, join(outDir, "log", `${name}.truth.log`));
  const lines = r.text.split("\n").filter((l) => l.startsWith(`${name}:`) || l.startsWith("  "));
  console.error([`== ${name}`, ...lines].join("\n"));
}
const queue = [...files];
await Promise.all(
  Array.from({ length: Number(opt("--jobs") ?? 3) }, async () => {
    for (let n = queue.shift(); n; n = queue.shift()) await one(n);
  }),
);

const rows = readFileSync(rowsFile, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)).sort((a, b) => (a.name < b.name ? -1 : 1));
const f = (x, d = 0) => (x === undefined || x === null || Number.isNaN(x) ? "-" : Number(x).toFixed(d));
const md = [
  "| 書き出し | キューブ | 手 | 抜け | 合う | 食い違い | ずらし ms | 範囲に入る | アプリ: 同じ手順 | 違い | 正解にない確定の手 | 始めの差 ms（キューブの知らせと） | 終わりの差 ms（同） |",
  "|---|---|---|---|---|---|---|---|---|---|---|---|---|",
  ...rows.map(
    (r) =>
      `| ${r.name} | ${r.cube} | ${r.moves} | ${r.gaps} | ${r.followed ? "はい" : "いいえ"} | ${r.bad}/${r.stable} | ${f(r.shiftMs)} | ${r.inside}/${r.timed} | ${r.canonSame === undefined ? "-" : r.canonSame ? "はい" : "いいえ"} | ${r.editDist ?? "-"} | ${r.wrongConfirmed ?? "-"} | ${f(r.startDiffMs)} | ${f(r.endDiffMs)} |`,
  ),
];
writeFileSync(join(outDir, "smartcube.md"), `${md.join("\n")}\n`);
console.log(md.join("\n"));
