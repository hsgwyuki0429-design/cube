// ライブを Swift の読み（240fps）で回す案を比べる（docs/history.md の「ライブを Swift の 240fps で動かす下調べ」）。本体は変えない。
// 1) スロー撮影の動画から材料を作る: Swift の読みの代わり（精密解析と同じ検出 → 焦点距離を決めた当てはめ。全フレーム）と、今の JS のライブの読み（60 枚/秒）
//   LS_VIDEO=IMG_5667.MOV LS_FOCAL=1102 LS_REF=正解.solve.ref.json LS_OUT=フォルダ/5667 npx vitest run -c vitest.debug.config.ts tests/debug/liveSwift.debug.test.ts --silent=false
//   → 5667.lat（latticeWire の並び）・5667.js.json
// 2) 比べる: LS_SETS="5667:正解.json,書き出し.mp4:正解.json"（LS_DIR からの相対。書き出しなら中の Swift の読みと実機の JS のライブの読みを使う。
//   正解を省けば時間だけ）・LS_LOST=1（外れた区間）・LS_VARIANTS=js,gap15,…（VARIANTS の名前。省けば全部）・LS_OUT_JSON=ファイル（1 行の JSON で足す）
//   正解がスマートキューブのもの（cubeT つき）なら、手の時刻はキューブが知らせた時刻 ± 60ms にする。LS_SPANS=1: 合わない所を並べる（2 = 前後の手も）
//   LS_APPREF=1: 正解のない書き出しは、アプリの精密解析の答えで代わりに比べる（参考だけ。正解には使わない）
// 物差し: 5ms ごとに、そのとき 3D に出ている状態が、300ms 前〜いまの本当の状態のどれかと同じか（liveReplay と同じ決まり。最初の手の回し始め〜最後の手の
//   回し終わり + 1 秒）。遅らせる案（先 N ms）は、N ms 前の状態を、いままでの読みで決めて出す。許す遅れは同じ 300ms なので、遅らせた分も中に入る
// LS_REFIT=swift: 今の Swift の当てはめでやり直してから比べる
// LS_READS=フォルダ: 書き出しと同じ名前の .lat を、入っている読みの代わりに使う（動画から読み直したとき）
// LS_THIN=4: 読みを 4 枚に 1 枚に（カメラを 60fps で回したとき。LS_REFIT=swift と一緒に）
// LS_LOSE=v9: 速く動くマーカーほど消す（小さいシールの見込み。lib/lose.ts。LS_REFIT=swift と一緒に）
// LS_SEEDS=5: 読みの 3% を乱数で落として N 回通し、平均と幅を見る。LS_DROP=0.3 で落とす割合（外れは 1 回起きると長く続き、読みが少し違うだけで 1 本の数字が何十ポイントも動く）
// LS_SHOW=0,100,300,500: 決まった遅れ（ms）でずっと流す形（対戦の相手側に出すライブ 3D）。状態が合う時間・回して見せた手・飛んだ回数
// LS_DUMP=フォルダ（変種 blend だけ）: 前向き・多数決の途中を書き出す（見せ方だけを比べる livePace.debug.test.ts の材料）
// 追いつき: 1 フレームの時間（Node）× LS_K（既定 2.5。iPhone の JS の遅さの見込み）を撮った時刻に積んだときの遅れ。物差しの一致には入れていない
import { spawn, spawnSync } from "node:child_process";
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { basename } from "node:path";
import { serialize } from "node:v8";
import { it } from "vitest";
import { STICKERS, stickerPipelineOf } from "../../src/aruco/design";
import { ARUCO_REFS } from "../../src/aruco/palette";
import { StartDetector } from "../../src/app/startDetect";
import { MOVE_NAMES, NORMAL, ORIENTATIONS, VIEW, apply, applyMove, faceOfNormal, inverseMove, statesEqual } from "../../src/cube/model";
import { stickerIds } from "../../src/cube/stickers";
import { TrackerEngine } from "../../src/track/engine";
import { ARUCO_OBSERVER, type FrameReading } from "../../src/track/observer";
import type { OfflineForward } from "../../src/track/offline";
import { LatticeTracker, SWIFT_LATTICE } from "../../src/track/shape/lattice";
import { type LatFrame, decodeLat, encodeLat } from "../../src/track/shape/latticeWire";
import { NativeLive, type NativeLiveFrame } from "../../src/track/shape/nativeLive";
import type { LayerHint, LiveStateOptions } from "../../src/track/liveState";
import { type SightFrame, sightFrame } from "../../src/track/sight";
import { slotsPlausible } from "../../src/track/slotCheck";
import type { DecodedMove } from "../../src/track/types";
import { DEFAULT_BLEND, LiveBlend } from "../../src/ui/liveBlend";
import { DelayLine, pathTo } from "../../src/ui/liveDelay";
import { markersOf, orderedSlotJump } from "../../src/vision/arucoFrame";
import { DEFAULT_PIPELINE, frameReading, processFrame } from "../../src/vision/pipeline";
import { REFINE_PIPELINE, type ForwardShow, type RefineInput, type RefineResult, Refiner } from "../../src/vision/refine";
import { liveEngineOptions } from "./liveReplay.debug.test";
import { lose } from "./lib/lose";
import { byCubeTime } from "./lib/quarters";
import { loadBundleLive, loadExport, loadNativeReads } from "./lib/recording";

type Reading = FrameReading & { sight?: SightFrame };
const LEAD_MS = Number(process.env.LS_LEAD ?? 6000); // 最初の手の前から読み始める長さ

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
  team?: ("s" | "t" | "h")[];
  posted?: boolean; // 3D が変わるのは、間引いて残ったフレームのときだけ（本体が画面に送るのと同じ）
  app?: boolean; // 本体の ?nativelive=team と同じ通し方（始まるまでは 1 本。src/track/liveTeam.ts）
  reseedMs?: number; // 多数と違うのがこれだけ続いたら合わせ直す（既定 150）
  vote?: number;
  oracle?: number;
  hint?: boolean; // 当てはめが見た層の回転（全フレーム）を渡す
  pieces?: Partial<LiveStateOptions>; // ソルブ中の推定の設定
  blend?: boolean;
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
  gap15w: { kind: "live", gap: 15, pieces: { keepBits: 24, maxHyps: 150 } },
  gap15h: { kind: "live", gap: 15, hint: true, pieces: { hintBits: 12 } }, // 当てはめが見た層の回転を手がかりに
  gap15h20: { kind: "live", gap: 15, hint: true, pieces: { hintBits: 20 } },
  gap15h6: { kind: "live", gap: 15, hint: true, pieces: { hintBits: 6 } },
  gap15turnh: { kind: "live", gap: 15, turn: true, hint: true, pieces: { hintBits: 12 } },
  gap0h: { kind: "live", gap: 0, hint: true, pieces: { hintBits: 12 } },
  gap0turnh: { kind: "live", gap: 0, turn: true, hint: true, pieces: { hintBits: 12 } },
  // 前後 W ms の全フレームの多数決で、同じマスに同じ ID が続かない読みを捨てる（W ms 遅れる）
  gap15m12: { kind: "live", gap: 15, vote: 12 },
  gap15m25: { kind: "live", gap: 15, vote: 25 },
  gap15turnm12: { kind: "live", gap: 15, turn: true, vote: 12 },
  gap15turnm25: { kind: "live", gap: 15, turn: true, vote: 25 },
  gap8turnm25: { kind: "live", gap: 8, turn: true, vote: 25 },
  gap0turnm25: { kind: "live", gap: 0, turn: true, vote: 25 },
  // 層の手がかりが正解と同じだったときの上限（回し終わりの 20ms 後に届く。oracle = 届く割合）
  gap15o100: { kind: "live", gap: 15, oracle: 1, pieces: { hintBits: 12 } },
  gap15o75: { kind: "live", gap: 15, oracle: 0.75, pieces: { hintBits: 12 } },
  gap15turno75: { kind: "live", gap: 15, turn: true, oracle: 0.75, pieces: { hintBits: 12 } },
  // 全フレームを N 本の追跡に 1 枚ずつ順番に配り（1 本は 60 枚/秒ほど）、いちばん多い状態を出す。多数と違うままの追跡は多数の仮説に合わせ直す
  team4: { kind: "live", gap: 0, team: ["s", "s", "s", "s"] },
  team4nofix: { kind: "live", gap: 0, team: ["s", "s", "s", "s"], reseedMs: Infinity },
  team8: { kind: "live", gap: 0, team: ["s", "s", "s", "s", "t", "t", "t", "t"] }, // s = 回っていないフレームだけ・t = 回っているフレームも
  team4t: { kind: "live", gap: 0, team: ["t", "t", "t", "t"] },
  team8h: { kind: "live", gap: 0, team: ["s", "s", "s", "s", "h", "h", "h", "h"] }, // h = 層の手がかり（6 ビット）も
  team12: { kind: "live", gap: 0, team: ["s", "s", "s", "s", "t", "t", "t", "t", "h", "h", "h", "h"] },
  app8p: { kind: "live", gap: 15, app: true, posted: true },
  app8: { kind: "live", gap: 15, app: true }, // 本体の ?nativelive=team
  fwd: { kind: "forward" },
  fwdprior: { kind: "forward", prior: true },
  // 前向きを出し、見失ったときだけ 8 本の多数決（src/ui/liveBlend.ts）。遅れて流す形（LS_SHOW）だけを見る。LS_FWDLAG = 前向きが届く遅れ（ms）
  blend: { kind: "live", gap: 15, app: true, blend: true },
};
const DELAYS = [0, 100, 200, 250];
const LAG = 300;
// LS_SHOW=300,500,1000,2000: 決まった遅れでずっと流す形（相手側のライブ 3D）も測る
const FWD_LAG = Number(process.env.LS_FWDLAG ?? 0);
const SHOW = (process.env.LS_SHOW ?? "").split(",").filter(Boolean).map(Number);

// 手順 moves（この状態までの手。at 番目より前は、作り変えの前なので戻さない）のうち until より後に見た手を戻した状態
function rewind(state: Uint8Array, moves: DecodedMove[], at: number, until: number): Uint8Array {
  let s: Uint8Array = Uint8Array.from(state);
  for (let i = moves.length - 1; i >= at && moves[i].t > until; i--) s = applyMove(s, inverseMove(moves[i].move));
  return s;
}

interface Runner {
  push(i: number): boolean; // 読み i を入れる（使わなければ false）
  engine?: TrackerEngine;
  see?(i: number): void; // 使わないフレームの、層の回し終わりだけ見る
  moves?(): DecodedMove[];
  forward?(): ForwardShow | null; // 前向きの途中（本体の stream-forward と同じもの）
  final?(): { move: number }[]; // 前後からつないだ最後の答え（前向きの変種だけ。通し方が本体と同じかの確かめ）
  base?(): number; // 手順のつながらない所の番号
  note?(): string;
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
    if (ref) ref = { ...ref, moves: byCubeTime(ref.moves) };
    let start: Uint8Array;
    let range: [number, number];
    if (exp) {
      const meta = loadExport(path)! as unknown as { nativeReads: { offsetMs: number }; analysis: { input: { state: number[] }; result: RefineResult } };
      // LS_READS: 書き出しに入った読みの代わりに使う（cubeBench の CB_READS と同じ）
      const other = process.env.LS_READS ? readFileSync(`${process.env.LS_READS}/${path.split("/").pop()!.replace(/\.mp4$/, "")}.lat`) : null;
      lat = decodeLat(other ? new Float64Array(new Uint8Array(other).buffer) : loadNativeReads(path)!, meta.nativeReads.offsetMs);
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
    // LS_THIN=4: 読みを N 枚に 1 枚にする（カメラを遅く回したとき。LS_REFIT と一緒に）
    const thin = Number(process.env.LS_THIN ?? 1);
    if (thin > 1) lat = lat.filter((_, i) => i % thin === 0);
    // LS_LOSE=v9: マーカーを消す（小さいシールの見込み。lib/lose.ts。v9 = 1/4 のシールくらい・v1000 = 消さない。LS_REFIT=swift と一緒に）
    if (process.env.LS_LOSE) lat = lose(lat, process.env.LS_LOSE, Number(process.env.LS_LOSE_SEED ?? 7));
    // LS_REFIT=swift: 今の Swift の当てはめ（SWIFT_LATTICE）で全フレームをやり直す（材料は撮ったときの版の当てはめ）
    if (process.env.LS_REFIT) {
      let tr: LatticeTracker | null = null;
      for (const f of lat) {
        if (!tr || tr.cam.f !== f.cam.f || tr.cam.cx !== f.cam.cx) tr = new LatticeTracker({ ...f.cam }, process.env.LS_REFIT === "swift" ? SWIFT_LATTICE : {});
        f.out = structuredClone(tr.step(f.t, f.markers, []));
      }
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
    // 状態 x が、t の 300ms 前〜t の本当の状態のどれかか。同じ軸の 2 面（R と L'・中層回し）はほぼ同時に回り、どちらが先かは見た目で決まらないので、
    // どちらが先でもよい（それぞれの手が、回し始めの後・回し終わり + 300ms の前なら、入っていてもいなくてもよい）
    const okAt = (t: number, x: Uint8Array): boolean => {
      const ms = ref!.moves;
      const cand = truthAt(t);
      if (cand.some((j) => statesEqual(S[j], x))) return true;
      const [a, b] = [cand[0], cand[cand.length - 1]];
      const free = ms.slice(a, b);
      const faceOf = (m: { move: number }) => Math.floor(m.move / 3);
      const walk = (k: number, s: Uint8Array, skipped: number[]): boolean => {
        if (statesEqual(s, x)) return true;
        if (k === free.length) return false;
        const f = faceOf(free[k]);
        // 飛ばした手と同じ面か、違う軸の手は、飛ばした手より先に回せない
        if (skipped.every((g) => g !== f && g % 3 === f % 3) && walk(k + 1, applyMove(s, free[k].move), skipped)) return true;
        return walk(k + 1, s, [...skipped, f]);
      };
      return a !== undefined && walk(0, S[a], []);
    };
    // 合わないとき、その状態が本当にあった一番近い時刻との差（ms。正 = 早く出した・負 = 遅れて出した。2 秒より離れていれば null = 違う状態）
    const whenOf = (x: Uint8Array, t: number): number | null => {
      let best: number | null = null;
      const ms = ref!.moves;
      for (let j = 0; j <= ms.length; j++) {
        if (!statesEqual(S[j], x)) continue;
        const from = j ? ms[j - 1].start : Number.NEGATIVE_INFINITY;
        const d = from > t ? from - t : (j < ms.length ? ms[j].end : t) - t;
        if (Math.abs(d) < Math.abs(best ?? 2000)) best = d;
      }
      return best;
    };
    const seeds = Number(process.env.LS_SEEDS ?? 0);
    const [lat0, js0] = [lat, js];
    const dumped: { fwd: ForwardShow[]; team: unknown[]; truth: unknown; start: number[]; s0: number; s1: number } = { fwd: [], team: [], truth: ref?.moves, start: Array.from(start), s0, s1 };
    const latAll = lat;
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
      const run = v.kind === "forward" ? forwardRunner(lat, start, v, s0) : v.team ? teamRunner(lat, start, v) : liveRunner(useJs ? js : null, lat, start, v, ref);
      const D = v.kind === "live" && useJs ? [0, 200] : DELAYS;
      // late: 遅らせた分も許したとき（N ms 前の 300ms 前〜N ms 前の状態と比べる）。先を見て中身が正しくなったかを、遅れと分けて見る
      const acc = D.map(() => ({ same: 0, seen: 0, late: 0, n: 0, run: 0, worst: 0, lost: [] as [number, number][] }));
      const ms: number[] = [];
      const hist: { move: number; at: number }[] = [];
      const redo = { n: 0, moves: 0, late: 0 };
      let lastBase = 0;
      const firstAt = new Map<number, number>();
      const shows = SHOW.map((d) => new DelayedShow(d, start));
      const line = new DelayLine(start);
      const blend = v.blend ? { b: new LiveBlend(start, Math.max(...SHOW), { ...DEFAULT_BLEND, ...JSON.parse(process.env.LS_BLEND ?? "{}") }), run: forwardRunner(lat, start, { kind: "forward", prior: true }, s0), wait: [] as ForwardShow[], lostMs: 0, why: {} as Record<string, number> } : null;
      let used = 0;
      let usedIn = 0;
      let lag = -Infinity; // LS_SEEDS=5: 読みの 3% を乱数で落として N 回通し、平均と幅を見る。LS_DROP=0.3 で落とす割合（外れは 1 回起きると長く続き、読みが少し違うだけで 1 本の数字が何十ポイントも動く）
// 追いつき: 処理し終わる時刻
      const lags: number[] = [];
      let i = 0;
      // 読みは s1 まで。遅れて流す形だけ、その分だけ後まで進める
      for (let T = times[0]; T <= s1 + Math.max(0, ...SHOW); T += 5) {
        for (; i < times.length && times[i] <= T; i++) {
          const a = performance.now();
          const ok = run.push(i);
          if (blend) {
            blend.run.push(i);
            const f = blend.run.forward!();
            if (f) blend.wait.push(f);
            if (f && process.env.LS_DUMP) dumped.fwd.push(f);
          }
          const spent = performance.now() - a;
          if (ok) used++;
          lag = Math.max(lag, times[i]) + spent * K;
          if (times[i] < s0) continue;
          if (ok) usedIn++;
          ms.push(spent);
          lags.push(lag - times[i]);
        }
        if (SHOW.length && ref) {
          // 本体と同じ流し方（src/ui/liveDelay.ts）。手順の始まりの状態は、ソルブ中の推定・追跡のどちらも base か始まりの状態
          const live = run.engine?.live;
          while (blend?.wait.length && blend.wait[0].t + FWD_LAG <= T) blend.b.pushForward(blend.wait.shift()!, Array.from(start));
          if (blend?.b.lost && T <= s1) blend.lostMs += 5;
          (blend?.b ?? line).push({ moves: run.moves?.() ?? [], base: (live ? live.best().base : run.engine?.base) ?? null, view: (live ? null : run.engine?.view) ?? null }, T, Math.max(...SHOW));
          if (process.env.LS_DUMP) dumped.team.push({ T, moves: (run.moves?.() ?? []).map((m) => ({ move: m.move, t: m.t })), base: (live ? live.best().base : run.engine?.base) ?? null, view: (live ? null : run.engine?.view) ?? null });
          for (const sh of shows) {
            const t = T - sh.delay;
            if (t < s0 - 100 || t > s1) continue;
            const x = (blend?.b ?? line).at(t);
            if (blend && t >= s0) {
              // 内訳: 出している側（前向き・多数決）× 前向きは合っているか × 多数決は合っているか
              const b = blend.b as unknown as { fwd: DelayLine; live: DelayLine; reach: number; lost: boolean };
              const k = `${!b.lost && b.reach + 40 >= t ? "f" : "t"}${+okAt(t, b.fwd.at(t))}${+okAt(t, b.live.at(t))}`;
              blend.why[k] = (blend.why[k] ?? 0) + 5;
            }
            sh.push(t, x, t >= s0 ? okAt(t, x) : null, () => whenOf(x, t));
          }
        }
        if (T < s0 || T > s1 || !ref) continue;
        const cand = truthAt(T);
        // 出した手順の書き換え: 前に出した手が消えた・違う手になった・手順がつながらなくなった回数と、消えた手の数。
        // 書き換えのうち、出してから 0.3 秒より後に変わったもの（late）
        const mv = run.moves?.() ?? [];
        const bs = run.base?.() ?? 0;
        let keep = 0;
        while (keep < hist.length && keep < mv.length && hist[keep].move === mv[keep].move) keep++;
        if (keep < hist.length || bs !== lastBase) {
          redo.n++;
          redo.moves += hist.length - keep;
          if (hist.slice(keep).some((h) => T - h.at > 300)) redo.late++;
        }
        hist.length = keep;
        for (let k = keep; k < mv.length; k++) hist.push({ move: mv[k].move, at: T });
        lastBase = bs;
        // 本当の手が回し終わってから、その後の状態が出るまで（その状態のうちに出たものだけ）
        const now = run.shown(0, T).state;
        for (const j of cand) if (j > 0 && !firstAt.has(j) && statesEqual(S[j], now)) firstAt.set(j, T - ref.moves[j - 1].end);
        D.forEach((d, k) => {
          const { state, orient } = run.shown(d, T);
          const x = acc[k];
          x.n++;
          const same = okAt(T, state);
          if (same) x.same++;
          if (same || cand.some((j) => sameSeen(S[j], state, orient))) x.seen++;
          if (d ? okAt(T - d, state) : same) x.late++;
          if (!d && !same && x.run === 300 && process.env.LS_TRACE) {
            const near = (t: number) => t > T - 700 && t < T + 50;
            const tm = ref!.moves.filter((m) => near(m.end) || near(m.start)).map((m) => `${MOVE_NAMES[m.move]}@${m.start.toFixed(0)}-${m.end.toFixed(0)}`);
            console.log(`DBG ${name} ${src} ${T.toFixed(0)} 本当 ${tm.join(" ")} | 追跡 ${run.moves?.().filter((m) => near(m.t)).map((m) => `${MOVE_NAMES[m.move]}${m.inferred ? "?" : ""}@${m.t.toFixed(0)}`).join(" ")} | ${run.note?.() ?? ""} | 当てはめ ${latAll.filter((f) => near(f.t) && f.out.ended).map((f) => `${f.out.ended!.axis}/${f.out.ended!.layer}/${f.out.ended!.quarters}@${f.out.ended!.start.toFixed(0)}-${f.t.toFixed(0)}`).join(" ")}`);
          }
          if (same && x.run >= 500) x.lost.push([T - x.run, T]);
          x.run = same ? 0 : x.run + 5;
          x.worst = Math.max(x.worst, x.run);
        });
      }
      if (process.env.LS_DUMP) writeFileSync(`${process.env.LS_DUMP}/${basename(src).replace(/^cubevision-|-std.*|\.mp4/g, "")}.v8`, serialize(dumped));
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
        redo,
        ...(blend ? { blend: { switches: blend.b.switches, lostMs: blend.lostMs, why: blend.why } } : {}),
        // 状態が出るまでの遅れ（計算の遅れは含まない）と、出なかった状態の割合
        delay: firstAt.size ? { p50: q([...firstAt.values()], 0.5), p90: q([...firstAt.values()], 0.9), missed: pct(S.length - 1 - firstAt.size, S.length - 1) } : null,
        // 最後の手を回し終わって 1 秒後: 手順のうち正解と並びの合う手（最長の共通の並び）・揃った状態か・計算の遅れ
        end: ref ? { moves: hist.length, truth: ref.moves.length, same: lcs(hist.map((h) => h.move), ref.moves.map((m) => m.move)), solved: statesEqual(run.shown(0, s1).state, S[S.length - 1]), lag: +lags[lags.length - 1].toFixed(0) } : null,
        final: ref && run.final ? matchMoves(run.final().map((m) => ({ move: m.move, t: 0 })), ref.moves.map((m) => ({ move: m.move, t: 0 })), 1) : null,
        show: ref ? Object.fromEntries(shows.map((x) => [x.delay, x.result(ref!)])) : null,
        ms: { mean: +(ms.reduce((a, b) => a + b, 0) / ms.length).toFixed(2), p99: +q(ms, 0.99).toFixed(1), max: +Math.max(...ms).toFixed(1) },
        lag: { p99: +q(lags, 0.99).toFixed(0), max: +Math.max(...lags).toFixed(0), over300: pct(lags.filter((x) => x > 300).length, lags.length) },
      };
      if (acc[0].run >= 500) acc[0].lost.push([s1 - acc[0].run, s1]);
      console.log(JSON.stringify(row));
      if (process.env.LS_TRACE && v.hint) console.log(`DBG 層の手がかり ${src} ${name} 当たり ${hintStat.ok}/${hintStat.n}（本当の手 ${ref!.moves.length}）外れ ${hintStat.bad.join(" ")}`);
      Object.assign(hintStat, { n: 0, ok: 0, bad: [] });
      if (process.env.LS_LOST) console.log(`  外れ 0.5 秒以上: ${acc[0].lost.map(([a, b]) => `${(a / 1000).toFixed(2)}〜${(b / 1000).toFixed(2)}`).join("・")}`);
      if (process.env.LS_OUT_JSON) appendFileSync(process.env.LS_OUT_JSON, `${JSON.stringify(row)}\n`);
    }
  }
}, 3600000);

// 決まった遅れで流す 3D。状態の変わり目を「回して見せられる（2 手まで）」と「飛ぶ（作り変え）」に分ける
class DelayedShow {
  private readonly moves: { move: number; t: number }[] = [];
  private n = 0;
  private same = 0;
  private jumps = 0;
  constructor(
    readonly delay: number,
    private prev: Uint8Array,
  ) {}
  private readonly off = { early: 0, late: 0, wrong: 0 }; // 合わない時間の内訳（5ms ごとの数）
  private readonly spans: { from: number; to: number; kind: string; far: number }[] = [];
  push(t: number, x: Uint8Array, ok: boolean | null, when: () => number | null): void {
    if (ok !== null) {
      this.n++;
      if (ok) this.same++;
      else {
        const d = when();
        const kind = d === null ? "wrong" : d > 0 ? "early" : "late";
        this.off[kind]++;
        const last = this.spans[this.spans.length - 1];
        if (last && last.kind === kind && t - last.to <= 5) Object.assign(last, { to: t, far: Math.max(last.far, Math.abs(d ?? 0)) });
        else this.spans.push({ from: t, to: t, kind, far: Math.abs(d ?? 0) });
      }
    }
    if (statesEqual(x, this.prev)) return;
    const path = pathTo(this.prev, x);
    if (path) for (const move of path) this.moves.push({ move, t });
    else this.jumps++;
    this.prev = x;
  }
  // match: 状態が合う時間・moves: 本当の手のうち同じ順・同じ頃に回して見せた割合・extra: 見せた手のうち本当でないもの・jumps: 飛んだ回数
  // early・late・wrong: 合わない時間の内訳（%。早く出した・遅れて出した・違う状態）
  result(ref: RefineResult): { match: number; early: number; late: number; wrong: number; moves: number; extra: number; jumps: number } {
    const near = (ms: { move: number; t: number }[], s: { from: number; to: number }) =>
      ms.filter((m) => m.t > s.from - 500 && m.t < s.to + 400).map((m) => `${MOVE_NAMES[m.move]}@${((m.t - ref.moves[0].start) / 1000).toFixed(2)}`).join(" ");
    const pct = (k: number) => +((100 * k) / Math.max(1, this.n)).toFixed(1);
    if (process.env.LS_SPANS) for (const s of this.spans) if (s.to - s.from >= 50) console.log(`  合わない ${s.kind} ${((s.from - ref.moves[0].start) / 1000).toFixed(2)}〜${((s.to - ref.moves[0].start) / 1000).toFixed(2)} 秒・ずれ ${s.far.toFixed(0)}ms${s.kind === "late" || process.env.LS_SPANS !== "2" ? "" : ` | 正解 ${near(ref.moves.map((m) => ({ move: m.move, t: m.start })), s)} | 出した ${near(this.moves, s)}`}`);
    const m = matchMoves(this.moves, ref.moves.map((r) => ({ move: r.move, t: r.end })), 400);
    return { match: pct(this.same), early: pct(this.off.early), late: pct(this.off.late), wrong: pct(this.off.wrong), moves: +((100 * m.hit) / m.truth).toFixed(1), extra: m.shown - m.hit, jumps: this.jumps };
  }
}
// 同じ軸の続いた手をまとめてから（R R と R2・R L と L R は同じ）、時刻が tol より離れない手だけを並びの順に突き合わせる
function matchMoves(a: { move: number; t: number }[], b: { move: number; t: number }[], tol: number): { hit: number; truth: number; shown: number } {
  const merge = (ms: { move: number; t: number }[]) => {
    const out: { move: number; t: number }[] = [];
    for (let i = 0; i < ms.length; ) {
      const axis = Math.floor(ms[i].move / 3) % 3;
      const turns = [0, 0];
      const at = [0, 0];
      for (; i < ms.length && Math.floor(ms[i].move / 3) % 3 === axis; i++) {
        const side = ms[i].move >= 9 ? 1 : 0;
        turns[side] += (ms[i].move % 3) + 1;
        at[side] = ms[i].t;
      }
      for (const side of [0, 1]) if (turns[side] % 4) out.push({ move: (axis + side * 3) * 3 + (turns[side] % 4) - 1, t: at[side] });
    }
    return out;
  };
  const [x, y] = [merge(a), merge(b)];
  let prev = new Array(y.length + 1).fill(0);
  for (const p of x) {
    const cur = [0];
    y.forEach((q, j) => cur.push(Math.max(prev[j + 1], cur[j], p.move === q.move && Math.abs(p.t - q.t) <= tol ? prev[j] + 1 : 0)));
    prev = cur;
  }
  return { hit: prev[y.length], truth: y.length, shown: x.length };
}
function lcs(a: number[], b: number[]): number {
  let prev = new Array(b.length + 1).fill(0);
  for (const x of a) {
    const cur = [0];
    b.forEach((y, j) => cur.push(x === y ? prev[j] + 1 : Math.max(prev[j + 1], cur[j])));
    prev = cur;
  }
  return prev[b.length];
}
const AXIS_FACE = [0, 1, 2].map((a) => [1, -1].map((d) => NORMAL.findIndex((n) => n[a] === d)));
const hintStat = { n: 0, ok: 0, bad: [] as string[] };
function cellsOf(f: NativeLiveFrame): Map<number, number> {
  const m = new Map<number, number>();
  for (const fc of f.result.faces) fc.ids?.forEach((id, c) => id >= 0 && fc.valid[c] && m.set(id, fc.slot * 9 + c));
  return m;
}
const SEEN_SLOTS = [2, 0, 1]; // 手前の 3 面
function sameSeen(a: Uint8Array, b: Uint8Array, o: number): boolean {
  for (const slot of SEEN_SLOTS) for (let c = 0; c < 9; c++) if (a[VIEW[(o * 6 + slot) * 9 + c]] !== b[VIEW[(o * 6 + slot) * 9 + c]]) return false;
  return true;
}

// 今のライブの追跡（vision.worker.ts の track と同じ通し方。開始の判定でソルブ中の推定に切り替える: liveReplay と同じ）
function liveRunner(js: Reading[] | null, lat: LatFrame[], start: Uint8Array, v: Variant, ref: RefineResult | null = null): Runner {
  const engine = new TrackerEngine(start, ARUCO_REFS, liveEngineOptions());
  engine.setOptions({ pieces: false, liveTeam: !!v.app });
  const starter = new StartDetector();
  const order = {};
  const native = v.vote ? new NativeLive(0, false, false) : new NativeLive(v.gap ?? 15, false, !v.turn);
  const buf: { f: NativeLiveFrame; turn: boolean; at: Map<number, number> }[] = []; // vote: ID → カメラのマス
  let done = 0; // buf のうち使い終わった数
  let oracleK = 0;
  let switched = 0;
  let last = -Infinity;
  // 当てはめの軸で見た、まだ渡していない回し終わり。渡すときの当てはめの向きでカメラの面に、姿勢でキューブの面に直す
  let pending: { face: number; amount: number; start: number; end: number }[] = [];
  const hintsFor = (r: FrameReading): ((orient: number) => LayerHint[]) | undefined => {
    if (!pending.length) return undefined;
    const Q = ORIENTATIONS[(native as unknown as { reader: { lastO: { o: number } } }).reader.lastO.o];
    // 姿勢: 一番合う仮説の状態で、読めた ID がいちばん多く合う向き（決まらなければ手がかりを使わない）
    const ids = stickerIds(engine.live ? engine.live.display() : engine.decoder.best().state);
    const score = Array.from({ length: 24 }, (_, o) => {
      let n = 0;
      for (const f of r.faces) (f.ids ?? []).forEach((id, c) => id >= 0 && f.valid[c] && (n += ids[VIEW[(o * 6 + f.slot) * 9 + c]] === id ? 1 : -1));
      return n;
    });
    const top = Math.max(...score);
    const orient = score.indexOf(top);
    if (top < 3 || score.filter((x) => x > top - 2).length > 1) {
      if (++waits > 6) pending = [];
      return undefined;
    }
    waits = 0;
    return () => {
      const out = pending.map((p) => {
        const cam = faceOfNormal(apply(Q, NORMAL[p.face]));
        return { ...p, face: Math.floor(VIEW[(orient * 6 + cam) * 9 + 4] / 9) };
      });
      pending = [];
      if (ref && !dbg) for (const h of out) {
        const near = ref.moves.filter((m) => m.end > h.start - 100 && m.start < h.end + 100);
        hintStat.n++;
        if (near.some((m) => m.move === h.face * 3 + h.amount - 1)) hintStat.ok++;
        else hintStat.bad.push(`${MOVE_NAMES[h.face * 3 + h.amount - 1]}@${h.start.toFixed(0)}`);
      }
      return out;
    };
  };
  const oracleHints = (t: number): ((orient: number) => LayerHint[]) | undefined => {
    const out: LayerHint[] = [];
    for (; oracleK < ref!.moves.length && ref!.moves[oracleK].end + 20 <= t; oracleK++) {
      const m = ref!.moves[oracleK];
      if ((oracleK * 0.6180339) % 1 < v.oracle!) out.push({ face: Math.floor(m.move / 3), amount: (m.move % 3) + 1, start: m.start, end: m.end });
    }
    return out.length ? () => out : undefined;
  };
  let waits = 0;
  const see = (i: number) => {
    const e = lat[i].out.ended;
    // 上から見て時計回り = 外向きの軸のまわりに −90°。中層は使わない
    if (v.hint && e && e.layer !== 0 && e.quarters % 4 !== 0) pending.push({ face: AXIS_FACE[e.axis][e.layer > 0 ? 0 : 1], amount: ((-e.quarters * e.layer) % 4 + 4) % 4, start: e.start, end: e.end });
  };
  const dbg = !process.env.LS_TRACE;
  const track = (r0: FrameReading, sight: SightFrame | undefined) => {
    const r = sight && r0.faces.length && !slotsPlausible(sight) ? { ...r0, faces: [] } : r0;
    if (!switched) starter.frame(r.t, sight, start);
    const u = engine.push(r, sight, undefined, (v.hint || v.oracle) && sight?.faces.length && r.faces.length ? (v.oracle ? oracleHints(r.t) : hintsFor(r)) : undefined);
    if (!v.old && !switched && u && starter.push(u, 0, r.t) !== null) {
      engine.setOptions({ pieces: v.pieces ?? {} });
      switched = Math.round(r.t);
    }
  };
  let post: { state: Uint8Array; orient: number } | null = null;
  return {
    engine,
    see,
    switched: () => switched || null,
    base: () => (engine.live ? (engine.live.best().base?.n ?? 0) : (engine.base?.n ?? 0)),
    moves: () => (engine.live ? engine.live.moves() : engine.decoder.bestMoves()),
    note: () => {
      const st = engine.live?.stats;
      return st ? `見失い ${st.lost} 置き直し ${st.relocated} 復帰 ${st.recovered} 深 ${st.deep}` : "";
    },
    push(i) {
      if (js) {
        const r = js[i];
        if (r.t - last < (v.js ?? 0)) return false;
        last = r.t;
        track(r, r.sight?.faces.length ? r.sight : undefined);
        return true;
      }
      see(i);
      const now = lat[i].t;
      let got = native.read([lat[i]], !!engine.team);
      if (got[0]?.extra) {
        const f = got[0];
        const sight = !f.result.faces.length ? undefined : sightFrame(f.t, f.result);
        engine.pushExtra(f.t, sight && slotsPlausible(sight) ? sight : undefined, f.turning);
        return true;
      }
      if (v.vote) {
        for (const f of got) buf.push({ f, turn: !!lat[i].out.turn, at: cellsOf(f) });
        got = [];
        for (; done < buf.length && buf[done].f.t + v.vote <= now; done++) {
          const c = buf[done];
          if (c.f.t - last < (v.gap ?? 15) || (!v.turn && c.turn)) continue;
          const near = buf.slice(Math.max(0, done - 30), done + 30).filter((x) => Math.abs(x.f.t - c.f.t) <= v.vote! && x !== c && x.f.result.faces.length);
          const ok = (id: number, at: number) => {
            let y = 0;
            let n = 0;
            for (const x of near) {
              const a = x.at.get(id);
              if (a === at) y++;
              else if (a !== undefined) n++;
            }
            return y >= 2 && y > 2 * n;
          };
          last = c.f.t;
          const faces = c.f.result.faces.map((fc) => {
            const keep = fc.valid.map((on, k) => on && ok(fc.ids![k], fc.slot * 9 + k));
            return { ...fc, valid: keep, ids: fc.ids!.map((id, k) => (keep[k] ? id : -1)) };
          });
          got.push({ ...c.f, result: { ...c.f.result, faces: faces.filter((fc) => fc.valid.some(Boolean)) } });
        }
      }
      for (const f of got) {
        const r0 = v.noquads ? { ...f.result, quads: [] } : f.result;
        const res = orderedSlotJump(order, r0.faces, f.t) ? { ...r0, faces: [] } : r0;
        const r = frameReading(f.t, res);
        track(r, r.faces.length ? sightFrame(f.t, res) : undefined);
        if (v.posted && engine.live) post = { state: Uint8Array.from(engine.live.display()), orient: engine.live.orient };
      }
      return got.length > 0;
    },
    shown(delay, now) {
      if (post && !delay) return post;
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

function teamRunner(lat: LatFrame[], start: Uint8Array, v: Variant): Runner {
  const kinds: Record<string, Variant> = { s: { kind: "live", gap: 0 }, t: { kind: "live", gap: 0, turn: true }, h: { kind: "live", gap: 0, hint: true, pieces: { hintBits: 6 } } };
  const all = v.team!.map((k) => liveRunner(null, lat, start, kinds[k]));
  const odd = all.map(() => -1); // 多数と違い始めた時刻
  let lead = 0;
  const after = v.reseedMs ?? 150;
  const elect = (t: number) => {
    const keys = all.map((r) => (r.engine!.live ? r.engine!.live.display().join("") : ""));
    const n = new Map<string, number>();
    for (const k of keys) if (k) n.set(k, (n.get(k) ?? 0) + 1);
    if (!n.size) return;
    const most = Math.max(...n.values());
    if (!keys[lead] || n.get(keys[lead])! < most) lead = keys.findIndex((k) => k && n.get(k) === most);
    all.forEach((r, i) => {
      if (keys[i] === keys[lead] || !r.engine!.live || most * 2 < all.length) {
        odd[i] = -1;
        return;
      }
      if (odd[i] < 0) odd[i] = t;
      if (t - odd[i] < after) return;
      const [to, from] = [r.engine!.live as unknown as { hyps: object[]; anchor: unknown }, all[lead].engine!.live as unknown as { hyps: object[]; anchor: unknown }];
      to.hyps = from.hyps.map((h) => ({ ...h }));
      to.anchor = from.anchor;
      odd[i] = -1;
    });
  };
  return {
    switched: () => all[lead].switched!(),
    get engine() {
      return all[lead].engine;
    },
    moves: () => all[lead].moves!(),
    note: () => all[lead].note!(),
    push(i) {
      let used = false;
      all.forEach((r, k) => {
        if (i % 4 === k % 4) used = r.push(i) || used;
        else r.see?.(i);
      });
      if (used) elect(lat[i].t);
      return used;
    },
    shown: (delay, now) => all[lead].shown(delay, now),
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
    forwardShow: true,
    // 観測の設定は本体（controller の observerOptions）と同じマーカー用
    engine: { observer: ARUCO_OBSERVER, ...(v.prior ? {} : { decoder: { priorWeight: 0 } }) },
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
    moves: () => fwd.bestMoves(),
    forward: () => refiner.takeForward(),
    final: () => refiner.result().moves,
    shown(delay, now) {
      const b = fwd.best();
      return { state: delay ? rewind(Uint8Array.from(b.state), fwd.bestMoves(), 0, now - delay) : Uint8Array.from(b.state), orient: b.orient };
    },
  };
}
