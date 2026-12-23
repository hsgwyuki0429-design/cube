// スクランブル中のライブ（作り変えなし・ふだんのデコーダ）が見失ったところから戻れるかを、実機の書き出しの読みで測る。
// 書き出しにスクランブル中の読みがまだなかったので、ソルブの読みを SC_LEN 手ずつに切り、答えの手順を「案内の手順」とみなす
// （ソルブはスクランブルより速いので、見失いはふだんより多い）。SC_GAP=ms: 真ん中でこの長さだけ何も見えなかったことにする
//   SC_FILES=書き出し,… [SC_REFS=正解,…（なければ中の精密解析の答え）] SC_LEN=21 SC_GAP=0,3000 SC_OFF=1 SC_OPT='{"…":…}'（スクランブル中の設定に重ねる）
// SC_WRONG=1: 案内と違う手を 1 回回した人（区間の 4 手目を、案内では同じ面の別の量・別の面・案内にはある手を飛ばした・案内にない手を足した、の順に替える）
//   npx vitest run -c vitest.debug.config.ts tests/debug/liveScramble.debug.test.ts
// 出すもの: 合う = 状態が本当と同じだった時間・見え方と合う = 見えているマスが状態と合っていた割合・最長 = 外れ続けた最長（秒）・終わりで外れ = 最後まで戻らなかった区間・早い完了 = まだ回し終えていないのに
// 案内の終わりの状態になった回数（インスペクションが早く始まる）
import { readFileSync } from "node:fs";
import { it } from "vitest";
import { ARUCO_REFS } from "../../src/aruco/palette";
import { MOVE_NAMES, applyMove, applyMoves, solvedState, statesEqual } from "../../src/cube/model";
import { type EngineOptions, TrackerEngine } from "../../src/track/engine";
import { type LoggedReading, mergeOptions } from "../../src/track/liveLog";
import type { RefineResult } from "../../src/vision/refine";
import { loadExport, loadLiveLog } from "./lib/recording";

const LAG_MS = 400;

it("スクランブル中の見失いから戻れるか", () => {
  const files = (process.env.SC_FILES ?? "").split(",").filter(Boolean);
  const refs = (process.env.SC_REFS ?? "").split(",");
  const LEN = Number(process.env.SC_LEN ?? 21);
  const over = JSON.parse(process.env.SC_OPT ?? "{}") as Partial<EngineOptions>;
  for (const GAP of (process.env.SC_GAP ?? "0").split(",").map(Number)) {
    const sum = { n: 0, ok: 0, frames: 0, endBad: 0, early: 0, worst: [] as number[], look: 0, ms: 0, max: 0, reloc: 0, snaps: 0 };
    files.forEach((file, fi) => {
      const m = loadExport(file)!;
      const res = (refs[fi] ? JSON.parse(readFileSync(refs[fi], "utf8")) : m.analysis.result) as RefineResult;
      const seg = loadLiveLog(file).log.segments[0] as { options: Partial<EngineOptions>; events: { kind: string; data?: unknown }[]; readings: LoggedReading[] };
      const options = mergeOptions(mergeOptions(seg.options, { snapToView: false, pieces: false, liveTeam: false }), over) as Partial<EngineOptions>;
      const states: Uint8Array[] = [Uint8Array.from(res.startState ?? m.analysis.input.state)];
      for (const x of res.moves) states.push(applyMove(states[states.length - 1], x.move));
      const row = { ok: 0, frames: 0, worst: 0, endBad: 0, early: 0 };
      for (let a = 0; a + LEN <= res.moves.length; a += Math.floor(LEN / 2)) {
        const b = a + LEN;
        const from = a ? res.moves[a - 1].end : res.moves[0].start - 1500;
        const to = b < res.moves.length ? Math.max(res.moves[b - 1].end + 50, res.moves[b].start) : res.moves[b - 1].end + 800;
        const mid = (from + to) / 2;
        const moves = res.moves.slice(a, b);
        // SC_OFF=1: 案内と関係ない手順を渡す（案内から大きく外れた人。見えているマスでの上書きだけで戻れるか）
        const guide = moves.map((x) => x.move);
        if (process.env.SC_WRONG) {
          const k = 3;
          const m = guide[k];
          const kind = Math.floor(a / Math.floor(LEN / 2)) % 4;
          if (kind === 0) guide[k] = Math.floor(m / 3) * 3 + ((m % 3) + 1 + (fi % 2)) % 3;
          else if (kind === 1) guide[k] = (m + 9) % 18;
          else if (kind === 2) guide.splice(k, 0, (m + 3) % 18);
          else guide.splice(k, 1);
          // SC_WRONG=2: 後でもう 1 回間違えた
          if (process.env.SC_WRONG === "2") guide[8] = Math.floor(guide[8] / 3) * 3 + (((guide[8] % 3) + 1) % 3);
        }
        const path = process.env.SC_OFF ? { start: Array.from(solvedState()), moves: [0, 3, 6, 9, 12, 15] } : { start: Array.from(states[a]), moves: guide };
        const engine = new TrackerEngine(states[a], ARUCO_REFS, { ...options, ...((over as { path?: unknown }).path ? { path } : {}) } as Partial<EngineOptions>);
        let badFrom = -1;
        let worst = 0;
        let early = false;
        let last = true;
        for (const r of seg.readings) {
          if (r.t < from || r.t > to) continue;
          if (GAP && Math.abs(r.t - mid) < GAP / 2) continue;
          const t0 = performance.now();
          engine.push(r.dropped ? { ...r, faces: [] } : r, r.sight);
          const ms = performance.now() - t0;
          sum.ms += ms;
          sum.max = Math.max(sum.max, ms);
          sum.n++;
          const s = Uint8Array.from(engine.snapshot().state);
          let ok = false;
          for (let k = a; k <= b && !ok; k++) {
            if (k > a && res.moves[k - 1].start > r.t) break;
            if (k < b && res.moves[k].end < r.t - LAG_MS) continue;
            ok = statesEqual(states[k], s);
          }
          row.frames++;
          if (engine.decoder.best().obsCost < 1.4) sum.look++;
          if (ok) {
            row.ok++;
            badFrom = -1;
          } else {
            if (badFrom < 0) badFrom = r.t;
            worst = Math.max(worst, r.t - badFrom);
          }
          last = ok;
          if (statesEqual(s, process.env.SC_WRONG ? applyMoves(states[a], guide) : states[b]) && r.t < res.moves[b - 1].start && !early) {
            early = true;
            if (process.env.SC_TRACE) console.log(`   早い完了 最長 ${file.slice(-14)} ${a}〜${b} ${((res.moves[b - 1].start - r.t) / 1000).toFixed(2)} 秒前 戻し ${engine.relocations} 最後の 3 手 ${moves.slice(-3).map((x) => MOVE_NAMES[x.move]).join(" ")}`);
          }
        }
        row.worst = Math.max(row.worst, worst);
        sum.worst.push(worst);
        if (!last) row.endBad++;
        if (early) row.early++;
        sum.reloc += engine.relocations;
        if (process.env.SC_TRACE && worst > 1500) console.log(`   ${file.slice(-26)} ${a}〜${b} 最長 ${(worst / 1000).toFixed(1)} 終わり ${last ? "合う" : "外れ"} ${moves.map((x) => MOVE_NAMES[x.move]).join(" ")}`);
      }
      sum.ok += row.ok;
      sum.frames += row.frames;
      sum.endBad += row.endBad;
      sum.early += row.early;
      console.log(`  ${file.split("/").pop()} 合う ${((100 * row.ok) / row.frames).toFixed(1)}% 最長 ${(row.worst / 1000).toFixed(1)} 終わりで外れ ${row.endBad} 早い完了 ${row.early}`);
    });
    const w = sum.worst.sort((x, y) => x - y);
    console.log(
      `見えない ${GAP}ms: 区間 ${w.length} 合う ${((100 * sum.ok) / sum.frames).toFixed(1)}% 最長の真ん中 ${(w[w.length >> 1] / 1000).toFixed(2)}・90% ${(w[Math.floor(w.length * 0.9)] / 1000).toFixed(1)} 見え方と合う ${((100 * sum.look) / sum.frames).toFixed(1)}% 終わりで外れ ${sum.endBad} 早い完了 ${sum.early} 案内に戻した ${sum.reloc} 1 枚 ${(sum.ms / sum.n).toFixed(2)}ms・最大 ${sum.max.toFixed(0)}ms`,
    );
  }
});
