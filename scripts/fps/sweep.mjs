#!/usr/bin/env node
// 高い fps で何が変わるかを測る（docs/history.md の「高い fps で何が変わるか」・README.md）。1 本 1 条件ずつ別のプロセスで、順に走らせる。
//
//   実機の書き出し・ふつうの動画を fps を落として精密解析に通す（逆向き: 60 → 30 → 20 → 15）:
//     node scripts/fps/sweep.mjs real <フォルダかファイル…> --fps all,30,20,15 --out /home/user/fps/real.jsonl
//     （REAL_REFINE_FPS。書き出しは本体と同じ条件。`all` は間引かない）
//   スロー撮影の動画（120・240fps）を実際の時間で通す（上向き）:
//     node scripts/fps/sweep.mjs real IMG_xxxx.MOV --fps all,120,60,30 --capture 240 --env REAL_START=scan,REAL_END=solved
//     （撮ったままの 240fps の動画は --capture を付けない。30fps のスロー再生に書き出した動画は --capture 240）
//   合成の映像（描く fps そのものを変える。速い回し方。ぶれは露光 = 1/fps に比例）:
//     node scripts/fps/sweep.mjs synth --fps 30,60,120,240 --seeds 1-6 --out /home/user/fps/synth.jsonl [--cache /home/user/fps/cache]
//   表: node scripts/fps/table.mjs /home/user/fps/real.jsonl /home/user/fps/synth.jsonl
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";

const args = process.argv.slice(2);
const kind = args.shift();
const opt = (k, d) => {
  const i = args.indexOf(`--${k}`);
  if (i < 0) return d;
  const v = args[i + 1];
  args.splice(i, 2);
  return v;
};
const fpsList = opt("fps", kind === "synth" ? "30,60,120,240" : "all,30,20,15").split(",");
const out = resolve(opt("out", `/home/user/fps/${kind}.jsonl`));
const extra = Object.fromEntries((opt("env", "") || "").split(",").filter(Boolean).map((kv) => kv.split("=")));
const root = resolve(new URL("../..", import.meta.url).pathname);
const vitest = (test, env) => {
  const t0 = Date.now();
  const r = spawnSync("npx", ["vitest", "run", "-c", "vitest.debug.config.ts", test, "--silent=false"], { cwd: root, env: { ...process.env, ...env }, encoding: "utf8", maxBuffer: 1 << 28 });
  const tail = `${r.stdout}\n${r.stderr}`.split("\n").filter((l) => /^(# |要約|精密解析|ライブ|Error|FAIL)/.test(l)).slice(-6).join("\n");
  console.log(`  ${((Date.now() - t0) / 1000).toFixed(0)} 秒 ${r.status === 0 ? "" : `（失敗 ${r.status}）`}\n${tail.replace(/^/gm, "    ")}`);
};

if (kind === "real") {
  const capture = opt("capture", "");
  const files = args.flatMap((p) => (statSync(p).isDirectory() ? readdirSync(p).filter((f) => /\.(mp4|mov)$/i.test(f)).sort().map((f) => join(p, f)) : [p]));
  for (const file of files)
    for (const fps of fpsList) {
      console.log(`${file.split("/").pop()} ${fps}`);
      vitest("tests/debug/realVideo.debug.test.ts", {
        REAL_VIDEO: resolve(file),
        REAL_OUT: out,
        REAL_NOLIVE: "1",
        REAL_STILL: "1",
        ...(fps === "all" ? {} : { REAL_REFINE_FPS: fps }),
        ...(capture ? { REAL_CAPTURE_FPS: capture } : {}),
        ...extra,
      });
    }
} else if (kind === "synth") {
  const [a, b] = opt("seeds", "1-6").split("-").map(Number);
  const cache = opt("cache", "/home/user/fps/cache");
  const speed = opt("speed", "fast");
  const live = opt("live", "live");
  for (let seed = a; seed <= (b ?? a); seed++)
    for (const fps of fpsList) {
      console.log(`seed ${seed} ${fps}fps`);
      vitest("tests/debug/seqBench.debug.test.ts", { SEEDS: `${seed}-${seed}`, SPEED: speed, FPS: fps, LIVE: live, REFINE: "base", OUT: out, ...(existsSync(cache) ? { CACHE: cache } : {}), ...extra });
    }
} else {
  console.error("使い方: node scripts/fps/sweep.mjs real|synth …（ファイルの先頭）");
  process.exit(1);
}
