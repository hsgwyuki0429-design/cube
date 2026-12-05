// 2 台目のカメラ（cam2-….MOV）から、実機の書き出しと同じソルブの正解（手順と時刻）を作り、アプリの結果と比べる。
//
//   node scripts/real/cam2-truth.mjs [材料のフォルダ] [--out フォルダ] [--manual] [--redo] [--rescan] [--only 正規表現]
//     材料のフォルダ: 既定 /home/user/real/real-2026-12（scripts/real/fetch.sh で取ったもの。cam2-*.MOV と cubevision-*.mp4）
//     --out: 既定 /home/user/real/out/cam2。正解は <out>/truth/<書き出しの名前>.ref.json（buildTruth の truth/*.ref.json と同じ形。時刻は書き出しの
//       時間軸）、書き出しのない区間は <out>/truth/<cam2 の名前>-seg<番号>.ref.json（cam2 の時間軸）。1 行ずつ <out>/rows.jsonl、表は <out>/cam2.md
//     --manual: 区切りを自動で見つけず、書き出しの時刻（インスペクションの始まり〜解析の範囲の終わり）で cam2 の区間を決める
//     --from-solved: 書き出しのある区間も、揃い（前のソルブの終わり）からスクランブルごと解く（既定は書き出しの始まりの状態から、インスペクションの後を。
//       cam2 だけでスクランブルを読むと、最後の手とソルブの最初の手を 1 つにまとめて読むことがあり、1 本目は完成に届かなかった）
//     --redo: cam2 の精密解析をやり直す（既定は前の結果 <out>/ref/*.json を使う）・--rescan: 区切りの読み（<out>/<cam2>.scan.json）をやり直す
//
// しくみ（1 本の cam2 に何ソルブ入っていてもよい）:
//   1. 区切り（tests/debug/cam2Scan.debug.test.ts）: 本体のライブの認識で読み、見え方が揃っている（ライブ 1 の停止の判定と同じ solvedView）
//      所が続いた「揃いのまとまり」の間を、スクランブル → インスペクション → ソルブの区間とする
//   2. 書き出しとの組: cam2 の作成時刻（creation_time）と書き出しの記録の日時（止めたときの Date.now()）から、書き出しの回し始めが cam2 の
//      どの区間に入るか（時計のずれ・秒の切り捨ては、区間が長いので効かない）
//   3. 区間を元の画質で精密解析（realVideo: REAL_END=solved・止まったフレームも飛ばさない・REAL_SEEK=1・縮めない: REAL_LONG=1920。CAM2_LONG で変える。
//      1280 に縮めるとキューブの辺が 240px ほどで、1 本目は完成に届かなかった）。書き出しのある区間は書き出しの
//      始まりの状態からインスペクションの後を、書き出しのない区間は揃い（前のソルブの終わり）からスクランブルごと
//   4. tests/debug/cam2Truth.debug.test.ts（正解は cam2 が完成し、両方のカメラの確かな読みでアプリの答え以上に合うときだけ書く）: スクランブルごと解いたときは、いちばん長い手の間をインスペクションとし、その後をソルブとする。手の並びで時刻を細かく合わせて
//      正解を書き、アプリの結果と比べる（手順・状態が同じだった時間・時刻の差・違う所）
// 1 本ずつ別のプロセスで（npx vitest run -c vitest.debug.config.ts …）。ffmpeg・ffprobe が要る
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { readRecordingMeta } from "../../src/vision/mp4Mux.ts";

const args = process.argv.slice(2);
const opt = (k) => {
  const i = args.indexOf(k);
  return i >= 0 ? args[i + 1] : undefined;
};
const dir = args.find((a, i) => !a.startsWith("--") && !["--out", "--only"].includes(args[i - 1])) ?? "/home/user/real/real-2026-12";
const outDir = opt("--out") ?? "/home/user/real/out/cam2";
const manual = args.includes("--manual");
const fromSolved = args.includes("--from-solved");
const only = opt("--only") ? new RegExp(opt("--only")) : null;
for (const d of [outDir, join(outDir, "ref"), join(outDir, "truth"), join(outDir, "log"), join(outDir, "start")]) mkdirSync(d, { recursive: true });

function vitest(test, env, log) {
  return new Promise((resolve) => {
    const p = spawn("npx", ["vitest", "run", "-c", "vitest.debug.config.ts", test, "--silent=false"], { env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"] });
    let text = "";
    p.stdout.on("data", (d) => (text += d));
    p.stderr.on("data", (d) => (text += d));
    p.on("close", (code) => {
      if (log) writeFileSync(log, text);
      resolve({ code, text });
    });
  });
}
const probeJson = (f) => JSON.parse(spawnSync("ffprobe", ["-v", "error", "-show_entries", "format=duration:format_tags=creation_time", "-of", "json", f], { encoding: "utf8" }).stdout);

const files = readdirSync(dir).sort();
const cams = files.filter((n) => /^cam2-.*\.(mov|mp4)$/i.test(n)).map((n) => join(dir, n));
const exports = [];
for (const n of files.filter((n) => /^cubevision-.*\.mp4$/i.test(n))) {
  const meta = readRecordingMeta(new Uint8Array(readFileSync(join(dir, n))));
  if (!meta || meta.kind !== "cubevision-recording" || !meta.analysis?.live) continue;
  exports.push({ file: join(dir, n), name: n.replace(/\.mp4$/i, ""), meta });
}
const layoutOf = (meta) => meta.summary?.stickers ?? meta.solve?.stickers ?? meta.stickers ?? meta.analysis?.input?.pipeline?.arucoDesign ?? "quad-half";
const rowsFile = join(outDir, "rows.jsonl");
rmSync(rowsFile, { force: true });
const used = new Set();

for (const cam of cams) {
  const cname = basename(cam).replace(/\.[^.]+$/, "");
  const p = probeJson(cam);
  const epoch = Date.parse(p.format.tags?.creation_time ?? "");
  const dur = Number(p.format.duration);
  console.error(`== ${cname}: ${new Date(epoch).toISOString()}・${dur.toFixed(1)} 秒`);
  // 1. 区切り
  const scanFile = join(outDir, `${cname}.scan.json`);
  if (!existsSync(scanFile) || args.includes("--rescan")) {
    const r = await vitest("tests/debug/cam2Scan.debug.test.ts", { CAM2_VIDEO: cam, CAM2_OUT: scanFile }, join(outDir, "log", `${cname}.scan.log`));
    if (r.code) {
      console.error(`区切りの読みに失敗（${r.code}）`);
      continue;
    }
  }
  const scan = JSON.parse(readFileSync(scanFile, "utf8"));
  console.error(`  区間 ${scan.segments.length}: ${scan.segments.map((g) => `${g.from.toFixed(1)}〜${g.to.toFixed(1)}`).join(" ")}`);
  // 2. 書き出しとの組（cam2 の秒）
  const camSec = (e, t) => (e.meta.solve.date - e.meta.analysis.live.endT + t - epoch) / 1000;
  const jobs = [];
  for (const e of exports) {
    const a = e.meta.analysis;
    const cs = camSec(e, a.live.startT);
    if (!(cs > 0 && cs < dur)) continue;
    const seg = manual ? null : scan.segments.findIndex((g) => g.from <= cs && cs <= g.to);
    // 書き出しの始まりの状態（案内のスクランブルの後。アプリの答えが前後からつながったなら確か）から、インスペクションの始まり + 1.5 秒（時計のずれ・
    // 秒の切り捨て）〜 区間の終わり（区間がなければ解析の範囲の終わり + 1.5 秒）
    const startFile = join(outDir, "start", `${e.name}.json`);
    writeFileSync(startFile, JSON.stringify({ startState: a.input.state }));
    const insp = camSec(e, a.input.from) + 1.5;
    if (seg !== null && seg >= 0 && fromSolved) jobs.push({ name: e.name, e, from: scan.segments[seg].from, to: scan.segments[seg].to, seg, how: "区間（揃いから）" });
    else if (seg !== null && seg >= 0) jobs.push({ name: e.name, e, from: Math.max(scan.segments[seg].from, insp), to: scan.segments[seg].to, seg, how: "区間（書き出しの始まりの状態から）", startFile });
    else jobs.push({ name: e.name, e, from: insp, to: camSec(e, a.input.to) + 1.5, seg: null, how: manual ? "書き出しの時刻" : "書き出しの時刻（区間が見つからない）", startFile });
    used.add(e.name);
  }
  // 書き出しのない区間も（cam2 の時間軸の正解）
  if (!manual) scan.segments.forEach((g, i) => jobs.some((j) => j.seg === i) || jobs.push({ name: `${cname}-seg${i + 1}`, e: null, from: g.from, to: g.to, seg: i, how: "auto（書き出しなし）" }));
  for (const j of jobs.sort((x, y) => x.from - y.from)) {
    if (only && !only.test(j.name)) continue;
    console.error(`  ${j.name}: cam2 ${j.from.toFixed(1)}〜${j.to.toFixed(1)} 秒（${j.how}）`);
    // 3. 精密解析（元の画質。揃いから揃いまで）
    const refFile = join(outDir, "ref", `${j.name}${j.startFile ? "" : ".solved"}.cam2.json`);
    const readFile = refFile.replace(/\.json$/, ".read.json");
    if (!existsSync(refFile) || !existsSync(readFile) || args.includes("--redo")) {
      const t0 = Date.now();
      const env = { REAL_RREADINGS: readFile, REAL_VIDEO: cam, REAL_FROM: String(j.from), REAL_TO: String(j.to), REAL_END: "solved", REAL_NOLIVE: "1", REAL_STILL: "0", REAL_SEEK: "1", REAL_LONG: process.env.CAM2_LONG ?? "1920", REAL_REF: refFile, REAL_DESIGN: j.e ? layoutOf(j.e.meta) : (process.env.REAL_DESIGN ?? "quad-half") };
      if (j.startFile) env.REAL_START_FILE = j.startFile;
      const r = await vitest("tests/debug/realVideo.debug.test.ts", env, join(outDir, "log", `${j.name}.refine.log`));
      console.error(`    精密解析 ${((Date.now() - t0) / 1000).toFixed(0)} 秒${r.code ? `・失敗（${r.code}）` : ""}`);
      if (r.code) continue;
    }
    // 書き出しの精密解析の読み（本体と同じ条件: realVideo の REAL_RREADINGS）。両方のカメラの確かな読みで答えを照らす
    const appRead = j.e ? join(outDir, "ref", `${j.name}.app.read.json`) : null;
    if (appRead && !existsSync(appRead)) await vitest("tests/debug/realVideo.debug.test.ts", { REAL_VIDEO: j.e.file, REAL_RREADINGS: appRead }, join(outDir, "log", `${j.name}.app.log`));
    // 4. 正解とアプリの結果との比べ
    const env = { CAM2_REF: refFile, CAM2_NAME: j.name, CAM2_EPOCH: String(epoch), CAM2_TRUTH_OUT: join(outDir, "truth", `${j.name}.ref.json`), CAM2_ROW_OUT: rowsFile };
    if (j.e) Object.assign(env, { CAM2_EXPORT: j.e.file, CAM2_APP_READ: appRead });
    env.CAM2_READ = readFile;
    if (j.startFile) Object.assign(env, { CAM2_START: j.startFile, CAM2_SOLVE_FROM: String(j.from) });
    const r = await vitest("tests/debug/cam2Truth.debug.test.ts", env, join(outDir, "log", `${j.name}.truth.log`));
    const lines = r.text.split("\n").filter((l) => /^(\S.*: cam2 の精密解析|  )/.test(l) && !/^\s*(✓|Test|Duration|Start)/.test(l.trim()));
    console.error(lines.map((l) => `    ${l}`).join("\n"));
  }
}
for (const e of exports) if (!used.has(e.name)) console.error(`cam2 の時間の外: ${e.name}`);

// 表
const rows = existsSync(rowsFile) ? readFileSync(rowsFile, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
const chk = (c) => (c ? `${c.app}・${c.cam2} / ${c.frames}` : "-");
const s3 = (ms) => (ms === undefined || ms === null || !Number.isFinite(ms) ? "-" : (ms / 1000).toFixed(3));
const md = [
  "| ソルブ | cam2 の精密解析 | スクランブル | cam2 の手（推定） | アプリ 手（推定） | 手順 | 状態が同じだった時間 | 回し始めの差（中央） | タイム アプリ・cam2 | 確かな読みと食い違う: cam2 の読み（アプリ・cam2 の答え） | アプリの読み（同じ） | 正解 | 始まりの状態 | 時計のずれ（ファイルの時刻との差） |",
  "|---|---|---|---|---|---|---|---|---|---|---|---|---|---|",
];
for (const r of rows)
  md.push(
    `| ${r.name} | ${r.method}・${r.solved ? "完成" : "届かない"} | ${r.scramble} 手 | ${r.solveMoves}（${r.inferred}） | ${r.appMoves ?? "-"}（${r.appInferred ?? "-"}） | ${r.editDist === undefined ? "-" : r.editDist === 0 ? "同じ" : `違う（編集距離 ${r.editDist}・まとめた形で ${r.canonSame ? "同じ" : r.canonDist}）`} | ${r.sameStatePct === undefined || r.sameStatePct === null ? "-" : `${r.sameStatePct.toFixed(1)}%`} | ${r.startDiffMedMs === undefined ? "-" : `${Math.round(r.startDiffMedMs)}ms`} | ${s3(r.timeApp)}・${s3(r.timeCam2)} | ${chk(r.checks?.cam2)} | ${chk(r.checks?.["アプリ"])} | ${r.truth ? "書いた" : "-"} | ${r.startDiff === undefined ? "-" : r.startDiff ? `違う（${r.startDiff} マス）` : "同じ"} | ${r.offsetMs === undefined ? "-" : `${s3(r.offsetMs - (r.coarseMs ?? Number.NaN))} 秒`} |`,
  );
writeFileSync(join(outDir, "cam2.md"), `${md.join("\n")}\n`);
console.log(md.join("\n"));
