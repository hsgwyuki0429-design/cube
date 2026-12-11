#!/usr/bin/env node
// 読めないマスに正解の ID を入れたときの上限（docs/history.md の「読めないマスに正解の ID を入れたときの上限」）を、実機の書き出しで回して表にする。
// 本体は変えない: realVideo の REAL_ORACLE（tests/debug/lib/oracleTap.ts）で認識の結果に正解の ID を書き足し、精密解析（書き出しと同じ条件:
// REAL_VIDEO= だけ）とライブ（録画の全フレームを本体のライブの認識に通した読み → liveReplay。向きを別に追う・ソルブ中の推定も入る）を回す。
//
//   node scripts/real/oracle-bound.mjs --videos /home/user/real/real-2026-12 --truth /home/user/real/oracle/truth --out /home/user/real/oracle/runs \
//     [--cam2 /home/user/real/out/cam2/truth] [--only 'std'] [--modes none,all,...] [--jobs 3] [--table-only] [--md 表.md]
//
// 正解: --cam2 のフォルダに <書き出しの名前>.timed.json（.ref.json の時刻を直したもの）があればそれ、なければ --truth の <時刻>.timed.json（buildTruth の
// BT_OUT の <時刻>.json の時刻を直したもの。書き出しを REAL_RREADINGS・REAL_OBS・REAL_APP_TRUTH で通したものから作る: docs/history.md）。
// 時刻の直し方は tests/debug/oracleBound.debug.test.ts（手順はそのまま、アプリの答えと同じ状態になる所の間にアプリの手の時刻）。どちらを使ったかを表に書く。
// 入れ方（--modes。既定は全部）: none（入れない: 基準）・all・only:理由（noface 面が組めない・offgrid 格子の外・layer 回している層・finger 指・
// blur ぶれ・small 遠い/小さい・other その他）・rand:0.25・rand:0.5。済んだ組（名前 × 入れ方）は飛ばす（--out の oracle.jsonl・live.jsonl）。
// 時間（解き直しの Node の時間）は --jobs の数だけ同時に走らせたもの（同じ条件どうしで比べる）
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";

const args = process.argv.slice(2);
const opt = (k, d) => {
  const i = args.indexOf(`--${k}`);
  return i < 0 ? d : args[i + 1];
};
const has = (k) => args.includes(`--${k}`);
const REASONS = ["noface", "offgrid", "layer", "finger", "blur", "small", "other"];
const RNAME = { noface: "面が組めない", offgrid: "格子の外", layer: "回している層", finger: "指", blur: "ぶれ", small: "遠い・小さい", other: "その他" };
const MODES = (opt("modes") ?? ["none", "all", ...REASONS.map((r) => `only:${r}`), "rand:0.25", "rand:0.5"].join(",")).split(",");
const videos = opt("videos");
const truthDir = opt("truth");
const cam2 = opt("cam2");
const out = opt("out");
const jobs = Number(opt("jobs", 3));
const only = new RegExp(opt("only", "."));
mkdirSync(out, { recursive: true });
const ORACLE = join(out, "oracle.jsonl");
const LIVE = join(out, "live.jsonl");
const read = (f) => (existsSync(f) ? readFileSync(f, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);

const files = readdirSync(videos)
  .filter((f) => /^cubevision-.*\.mp4$/.test(f) && only.test(f))
  .sort();
const items = files.flatMap((f) => {
  const name = f.split("-")[2];
  const c2 = cam2 ? join(cam2, `${f.replace(/\.mp4$/, "")}.ref.json`) : null;
  const c2t = c2 ? c2.replace(/\.ref\.json$/, ".timed.json") : null;
  const truth = c2t && existsSync(c2t) ? { file: c2t, src: "cam2" } : c2 && existsSync(c2) ? { file: c2, src: "cam2" } : existsSync(join(truthDir, `${name}.timed.json`)) ? { file: join(truthDir, `${name}.timed.json`), src: "buildTruth" } : null;
  if (!truth) {
    console.log(`正解なし: ${f}（飛ばす）`);
    return [];
  }
  return [{ f: join(videos, f), name, layout: /-std/.test(f) ? "1 個" : "4 個", truth }];
});

function run(cmd, env, log) {
  return new Promise((res) => {
    const p = spawn("npx", ["vitest", "run", "-c", "vitest.debug.config.ts", cmd, "--silent=false"], { env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"] });
    let s = "";
    p.stdout.on("data", (d) => (s += d));
    p.stderr.on("data", (d) => (s += d));
    p.on("close", (code) => {
      writeFileSync(log, s);
      res(code);
    });
  });
}

if (!has("table-only")) {
  const done = new Set(read(ORACLE).map((r) => `${r.name}|${r.mode}`));
  const liveDone = new Set(read(LIVE).map((r) => `${r.name}|${r.mode}`));
  const queue = [];
  for (const it of items) for (const m of MODES) if (!done.has(`${it.name}|${m}`) || !liveDone.has(`${it.name}|${m}`)) queue.push({ ...it, mode: m });
  console.log(`${queue.length} 組を回す（同時 ${jobs}）`);
  const worker = async () => {
    for (;;) {
      const q = queue.shift();
      if (!q) return;
      const tag = `${q.name}-${q.mode.replace(/[:.]/g, "_")}`;
      const rd = join(out, `${tag}.live.json`);
      const t0 = Date.now();
      if (!done.has(`${q.name}|${q.mode}`)) {
        const code = await run(
          "tests/debug/realVideo.debug.test.ts",
          { REAL_VIDEO: q.f, REAL_NOLIVE: "0", REAL_NAME: q.name, REAL_ORACLE: q.mode, REAL_ORACLE_TRUTH: q.truth.file, REAL_ORACLE_OUT: ORACLE, REAL_READINGS: rd },
          join(out, `${tag}.log`),
        );
        if (code) console.log(`失敗 ${tag}（${code}）`);
      }
      const code2 = await run("tests/debug/liveReplay.debug.test.ts", { LIVE_DIR: "/", LIVE_SETS: `${rd.slice(1)}:${q.truth.file.slice(1)}`, LIVE_OUT: join(out, `live-${tag}.jsonl`) }, join(out, `${tag}.live.log`));
      const lr = read(join(out, `live-${tag}.jsonl`)).pop();
      if (lr) writeFileSync(LIVE, `${JSON.stringify({ ...lr, name: q.name, mode: q.mode })}\n`, { flag: "a" });
      else console.log(`ライブの通し直しなし ${tag}（${code2}）`);
      console.log(`済み ${tag} ${((Date.now() - t0) / 1000).toFixed(0)} 秒`);
    }
  };
  await Promise.all(Array.from({ length: jobs }, worker));
}

// ---- 表 ----
const rows = read(ORACLE);
const lives = read(LIVE);
const names = items.map((i) => i.name);
const get = (name, mode) => rows.filter((r) => r.name === name && r.mode === mode).pop();
const liveOf = (name, mode) => lives.filter((r) => r.name === name && r.mode === mode).pop();
const median = (xs) => {
  const s = xs.filter((x) => x !== null && x !== undefined && Number.isFinite(x)).sort((a, b) => a - b);
  if (!s.length) return null;
  return s.length % 2 ? s[s.length >> 1] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
};
const f1 = (x, d = 1) => (x === null || x === undefined ? "-" : Number(x).toFixed(d));
const pct = (x) => (x === null || x === undefined ? "-" : `${(x * 100).toFixed(1)}%`);
// 端のずれ: 入れない（none）の同じ本の結果から（正解の時刻はアプリの答えから直したもので、端はほぼアプリと同じなので）
const edge = (r, k) => {
  const b = r && get(r.name, "none");
  return r && b && r.solved && b.solved && r[k] !== null && b[k] !== null ? Math.abs(r[k] - b[k]) : null;
};
const L = [];
L.push(`材料: ${items.map((i) => `${i.name}（${i.layout}・正解 ${i.truth.src}）`).join("・")}`);
L.push("");
// 読めないマスの理由（入れない: none の精密解析 R とライブ L。1 フレームあたり、ソルブ中）
for (const tag of ["R", "L"]) {
  L.push(`### 読めないマスの理由（${tag === "R" ? "精密解析" : "ライブ（録画の全フレーム）"}・ソルブ中・1 フレームあたりのマス）`);
  L.push("");
  L.push(`| 本 | フレーム | 面なし（姿勢が決まった） | 見えているはず | 読めた | 読めない | ${REASONS.map((r) => RNAME[r]).join(" | ")} | 読みの誤り | 向き不明 |`);
  L.push(`|---|---|---|---|---|---|${REASONS.map(() => "---|").join("")}---|---|`);
  const per = [];
  for (const n of names) {
    const s = get(n, "none")?.stats?.[tag];
    if (!s) continue;
    const fr = Math.max(1, s.frames);
    const un = REASONS.reduce((a, r) => a + s.unread[r], 0);
    const v = { frames: s.frames, nofaceF: s.nofaceFrames / fr, posed: s.nofacePosed / Math.max(1, s.nofaceFrames), vis: s.visible / fr, read: s.read / fr, un: un / fr, ...Object.fromEntries(REASONS.map((r) => [r, s.unread[r] / fr])), wrong: s.readWrong / Math.max(1, s.read), ori: s.oriUnknown / fr };
    per.push(v);
    L.push(`| ${n} | ${s.frames} | ${pct(v.nofaceF)}（${pct(v.posed)}） | ${f1(v.vis, 2)} | ${f1(v.read, 2)} | ${f1(v.un, 2)} | ${REASONS.map((r) => `${f1(v[r], 2)}（${pct(v[r] / Math.max(1e-9, v.un))}）`).join(" | ")} | ${pct(v.wrong)} | ${pct(v.ori)} |`);
  }
  if (per.length) {
    const m = (k) => median(per.map((v) => v[k]));
    L.push(`| 中央 | ${m("frames")} | ${pct(m("nofaceF"))}（${pct(m("posed"))}） | ${f1(m("vis"), 2)} | ${f1(m("read"), 2)} | ${f1(m("un"), 2)} | ${REASONS.map((r) => f1(m(r), 2)).join(" | ")} | ${pct(m("wrong"))} | ${pct(m("ori"))} |`);
  }
  L.push("");
}
// 入れ方ごと: 精密解析・ライブ
L.push("### 入れ方ごと（中央。かっこは本数）");
L.push("");
L.push("| 入れ方 | 入れたマス/フレーム（精密） | 完成 | 正解と同じ | 深い解き直し | 解き直し（秒） | 確定の間違い（まとめた形 / 状態） | 推定 | 端のずれ（入れないときから）始め・終わり（ms） | 端が不確か | ライブ 3D の一致（300ms） |");
L.push("|---|---|---|---|---|---|---|---|---|---|---|");
for (const mode of MODES) {
  const rs = names.map((n) => get(n, mode)).filter(Boolean);
  if (!rs.length) continue;
  const lv = names.map((n) => liveOf(n, mode)).filter(Boolean);
  const inj = median(rs.map((r) => REASONS.reduce((a, k) => a + r.stats.R.injected[k], 0) / Math.max(1, r.stats.R.frames)));
  L.push(
    `| ${mode} | ${f1(inj, 2)} | ${rs.filter((r) => r.solved).length}/${rs.length} | ${rs.filter((r) => r.same).length}/${rs.length} | ${rs.filter((r) => r.deep).length}/${rs.length} | ${f1(median(rs.map((r) => r.solveMs / 1000)))}（最大 ${f1(Math.max(...rs.map((r) => r.solveMs / 1000)))}） | ${rs.reduce((a, r) => a + (r.wrongSure ?? 0), 0)} / ${rs.reduce((a, r) => a + (r.wrongByState ?? 0), 0)}（計） | ${rs.reduce((a, r) => a + r.inferred, 0)}（計） | ${f1(median(rs.map((r) => edge(r, "start"))), 0)}・${f1(median(rs.map((r) => edge(r, "end"))), 0)} | ${rs.filter((r) => r.startUncertain).length}・${rs.filter((r) => r.endUncertain).length} | ${pct(median(lv.map((x) => x.match["300"])))}（${lv.length}） |`,
  );
}
L.push("");
// 本ごと
L.push("### 本ごと（入れ方 × 本: 段・解き直しの秒・推定・確定の間違い（まとめた形/状態）・端のずれ（ms）・ライブ 3D の一致 300ms）");
L.push("");
L.push(`| 入れ方 | ${names.join(" | ")} |`);
L.push(`|---|${names.map(() => "---|").join("")}`);
for (const mode of MODES) {
  const cells = names.map((n) => {
    const r = get(n, mode);
    const lv = liveOf(n, mode);
    if (!r) return "-";
    const stage = !r.solved ? "**届かない**" : r.deep ? "**深い**" : "1 回目";
    return `${stage}・${f1(r.solveMs / 1000)}s・推定 ${r.inferred}・誤 ${r.wrongSure ?? "-"}/${r.wrongByState ?? "-"}・端 ${f1(edge(r, "start"), 0)}/${f1(edge(r, "end"), 0)}${r.startUncertain || r.endUncertain ? "（不確か）" : ""}・3D ${lv ? pct(lv.match["300"]) : "-"}`;
  });
  L.push(`| ${mode} | ${cells.join(" | ")} |`);
}
const md = L.join("\n");
console.log(md);
if (opt("md")) writeFileSync(opt("md"), `${md}\n`);
