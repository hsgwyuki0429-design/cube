// 手順が決まったテスト動画（scripts/real/plans の手順どおりに回して撮った動画）から正解を作り、アプリ（精密解析）の答えと比べる。
// 使い方・撮り方は scripts/real/plans/README.md。
//
//   node scripts/real/plan-truth.mjs [材料のフォルダ] [--plans scripts/real/plans/bench-3.json] [--out フォルダ] [--redo] [--no-refine] [--only 正規表現]
//     材料のフォルダ: 既定 /home/user/real/bench-3（scripts/real/fetch.sh bench-3 で取ったもの）。書き出し（cubevision-….mp4）とふつうの動画
//       （ネイティブ版で撮った .MOV など。揃いから撮り始めたもの）。cam2-… は読み飛ばす
//     --out: 既定 /home/user/real/out/plan。正解は <out>/truth/<名前>.ref.json（buildTruth の truth/*.ref.json と同じ形 + solved・start・end。
//       時刻は書き出しなら本体の時間軸、ふつうの動画なら動画の ms）、1 行ずつ <out>/rows.jsonl、表は <out>/plan.md
//     --redo: 読み直す（既定は前の <out>/read・<out>/app を使う）・--no-refine: ふつうの動画で手元の精密解析をしない（比べない）
//
// しくみ（1 本ずつ別のプロセスで: npx vitest run -c vitest.debug.config.ts …）:
//   1. 読み: realVideo（REAL_STILL=0・REAL_REFINE_GATE=0 で全部のフレーム。REAL_OBS_ONLY=1 で解き直しはしない）→ REAL_RREADINGS
//   2. アプリの答え: 書き出しは中の答え（本体と同じ）。ふつうの動画は手元の精密解析（realVideo・揃いから・REAL_END=solved。止まったフレームは飛ばす）
//   3. tests/debug/planTruth.debug.test.ts: 読みにいちばん合う手順を選び、手の順番はそのまま、時刻だけ読みに合わせて正解を書く
//      （手順どおりに回したと言えないとき = 確かな読みと 2% より多く食い違う・最後まで届かないときは書かない）
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { readRecordingMeta } from "../../src/vision/mp4Mux.ts";

const args = process.argv.slice(2);
const opt = (k) => {
  const i = args.indexOf(k);
  return i >= 0 ? args[i + 1] : undefined;
};
const valued = ["--plans", "--out", "--only"];
const dir = args.find((a, i) => !a.startsWith("--") && !valued.includes(args[i - 1])) ?? "/home/user/real/bench-3";
const plans = opt("--plans") ?? "scripts/real/plans/bench-3.json";
const outDir = opt("--out") ?? "/home/user/real/out/plan";
const redo = args.includes("--redo");
const noRefine = args.includes("--no-refine");
const only = opt("--only") ? new RegExp(opt("--only")) : null;
for (const d of ["read", "app", "truth", "log"]) mkdirSync(join(outDir, d), { recursive: true });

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
const isExport = (f) => {
  if (!/\.mp4$/i.test(f)) return false;
  const m = readRecordingMeta(new Uint8Array(readFileSync(f)));
  return !!m && m.kind === "cubevision-recording";
};

const files = readdirSync(dir)
  .filter((n) => /\.(mp4|mov)$/i.test(n) && !/^cam2-/i.test(n) && (!only || only.test(n)))
  .sort();
const rowsFile = join(outDir, "rows.jsonl");
writeFileSync(rowsFile, "");
for (const n of files) {
  const file = join(dir, n);
  const name = n.replace(/\.[^.]+$/, "");
  const exp = isExport(file);
  console.error(`== ${name}（${exp ? "書き出し" : "ふつうの動画"}）`);
  const read = join(outDir, "read", `${name}.read.json`);
  if (redo || !existsSync(read)) {
    const env = { REAL_VIDEO: file, REAL_NOLIVE: "1", REAL_STILL: "0", REAL_REFINE_GATE: "0", REAL_RREADINGS: read, REAL_OBS: join(outDir, "log", `${name}.obs.json`), REAL_OBS_ONLY: "1", ...(exp ? {} : { REAL_END: "solved" }) };
    const r = await vitest("tests/debug/realVideo.debug.test.ts", env, join(outDir, "log", `${name}.read.log`));
    if (r.code || !existsSync(read)) {
      console.error(`  読みに失敗（${r.code}）: ${join(outDir, "log", `${name}.read.log`)}`);
      continue;
    }
  }
  let app = exp ? file : null;
  if (!exp && !noRefine) {
    app = join(outDir, "app", `${name}.ref.json`);
    if (redo || !existsSync(app)) {
      const r = await vitest("tests/debug/realVideo.debug.test.ts", { REAL_VIDEO: file, REAL_NOLIVE: "1", REAL_STILL: "1", REAL_END: "solved", REAL_REF: app }, join(outDir, "log", `${name}.refine.log`));
      if (r.code || !existsSync(app)) app = null;
    }
  }
  const r = await vitest("tests/debug/planTruth.debug.test.ts", { PT_READ: read, PT_PLANS: plans, PT_NAME: name, PT_OUT: join(outDir, "truth", `${name}.ref.json`), PT_ROW: rowsFile, ...(app ? { PT_APP: app } : {}) }, join(outDir, "log", `${name}.truth.log`));
  const lines = r.text.split("\n").filter((l) => l.startsWith(`${name}:`) || l.startsWith("  "));
  console.error(lines.join("\n"));
}

// 表
const rows = readFileSync(rowsFile, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
const f = (x, d = 0) => (x === undefined || x === null || Number.isNaN(x) ? "-" : Number(x).toFixed(d));
const md = [
  "| 動画 | 手順 | 種類 | 手順どおり | 食い違い | 時刻が確かでない手 | タイム | アプリ: 同じ手順 | 正解にない確定の手 | 推定の手 | 足りない手 | 範囲に入った手 | 始めの差 ms | 終わりの差 ms |",
  "|---|---|---|---|---|---|---|---|---|---|---|---|---|---|",
  ...rows.map(
    (r) =>
      `| ${r.name} | ${r.plan} | ${r.kind} | ${r.followed ? "はい" : "いいえ"} | ${r.bad}/${r.stable} | ${r.uncertain}/${r.moves} | ${f(r.timeMs / 1000, 3)} | ${r.canonSame === undefined ? "-" : r.canonSame ? "はい" : "いいえ"} | ${r.wrongConfirmed ?? "-"} | ${r.wrongInferred ?? "-"} | ${r.missed ?? "-"} | ${r.inside ?? "-"}/${r.pairs ?? "-"} | ${f(r.startDiffMs)} | ${f(r.endDiffMs)} |`,
  ),
];
writeFileSync(join(outDir, "plan.md"), `${md.join("\n")}\n`);
console.log(md.join("\n"));
