// 正解（スマートキューブの truth/*.ref.json・目で読んだ *.solve.ref.json）と精密解析の答えを、90° ごとの手と時刻で比べる。録画は読まず、書き出しに
// 入った Swift の読み（240fps）だけを本体の stream-native と同じ条件で通すので、1 本数秒で済む。設定やコードを変えて何度も測るとき用。
//   CB_SETS="書き出し.mp4:正解.json,5667.lat:正解.json" npx vitest run -c vitest.debug.config.ts tests/debug/cubeBench.debug.test.ts --silent=false
//     .lat は liveSwift の LS_OUT で作ったスロー撮影の読み。CB_SHARD=0/3 で 3 つに分けた 1 つ目だけ（別のプロセスで並べて走らせる）
//   CB_PAIR=1（層の回しの読みを足して、手の時刻を直す）
//   CB_REFIT=正規表現（名前が合うものは、今の Swift の当てはめ SWIFT_LATTICE でやり直す。前の版で撮った書き出し・.lat 用）
//   CB_APP=1（解き直さず、書き出しに入ったアプリの答えを比べる）・CB_OUT=ファイル（1 行の JSON で足す）・CB_ANSWERS=フォルダ（答えを書く）
//   CB_STOP=1（見え方で止めた書き出しの止めた時刻を、今の停止の判定で決め直す: lib/stopAgain.ts。渡さなければアプリが止めた時刻のまま）
//   CB_THIN=4（読みを 4 つに 1 つに間引いて難しくする）
//   CB_READS=フォルダ（書き出しと同じ名前の .lat を、入っている読みの代わりに使う。検出を変えて動画から読み直したとき）
//   CB_INPUT='{"meetLost":"off"}'（RefineInput に重ねる）・CB_SHOW=1（合わなかった手・100ms より大きいずれ）
// タイムの端: スマートキューブは 90° ごとの知らせなので、回し始め = 最初の知らせ − 37ms・回し終わり = 最後の知らせ + 37ms とみる（10 本の
// 確かな 1/4 回しの真ん中の値。±20ms ほど）。キューブの時計とのずれは、組になった手の時刻の差の真ん中で合わせる
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { it } from "vitest";
import { ARUCO_REFS } from "../../src/aruco/palette";
import { MOVE_NAMES } from "../../src/cube/model";
import { ARUCO_OBSERVER } from "../../src/track/observer";
import { LayerPair, type PairStep } from "../../src/track/shape/layerPair";
import { LatticeTracker, SWIFT_LATTICE } from "../../src/track/shape/lattice";
import { type LatFrame, decodeLat } from "../../src/track/shape/latticeWire";
import { DEFAULT_PIPELINE } from "../../src/vision/pipeline";
import { type RefineInput, type RefineResult, Refiner } from "../../src/vision/refine";
import { canonicalMoves } from "./lib/exact";
import { editAlign } from "./lib/planAlign";
import { matchQuarters, median, quartersOf } from "./lib/quarters";
import { stopAgain } from "./lib/stopAgain";
import { exportPlan, loadExport, loadNativeReads } from "./lib/recording";

const HALF_QUARTER_MS = 37;
type Truth = { moves: { move: number; start: number; end: number; cubeT?: number[] }[]; startState: number[] };

function solve(path: string, truth: Truth, refit: boolean): { res: RefineResult; ms: number; feed: number } {
  const meta = path.endsWith(".mp4") ? loadExport(path)! : null;
  if (process.env.CB_APP === "1" && meta?.analysis.result) return { res: meta.analysis.result, ms: 0, feed: 0 };
  let lat: LatFrame[];
  // CB_READS: 書き出しに入った読みの代わりに使う（検出を変えて読み直したもの）
  const other = process.env.CB_READS ? join(process.env.CB_READS, `${basename(path, ".mp4")}.lat`) : "";
  if (meta) lat = decodeLat(other ? new Float64Array(new Uint8Array(readFileSync(other)).buffer) : loadNativeReads(path)!, (meta as unknown as { nativeReads: { offsetMs: number } }).nativeReads.offsetMs);
  else {
    const b = readFileSync(path);
    lat = decodeLat(new Float64Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength)));
  }
  if (process.env.CB_THIN) lat = lat.filter((_, i) => i % Number(process.env.CB_THIN) === 0);
  if (refit) {
    let tr: LatticeTracker | null = null;
    for (const f of lat) {
      if (!tr) tr = new LatticeTracker({ ...f.cam }, SWIFT_LATTICE);
      else Object.assign(tr.cam, f.cam);
      f.out = structuredClone(tr.step(f.t, f.markers, []));
    }
  }
  // CB_PAIR=1: 層の回しの読み（layerPair.ts）を足す。Swift と同じく 1 フレームに 1 つずつ届く
  const steps: (PairStep | undefined)[] = [];
  if (process.env.CB_PAIR) {
    const pair = new LayerPair({ ...lat[0].cam });
    let sent = 0;
    for (const f of lat) {
      Object.assign(pair.cam, f.cam);
      pair.push(f.t, f.markers);
      steps.push(pair.steps[sent]);
      if (sent < pair.steps.length) sent++;
    }
  }
  const over = JSON.parse(process.env.CB_INPUT ?? "{}") as Partial<RefineInput>;
  const plan = meta ? exportPlan(meta) : null;
  const first = truth.moves[0].start;
  const input: RefineInput = plan
    ? { ...plan.input, pipeline: { ...DEFAULT_PIPELINE, ...plan.input.pipeline }, ...over }
    : { state: truth.startState, refs: ARUCO_REFS, from: -Infinity, to: Infinity, lattice: "only", native: true, latticeQuads: false, engine: { observer: ARUCO_OBSERVER, timing: { faceTurn: true, faceTurnLater: true } }, ...over };
  const live = meta?.analysis as unknown as { live?: { how: string; startT: number } } | undefined;
  const stop = process.env.CB_STOP === "1" && live?.live?.how === "look" ? (stopAgain(lat, live.live.startT) ?? plan!.stop) : plan?.stop;
  const r = new Refiner(null as never, input);
  // .lat は手の始まる前から切り出してあるので、最初の手の 1 秒前からをソルブ中とみる（書き出しは本体が残した時刻のまま）
  const inspectUntil = plan ? plan.inspectUntil : first - 1000;
  if (inspectUntil !== undefined) r.setInspectUntil(inspectUntil);
  let last = -Infinity;
  const tFeed = performance.now();
  let ended = false;
  const end = () => {
    if (ended || !plan || plan.mode !== "stream") return;
    ended = true;
    r.setEnd(plan.to);
    r.setStop(stop);
  };
  for (const [i, f] of lat.entries()) {
    if (plan && !plan.keep(f.t)) continue;
    if (plan?.endAt != null && f.t > plan.endAt) end();
    const step = steps[i] ?? f.pair;
    if (step) r.addPair(step);
    if (f.t < (plan ? plan.thinBefore(f.t) : first - 1000)) {
      if (f.t - last < 60) continue;
      last = f.t;
    }
    r.fromNative(f.t, f.markers, f.out, f.cam.cx * 2, f.cam.cy * 2, f.cam.f, f.motion);
  }
  end();
  const t0 = performance.now();
  const res = r.result()!;
  return { res, ms: performance.now() - t0, feed: t0 - tFeed };
}

it("正解と比べる", () => {
  const sets = (process.env.CB_SETS ?? "").split(",").filter(Boolean);
  const [k, n] = (process.env.CB_SHARD ?? "0/1").split("/").map(Number);
  const refit = process.env.CB_REFIT ? new RegExp(process.env.CB_REFIT) : null;
  for (const set of sets.filter((_, i) => i % n === k)) {
    const [path, rf] = set.split(":");
    const name = basename(path).replace(/^cubevision-/, "").replace(/\.(mp4|lat)$/, "");
    const truth = JSON.parse(readFileSync(rf, "utf8")) as Truth;
    const { res, ms, feed } = solve(path, truth, !!refit?.test(name));
    if (process.env.CB_ANSWERS) writeFileSync(`${process.env.CB_ANSWERS}/${name}.json`, JSON.stringify({ ...res, motion: undefined }));
    const a = quartersOf(truth.moves);
    const b = quartersOf(res.moves);
    const cube = !!truth.moves[0].cubeT;
    const shift = cube ? median(matchQuarters(a, b, 0).map(([x, y]) => y.t - x.t)) : 0;
    const pairs = matchQuarters(a, b, shift);
    const err = pairs.map(([x, y]) => y.t - x.t - shift);
    const ts = a.map((q) => q.t + shift);
    const start = cube ? Math.min(...ts) - HALF_QUARTER_MS : truth.moves[0].start;
    const end = cube ? Math.max(...ts) + HALF_QUARTER_MS : truth.moves[truth.moves.length - 1].end;
    const abs = err.map(Math.abs).sort((x, y) => x - y);
    const row = {
      name,
      quarters: a.length,
      hit: pairs.length,
      extra: b.length - pairs.length,
      dist: editAlign(canonicalMoves(truth.moves.map((m) => m.move)), canonicalMoves(res.moves.map((m) => m.move))).dist,
      solved: res.solved,
      inferred: res.inferred,
      start: Math.round(res.start! - start),
      end: Math.round(res.end! - end),
      sure: `${res.startUncertain ? "?" : "o"}${res.endUncertain ? "?" : "o"}`,
      p50: Math.round(abs[abs.length >> 1]),
      p90: Math.round(abs[Math.floor(abs.length * 0.9)]),
      over100: abs.filter((x) => x > 100).length,
      stage: res.decodeStage,
      ms: Math.round(ms),
      feed: Math.round(feed), // ソルブ中に進める分（観測づくり・前向き）
    };
    console.log(JSON.stringify(row));
    if (process.env.CB_OUT) appendFileSync(process.env.CB_OUT, `${JSON.stringify(row)}\n`);
    if (process.env.CB_SHOW) {
      const at = (t: number) => ((t - start) / 1000).toFixed(2);
      const used = new Set(pairs.map(([x]) => x));
      const usedB = new Set(pairs.map(([, y]) => y));
      const nm = (q: { face: number; dir: number }) => MOVE_NAMES[q.face * 3 + q.dir];
      console.log(`  ない: ${a.filter((q) => !used.has(q)).map((q) => `${nm(q)}@${at(q.t + shift)}`).join(" ")}・余分: ${b.filter((q) => !usedB.has(q)).map((q) => `${nm(q)}@${at(q.t)}`).join(" ")}`);
      console.log(`  ずれ: ${pairs.filter((_, i) => Math.abs(err[i]) > 100).sort((x, y) => x[1].t - y[1].t).map(([x, y]) => `${nm(x)}@${at(x.t + shift)}${y.t - x.t - shift > 0 ? "+" : ""}${Math.round(y.t - x.t - shift)}`).join(" ")}`);
    }
  }
}, 3600000);
