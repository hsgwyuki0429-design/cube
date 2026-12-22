// ライブを Swift の読み（240fps）で回す案を比べる（docs/history.md の「ライブを Swift の 240fps で動かす下調べ」）。本体は変えない。
// 1) スロー撮影の動画から材料を作る: Swift の読みの代わり（精密解析と同じ検出 → 焦点距離を決めた当てはめ。全フレーム）と、今の JS のライブの読み（60 枚/秒）
//   LS_VIDEO=IMG_5667.MOV LS_FOCAL=1102 LS_REF=正解.solve.ref.json LS_OUT=フォルダ/5667 npx vitest run -c vitest.debug.config.ts tests/debug/liveSwift.debug.test.ts --silent=false
//   → 5667.lat（latticeWire の並び）・5667.js.json
// 2) 比べる: LS_SETS="5667:正解.json,書き出し.mp4:正解.json"（LS_DIR からの相対。書き出しなら中の Swift の読みと実機の JS のライブの読みを使う。
//   正解を省けば時間だけ）・LS_LOST=1（外れた区間）・LS_VARIANTS=js,gap15,…（VARIANTS の名前。省けば全部）・LS_OUT_JSON=ファイル（1 行の JSON で足す）
//   LS_APPREF=1: 正解のない書き出しは、アプリの精密解析の答えで代わりに比べる（参考だけ。正解には使わない）
// 物差し: 5ms ごとに、そのとき 3D に出ている状態が、300ms 前〜いまの本当の状態のどれかと同じか（liveReplay と同じ決まり。最初の手の回し始め〜最後の手の
//   回し終わり + 1 秒）。遅らせる案（先 N ms）は、N ms 前の状態を、いままでの読みで決めて出す。許す遅れは同じ 300ms なので、遅らせた分も中に入る
// LS_SEEDS=5: 読みの 3% を乱数で落として N 回通し、平均と幅を見る。LS_DROP=0.3 で落とす割合（外れは 1 回起きると長く続き、読みが少し違うだけで 1 本の数字が何十ポイントも動く）
// 追いつき: 1 フレームの時間（Node）× LS_K（既定 2.5。iPhone の JS の遅さの見込み）を撮った時刻に積んだときの遅れ。物差しの一致には入れていない
import { spawn, spawnSync } from "node:child_process";
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { it } from "vitest";
import { STICKERS, stickerPipelineOf } from "../../src/aruco/design";
import { ARUCO_REFS } from "../../src/aruco/palette";
import { StartDetector } from "../../src/app/startDetect";
import { VIEW, applyMove, inverseMove, statesEqual } from "../../src/cube/model";
import { TrackerEngine } from "../../src/track/engine";
import type { FrameReading } from "../../src/track/observer";
import type { OfflineForward } from "../../src/track/offline";
import { LatticeTracker } from "../../src/track/shape/lattice";
import { type LatFrame, decodeLat, encodeLat } from "../../src/track/shape/latticeWire";
import { NativeLive } from "../../src/track/shape/nativeLive";
import type { LiveStateOptions } from "../../src/track/liveState";
import { type SightFrame, sightFrame } from "../../src/track/sight";
import { slotsPlausible } from "../../src/track/slotCheck";
import type { DecodedMove } from "../../src/track/types";
import { markersOf, orderedSlotJump } from "../../src/vision/arucoFrame";
import { DEFAULT_PIPELINE, frameReading, processFrame } from "../../src/vision/pipeline";
import { REFINE_PIPELINE, type RefineInput, type RefineResult, Refiner } from "../../src/vision/refine";
import { liveEngineOptions } from "./liveReplay.debug.test";
import { loadBundleLive, loadExport, loadNativeReads } from "./lib/recording";

type Reading = FrameReading & { sight?: SightFrame };
const LEAD_MS = 6000; // 最初の手の前から読み始める長さ

it("材料を作る", async () => {
  const file = process.env.LS_VIDEO;
  if (!file) return;
  const ref = JSON.parse(readFileSync(process.env.LS_REF!, "utf8")) as RefineResult;
  const from = ref.moves[0].start - LEAD_MS;
  const to = ref.moves[ref.moves.length - 1].end + 1500;
  const probe = (e: string) => spawnSync("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", e, "-of", "csv=p=0", file], { encoding: "utf8", maxBuffer: 1 << 28 }).stdout.trim();
  const times = probe("packet=pts_time").split("\n").map(Number.parseFloat).sort((a, b) => a - b);
  const [W, H] = [1280, 720];
  const k0 = times.findIndex((t) => t * 1000 >= from);
  const ss = (times[k0 - 1] + times[k0]) / 2;
  const proc = spawn("ffmpeg", ["-v", "error", "-ss", String(ss), "-i", file, "-map", "0:v:0", "-vf", `scale=${W}:${H}`, "-fps_mode", "passthrough", "-f", "rawvideo", "-pix_fmt", "rgba", "-"]);
  const sticker = stickerPipelineOf(STICKERS.arucoDesign);
  const swiftCfg = { ...DEFAULT_PIPELINE, ...REFINE_PIPELINE, ...sticker, arucoThorough: true, arucoRegion: true, arucoDetectOnly: true };
  const jsCfg = { ...sticker, arucoRegion: true, arucoTrack: true, arucoTurn: false, arucoGrid: true, arucoGridTrack: false, arucoSlotJump: "ordered" as const, arucoColorFill: false };
  const cam = { f: Number(process.env.LS_FOCAL), cx: W / 2, cy: H / 2 };
  const tracker = new LatticeTracker({ ...cam });
  const swiftMem = {};
  const jsMem = {};
  const order = {};
  const frames: Parameters<typeof encodeLat>[0] = [];
  const outs: Parameters<typeof encodeLat>[1] = [];
  const js: Reading[] = [];
  let jsT = -Infinity;
  const size = W * H * 4;
  const parts: Buffer[] = [];
  let have = 0;
  let k = k0;
  const one = (data: Uint8ClampedArray, t: number) => {
    const img = { data, width: W, height: H };
    processFrame(null as never, img, t, swiftCfg, swiftMem);
    const markers = (markersOf(swiftMem) ?? []).map((m) => ({ id: m.id, side: m.side, corners: [...m.corners] }));
    frames.push({ t, cam, markers: markers as never, quads: [] });
    outs.push(structuredClone(tracker.step(t, markers as never, [])));
    if (t - jsT < 16) return;
    jsT = t;
    let r = processFrame(null as never, img, t, jsCfg, jsMem);
    if (orderedSlotJump(order, r.faces, t)) r = { ...r, faces: [] };
    js.push({ ...frameReading(t, r), sight: sightFrame(t, r) });
  };
  read: for await (const c of proc.stdout) {
    parts.push(c as Buffer);
    have += (c as Buffer).length;
    if (have < size) continue;
    let buf = Buffer.concat(parts);
    while (buf.length >= size) {
      const t = times[k++] * 1000;
      if (t > to) {
        proc.kill();
        break read;
      }
      one(new Uint8ClampedArray(buf.subarray(0, size)), t);
      buf = buf.subarray(size);
    }
    parts.length = 0;
    parts.push(buf);
    have = buf.length;
  }
  const lat = encodeLat(frames, outs);
  writeFileSync(`${process.env.LS_OUT}.lat`, new Uint8Array(lat.buffer, lat.byteOffset, lat.byteLength));
  writeFileSync(`${process.env.LS_OUT}.js.json`, JSON.stringify(js));
  console.log(`${file}: Swift の代わり ${frames.length} フレーム・JS のライブ ${js.length} フレーム`);
}, 3600000);

// ---- 比べる ----
interface Variant {
  kind: "live" | "forward"; // live = 今のライブの追跡・forward = 精密解析の前向きの探索（全フレーム）
  js?: number; // JS のライブの読みを、この間隔（ms）以上あけて使う（0 = そのまま）
  gap?: number; // Swift の読みの間引き（ms。0 = 全部）
  turn?: boolean; // 当てはめが層の回転を見ているフレームも使う
  noquads?: boolean; // マーカーの四隅を読みに入れない（下調べを始めたときの本体の ?nativelive=1 と同じ: 向きが付かず、開始の判定とソルブ中の推定が働かない）
  old?: boolean; // ソルブ中の推定（liveState）に切り替えず、今までの追跡（デコーダ）のまま
  pieces?: Partial<LiveStateOptions>; // ソルブ中の推定の設定
  prior?: boolean; // 手順の知識（精密解析の既定）を使う
}
export const VARIANTS: Record<string, Variant> = {
  js: { kind: "live", js: 0 },
  js32: { kind: "live", js: 30 },
  gap15: { kind: "live", gap: 15 }, // 今の ?nativelive=1
  gap15noquads: { kind: "live", gap: 15, noquads: true },
  gap15turn: { kind: "live", gap: 15, turn: true },
  gap8: { kind: "live", gap: 8 },
  gap0: { kind: "live", gap: 0 },
  gap0turn: { kind: "live", gap: 0, turn: true },
  jsold: { kind: "live", js: 0, old: true },
  js32old: { kind: "live", js: 30, old: true },
  gap15old: { kind: "live", gap: 15, old: true },
  gap0old: { kind: "live", gap: 0, old: true },
  gap0turnold: { kind: "live", gap: 0, turn: true, old: true },
  gap0fix12: { kind: "live", gap: 0, pieces: { fixRun: 12 } }, // 置き直しに要る枚数を 240fps の 50ms 分に（既定 3 枚は 60fps の 50ms）
  gap0fix0: { kind: "live", gap: 0, pieces: { fixRun: 0 } },
  gap8fix6: { kind: "live", gap: 8, pieces: { fixRun: 6 } },
  gap0turnfix12: { kind: "live", gap: 0, turn: true, pieces: { fixRun: 12 } },
  fwd: { kind: "forward" },
  fwdprior: { kind: "forward", prior: true },
};
const DELAYS = [0, 100, 200, 250];
const LAG = 300;

// 手順 moves（この状態までの手。at 番目より前は、作り変えの前なので戻さない）のうち until より後に見た手を戻した状態
function rewind(state: Uint8Array, moves: DecodedMove[], at: number, until: number): Uint8Array {
  let s: Uint8Array = Uint8Array.from(state);
  for (let i = moves.length - 1; i >= at && moves[i].t > until; i--) s = applyMove(s, inverseMove(moves[i].move));
  return s;
}

interface Runner {
  push(i: number): boolean; // 読み i を入れる（使わなければ false）
  switched?(): number | null; // 開始と決めてソルブ中の推定に切り替えた時刻（ms）
  shown(delay: number, now: number): { state: Uint8Array; orient: number };
}

it("比べる", () => {
  const sets = (process.env.LS_SETS ?? "").split(",").filter(Boolean);
  const dir = process.env.LS_DIR ?? ".";
  const K = Number(process.env.LS_K ?? 2.5);
  const names = (process.env.LS_VARIANTS ?? Object.keys(VARIANTS).join(",")).split(",");
  for (const set of sets) {
    const [src, rf] = set.split(":");
    const exp = /\.mp4$/.test(src);
    const path = `${dir}/${src}`;
    let lat: LatFrame[];
    let js: Reading[];
    let ref: RefineResult | null = rf ? JSON.parse(readFileSync(rf.startsWith("/") ? rf : `${dir}/${rf}`, "utf8")) : null;
    let start: Uint8Array;
    let range: [number, number];
    if (exp) {
      const meta = loadExport(path)! as unknown as { nativeReads: { offsetMs: number }; analysis: { input: { state: number[] }; result: RefineResult } };
      lat = decodeLat(loadNativeReads(path)!, meta.nativeReads.offsetMs);
      const log = loadBundleLive(path)!;
      js = (log.log.segments as { readings: Reading[] }[]).flatMap((s) => s.readings).map((r) => ((r as { dropped?: boolean }).dropped ? { ...r, faces: [] } : r));
      if (!ref && process.env.LS_APPREF === "1") ref = meta.analysis.result;
      start = Uint8Array.from(ref?.startState ?? meta.analysis.input.state);
      // 正解がなければ、範囲（時間を測る所）だけアプリの答えから
      const mv = (ref ?? meta.analysis.result).moves;
      range = [mv[0].start, mv[mv.length - 1].end];
    } else {
      const b = readFileSync(`${path}.lat`);
      lat = decodeLat(new Float64Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength)));
      js = existsSync(`${path}.js.json`) ? JSON.parse(readFileSync(`${path}.js.json`, "utf8")) : [];
      if (!ref) throw new Error("正解が要る");
      start = Uint8Array.from(ref.startState!);
      range = [ref.moves[0].start, ref.moves[ref.moves.length - 1].end];
    }
    const [s0, s1] = [range[0], range[1] + 1000];
    const inRange = (t: number) => t >= s0 - LEAD_MS && t <= s1;
    lat = lat.filter((f) => inRange(f.t));
    js = js.filter((r) => inRange(r.t));
    // 本当の状態の並び
    const S: Uint8Array[] = [start];
    for (const m of ref?.moves ?? []) S.push(applyMove(S[S.length - 1], m.move));
    const truthAt = (t: number): number[] => {
      const out: number[] = [];
      const ms = ref!.moves;
      for (let j = 0; j <= ms.length; j++) {
        if (j > 0 && ms[j - 1].start > t) break;
        if (j === ms.length || ms[j].end > t - LAG) out.push(j);
      }
      return out;
    };
    const seeds = Number(process.env.LS_SEEDS ?? 0);
    const [lat0, js0] = [lat, js];
    for (const name of names) for (let seed = 0; seed < Math.max(1, seeds); seed++) {
      // seed 0 は落とさない
      let x = seed * 7919 + 1;
      const keep = () => !seed || (x = (x * 48271) % 2147483647) / 2147483647 >= Number(process.env.LS_DROP ?? 0.03);
      lat = lat0.filter(keep);
      js = js0.filter(keep);
      const v = VARIANTS[name];
      const useJs = v.js !== undefined;
      const times = useJs ? js.map((r) => r.t) : lat.map((f) => f.t);
      if (!times.length) continue;
      const run = v.kind === "forward" ? forwardRunner(lat, start, v, s0) : liveRunner(useJs ? js : null, lat, start, v);
      const D = v.kind === "live" && useJs ? [0, 200] : DELAYS;
      // late: 遅らせた分も許したとき（N ms 前の 300ms 前〜N ms 前の状態と比べる）。先を見て中身が正しくなったかを、遅れと分けて見る
      const acc = D.map(() => ({ same: 0, seen: 0, late: 0, n: 0, run: 0, worst: 0, lost: [] as [number, number][] }));
      const ms: number[] = [];
      let used = 0;
      let usedIn = 0;
      let lag = -Infinity; // LS_SEEDS=5: 読みの 3% を乱数で落として N 回通し、平均と幅を見る。LS_DROP=0.3 で落とす割合（外れは 1 回起きると長く続き、読みが少し違うだけで 1 本の数字が何十ポイントも動く）
// 追いつき: 処理し終わる時刻
      const lags: number[] = [];
      let i = 0;
      for (let T = times[0]; T <= s1; T += 5) {
        for (; i < times.length && times[i] <= T; i++) {
          const a = performance.now();
          const ok = run.push(i);
          const spent = performance.now() - a;
          if (ok) used++;
          lag = Math.max(lag, times[i]) + spent * K;
          if (times[i] < s0) continue;
          if (ok) usedIn++;
          ms.push(spent);
          lags.push(lag - times[i]);
        }
        if (T < s0 || !ref) continue;
        const cand = truthAt(T);
        D.forEach((d, k) => {
          const { state, orient } = run.shown(d, T);
          const x = acc[k];
          x.n++;
          const same = cand.some((j) => statesEqual(S[j], state));
          if (same) x.same++;
          if (same || cand.some((j) => sameSeen(S[j], state, orient))) x.seen++;
          if (d ? truthAt(T - d).some((j) => statesEqual(S[j], state)) : same) x.late++;
          if (same && x.run >= 500) x.lost.push([T - x.run, T]);
          x.run = same ? 0 : x.run + 5;
          x.worst = Math.max(x.worst, x.run);
        });
      }
      const q = (a: number[], p: number) => a.slice().sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor(p * a.length))];
      const pct = (a: number, b: number) => +((100 * a) / Math.max(1, b)).toFixed(1);
      const row = {
        set: src,
        name,
        seed,
        perSec: +((usedIn * 1000) / (s1 - s0)).toFixed(0),
        match: Object.fromEntries(D.map((d, k) => [d, pct(acc[k].same, acc[k].n)])),
        late: Object.fromEntries(D.map((d, k) => [d, pct(acc[k].late, acc[k].n)])),
        seen: Object.fromEntries(D.map((d, k) => [d, pct(acc[k].seen, acc[k].n)])),
        worst: Object.fromEntries(D.map((d, k) => [d, +(acc[k].worst / 1000).toFixed(2)])),
        switched: run.switched?.() ?? null,
        ms: { mean: +(ms.reduce((a, b) => a + b, 0) / ms.length).toFixed(2), p99: +q(ms, 0.99).toFixed(1), max: +Math.max(...ms).toFixed(1) },
        lag: { p99: +q(lags, 0.99).toFixed(0), max: +Math.max(...lags).toFixed(0), over300: pct(lags.filter((x) => x > 300).length, lags.length) },
      };
      if (acc[0].run >= 500) acc[0].lost.push([s1 - acc[0].run, s1]);
      console.log(JSON.stringify(row));
      if (process.env.LS_LOST) console.log(`  外れ 0.5 秒以上: ${acc[0].lost.map(([a, b]) => `${(a / 1000).toFixed(2)}〜${(b / 1000).toFixed(2)}`).join("・")}`);
      if (process.env.LS_OUT_JSON) appendFileSync(process.env.LS_OUT_JSON, `${JSON.stringify(row)}\n`);
    }
  }
}, 3600000);

const SEEN_SLOTS = [2, 0, 1]; // 手前の 3 面
function sameSeen(a: Uint8Array, b: Uint8Array, o: number): boolean {
  for (const slot of SEEN_SLOTS) for (let c = 0; c < 9; c++) if (a[VIEW[(o * 6 + slot) * 9 + c]] !== b[VIEW[(o * 6 + slot) * 9 + c]]) return false;
  return true;
}

// 今のライブの追跡（vision.worker.ts の track と同じ通し方。開始の判定でソルブ中の推定に切り替える: liveReplay と同じ）
function liveRunner(js: Reading[] | null, lat: LatFrame[], start: Uint8Array, v: Variant): Runner {
  const engine = new TrackerEngine(start, ARUCO_REFS, liveEngineOptions());
  engine.setOptions({ pieces: false });
  const starter = new StartDetector();
  const order = {};
  const native = new NativeLive(v.gap ?? 15, false, !v.turn);
  let switched = 0;
  let last = -Infinity;
  const track = (r0: FrameReading, sight: SightFrame | undefined) => {
    const r = sight && r0.faces.length && !slotsPlausible(sight) ? { ...r0, faces: [] } : r0;
    if (!switched) starter.frame(r.t, sight, start);
    const u = engine.push(r, sight);
    if (!v.old && !switched && u && starter.push(u, 0, r.t) !== null) {
      engine.setOptions({ pieces: v.pieces ?? {} });
      switched = Math.round(r.t);
    }
  };
  return {
    switched: () => switched || null,
    push(i) {
      if (js) {
        const r = js[i];
        if (r.t - last < (v.js ?? 0)) return false;
        last = r.t;
        track(r, r.sight?.faces.length ? r.sight : undefined);
        return true;
      }
      const got = native.read([lat[i]]);
      for (const f of got) {
        const r0 = v.noquads ? { ...f.result, quads: [] } : f.result;
        const res = orderedSlotJump(order, r0.faces, f.t) ? { ...r0, faces: [] } : r0;
        const r = frameReading(f.t, res);
        track(r, r.faces.length ? sightFrame(f.t, res) : undefined);
      }
      return got.length > 0;
    },
    shown(delay, now) {
      const live = engine.live;
      const best = engine.decoder.best();
      const state = Uint8Array.from(live ? live.display() : (engine.view?.state ?? best.state));
      const orient = live ? live.orient : (engine.view?.orient ?? best.orient);
      if (!delay || (!live && engine.view)) return { state, orient };
      const base = live ? live.best().base : engine.base;
      return { state: rewind(state, live ? live.moves() : engine.decoder.bestMoves(), base?.at ?? 0, now - delay), orient };
    },
  };
}

// 精密解析の前向きの探索（Refiner.fromNative → OfflineForward）をそのままライブに使う形。インスペクションは本体と同じ 60ms に 1 枚
function forwardRunner(lat: LatFrame[], start: Uint8Array, v: Variant, s0: number): Runner {
  const input: RefineInput = {
    state: Array.from(start),
    refs: ARUCO_REFS,
    from: -Infinity,
    to: Infinity,
    lattice: "only",
    native: true,
    latticeQuads: false,
    engine: v.prior ? {} : { decoder: { priorWeight: 0 } },
  };
  const refiner = new Refiner(null as never, input);
  const fwd = (refiner as unknown as { forward: OfflineForward }).forward.fwd;
  let last = -Infinity;
  return {
    push(i) {
      const f = lat[i];
      if (f.t < s0 - 300 && f.t - last < 60) return false;
      last = f.t;
      refiner.fromNative(f.t, f.markers, f.out, f.cam.cx * 2, f.cam.cy * 2, f.cam.f);
      return true;
    },
    shown(delay, now) {
      const b = fwd.best();
      return { state: delay ? rewind(Uint8Array.from(b.state), fwd.bestMoves(), 0, now - delay) : Uint8Array.from(b.state), orient: b.orient };
    },
  };
}
