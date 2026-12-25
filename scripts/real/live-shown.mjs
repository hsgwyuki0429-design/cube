// 実機で 3D に出したもの（書き出しの liveShown。src/ui/liveDelay.ts の ShownLog）を、スマートキューブの正解と比べる。
//   node scripts/real/live-shown.mjs <書き出しのフォルダ> [正解のフォルダ（既定 /home/user/real/out/smartcube/truth。scripts/real/smartcube-truth.mjs が作る）]
// 物差し: 最初の手の 0.3 秒後から、最後の手の 1.3 秒後か止めた時刻まで、5ms ごとに、出ている状態が（遅れ + 300ms）前〜いまの本当の状態のどれかと同じか。
// 「飛んだ」は、回して見せずに状態が変わった回数（計測を始めたときの 1 回目は除く）
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { applyMove } from "../../src/cube/model.ts";
import { readRecordingMeta } from "../../src/vision/mp4Mux.ts";
import { byCubeTime } from "../../tests/debug/lib/quarters.ts";

const [dir, truthDir = "/home/user/real/out/smartcube/truth"] = process.argv.slice(2);
const key = (s) => Array.from(s).join("");
let sum = 0;
let n = 0;
for (const file of readdirSync(dir).filter((f) => f.endsWith(".mp4")).sort()) {
  const ref = join(truthDir, file.replace(/\.mp4$/, ".ref.json"));
  if (!existsSync(ref)) continue;
  const truth = JSON.parse(readFileSync(ref, "utf8"));
  const meta = readRecordingMeta(new Uint8Array(readFileSync(join(dir, file))));
  const log = meta?.liveShown;
  if (!log?.shown.length) {
    console.log(`${file}: 3D に出したものの記録がない（読み方 ${meta?.nativeLive}・遅れ ${meta?.liveDelay}ms）`);
    continue;
  }
  const moves = byCubeTime(truth.moves);
  const states = [Uint8Array.from(truth.startState)];
  for (const m of moves) states.push(applyMove(states[states.length - 1], m.move));
  const keys = states.map(key);
  let cur = states[0];
  const shown = [{ t: Number.NEGATIVE_INFINITY, key: keys[0] }];
  let jumps = 0;
  log.shown.forEach((x, i) => {
    if (x.state) cur = Uint8Array.from(x.state, Number);
    else for (const m of x.moves) cur = applyMove(cur, m);
    if (x.state && i > 0 && shown[shown.length - 1].key !== key(cur)) jumps++;
    shown.push({ t: x.t, key: key(cur) });
  });
  const t0 = moves[0].start;
  const end = Math.min(moves[moves.length - 1].end + 1300, meta.pair?.endT ?? Number.POSITIVE_INFINITY);
  let ok = 0;
  let all = 0;
  let k = 0;
  const bad = [];
  for (let t = t0 + 300; t < end; t += 5) {
    while (k + 1 < shown.length && shown[k + 1].t <= t) k++;
    const from = t - log.delayMs - 300;
    const good = keys.some((x, j) => x === shown[k].key && (j === 0 || moves[j - 1].start <= t) && (j === moves.length || moves[j].end > from));
    all++;
    if (good) ok++;
    else if (bad.length && t - bad[bad.length - 1][1] <= 5) bad[bad.length - 1][1] = t;
    else bad.push([t, t]);
  }
  const lag = [...(log.lag ?? [])].sort((a, b) => a - b);
  sum += ok / all;
  n++;
  console.log(
    `${file}: ${meta.nativeLive}・遅れ ${log.delayMs}ms・合っていた時間 ${((100 * ok) / all).toFixed(1)}%・飛んだ ${jumps}・前向きの遅れ 中央 ${lag[lag.length >> 1] ?? "-"}ms 90% ${lag[Math.floor(lag.length * 0.9)] ?? "-"}ms・外れ（0.15 秒以上）${bad
      .filter(([a, b]) => b - a > 150)
      .map(([a, b]) => `${((a - t0) / 1000).toFixed(1)}〜${((b - t0) / 1000).toFixed(1)}`)
      .join(" ")}`,
  );
}
if (n) console.log(`${n} 本の平均 ${((100 * sum) / n).toFixed(1)}%`);
