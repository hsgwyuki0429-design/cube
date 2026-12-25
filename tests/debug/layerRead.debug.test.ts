// キューブ当てはめ（Swift の読み）が、答えを見ずに「どの層を何回回し終えたと見たか」（LatticeOut.ended）を、正解の 90° ごとの手と突き合わせる。
// 書き出しに入った読みをそのまま使うので、1 本 1 秒で済む（作りは docs/history.md の「スマートキューブの正解での答え合わせ」）。
//   LR_SETS="書き出し.mp4:正解.json,…" npx vitest run -c vitest.debug.config.ts tests/debug/layerRead.debug.test.ts --silent=false
//   LR_PAIR='{}'（作り直した読み layerPair.ts。中身は PairOptions を重ねる。面は覚えたセンターの ID で決まる）・LR_REFIT=swift（今の Swift の当てはめ SWIFT_LATTICE でやり直す）・LR_OPTS='{"holdBody":0.6}'（LatticeOptions を重ねてやり直す）・LR_LIST=1（合わない手・余分を並べる）
// 当てはめの軸 → キューブの面は、その時の正解の状態と読めた ID がいちばん多く合う姿勢で決める。カメラを向いた面の回転と体の回転は当てはめでは
// 見分けにくいので、facing（カメラを向いた面）は分けて数える
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { it } from "vitest";
import { type CubeState, MOVE_NAMES, NORMAL, VIEW, applyMove, faceletAt } from "../../src/cube/model";
import { stickerIds } from "../../src/cube/stickers";
import { LatticeTracker, SLOTS, SWIFT_LATTICE, cameraSlots } from "../../src/track/shape/lattice";
import { DEFAULT_PAIR, LayerPair, type PairOptions, pairMove, turnsOf } from "../../src/track/shape/layerPair";
import { decodeLat } from "../../src/track/shape/latticeWire";
import { byCubeTime, matchQuarters, median, quartersOf } from "./lib/quarters";
import { loadExport, loadNativeReads } from "./lib/recording";

const SLOT_AT = SLOTS.map((s) => faceletAt(s.pos, s.n)); // 当てはめの格子のマス → その向きのままの facelet 番号
const AXIS_FACE = [0, 1, 2].map((a) => [1, -1].map((d) => NORMAL.findIndex((n) => n[a] === d)));

it("層の読み", () => {
  const total = { truth: 0, hit: 0, extra: 0 };
  const offs: number[] = []; // 手の時刻のずれ（1 本ごとの真ん中のずれを引いたもの）
  const kinds = new Map<string, number>();
  for (const set of (process.env.LR_SETS ?? "").split(",").filter(Boolean)) {
    const [path, rf] = set.split(":");
    const ref = JSON.parse(readFileSync(rf, "utf8")) as { moves: { move: number; start: number; end: number; cubeT?: number[] }[]; startState: number[] };
    const moves = byCubeTime(ref.moves);
    let lat: ReturnType<typeof decodeLat>;
    if (path.endsWith(".mp4")) lat = decodeLat(loadNativeReads(path)!, (loadExport(path) as unknown as { nativeReads: { offsetMs: number } }).nativeReads.offsetMs);
    else {
      const b = readFileSync(path);
      lat = decodeLat(new Float64Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength)));
    }
    const [from, to] = [moves[0].start - 500, moves[moves.length - 1].end + 500];
    if (process.env.LR_REFIT || process.env.LR_OPTS) {
      let tr: LatticeTracker | null = null;
      for (const f of lat) {
        if (f.t < from - 1000 || f.t > to) continue;
        if (!tr) tr = new LatticeTracker({ ...f.cam }, { ...SWIFT_LATTICE, ...JSON.parse(process.env.LR_OPTS ?? "{}") });
        else Object.assign(tr.cam, f.cam);
        f.out = structuredClone(tr.step(f.t, f.markers, []));
      }
    }
    const S: CubeState[] = [Uint8Array.from(ref.startState)];
    for (const m of moves) S.push(applyMove(S[S.length - 1], m.move));
    // 前の数枚の ID を、当てはめの格子の向きのまま持つ
    const recent: { t: number; sight: Int16Array }[] = [];
    const seen: { move: number; start: number; end: number; cubeT?: number[]; facing: boolean }[] = [];
    let waiting: { axis: number; layer: number; quarters: number; start: number; end: number; cameraAxis: number }[] = [];
    let bodyLost = 0;
    for (const f of lat) {
      if (f.t < from || f.t > to) continue;
      const e = f.out.ended;
      if (e && e.layer !== 0 && e.quarters % 4 !== 0) waiting.push(e);
      if (f.out.sight && f.out.pose) {
        const cam = cameraSlots(f.out.pose);
        const sight = new Int16Array(54).fill(-1);
        SLOT_AT.forEach((at, i) => (sight[at] = f.out.sight![cam[i]]));
        recent.push({ t: f.t, sight });
      }
      while (recent.length && recent[0].t < f.t - 40) recent.shift();
      waiting = waiting.filter((w) => {
        if (f.t < w.end + 25) return true;
        // 回し終わった後の状態（まだ次の手の途中かもしれないので、前後の状態も試す）
        const mid = (w.start + w.end) / 2;
        let j = 0;
        while (j < moves.length && moves[j].start + 60 < mid) j++;
        let best = { n: 2, o: -1 };
        for (let k = Math.max(0, j - 1); k <= Math.min(S.length - 1, j + 1); k++) {
          const ids = stickerIds(S[k]);
          for (let o = 0; o < 24; o++) {
            let n = 0;
            for (const r of recent) r.sight.forEach((id, c) => id >= 0 && (n += ids[VIEW[o * 54 + c]] === id ? 1 : -1));
            if (n > best.n) best = { n, o };
          }
        }
        if (best.o < 0) {
          if (f.t < w.end + 150) return true;
          bodyLost++;
          return false;
        }
        const cam = AXIS_FACE[w.axis][w.layer > 0 ? 0 : 1];
        const face = Math.floor(VIEW[best.o * 54 + cam * 9 + 4] / 9);
        const amount = (((-w.quarters * w.layer) % 4) + 4) % 4;
        seen.push({ move: face * 3 + amount - 1, start: w.start, end: w.end, facing: w.axis === w.cameraAxis });
        return false;
      });
    }
    if (process.env.LR_PAIR) {
      const used = lat.filter((f) => f.t >= from - 1000 && f.t <= to);
      const pair = new LayerPair({ ...used[0].cam }, { ...DEFAULT_PAIR, ...(JSON.parse(process.env.LR_PAIR) as Partial<PairOptions>) });
      for (const f of used) {
        Object.assign(pair.cam, f.cam);
        pair.push(f.t, f.markers);
      }
      const turns = turnsOf(pair.finish()).filter((e) => e.end >= from && pairMove(e) >= 0);
      seen.splice(0, seen.length, ...turns.map((e) => ({ move: pairMove(e), start: e.start, end: e.end, cubeT: [e.mid], facing: false })));
    }
    const a = quartersOf(moves);
    const b = quartersOf(seen);
    const pairs = matchQuarters(a, b, 0, 250);
    const shift = median(pairs.map(([x, y]) => y.t - x.t));
    offs.push(...pairs.map(([x, y]) => Math.abs(y.t - x.t - shift)));
    const [ua, ub] = [new Set(pairs.map(([x]) => x)), new Set(pairs.map(([, y]) => y))];
    total.truth += a.length;
    total.hit += pairs.length;
    total.extra += b.length - pairs.length;
    for (const q of b) {
      const k = `${seen[q.i].facing ? "正面の層" : "横の層"} ${ub.has(q) ? "合う" : "余分"}`;
      kinds.set(k, (kinds.get(k) ?? 0) + 1);
    }
    console.log(`${basename(path).replace(/^cubevision-/, "").slice(0, 18)}: ${pairs.length}/${a.length}（${((100 * pairs.length) / a.length).toFixed(0)}%）・余分 ${b.length - pairs.length}・姿勢が決まらない ${bodyLost}`);
    if (process.env.LR_LIST) {
      const at = (t: number) => ((t - moves[0].start) / 1000).toFixed(2);
      const nm = (q: { face: number; dir: number }) => MOVE_NAMES[q.face * 3 + q.dir];
      console.log(`  ない: ${a.filter((q) => !ua.has(q)).map((q) => `${nm(q)}@${at(q.t)}`).join(" ")}`);
      console.log(`  余分: ${b.filter((q) => !ub.has(q)).map((q) => `${nm(q)}${seen[q.i].facing ? "f" : ""}@${at(seen[q.i].start)}-${at(seen[q.i].end)}`).join(" ")}`);
    }
  }
  offs.sort((x, y) => x - y);
  console.log(`時刻のずれ 真ん中 ${offs[offs.length >> 1]?.toFixed(0)}・9 割 ${offs[Math.floor(offs.length * 0.9)]?.toFixed(0)}・100ms より大きい ${offs.filter((x) => x > 100).length}`);
  console.log(`合計 ${total.hit}/${total.truth}（${((100 * total.hit) / total.truth).toFixed(1)}%）・余分 ${total.extra}・${[...kinds].sort().map(([k, n]) => `${k} ${n}`).join("・")}`);
}, 600000);
