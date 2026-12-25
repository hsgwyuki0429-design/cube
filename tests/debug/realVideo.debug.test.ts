// 実際のプレイ動画（iPhone などで撮った .MOV / .mp4）を、本体のライブの認識・追跡と精密解析に通す。
// 動画は ffmpeg で長辺 1280 に縮めて 1 フレームずつ読む（時刻は動画のフレームの時刻）。
//   REAL_VIDEO=path/to/IMG_4970.MOV npx vitest run -c vitest.debug.config.ts tests/debug/realVideo.debug.test.ts --silent=false
//   REAL_START: "スクランブル"（省略時は揃った状態から）・"scan"（REAL_SCAN_TO 秒までの、まだ回していないフレームで読んだステッカーの ID から
//     始まりの状態を組み立てる。インスペクションでキューブを回して見せた動画）・"?"（ライブの認識の観測を揃った終わりから後ろ向きに解いて推定）
//   REAL_TRUTH="正解の手順"（あれば照合）・REAL_FROM/REAL_TO（秒）・REAL_END=solved（最後は揃った状態。T-perm 2 回など）・
//   REAL_K=4（実機のライブのように、処理している間（Node の処理時間 × K）に来たフレームは捨て、空いたら待っている 3 枚のうち動きのいちばん
//     小さいものを処理する: vision.worker.ts の pickFrame。省略時は全フレーム）・
//   REAL_FPS=6（1 秒 6 枚に固定して処理する。処理時間によらないので、設定を比べるときにぶれない）・REAL_LIVE_DEC='{"beamWidth":16}'（ライブのデコーダ）・
//   REAL_PROFILE=1（ライブが処理したフレームで関数ごとの時間）・REAL_RESULT_PROFILE=1（止めた後の解き直しだけの関数ごとの時間）・REAL_REFINE_PROFILE=1（読む間の関数ごとの時間。精密解析だけなら REAL_NOLIVE=1）・
//   REAL_DUMP=1（フレームごとの読み・合わない観測・作り変え）・REAL_REFINE=0（精密解析を省く）・REAL_SAVE=フォルダ（REAL_SAVE_AT 秒の
//   フレームを PNG で）・REAL_REFINE_CFG='{"arucoColorFill":false}' など（精密解析の認識の設定を上書き）・REAL_LATQUADS=1（ID の読めない四角も当てはめに: RefineInput.latticeQuads）・REAL_SAMEAPART=100・REAL_KNOWNPLL=off（隠れた最後の PLL を覚えた手順でつながない）・REAL_CURVETIMING=0・1（手の時刻を層の回り方で: RefineInput.curveTiming）・REAL_LAYERORDER=0（RefineInput.layerOrder）・REAL_BRIDGE_ENOUGH=off・数（RefineInput.bridgeEnough）・off（RefineInput.sameApart。省けば高い fps のときだけ 100）・REAL_LIVE='{"arucoColorFill":true}' など（ライブの認識の設定を上書き）・
//   REAL_REFINE_GATE=0（精密解析の軽い検査で飛ばさない）・REAL_REFINE_ENGINE='{"decoder":{"priorWeight":0}}' など（精密解析の追跡の設定）
//   REAL_READINGS=ファイル（ライブが処理したフレームの読みを書き出す: liveReplay.debug.test.ts で追跡だけを測る。REAL_LIVE='{"arucoUnslotted":true}' で
//     面の割り当てで捨てたフレームの面（unslotted）も）
//   REAL_NOLIVE=1（ライブを省く）・REAL_STILL=1（精密解析で止まっているフレームを飛ばす。本体の録画の解析と同じ）・
//   REAL_ENDS=1（精密解析の最初・最後の手の時刻の詳しい内容）
//   高い fps を調べる（docs/history.md の「高い fps で何が変わるか」・scripts/fps/README.md）:
//   REAL_CAPTURE_FPS=240（スロー撮影を 30fps のスロー再生として書き出した動画: 時刻にファイルの fps / 撮影した fps を掛けて実際の時間にする。
//     本体の「動画を解析」の撮影した fps と同じ。撮ったままの 240fps の動画は時刻がもう実際の時間なので要らない）・
//   REAL_REFINE_FPS=30（精密解析に実際の時間で 1 秒 N 枚までだけ渡す。間引いたときの正確さ。REAL_REFINE_EVERY と違い元の fps によらない）
//   REAL_NATIVE=ファイル（ネイティブ版の書き出しに添えたネイティブの録画 …-native240.mov。REAL_VIDEO の書き出しと組で、精密解析とライブはこちらの
//     フレームを撮ったままの fps で読む。時刻は書き出しの native.offsetMs でアプリの時間軸に: アプリの時刻 = (native.first + ファイルの時刻) × 1000 + offsetMs。
//     REAL_NATIVE_OFFSET=ms で上書き。フレームは横のまま撮れているので native.turn に合わせて回す: src/native/nativeCamera.ts と同じ）
//   REAL_DEEP_ALWAYS=0（1 回目の解き直しで、2 手で説明できても 3〜4 手まで探す仮説の数: RefineInput.firstDeepAlways。0 で前の通り）・
//   REAL_DEEP_ALWAYS_BACK=0（そのうち後ろ向きだけ: RefineInput.firstDeepAlwaysBack）
//   REAL_START_FILE=ファイル（始まりの状態: JSON の startState か start）
//   REAL_RREADINGS=ファイル（精密解析が精密に処理したフレームの読み: betweenMoves.debug.test.ts）
//   REAL_OBS=ファイル（精密解析の観測を書き出す: obsReplay.debug.test.ts で解き直しだけを測る）・REAL_OBS_ONLY=1（書き出したら解き直さない）
//   REAL_REF=ファイル（精密解析の結果を書き出す。REAL_REFINE=0 なら読み込んで、ライブの一致だけ測る: ライブを直して何度も測るとき）
//   REAL_DESIGN=standard（ステッカーのマーカーの配置。書き出した録画は撮ったときの配置: lib/recording.ts の exportLayout）
//   REAL_SEEK=1（長い動画の一部だけ: REAL_FROM へシークして読む。時刻はパケットの pts から。2 台目のカメラ: scripts/real/cam2-truth.mjs）
//   REAL_FRAMES_OUT=ファイル（精密に処理したフレームの認識の結果: latticeReplay.debug.test.ts で解き直しだけ回す）
//   REAL_LATTICE=0・1・one（キューブ当てはめの読みを足す: RefineInput.lattice。one は検出を今の認識と同じもの = アプリの既定。ふつうの動画は
//   指定したときだけ使う。書き出しは入力のまま、なければ使わない）
//   REAL_PIECES=1（精密解析の解き直しをステッカーの動きの方程式で: RefineInput.pieces。表の AND 版。REAL_PIECES=v1 は最初の版）
//   REAL_CONFIRM=all・fine・off（bridge と 2 回目の答えの確定の手の確かめ: RefineInput.confirmCheck。既定は all。confirmCheck を持たない書き出しは
//   既定が all になる前のアプリなので off で通す: アプリの結果と同じにするため）
//   REAL_SEENAPART=off・on（同じ面の 2 手の間の状態を観測が見ていたらまとめない: RefineInput.seenApart。既定は入れる。書き出しは入力のまま、なければ off）
//   REAL_RICH=off・on（読みの多い観測だけ後ろ向きの候補を絞る: RefineInput.rich。既定は絞る。書き出しは入力のまま、なければ off）
//   REAL_SLOTCHECK=off・on（スロットがありえないフレームを捨てる: RefineInput.slotCheck。既定は入れる。書き出しは入力のまま、なければ off）
//   REAL_MEETLOST=off・'{"ms":1000,"run":1}'（1 回目の meet の後ろ向きが合わない所の前後を推定に: RefineInput.meetLost。既定は前後 1 秒。meetLost を
//   持たない書き出しは off で通す）。REAL_METHODS の名前の後ろに -ml1w1000・-mloff
//   REAL_CARRY=ファイル（ID なし追跡が引き継いだ ID と、ライブの masked の数を書き出す: skinCarry.debug.test.ts。指の判定の案を切り替えた
//   REAL_SKIN はブランチ claude/cubevision-finger-judge-4526 だけ: docs/history.md の「指の判定の見間違いを直すと」）
// 設定画面の「録画を書き出す」で書き出した録画（cubevision-rec-….mp4）は、REAL_VIDEO=そのファイル だけで本体と同じ条件になる
// （止めた後の画面の開発用の「書き出す」でまとめたファイル cubevision-日時-タイム.mp4 も同じ。中の要約を「要約（アプリ）」に出す。
//   REAL_OUT=ファイル で 1 行の JSON: アプリの結果と同じか・手元の結果。scripts/real-table.mjs が読む）
// （tests/debug/lib/recording.ts）: 圧縮し直さず・縮めずに YUV のまま読み（本体と同じ planesToRgba）、時刻は本体の時間軸（ms）、始まりの状態・
//   解析の範囲・インスペクションの間引き・止めた時刻・終わりの状態・認識と追跡の設定は書き出しから。ライブは省き（REAL_NOLIVE=0 で通す）、
//   止まったフレームは飛ばす（REAL_STILL=0 で飛ばさない）。本体の結果と比べて「アプリの結果と同じ」を出す（REAL_EXPECT_SAME=1 なら違えば失敗）。
//   REAL_START・REAL_START_FILE・REAL_END・REAL_FROM・REAL_TO（秒、本体の時間軸）を渡せばそちらを使う（そのときは本体と同じにはならない）
//   REAL_APP_TRUTH=ファイル（本体の結果を piecesBench の正解の形で書き出す: REAL_RREADINGS・REAL_OBS と一緒に piecesBench に通す）
//   REAL_STATS_OUT=ファイル（読める量の物差しを 1 行の JSON で足す: 1 フレームに読めたマス・ピース、確かな読みのない区間、実際の fps・抜け。
//   範囲は REAL_STATS_RANGE=開始,終了（秒）か REAL_STATS_REF=精密解析の結果（REAL_REF の書き出し）の最初の手の回し始め〜最後の手の回し終わり、
//   なければこの解析の結果の。REAL_STATS_LABEL=条件の名前・REAL_NAME=動画の名前。まとめは tests/debug/recordingStats.debug.test.ts）
// 精密解析の追跡の設定は本体と同じ（controller.engineOptions: ARUCO_OBSERVER・候補 32・3 手）。
// 精密解析が完成までつながったら、その手順と時刻を本当の動きとみなして、ライブが 3D に出した状態が本当の状態と同じだった時間の割合を出す
// （手を回している間とその後 300ms は数えない）
import { spawn, spawnSync } from "node:child_process";
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { it, vi } from "vitest";

// 精密解析の認識の 1 フレームの時間（processFrame だけ。追跡・解き直しは入らない）: Refiner が呼ぶ processFrame を包んで測る
// （部品を外して測る棚卸し: docs/parts.md。REAL_METHODS の行・REAL_OUT の行の recog に中央・99%・枚数）
// REAL_TURN_PROBE=0.1,0.2（REAL_TURN_PROBE_OUT=ファイル）: arucoTurnGate のしきい値ごとに、回転途中の形を掛けるフレームと見落とすフレーム
const frameClock = vi.hoisted(() => ({ ms: [] as number[] }));
vi.mock("../../src/vision/pipeline", async (importOriginal) => {
  const m = await importOriginal<typeof import("../../src/vision/pipeline")>();
  return {
    ...m,
    processFrame: (...a: Parameters<typeof m.processFrame>) => {
      const t0 = performance.now();
      const r = m.processFrame(...a);
      frameClock.ms.push(performance.now() - t0);
      return r;
    },
  };
});
function recogStats(): { n: number; med: number; p99: number } {
  const v = [...frameClock.ms].sort((a, b) => a - b);
  const q = (p: number) => (v.length ? +v[Math.min(v.length - 1, Math.floor(p * v.length))].toFixed(2) : 0);
  return { n: v.length, med: q(0.5), p99: q(0.99) };
}
import { STICKERS, stickerPipelineOf } from "../../src/aruco/design";
import { ARUCO_REFS } from "../../src/aruco/palette";
import { MOVE_NAMES, VIEW, applyMove, moveFace, applyMoves, inverseMove, isSolved, parseMoves, solvedState, statesEqual } from "../../src/cube/model";
import { mostLikelyState } from "../../src/cube/pattern";
import { PARTNERS, stickerIds } from "../../src/cube/stickers";
import { MoveDecoder, observationCost } from "../../src/track/decoder";
import { TrackerEngine } from "../../src/track/engine";
import { simplifyMoves } from "../../src/track/merge";
import { DEFAULT_TIMING, REFINE_TIMING, type TimingOptions, faceTurnTiming, layerAtRest } from "../../src/track/timing";
import { type EdgeFrame, layerSide, layerSight } from "./lib/edges";
import { ARUCO_OBSERVER, type FrameReading, LIVE_OBSERVER } from "../../src/track/observer";
import { DEFAULT_OFFLINE, OfflineForward, type OfflineOptions, reversedObservations } from "../../src/track/offline";
import { idFunnel, liveStats, markersOf, orderedSlotJump, shiftsOf, turnGateProbe } from "../../src/vision/arucoFrame";
import { LatticeReader } from "../../src/track/shape/latticeRead";
import { LatticeTracker, SWIFT_LATTICE } from "../../src/track/shape/lattice";
import { slotsPlausible } from "../../src/track/slotCheck";
import { DEFAULT_MARKER_FIRST } from "../../src/aruco/markerFirst";
import { MarkerFirstTap } from "./lib/markerFirstTap";
import { UnreadTap } from "./lib/unreadTap";
import { CarryTap } from "./lib/skinCarry";
import { OracleTap, type OracleTruth } from "./lib/oracleTap";
import { wrongByState, wrongSure } from "./piecesBench.debug.test";
import { canonical } from "../../src/track/pieces/decode";
import { type FrameResult, frameReading, processFrame } from "../../src/vision/pipeline";
import { StillSkipper } from "../../src/vision/motion";
import { sightFrame } from "../../src/track/sight";
import { REFINE_PIPELINE, type RefineInput, type RefineResult, Refiner } from "../../src/vision/refine";
type RefineInputMeetLost = RefineInput["meetLost"];
import { FitFeed } from "../../src/vision/fitFeed";
import { ShowFeed } from "../../src/vision/showFeed";
import { DEFAULT_PIPELINE } from "../../src/vision/pipeline";
import { summaryLines } from "../../src/app/solveSummary";
import { type StatFrame, compareResults, exportLayout, exportPlan, loadExport, loadNativeReads, readExportFrames, readStats, statFrame } from "./lib/recording";
import { decodeLat, encodeLat } from "../../src/track/shape/latticeWire";
import { NativeLive, type NativeLiveFrame } from "../../src/track/shape/nativeLive";
import type { SightFrame } from "../../src/track/sight";
import { loadTestOpenCv } from "../cv";
import { writePng } from "./png";
import { profile, startProfile, summarize } from "./prof";

// REAL_EDGE_VARIANTS（下の REAL_EDGES_OUT）: 案ごとに Refiner.result を出し直すとき、解き直し（decodeOffline）は同じ引数なら 1 回目の答えを使う
// （手の時刻の案だけを比べる。解き直しには時間の上限があり、出し直すと答えが変わることがある）
vi.mock("../../src/track/offline", async (importOriginal) => {
  const m = await importOriginal<typeof import("../../src/track/offline")>();
  if (!process.env.REAL_EDGE_VARIANTS) return m;
  const cache = new Map<string, ReturnType<typeof m.decodeOffline>>();
  const decodeOffline: typeof m.decodeOffline = (obs, start, target, until, opts, fwd) => {
    const key = JSON.stringify([obs.length, obs[0]?.t, obs[obs.length - 1]?.t, Array.from(start), target ? Array.from(target) : null, until, opts?.decoder ?? null, opts?.backwardMs ?? null, !!opts?.startCheck]);
    let r = cache.get(key);
    if (!r) cache.set(key, (r = m.decodeOffline(obs, start, target, until, opts, fwd)));
    return structuredClone(r);
  };
  return { ...m, decodeOffline };
});

// 手の時刻の案（REAL_EDGE_VARIANTS の名前 → 精密解析の engine.timing）
// base = この通し方の設定（ふつうの動画は REFINE_TIMING、書き出しは書き出しの設定）。old = カメラを向いた面を見ない（2026-12-11 より前の既定）
const EDGE_VARIANTS: Record<string, Partial<TimingOptions>> = { old: { faceTurn: false, faceTurnLater: false }, A: { faceTurn: true, faceTurnLater: false }, A2: { faceTurn: true, faceTurnLater: true } };
// 精密解析の手の時刻の設定（engine.timing に渡す。案ごとに中身を入れ替える）。書き出しは書き出しの設定のまま（REFINE_TIMING より前の書き出しは
// timing がない = カメラを向いた面を見ない。今の既定で通すなら REAL_EDGE_VARIANTS=A2 か REAL_REFINE_ENGINE='{"timing":{"faceTurn":true,"faceTurnLater":true}}'）
const refineTiming: Partial<TimingOptions> = {};
let baseTiming: Partial<TimingOptions> = {};
const putTiming = (t: Partial<TimingOptions>) => {
  for (const k of Object.keys(refineTiming)) delete refineTiming[k as keyof TimingOptions];
  Object.assign(refineTiming, t);
};
const setTiming = (t: Partial<TimingOptions>) => {
  baseTiming = t;
  putTiming(t);
  return refineTiming;
};

// いちばん近い代表色（ARUCO_REFS の番号 = 面）
function nearestRef(lab: ArrayLike<number>): number {
  let best = -1;
  let bd = Infinity;
  ARUCO_REFS.forEach((r, k) => {
    const d = (r[0] - lab[0]) ** 2 + (r[1] - lab[1]) ** 2 + (r[2] - lab[2]) ** 2;
    if (d < bd) {
      bd = d;
      best = k;
    }
  });
  return best;
}

const LONG = Number(process.env.REAL_LONG ?? 1280); // REAL_LONG=1920 など: 長辺（解像度が読みに効くかを測る）
const LAGS = [150, 300, 600]; // 遅れを許した一致で許す遅れ（ms）
const SETTLE_MS = 300; // 手を回し終えてから、ライブが追いつくのを待つ時間（一致の割合で数えない）
type Img = { data: Uint8ClampedArray; width: number; height: number };

// 動きの量（vision.worker.ts の motionOf と同じ: 64×48 の縮小画像で明るさが 25 より変わった点の数）
function thumb(img: Img): Uint8Array {
  const out = new Uint8Array(64 * 48);
  for (let y = 0; y < 48; y++)
    for (let x = 0; x < 64; x++) {
      const i = ((Math.floor(((y + 0.5) * img.height) / 48) * img.width + Math.floor(((x + 0.5) * img.width) / 64)) * 4) | 0;
      out[y * 64 + x] = Math.max(img.data[i], img.data[i + 1], img.data[i + 2]);
    }
  return out;
}
const motionOf = (a: Uint8Array, b: Uint8Array | null) => {
  if (!b) return Infinity;
  let n = 0;
  for (let i = 0; i < a.length; i++) if (Math.abs(a[i] - b[i]) > 25) n++;
  return n;
};

// 1 フレームの読みから姿勢（キューブ固定 → カメラ）を決める: 読めたセンターの ID がどれもその姿勢で見えるはずの facelet と同じこと（2 面以上）
function orientOfIds(r: FrameResult): number | null {
  const centers = r.faces.filter((f) => (f.ids?.[4] ?? -1) >= 0 && f.ids![4] % 9 === 4);
  if (centers.length < 2) return null;
  const ok: number[] = [];
  for (let o = 0; o < 24; o++) if (centers.every((f) => VIEW[(o * 6 + f.slot) * 9 + 4] === f.ids![4])) ok.push(o);
  return ok.length === 1 ? ok[0] : null;
}

it("実際のプレイ動画", async () => {
  const file = process.env.REAL_VIDEO;
  if (!file) return;
  const cv = await loadTestOpenCv();
  // 書き出した録画（メタデータつき）なら本体と同じ条件で
  const exp = loadExport(file);
  const plan = exp ? exportPlan(exp) : null;
  const flag = (k: string, dflt: boolean) => (process.env[k] === undefined ? dflt : process.env[k] !== "0");
  const noLive = flag("REAL_NOLIVE", !!exp);
  const sameAsApp = !!exp && !process.env.REAL_START && !process.env.REAL_START_FILE && !process.env.REAL_END && !process.env.REAL_FROM && !process.env.REAL_TO;
  // 大きさと回転
  const probe = exp ? [exp.recorder.width, exp.recorder.height] : spawnSync("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height", "-of", "csv=p=0", file], { encoding: "utf8" }).stdout.trim().split(",").map(Number);
  const [sw, sh] = probe;
  const s = exp ? 1 : LONG / Math.max(sw, sh);
  const W = Math.round((sw * s) / 2) * 2;
  const H = Math.round((sh * s) / 2) * 2;
  // フレームの時刻（秒。書き出した録画は readExportFrames が本体の時間軸で）
  // REAL_SEEK=1（長い動画の一部: 2 台目のカメラ cam2 など）: 時刻はパケットの pts を並べ替えて（復号しない）、REAL_FROM の手前のフレームの間へ
  // シークしてから読む（ffmpeg の -ss は入力の前なら、その時刻より前のフレームを捨てる: 出る最初のフレーム = 時刻が REAL_FROM 以上の最初のフレーム）
  const seek = !exp && process.env.REAL_SEEK === "1";
  const times = exp
    ? []
    : seek
      ? spawnSync("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "packet=pts_time", "-of", "csv=p=0", file], { encoding: "utf8", maxBuffer: 1 << 28 })
          .stdout.trim()
          .split("\n")
          .map((l) => Number.parseFloat(l))
          .filter((x) => Number.isFinite(x))
          .sort((a, b) => a - b)
      : spawnSync("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "frame=pts_time", "-of", "csv=p=0", file], { encoding: "utf8", maxBuffer: 1 << 26 })
          .stdout.trim()
          .split("\n")
          .map((l) => Number.parseFloat(l)); // 行の終わりに "," が付く
  // REAL_CAPTURE_FPS=240: スロー再生の動画（ファイルは 30fps）を実際の時間に（controller.analyzeVideo の captureFps と同じ）
  if (!exp && process.env.REAL_CAPTURE_FPS) {
    const [n, d] = spawnSync("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=avg_frame_rate", "-of", "csv=p=0", file], { encoding: "utf8" }).stdout.trim().split("/").map(Number);
    const fileFps = n / (d || 1);
    const scale = fileFps / Number(process.env.REAL_CAPTURE_FPS);
    for (let i = 0; i < times.length; i++) times[i] *= scale;
    process.stdout.write(`# 時刻をファイルの ${fileFps.toFixed(2)}fps / 撮影した ${process.env.REAL_CAPTURE_FPS}fps 倍（${scale.toFixed(4)}）にした\n`);
  }
  const from = Number(process.env.REAL_FROM ?? (exp ? -Infinity : 0));
  const to = Number(process.env.REAL_TO ?? Infinity);
  const seekK = seek ? Math.max(0, times.findIndex((x) => x >= from)) : 0;
  const allTimes: number[] = []; // 読んだフレームの時刻（ms。REAL_STATS_OUT の fps・抜け）
  // REAL_NATIVE: ネイティブの録画（撮ったままの fps）を書き出しの時間軸で読む
  const nativeFile = exp ? process.env.REAL_NATIVE : undefined;
  const nativeMeta = (exp as unknown as { native?: { first: number; offsetMs: number | null; fps: number; width: number; height: number; turn?: number } } | null)?.native;
  if (nativeFile && !nativeMeta) throw new Error("REAL_NATIVE: 書き出しにネイティブの録画の情報（native）がありません");
  const nativeOffset = Number(process.env.REAL_NATIVE_OFFSET ?? nativeMeta?.offsetMs ?? Number.NaN);
  if (nativeFile && !Number.isFinite(nativeOffset)) throw new Error("REAL_NATIVE: 時刻を合わせる offsetMs がありません（REAL_NATIVE_OFFSET=ms で渡す）");
  const nativeTimes = nativeFile
    ? spawnSync("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "frame=pts_time", "-of", "csv=p=0", nativeFile], { encoding: "utf8", maxBuffer: 1 << 26 })
        .stdout.trim()
        .split("\n")
        .map((l) => (nativeMeta!.first + Number.parseFloat(l)) * 1000 + nativeOffset)
    : [];
  if (nativeFile) process.stdout.write(`# ネイティブの録画 ${nativeTimes.length} フレーム（${Math.round(nativeMeta!.fps)}fps・時刻のずれ ${nativeOffset.toFixed(1)}ms）\n`);
  // 動画を 1 フレームずつ読む（時刻 ms）
  const readFrames = async (each: (img: Img, t: number) => void, until = to) => {
    allTimes.length = 0;
    if (nativeFile) {
      // 横（センサーの向き）のまま書いてあるので、自動の回転を切って、撮ったときの持ち方（turn。なければ縦持ち）に合わせて回す
      const turn = nativeMeta!.turn ?? 1;
      const [nw, nh] = turn % 2 ? [nativeMeta!.height, nativeMeta!.width] : [nativeMeta!.width, nativeMeta!.height];
      const vf = ["null", "transpose=1", "transpose=1,transpose=1", "transpose=2"][turn];
      const proc = spawn("ffmpeg", ["-v", "error", "-noautorotate", "-i", nativeFile, "-vf", vf, "-fps_mode", "passthrough", "-f", "rawvideo", "-pix_fmt", "rgba", "-"]);
      const size = nw * nh * 4;
      let buf = Buffer.alloc(0);
      let k = 0;
      for await (const chunk of proc.stdout) {
        buf = Buffer.concat([buf, chunk as Buffer]);
        while (buf.length >= size) {
          const data = new Uint8ClampedArray(buf.subarray(0, size));
          buf = buf.subarray(size);
          const t = nativeTimes[k++] ?? Number.NaN;
          if (!Number.isFinite(t)) continue;
          allTimes.push(t);
          if (t < from * 1000 || t > until * 1000) continue;
          each({ data, width: nw, height: nh }, t);
        }
        if ((nativeTimes[k] ?? Infinity) > until * 1000) {
          proc.kill();
          break;
        }
      }
      return;
    }
    // JS の録画を撮らなかった書き出し（?jsrec=0）: 映像がないので、Swift の読みの時刻だけを進める（REAL_NATIVE_READS=1 で）
    if (exp && !exp.recorder.chunks) {
      const reads = loadNativeReads(file);
      if (!reads || process.env.REAL_NATIVE_READS !== "1") throw new Error("映像のない書き出しです（REAL_NATIVE_READS=1 か REAL_NATIVE=…-native240.mov で）");
      const none = { data: new Uint8ClampedArray(4), width: 1, height: 1 };
      for (const f of decodeLat(reads, (exp as unknown as { nativeReads: { offsetMs: number } }).nativeReads.offsetMs)) {
        if (f.t > until * 1000) break;
        allTimes.push(f.t);
        if (f.t >= from * 1000) each(none, f.t);
      }
      return;
    }
    if (exp) {
      await readExportFrames(file, exp, (img, tUs) => {
        const t = tUs / 1000;
        if (t > until * 1000) return false;
        allTimes.push(t);
        if (t < from * 1000) return;
        each(img, t);
      });
      return;
    }
    const ss = seek && seekK > 0 ? ["-ss", String((times[seekK - 1] + times[seekK]) / 2)] : [];
    const proc = spawn("ffmpeg", ["-v", "error", ...ss, "-i", file, ...(seek ? ["-map", "0:v:0"] : []), "-vf", `scale=${W}:${H}`, "-fps_mode", "passthrough", "-f", "rawvideo", "-pix_fmt", "rgba", "-"]);
    const size = W * H * 4;
    let buf = Buffer.alloc(0);
    let k = seekK;
    for await (const chunk of proc.stdout) {
      buf = Buffer.concat([buf, chunk as Buffer]);
      while (buf.length >= size) {
        const data = new Uint8ClampedArray(buf.subarray(0, size));
        buf = buf.subarray(size);
        const t = (times[k] ?? k / 60) * 1000;
        allTimes.push(t);
        k++;
        if (t < from * 1000 || t > until * 1000) continue;
        each({ data, width: W, height: H }, t);
      }
      if ((times[k] ?? 0) > until) {
        proc.kill();
        break;
      }
    }
  };
  // ステッカーのマーカーの配置: 書き出しはそれを撮った配置（exportLayout）、ほかは REAL_DESIGN=standard など（既定は本体の既定）
  const layout = exp ? exportLayout(exp) : (process.env.REAL_DESIGN ?? STICKERS.arucoDesign);
  const stickerCfg = stickerPipelineOf(layout); // 4 個の配置の書き出し・動画は止める（c0d7c79 の版で測る）
  if (layout !== STICKERS.arucoDesign) process.stdout.write(`# ステッカーの配置 ${layout}\n`);
  // 本体のライブの認識（controller.liveConfig）。REAL_LIVE='{"arucoGridTrack":true}'（前の格子で追う形）などで上書き
  const liveCfg = { ...stickerCfg, arucoRegion: true, arucoTrack: true, arucoTurn: false, arucoGrid: true, arucoGridTrack: false, arucoSlotJump: "ordered", arucoColorFill: false, ...JSON.parse(process.env.REAL_LIVE ?? "{}") };
  const out: string[] = [];

  let start = solvedState();
  if (exp && !process.env.REAL_START && !process.env.REAL_START_FILE) start = Uint8Array.from(exp.analysis.input.state);
  // REAL_START_FILE=ファイル: 始まりの状態（JSON の startState か start。精密解析の結果・REAL_READINGS の書き出しをそのまま使える）
  if (process.env.REAL_START_FILE) {
    const j = JSON.parse(readFileSync(process.env.REAL_START_FILE, "utf8")) as { startState?: number[]; start?: number[] };
    start = Uint8Array.from((j.startState ?? j.start)!);
  } else if (process.env.REAL_START === "scan") {
    // 回し始める前のフレームで読んだステッカーの ID を、センターの ID から決めた姿勢で facelet ごとに数える
    const votes = Array.from({ length: 54 }, () => new Map<number, number>());
    const mem = {};
    let used = 0;
    await readFrames(
      (img, t) => {
        const r = processFrame(cv as never, img, t, { ...stickerCfg }, mem);
        const o = orientOfIds(r);
        if (o === null) return;
        used++;
        for (const f of r.faces)
          for (let cell = 0; cell < 9; cell++) {
            const id = f.ids?.[cell] ?? -1;
            if (id < 0) continue;
            const v = votes[VIEW[(o * 6 + f.slot) * 9 + cell]];
            v.set(id, (v.get(id) ?? 0) + 1);
          }
      },
      Number(process.env.REAL_SCAN_TO ?? 5),
    );
    // facelet ごとにいちばん多い ID。その色と、同じピースのほかの facelet の色（ID から決まる）を割り当ての手がかりにする
    const top = votes.map((v) => [...v].sort((a, b) => b[1] - a[1])[0] ?? null);
    const want = new Map<number, number>();
    for (let f = 0; f < 54; f++) {
      const t = top[f];
      if (!t) continue;
      want.set(f, Math.floor(t[0] / 9));
      if (PARTNERS[f].length === PARTNERS[t[0]].length) PARTNERS[f].forEach((g, k) => want.has(g) || want.set(g, Math.floor(PARTNERS[t[0]][k] / 9)));
    }
    start = mostLikelyState((f, c) => (want.has(f) && want.get(f) !== c ? 3 : 0)).state;
    const seen = top.filter(Boolean).length;
    const ids = stickerIds(start);
    const disagree = top.filter((t, f) => t && ids[f] !== t[0]).length;
    out.push(`始まりの状態をスキャン: ${used} フレーム・読めた facelet ${seen}/54・ピースから決まった ${want.size}/54・組み立てた状態と違う読み ${disagree}`);
  } else if (process.env.REAL_START === "?") {
    // スクランブルが分からない: ライブの認識で観測を集め、揃った終わりから後ろ向きに解いて始まりの状態を推定する
    const pre = new TrackerEngine(solvedState(), ARUCO_REFS, { observer: ARUCO_OBSERVER, keepObservations: true });
    const mem = {};
    let lastT = 0;
    await readFrames((img, t) => {
      pre.push(frameReading(t, processFrame(cv as never, img, t, liveCfg, mem)));
      lastT = t;
    });
    const bwd = new MoveDecoder(solvedState(), DEFAULT_OFFLINE.decoder);
    for (const o of reversedObservations(pre.observationLog.filter((o) => o.faces.length), lastT)) bwd.observe(o);
    start = Uint8Array.from(bwd.best().state);
    const back = bwd.bestMoves().map((m) => MOVE_NAMES[inverseMove(m.move)]).reverse();
    out.push(`後ろ向きに解いた始まりの状態（その後の手 ${back.length} 手）・${bwd.status}・観測 ${pre.observationLog.length}`);
  } else if (process.env.REAL_START) start = applyMoves(solvedState(), process.env.REAL_START);

  // REAL_REF=ファイル: 精密解析の結果を書き出す（REAL_REFINE=0 なら読み込んで、ライブの一致だけ測る）
  const refFile = process.env.REAL_REF;
  const cached = process.env.REAL_REFINE === "0" && refFile && existsSync(refFile) ? (JSON.parse(readFileSync(refFile, "utf8")) as RefineResult) : null;
  // 書き出した精密解析の、時刻 t の状態と回し終えた手の数（ダンプ用）
  const refAt = (t: number) => {
    let st: Uint8Array = Uint8Array.from(start);
    let k = 0;
    for (const m of cached?.moves ?? []) {
      if (m.end > t) break;
      st = applyMove(st, m.move);
      k++;
    }
    return { st, k };
  };
  // REAL_LIVE_DEC='{"beamWidth":16}' など: ライブの追跡のデコーダの設定を上書き
  const liveDec = { priorWeight: 0, confirmMargin: 1, deepHyps: 4, bridgeDepth: 5, ...JSON.parse(process.env.REAL_LIVE_DEC ?? "{}") };
  // REAL_LIVE_OBS='{"idBoost":1}' など: ライブの観測器の設定を上書き
  const liveObs = { ...ARUCO_OBSERVER, ...LIVE_OBSERVER, ...JSON.parse(process.env.REAL_LIVE_OBS ?? "{}") };
  const live = new TrackerEngine(start, ARUCO_REFS, { observer: liveObs, decoder: liveDec, snapToView: true, recover: true });
  // REAL_LIVE_WORKERS=2: ライブの認識を Worker 2 つで交互に処理したとき（フレームの間で引き継ぐものは Worker ごと）
  const liveOrder = {};
  // REAL_LIVE_NATIVE=焦点距離（px）: ライブも Swift の読み（検出 → キューブ当てはめ）で回す形の代わり。ライブの認識の代わりに、精密解析と同じ検出（面を組まない）
  // → 焦点距離を決めた当てはめ → 当てはめた面を読みにする（Refiner.fromNative と同じ）。何枚処理するかは REAL_FPS・REAL_K のまま
  const LIVE_NATIVE = Number(process.env.REAL_LIVE_NATIVE ?? 0);
  const nativeLiveCfg = { ...DEFAULT_PIPELINE, ...REFINE_PIPELINE, ...stickerCfg, arucoThorough: true, arucoRegion: true, arucoDetectOnly: true };
  const nativeLiveMem = {};
  let nativeLiveTracker: LatticeTracker | null = null;
  let nativeLiveReader: LatticeReader | null = null;
  const nativeLiveFrame = (img: Img, t: number): FrameResult => {
    processFrame(cv as never, img, t, nativeLiveCfg, nativeLiveMem);
    const markers = markersOf(nativeLiveMem) ?? [];
    nativeLiveTracker ??= new LatticeTracker({ f: LIVE_NATIVE, cx: img.width / 2, cy: img.height / 2 });
    nativeLiveReader ??= new LatticeReader(img.width, img.height);
    nativeLiveReader.cam.f = LIVE_NATIVE;
    const m = nativeLiveReader.use(t, { faces: [], quads: [] }, markers, nativeLiveTracker.step(t, markers, []));
    return { ...m, faces: m.faces.map((f) => ({ ...f, held: false, shift: shiftsOf(f.H, f.ids ?? [], markers) })) };
  };
  // REAL_LIVE_NATIVE_GAP=15（REAL_LIVE_NATIVE と一緒に）: 本体の ?nativelive=1 と同じ形。当てはめは全フレームで進め（Swift と同じ）、ライブには
  // 書き方（latticeWire）を通して NativeLive で間引いた読みだけを入れる（REAL_FPS・REAL_K・REAL_FIX は使わない）。REAL_LIVE_NATIVE_TURN=1 で
  // 層の回転を見ているフレームも使う（前の形）
  const LIVE_NATIVE_GAP = process.env.REAL_LIVE_NATIVE_GAP ? Number(process.env.REAL_LIVE_NATIVE_GAP) : null;
  const nativeLiveApp = LIVE_NATIVE && LIVE_NATIVE_GAP !== null ? new NativeLive(LIVE_NATIVE_GAP, process.env.REAL_LIVE_NATIVE_REFIT === "1", process.env.REAL_LIVE_NATIVE_TURN !== "1") : null;
  const nativeLiveAll = (img: Img, t: number): NativeLiveFrame[] => {
    processFrame(cv as never, img, t, nativeLiveCfg, nativeLiveMem);
    const markers = markersOf(nativeLiveMem) ?? [];
    nativeLiveTracker ??= new LatticeTracker({ f: LIVE_NATIVE, cx: img.width / 2, cy: img.height / 2 });
    const cam = { f: LIVE_NATIVE, cx: img.width / 2, cy: img.height / 2 };
    const out = nativeLiveTracker.step(t, markers, []);
    return nativeLiveApp!.read(decodeLat(encodeLat([{ t, cam, markers, quads: [] }], [out])));
  };
  const liveMemories = Array.from({ length: Number(process.env.REAL_LIVE_WORKERS ?? 1) }, () => ({}));
  let liveTurn = 0;
  const pieces = process.env.REAL_PIECES ? { pieces: process.env.REAL_PIECES === "v1" ? ("v1" as const) : ("and" as const) } : {};
  const refineEngine = JSON.parse(process.env.REAL_REFINE_ENGINE ?? "{}");
  // 確定の手の確かめ（RefineInput.confirmCheck）: REAL_CONFIRM=all・fine・off で上書き。なければ書き出しの値（持たない書き出しは off）か既定（all）
  // 読みが薄い観測だけ広げる（RefineInput.thin）: REAL_THINMODE=off・light・on で上書き。なければ書き出しの値（持たない書き出しは off）か既定（light）
  const thinOf = (v: RefineInput["thin"]): RefineInput["thin"] => {
    const m = process.env.REAL_THINMODE;
    return m === "off" ? false : m === "light" ? "light" : m === "on" ? true : v;
  };
  const meetLostOf = (v: RefineInputMeetLost): RefineInputMeetLost => (process.env.REAL_MEETLOST ? (process.env.REAL_MEETLOST === "off" ? "off" : JSON.parse(process.env.REAL_MEETLOST)) : v);
  const confirmOf = (v: "all" | "fine" | "off" | undefined) => (process.env.REAL_CONFIRM as "all" | "fine" | "off" | undefined) ?? v;
  // 書き出した録画: 本体が解析に渡した入力（認識・追跡の設定も）のまま。本体の解析の Worker は認識の設定を DEFAULT_PIPELINE に重ねる
  const refiner =
    process.env.REAL_REFINE === "0"
      ? null
      : exp && plan
        ? new Refiner(cv as never, {
            ...plan.input,
            state: Array.from(start),
            ...(process.env.REAL_FROM ? { from: from * 1000 } : {}),
            ...(process.env.REAL_TO ? { to: to * 1000 } : {}),
            ...pieces,
            ...(process.env.REAL_REFINE_GATE === "0" ? { gate: false } : {}),
            ...(process.env.REAL_SAMEAPART ? { sameApart: process.env.REAL_SAMEAPART === "off" ? ("off" as const) : Number(process.env.REAL_SAMEAPART) } : {}), ...(process.env.REAL_KNOWNPLL === "off" ? { knownPll: false as const } : {}), ...(process.env.REAL_CURVETIMING ? { curveTiming: process.env.REAL_CURVETIMING === "1" } : {}), ...(process.env.REAL_LAYERORDER ? { layerOrder: process.env.REAL_LAYERORDER === "1" } : {}), ...(process.env.REAL_BRIDGE_ENOUGH ? { bridgeEnough: process.env.REAL_BRIDGE_ENOUGH === "off" ? (false as const) : Number(process.env.REAL_BRIDGE_ENOUGH) } : {}),
            ...(process.env.REAL_LATQUADS === "1" ? { latticeQuads: true } : {}), ...(process.env.REAL_LATGRID === "1" ? { latticeGrid: true } : {}),
            // firstDeepAlways を持たない書き出しは、既定になる前のアプリ: アプリの結果と同じにするため 0（REAL_DEEP_ALWAYS で上書き）
            ...(process.env.REAL_DEEP_ALWAYS_BACK ? { firstDeepAlwaysBack: Number(process.env.REAL_DEEP_ALWAYS_BACK) } : {}),
            firstDeepAlways: process.env.REAL_DEEP_ALWAYS ? Number(process.env.REAL_DEEP_ALWAYS) : (plan.input.firstDeepAlways ?? 0),
            engine: { ...plan.input.engine, ...refineEngine, decoder: { ...plan.input.engine?.decoder, ...refineEngine.decoder }, timing: setTiming({ ...plan.input.engine?.timing, ...refineEngine.timing }) },
            pipeline: { ...DEFAULT_PIPELINE, ...plan.input.pipeline, ...JSON.parse(process.env.REAL_REFINE_CFG ?? "{}") },
            // confirmCheck を持たない書き出しは、既定が all になる前のアプリ（確かめなし）: アプリの結果と同じにするため off
            confirmCheck: confirmOf(plan.input.confirmCheck ?? "off"),
            // meetLost を持たない書き出しは、既定になる前のアプリ: アプリの結果と同じにするため off（REAL_MEETLOST=off・'{"ms":1000,"run":1}' で上書き）
            meetLost: meetLostOf(plan.input.meetLost ?? "off"),
            // seenApart を持たない書き出しは、既定になる前のアプリ（同じ面の手をまとめていた）: off（REAL_SEENAPART=on で既定に）
            seenApart: process.env.REAL_SEENAPART === "on" ? undefined : process.env.REAL_SEENAPART === "off" ? "off" : (plan.input.seenApart ?? "off"),
            // slotCheck を持たない書き出しも既定になる前のアプリ: false（REAL_SLOTCHECK=on で既定に）
            slotCheck: process.env.REAL_SLOTCHECK === "on" ? true : process.env.REAL_SLOTCHECK === "off" ? false : (plan.input.slotCheck ?? false),
            // rich を持たない書き出しも既定になる前のアプリ: false（REAL_RICH=on で既定に）
            rich: process.env.REAL_RICH === "on" ? true : process.env.REAL_RICH === "off" ? false : (plan.input.rich ?? false),
            // lattice を持たない書き出しはキューブ当てはめを使っていなかった（REAL_LATTICE=0・1・one で変える）
            lattice: process.env.REAL_LATTICE === "0" ? false : process.env.REAL_LATTICE === "1" ? true : process.env.REAL_LATTICE === "one" ? "one" : process.env.REAL_LATTICE === "only" ? "only" : (plan.input.lattice ?? false),
            // thin を持たない書き出しは、既定が "light" になる前のアプリ（広げない）: アプリの結果と同じにするため false
            thin: thinOf(plan.input.thin ?? false),
            ...(process.env.REAL_SHARE === "1" ? { liveFeed: { headMs: Number(process.env.REAL_SHARE_HEAD ?? 1500), share: true } } : {}),
          })
        : new Refiner(cv as never, { state: Array.from(start), refs: ARUCO_REFS, from: from * 1000, to: to * 1000, ...(process.env.REAL_LATTICE === "1" ? { lattice: true } : process.env.REAL_LATTICE === "one" ? { lattice: "one" as const } : process.env.REAL_LATTICE === "only" ? { lattice: "only" as const } : {}), ...(process.env.REAL_PIECES ? { pieces: process.env.REAL_PIECES === "v1" ? ("v1" as const) : ("and" as const) } : {}), ...(process.env.REAL_REFINE_GATE === "0" ? { gate: false } : {}), engine: { observer: ARUCO_OBSERVER, ...refineEngine, timing: setTiming({ ...REFINE_TIMING, ...refineEngine.timing }), decoder: { beamWidth: 32, maxMovesPerStep: 3, rotationCost: 1.5, ...JSON.parse(process.env.REAL_REFINE_ENGINE ?? "{}").decoder } }, pipeline: { ...stickerCfg, ...JSON.parse(process.env.REAL_REFINE_CFG ?? "{}") }, confirmCheck: confirmOf(undefined), meetLost: meetLostOf(undefined), thin: thinOf(undefined), ...(process.env.REAL_SEENAPART === "off" ? { seenApart: "off" as const } : {}), ...(process.env.REAL_SLOTCHECK === "off" ? { slotCheck: false } : {}), ...(process.env.REAL_RICH === "off" ? { rich: false } : {}), ...(process.env.REAL_LATQUADS === "1" ? { latticeQuads: true } : {}), ...(process.env.REAL_LATGRID === "1" ? { latticeGrid: true } : {}), ...(process.env.REAL_SAMEAPART ? { sameApart: process.env.REAL_SAMEAPART === "off" ? ("off" as const) : Number(process.env.REAL_SAMEAPART) } : {}) });
  // REAL_RFRAMES=22.1-23.0: 精密解析が精密に処理したフレームの面
  // 精密解析が精密に処理したフレームの読み（ID が読めたマスの数。認識の良し悪し）
  const rstat = { frames: 0, faces: 0, ids: 0, empty: 0 };
  // REAL_RREADINGS=ファイル: 精密解析が精密に処理したフレームの読み（面と ID だけ）を書き出す（betweenMoves.debug.test.ts で、手と手の間の状態がどれだけ読めたかを測る）
  const rreadings: { t: number; faces: { slot: number; ids: number[]; w: number[]; rot?: number[]; held?: boolean; quad?: number[]; c?: number[] }[] }[] = [];
  // REAL_STATS_OUT: 精密に処理したフレームの読める量と、確かな読みのない区間の材料
  const statOn = !!process.env.REAL_STATS_OUT;
  const statFrames: StatFrame[] = [];
  const statSights: SightFrame[] = [];
  // REAL_FUNNEL=ファイル: 直接読めた ID が認識の各段でどれだけ残ったか（src/vision/arucoFrame.ts の idFunnel）と、精密解析の観測器が
  // フレームごとに出した観測（ID）を書き出す（tests/debug/idFunnel.debug.test.ts で正解と照らして数える）
  const funnelOut = process.env.REAL_FUNNEL;
  if (funnelOut) Object.assign(idFunnel, { on: true, tag: "", frames: [] });
  // REAL_MF2=ファイル: マーカーを先に読む M2（src/aruco/markerFirst.ts）を認識のフレームごとに面を使わずに動かし、面の組み立てと比べる材料を
  // 書き出す（tests/debug/markerFirst2.debug.test.ts で正解と照らす）。REAL_MF2_OPTS='{"outlier":0.12}' などで部品の設定
  const mf2Out = process.env.REAL_MF2;
  const mf2 = mf2Out ? new MarkerFirstTap(undefined, { ...DEFAULT_MARKER_FIRST, ...JSON.parse(process.env.REAL_MF2_OPTS ?? "{}") }) : null;
  if (mf2) Object.assign(idFunnel, { on: true, tag: "", frames: [], tap: mf2.tap });
  // REAL_UNREAD=ファイル: 読めないマスを別の読み方で読む（tests/debug/lib/unreadTap.ts）。精密解析のフレームの、組み立てた面のマスごとに
  // 指の判定・直接読めた ID・読み方ごとの結果を書き出す（tests/debug/unreadCells.debug.test.ts で正解と照らす）。REAL_SOLVE_FROM より前は記録しない。
  // REAL_UNREAD_CROPS=フォルダ: 指と判定したマスの切り抜き（PPM）・REAL_UNREAD_NAME=名前（切り抜きの名前の先頭）・REAL_UNREAD_ONLY=base（読む読み方だけ）
  const unreadOut = process.env.REAL_UNREAD;
  const unread = unreadOut ? new UnreadTap(Number(process.env.REAL_SOLVE_FROM ?? -Infinity) * 1000, Infinity, process.env.REAL_UNREAD_CROPS ?? null, process.env.REAL_UNREAD_NAME ?? "", "R", process.env.REAL_UNREAD_ONLY ? process.env.REAL_UNREAD_ONLY.split(",") : null) : null;
  if (unread) Object.assign(idFunnel, { on: true, tag: "", frames: [], tap: unread.tap });
  // REAL_CARRY=ファイル: ID なし追跡が引き継いだ ID（ライブ・精密解析。REAL_SOLVE_FROM より前は記録しない）と、ライブの masked の数
  const carryOut = process.env.REAL_CARRY;
  const carry = carryOut ? new CarryTap(() => idFunnel.tag, Number(process.env.REAL_SOLVE_FROM ?? -Infinity) * 1000) : null;
  const uncarry = carry?.install();
  // REAL_ORACLE=all・only:finger・only:noface+offgrid・rand:0.25・none: 読めないマスに正解の ID を入れる上限（tests/debug/lib/oracleTap.ts。
  // docs/history.md の「読めないマスに正解の ID を入れたときの上限」）。REAL_ORACLE_TRUTH=正解（buildTruth の truth/*.ref.json か cam2 の正解:
  // startState・moves の時刻は書き出しの時間軸）・REAL_ORACLE_TAGS=L,R（入れる側: ライブ L・精密解析 R）・REAL_ORACLE_OUT=ファイル（1 行の JSON:
  // 読めないマスの理由ごとの数・入れた数と、精密解析の結果を正解と比べたもの）。ライブの読みは REAL_READINGS（REAL_NOLIVE=0）→ liveReplay の LIVE_SETS に正解を
  const oracleTruth = process.env.REAL_ORACLE ? (JSON.parse(readFileSync(process.env.REAL_ORACLE_TRUTH!, "utf8")) as OracleTruth) : null;
  const oracle = oracleTruth
    ? new OracleTap(oracleTruth, process.env.REAL_ORACLE!, [oracleTruth.moves[0].start, oracleTruth.moves[oracleTruth.moves.length - 1].end], (process.env.REAL_ORACLE_TAGS ?? "L,R").split(","))
    : null;
  if (oracle)
    Object.assign(idFunnel, {
      on: true,
      tag: "",
      frames: [],
      tap: (x: Parameters<OracleTap["tap"]>[0]) => {
        idFunnel.frames.length = 0; // 記録はためない（入れるだけ）
        oracle.tap(x);
      },
    });
  const robs: { t: number; obs: { t: number; faces: { slot: number; ids: number[] }[] }[] }[] = [];
  let robsLen = 0;
  let robsT = Number.NaN;
  const flushObs = () => {
    if (!refiner || !funnelOut) return;
    const log = refiner.engine.observationLog;
    if (log.length > robsLen && Number.isFinite(robsT)) robs.push({ t: robsT, obs: log.slice(robsLen).map((o) => ({ t: o.t, faces: o.faces.map((f) => ({ slot: f.slot, ids: Array.from(f.ids ?? []) })) })) });
    robsLen = log.length;
  };
  if (refiner && !process.env.REAL_RFRAMES)
    refiner.onFrame = (_t, r: FrameResult) => {
      flushObs();
      robsT = _t;
      if (statOn) {
        statFrames.push(statFrame(_t, r.faces));
        if (r.faces.length) statSights.push(sightFrame(_t, r));
      }
      if (process.env.REAL_RREADINGS) {
        // rot・held: ピースの時刻表（src/track/pieces）の材料（マーカーの向き・1 列だけの面）
        const sf = new Map(sightFrame(_t, r).faces.map((f) => [f.slot, f]));
        // c: 色だけで読めたマスの色（代表色 ARUCO_REFS のいちばん近いもの。ID のないマス）。ピースの時刻表の弱い手がかり
        rreadings.push({ t: _t, faces: r.faces.map((f) => ({ slot: f.slot, ids: Array.from(f.ids ?? new Array(9).fill(-1)), w: f.weight.map((x) => Math.round(x * 100) / 100), rot: sf.get(f.slot)?.rot ?? new Array(9).fill(-1), quad: sf.get(f.slot)?.quad ?? [], c: f.labs.map((lab, k) => (f.valid[k] ? nearestRef(lab) : -1)), ...(f.held ? { held: true } : {}) })) });
      }
      rstat.frames++;
      rstat.faces += r.faces.length;
      if (!r.faces.length) rstat.empty++;
      for (const f of r.faces) for (const id of f.ids ?? []) if (id >= 0) rstat.ids++;
    };
  if (refiner && process.env.REAL_RFRAMES) {
    const [f0, f1] = process.env.REAL_RFRAMES.split("-").map((x) => Number(x) * 1000);
    refiner.onFrame = (t, r: FrameResult) => {
      if (t >= f0 && t <= f1) process.stdout.write(`F ${(t / 1000).toFixed(3)} ${r.faces.map((f) => `${f.slot}:${f.valid.map((v, c) => (!v ? "." : (f.ids?.[c] ?? -1) >= 0 ? f.ids![c] : `*${"URFDLB"[ARUCO_REFS.findIndex((x) => x.every((y, k) => Math.abs(y - f.labs[c][k]) < 1e-6))]}`)).join(",")}`).join(" ")}\n`);
    };
  }
  Object.assign(liveStats, { tracked: 0, gridded: 0, partial: 0, detected: 0, last: "" });
  const REFINE_EVERY = Number(process.env.REAL_REFINE_EVERY ?? 1); // 精密解析に N 枚に 1 枚だけ渡す（間引いたときの正確さを見る）
  // REAL_REFINE_FPS=30: 精密解析に実際の時間で 1 秒 N 枚までだけ渡す（1000/N ms の区切りごとに最初のフレーム。元の fps・揺れによらない）
  const REFINE_FPS = Number(process.env.REAL_REFINE_FPS ?? 0);
  let refineBin = -Infinity;
  const refineKeep = (t: number) => {
    if (!REFINE_FPS) return true;
    const b = Math.floor((t * REFINE_FPS) / 1000);
    if (b === refineBin) return false;
    refineBin = b;
    return true;
  };
  const SOLVE_FROM = plan ? -Infinity : Number(process.env.REAL_SOLVE_FROM ?? -Infinity);
  if (refiner && Number.isFinite(SOLVE_FROM)) refiner.setInspectUntil(SOLVE_FROM * 1000);
  if (refiner && plan?.inspectUntil !== undefined) refiner.setInspectUntil(plan.inspectUntil);
  let endApplied = false; // 書き出した録画（ソルブ中から進めた解析）: 止めた知らせが届いた所で、解析の範囲の終わりと止めた時刻を渡す
  const applyEnd = () => {
    if (!refiner || !plan || plan.mode !== "stream" || endApplied) return;
    endApplied = true;
    if (!process.env.REAL_TO) refiner.setEnd(plan.to);
    refiner.setStop(plan.stop);
  };
  let lastInspect = -Infinity;
  const still = flag("REAL_STILL", !!exp) ? new StillSkipper() : null;
  let refineFrames = 0;
  const K = Number(process.env.REAL_K ?? 0);
  // REAL_FPS=6: 1 秒 N 枚に固定して処理する（処理時間によらないので、設定を比べるときに結果がぶれない）。待っている 3 枚のうち動きのいちばん小さいもの
  const FIX = Number(process.env.REAL_FPS ?? 0);
  let liveMs = 0;
  let trackMs = 0;
  let evals = 0;
  let obsN = 0;
  // REAL_SHOW=1: 止めた後の画面の知らせ（src/vision/showFeed.ts）を本体の Worker と同じように付ける（送り先は数えるだけ）。付けても結果と
  // 時間が変わらないことを確かめる（知らせの中で使った時間 showMs も出す）
  const show = { ms: 0, posts: 0 };
  if (refiner && process.env.REAL_SHOW === "1") {
    const feed = new ShowFeed(() => show.posts++, 1);
    const lines = new FitFeed(() => show.posts++, 1);
    const prev = refiner.onFrame;
    refiner.onFrame = (t, r) => {
      prev?.(t, r);
      const a = performance.now();
      feed.frame(t, r);
      lines.push(t, refiner.fitNow(t));
      show.ms += performance.now() - a;
    };
    refiner.onSearch = (stage, e) => {
      const a = performance.now();
      feed.search(stage, e);
      show.ms += performance.now() - a;
    };
  }
  // REAL_EDGES_OUT: 端のまわりの見え方を数えるため、精密に処理したフレームの面（格子・ID・指・ずれ）を残す
  const edgeFrames: EdgeFrame[] = [];
  if (refiner && process.env.REAL_EDGES_OUT) {
    const prev = refiner.onFrame;
    refiner.onFrame = (t, r) => {
      prev?.(t, r);
      edgeFrames.push({ t, faces: r.faces.map((f) => ({ slot: f.slot, H: Array.from(f.H), ids: Array.from(f.ids ?? []), masked: [...f.masked], shift: f.shift ? f.shift.map((x) => (x ? [x[0], x[1]] : null)) : null, ...(f.held ? { held: true } : {}) })) });
    };
  }
  // REAL_FRAMES_OUT=ファイル: 精密に処理したフレームの認識の結果（FrameResult の面と回転途中の形）を gzip した JSONL で書き出す
  // （latticeReplay.debug.test.ts で、認識をやり直さずに解き直しだけ回す）
  const framesOut: string[] = [];
  if (refiner && process.env.REAL_FRAMES_OUT) {
    const prev = refiner.onFrame;
    refiner.onFrame = (t, r) => {
      prev?.(t, r);
      framesOut.push(JSON.stringify({ t, faces: r.faces.map((f) => ({ ...f, H: Array.from(f.H) })), turn: r.turn }));
    };
  }
  // REAL_SHARE=1: ライブが読んだフレーム（面があるもの）は録画を読まずにその読みとマーカーを精密解析に通す（RefineInput.liveFeed の share。
  // 回し始めから REAL_SHARE_HEAD ms（既定 1500）後から）。ライブが読まなかった・何も見えなかったフレームは録画を読む
  const SHARE = process.env.REAL_SHARE === "1";
  const shareReads = new Map<number, { faces: FrameResult["faces"]; markers: { id: number; corners: number[]; side: number }[] }>();
  const shareFrom = SHARE ? ((exp as any)?.analysis?.solvingFrom ?? Number(process.env.REAL_SOLVE_FROM ?? Infinity) * 1000) + Number(process.env.REAL_SHARE_HEAD ?? 1500) : Infinity;
  let shareUsed = 0;
  let refineMs = 0;
  // REAL_NATIVE_SIM=焦点距離（px）: 全部 Swift の 240fps で読む形の代わり（Refiner.simNative: 検出 → 焦点距離を決めたキューブ当てはめ → fromNative。
  // 画素は渡さず、止まったフレームも飛ばさない）。REAL_LATTICE=only と一緒に
  const NATIVE_SIM = Number(process.env.REAL_NATIVE_SIM ?? 0);
  // REAL_NATIVE_READS=1: 書き出しに入っている、全部 Swift で読んだフレーム（?nativeread=1）で精密解析する（本体の stream-native と同じ: 録画は読まない）
  const readsMeta = (exp as any)?.nativeReads as { offsetMs: number } | undefined;
  // REAL_NATIVE_LAT_OUT=ファイル: 書き出しの Swift の読み（.lat）をそのまま書く（native/detect の cubelattice-run で今の Swift の当てはめで読み直す材料）。
  // REAL_NATIVE_SWIFT=ファイル: 書き出しの読みの代わりに、cubelattice-run が読み直したもので精密解析する（試作を Swift で作って比べる）
  const rawReads = process.env.REAL_NATIVE_READS === "1" ? (process.env.REAL_NATIVE_SWIFT ? new Float64Array(new Uint8Array(readFileSync(process.env.REAL_NATIVE_SWIFT)).buffer) : loadNativeReads(file)) : null;
  if (rawReads && process.env.REAL_NATIVE_LAT_OUT) writeFileSync(process.env.REAL_NATIVE_LAT_OUT, rawReads);
  const nativeQ = process.env.REAL_NATIVE_READS === "1" ? decodeLat(rawReads ?? new Float64Array(0), readsMeta?.offsetMs ?? 0) : null;
  if (nativeQ && !nativeQ.length) throw new Error("Swift の読みが入っていません（?nativeread=1 で撮った書き出しか）");
  // REAL_NATIVE_REFIT=1: Swift が検出したマーカーで、キューブ当てはめを JS でやり直す（Swift の当てはめの設定 SWIFT_LATTICE に
  // REAL_LATOPTS='{"holdBody":0}' などを重ねる。前の版で撮った書き出しを、今の Swift の当てはめで読んだらどうなるか）。
  // 3D 用の 2 つ目の当てはめ（四角あり）は書き出しのまま
  if (nativeQ && process.env.REAL_NATIVE_REFIT === "1") {
    let tr: LatticeTracker | null = null;
    for (const fr of nativeQ) {
      if (!tr) tr = new LatticeTracker({ ...fr.cam }, { ...SWIFT_LATTICE, ...JSON.parse(process.env.REAL_LATOPTS ?? "{}") });
      else Object.assign(tr.cam, fr.cam); // Swift も焦点距離を途中で変える（当てはめは続ける）
      fr.out = tr.step(fr.t, fr.markers, []);
    }
  }
  let nativeK = 0;
  let nativeInspect = -Infinity;
  const feedNative = (until: number, thin: (t: number) => boolean) => {
    if (!nativeQ || !refiner) return;
    for (; nativeK < nativeQ.length && nativeQ[nativeK].t <= until; nativeK++) {
      const f = nativeQ[nativeK];
      if (f.pair) refiner.addPair(f.pair);
      if (thin(f.t)) {
        if (f.t - nativeInspect < 60) continue;
        nativeInspect = f.t;
      }
      refiner.fromNative(f.t, f.markers, f.out, f.cam.cx * 2, f.cam.cy * 2, f.cam.f, f.motion);
    }
  };
  // REAL_LAG_K: 遅れの見積もりで、手元の処理時間を何倍にするか（iPhone の JS は Node の 2〜3 倍）
  const LAG_K = Number(process.env.REAL_LAG_K ?? 2.5);
  let lagJs = 0, lagNative = 0, lagLastT = 0;
  let frames = 0;
  let processed = 0;
  let busyUntil = -Infinity;
  let pending: { img: Img; t: number; motion: number }[] = [];
  let lastThumb: Uint8Array | null = null;
  const cells: number[] = [];
  const faces: number[] = [];
  const shownLog: { t: number; state: Uint8Array }[] = [];
  let lastBase = 0;
  const saveAt = Number(process.env.REAL_SAVE_AT ?? -1);
  const dump = !!process.env.REAL_DUMP;
  const picked: { img: Img; t: number }[] = [];
  const readings: FrameReading[] = []; // REAL_READINGS=ファイル: ライブが処理したフレームの読みを書き出す（liveReplay.debug.test.ts で追跡だけを繰り返し測る）
  const liveFrame = (img: Img, t: number, pre?: FrameResult) => {
    if (process.env.REAL_PROFILE && picked.length < 120) picked.push({ img, t });
    const a = performance.now();
    idFunnel.tag = "L";
    const liveMem = liveMemories[liveTurn++ % liveMemories.length];
    let r = pre ?? (LIVE_NATIVE ? nativeLiveFrame(img, t) : processFrame(cv as never, img, t, liveCfg, liveMem));
    // 面の割り当ての入れ替わりを撮った順に見る（本体のライブの主の Worker と同じ: arucoSlotJump "ordered"）
    if (liveCfg.arucoSlotJump === "ordered" && orderedSlotJump(liveOrder, r.faces, t)) r = { ...r, faces: [] };
    // REAL_SHARE=1: 精密解析に渡すライブの読み（本体の controller と同じく、スロットがありえないフレームは渡さない）
    if (SHARE) {
      const sg = r.faces.length ? sightFrame(t, r) : undefined;
      if (!(sg && !slotsPlausible(sg))) shareReads.set(t, { faces: r.faces, markers: (markersOf(liveMem) ?? []).map((mk) => ({ id: mk.id, corners: [...mk.corners], side: mk.side })) });
    }
    const a2 = performance.now();
    const reading = frameReading(t, r);
    carry?.countMasked(t, r.faces);
    // sight: 面の外枠・マーカーの向き（src/track/pieces/frame.ts。スロットに頼らない位置の決め方を試すため）
    if (process.env.REAL_READINGS) readings.push({ ...reading, sight: sightFrame(t, r), ...(r.unslotted ? { unslotted: { t, faces: r.unslotted } } : {}) } as FrameReading);
    const u = live.push(reading);
    trackMs += performance.now() - a2;
    if (u) {
      evals += live.decoder.lastExpanded;
      obsN++;
    }
    const spent = performance.now() - a;
    liveMs += spent;
    processed++;
    if (FIX) busyUntil = t + 1000 / FIX - 1;
    else if (K) busyUntil = t + spent * K;
    faces.push(r.faces.length);
    cells.push(r.faces.reduce((n, f) => n + f.valid.filter(Boolean).length, 0));
    const best = live.decoder.best();
    shownLog.push({ t, state: Uint8Array.from(live.view?.state ?? best.state) });
    // 一番合う仮説の状態で見えるはずの色（facelet → 面）
    const want = best.state;
    const o = best.orient;
    if (dump && u && u.obsCost >= 1.4) {
      const cell = (slot: number, c: number, l: number) => (l < 0 ? "." : l === want[VIEW[(o * 6 + slot) * 9 + c]] ? "URFDLB"[l] : `${"URFDLB"[l]}≠${"URFDLB"[want[VIEW[(o * 6 + slot) * 9 + c]]]}`);
      const raw = r.faces.map((f) => `${f.slot}:${f.labs.map((_, c) => (f.valid[c] ? ((f.ids?.[c] ?? -1) >= 0 ? "i" : "c") : ".")).join("")}`).join(" ");
      process.stdout.write(`? 観測 ${u.obsCost.toFixed(1)}: ${u.observation.faces.map((f) => `${f.slot}:${f.labels.map((l, c) => cell(f.slot, c, l)).join("")}`).join(" ")} 生: ${raw}\n`);
    }
    // 作り変えた仮説が一番になったとき: その状態で見えるはずの ID と、読んだ ID
    if (dump && live.base && live.base.n !== lastBase) {
      const ids = stickerIds(want);
      process.stdout.write(`! 作り変え ${live.base.n}: ${r.faces.map((f) => `${f.slot}:${(f.ids ?? []).map((id, c) => (id < 0 ? "." : id === ids[VIEW[(o * 6 + f.slot) * 9 + c]] ? id : `${id}≠${ids[VIEW[(o * 6 + f.slot) * 9 + c]]}`)).join(",")}`).join(" ")}\n`);
    }
    lastBase = live.base?.n ?? 0;
    if (dump)
      process.stdout.write(
        `# ${(t / 1000).toFixed(3)} ${cached ? `${statesEqual(refAt(t).st, live.view?.state ? Uint8Array.from(live.view.state) : best.state) ? "=" : "≠"}${String(refAt(t).k).padStart(2)} ` : ""}${liveStats.last.padEnd(8)} ${spent.toFixed(0).padStart(3)}ms ${r.faces.map((f) => `${f.slot}:${(f.ids ?? []).map((id) => (id < 0 ? "." : id)).join(",")}`).join(" ")} | ${live.base?.n ?? 0}/${live.view?.n ?? 0} ${live.decoder.status} ${best.obsCost.toFixed(1)} ${live.decoder.bestMoves().map((m) => MOVE_NAMES[m.move]).join(" ")}\n`,
      );
  };
  // REAL_REFINE_PROFILE=1: 読む間（ライブ・精密解析の認識）の関数ごとの時間（node:inspector。精密解析だけなら REAL_NOLIVE=1）。TOP=関数の数
  const refineProf = process.env.REAL_REFINE_PROFILE ? await startProfile() : null;
  // REAL_TURN_PROBE=0.1,0.2: 回転途中の形を全部のフレームに掛けたまま（結果は変わらない）、arucoTurnGate のしきい値ごとに掛けるフレームと
  // 回している層を見落とすフレームを数える（src/vision/arucoFrame.ts の turnGateProbe）。REAL_TURN_PROBE_OUT=ファイル に 1 行の JSON
  if (process.env.REAL_TURN_PROBE) {
    const tols = process.env.REAL_TURN_PROBE.split(",").map(Number);
    Object.assign(turnGateProbe, { on: true, tols, frames: 0, found: 0, passed: tols.map(() => 0), missed: tols.map(() => 0), gateMs: 0 });
  }
  await readFrames((img, t) => {
    if (process.env.REAL_SAVE && Math.abs(t / 1000 - saveAt) < 0.009) writePng(`${process.env.REAL_SAVE}/frame-${saveAt}.png`, img);
    frames++;
    if (noLive) {
      // ライブを省く（精密解析だけを本体と同じ条件で測るとき）
    } else if (nativeLiveApp) {
      for (const f of nativeLiveAll(img, t)) liveFrame(img, f.t, f.result);
    } else if (!K && !FIX) liveFrame(img, t);
    else {
      // 実機のように: 結果の来ていないフレームは 3 枚まで（visionClient の MAX_INFLIGHT）。空いたら動きのいちばん小さいもの
      const th = thumb(img);
      pending.push({ img, t, motion: motionOf(th, lastThumb) });
      lastThumb = th;
      if (pending.length > 3) pending.shift();
      if (t >= busyUntil) {
        let best = pending[pending.length - 1];
        for (const p of pending) if (p.motion < best.motion * 0.7) best = p;
        pending = [];
        liveFrame(best.img, best.t);
      }
    }
    // 書き出した録画: 本体の解析の Worker と同じ範囲・間引き（tests/debug/lib/recording.ts の exportPlan）
    if (plan) {
      if (!plan.keep(t)) return;
      if (plan.endAt !== null && t > plan.endAt) applyEnd();
    }
    // REAL_SOLVE_FROM=11.4: この時刻（秒）より前はインスペクションとして 60ms に 1 枚だけ精密解析に渡す（vision.worker.ts の INSPECT_EVERY_MS）
    const inspecting = plan ? t < plan.thinBefore(t) : t < SOLVE_FROM * 1000;
    if (inspecting && t - lastInspect < 60) return;
    if (inspecting) lastInspect = t;
    if (refiner && frames % REFINE_EVERY === 0 && refineKeep(t)) {
      refineFrames++;
      const b = performance.now();
      const st0 = refiner.stageMs.frames ? { ...refiner.stageMs } : null;
      // REAL_STILL=1: 本体の録画の解析と同じく、止まっているフレームを飛ばす（vision.worker.ts の streamFrame の StillSkipper）
      idFunnel.tag = "R";
      const sh = t >= shareFrom ? shareReads.get(t) : undefined;
      if (sh?.faces.length) {
        refiner.fromLive(t, { faces: sh.faces, quads: [] }, sh.markers, img.width, img.height, process.env.REAL_SHARE_PIX === "0" ? null : img);
        shareUsed++;
      } else if (nativeQ) feedNative(t, (nt) => (plan ? nt < plan.thinBefore(nt) : nt < SOLVE_FROM * 1000));
      else if (NATIVE_SIM) refiner.simNative(img, t, NATIVE_SIM);
      else if (still) for (const f of still.next(img, t)) refiner.push(f.img, f.t);
      else refiner.push(img, t);
      shareReads.delete(t);
      refineMs += performance.now() - b;
      // ソルブ中に読みがどれだけ遅れるかの見積もり（REAL_LAG_K 倍 = 端末の遅さ）: 全部 JS で読む・検出は Swift（当てはめ + 追跡だけ JS）
      {
        const sm = refiner.stageMs, k = LAG_K;
        const rec = sm.recognize - (st0?.recognize ?? 0), lat = sm.lattice - (st0?.lattice ?? 0), trk = sm.track - (st0?.track ?? 0);
        lagJs = Math.max(lagJs, t) + k * (rec + lat + trk);
        lagNative = Math.max(lagNative, t) + k * (lat + trk);
        lagLastT = t;
      }
      if (dump) {
        refiner.engine.catchUp();
        const d = refiner.engine.decoder;
        process.stdout.write(`R ${(t / 1000).toFixed(3)} ${d.status} ${d.lastObservationCost.toFixed(1)} obs${d.observations} ${d.bestMoves().slice(-8).map((m) => MOVE_NAMES[m.move]).join(" ")}\n`);
      }
    }
  });
  // Swift の読みの残り（最後の録画のフレームより後）
  feedNative(Infinity, () => false);
  if (turnGateProbe.on) {
    const p = { name: process.env.REAL_NAME ?? null, frames: turnGateProbe.frames, found: turnGateProbe.found, gateMs: +(turnGateProbe.gateMs / Math.max(1, turnGateProbe.frames)).toFixed(4), tols: turnGateProbe.tols.map((tol, k) => ({ tol, passed: turnGateProbe.passed[k], missed: turnGateProbe.missed[k] })) };
    process.stdout.write(`回転途中の形の合図: ${JSON.stringify(p)}\n`);
    if (process.env.REAL_TURN_PROBE_OUT) appendFileSync(process.env.REAL_TURN_PROBE_OUT, `${JSON.stringify(p)}\n`);
    turnGateProbe.on = false;
  }
  if (refineProf) {
    const { nodes, interval } = await refineProf();
    process.stdout.write(`${summarize(nodes, interval, Math.max(1, refineFrames), +(process.env.TOP ?? 30))}\n`);
  }
  // REAL_PROFILE=1: ライブが処理したフレーム（120 枚まで）を、もう一度ライブの認識に通して関数ごとの時間を出す
  if (process.env.REAL_PROFILE && picked.length) {
    const mem = {};
    const eng = new TrackerEngine(start, ARUCO_REFS, { observer: liveObs, decoder: liveDec, snapToView: true, recover: true });
    const { nodes, interval } = await profile(() => {
      for (const p of picked) eng.push(frameReading(p.t, processFrame(cv as never, p.img, p.t, liveCfg, mem)));
    });
    console.log(summarize(nodes, interval, picked.length, 30));
  }
  if (process.env.REAL_READINGS) writeFileSync(process.env.REAL_READINGS, JSON.stringify({ start: Array.from(start), readings }));
  applyEnd(); // 止めた知らせが最後のフレームの後だった
  if (process.env.REAL_RREADINGS) writeFileSync(process.env.REAL_RREADINGS, JSON.stringify({ start: Array.from(start), readings: rreadings }));
  if (process.env.REAL_FRAMES_OUT) writeFileSync(process.env.REAL_FRAMES_OUT, gzipSync(framesOut.join("\n")));
  if (unreadOut && unread) {
    writeFileSync(unreadOut, JSON.stringify({ start: Array.from(start), size: [W, H], ms: unread.ms, frames: unread.frames }));
    Object.assign(idFunnel, { on: false, frames: [], tap: null });
  }
  if (carryOut && carry) {
    uncarry?.();
    writeFileSync(carryOut, JSON.stringify({ start: Array.from(start), masked: carry.masked, frames: carry.frames }));
  }
  if (mf2Out && mf2) {
    writeFileSync(mf2Out, JSON.stringify({ start: Array.from(start), size: [W, H], frames: mf2.frames }));
    Object.assign(idFunnel, { on: false, frames: [], tap: null });
  }
  if (funnelOut) {
    flushObs();
    writeFileSync(funnelOut, JSON.stringify({ start: Array.from(start), size: [W, H], frames: idFunnel.frames, robs }));
    idFunnel.on = false;
  }
  const liveMoves = simplifyMoves(live.decoder.bestMoves()).map((m) => MOVE_NAMES[m.move]).join(" ");
  const shown = live.view?.state ?? live.decoder.best().state;
  out.push(`動画 ${file}: ${sw}×${sh} → ${W}×${H}・${frames} フレーム（ライブが処理したのは ${processed}・1 秒 ${((processed / (frames || 1)) * 60).toFixed(1)} 枚相当）`);
  out.push(`面が組み立てられたフレーム ${faces.filter((n) => n > 0).length}/${processed}・平均 ${(faces.reduce((a, b) => a + b, 0) / processed).toFixed(2)} 面・読めたマス 平均 ${(cells.reduce((a, b) => a + b, 0) / processed).toFixed(1)}`);
  out.push(`ライブ ${(liveMs / processed).toFixed(1)}ms/フレーム（追跡 ${(trackMs / processed).toFixed(1)}ms・観測 ${obsN}・1 観測の評価 ${(evals / Math.max(1, obsN)).toFixed(0)}・格子 ${liveStats.gridded}・範囲の検出 ${liveStats.partial}・検出 ${liveStats.detected}）・${live.decoder.status}`);
  out.push(`ライブの手順 ${liveMoves || "（なし）"}・最後に 3D に出した状態 ${isSolved(Uint8Array.from(shown)) ? "揃っている" : "揃っていない"}（作り変えた仮説 ${live.base ? `${live.base.n} 回目から` : "なし"}）`);
  // REAL_OBSCHECK=22.0-23.2: 精密解析の観測を、ライブの手順（時刻つき）の状態と照らす（どの観測がライブの手順と合わないか）
  if (refiner && process.env.REAL_OBSCHECK) {
    const [c0, c1] = process.env.REAL_OBSCHECK.split("-").map((x) => Number(x) * 1000);
    const lm = live.decoder.bestMoves();
    for (const o of refiner.engine.observationLog) {
      if (o.t < c0 || o.t > c1) continue;
      let st: Uint8Array = Uint8Array.from(start);
      for (const m of lm) if (m.t <= o.t) st = applyMove(st, m.move);
      let best = { c: Infinity, o: -1 };
      for (let k = 0; k < 24; k++) {
        const c = observationCost(st, k, o);
        if (c < best.c) best = { c, o: k };
      }
      process.stdout.write(`O ${(o.t / 1000).toFixed(3)} ライブの状態で ${best.c.toFixed(1)}（姿勢 ${best.o}） ${o.faces.map((f) => `${f.slot}:${Array.from(f.ids ?? f.labels).map((x) => (x < 0 ? "." : x)).join(",")}`).join(" ")}\n`);
    }
  }
  if (refiner || cached) {
    const r0 = performance.now();
    const end =
      process.env.REAL_END === "solved"
        ? solvedState()
        : process.env.REAL_END === "none"
          ? null
          : exp && !process.env.REAL_END
            ? exp.analysis.target && Uint8Array.from(exp.analysis.target)
            : isSolved(Uint8Array.from(shown))
              ? solvedState()
              : null;
    // REAL_OBS=ファイル: 精密解析の観測を書き出す（解き直しだけを tests/debug/obsReplay.debug.test.ts で繰り返し測る）
    if (refiner && process.env.REAL_OBS) {
      const arr = (a?: ArrayLike<number>) => (a ? Array.from(a) : undefined);
      // 解き直しの設定（関数を除く: Refiner.offlineOptions。oracleWhy・falseConfirm が同じ設定で解き直す）
      const oo = (refiner as unknown as { offlineOptions(): OfflineOptions }).offlineOptions();
      const options = { decoder: oo.decoder, backwardMs: oo.backwardMs, thin: oo.thin };
      writeFileSync(process.env.REAL_OBS, JSON.stringify({ start: Array.from(start), end: end ? Array.from(end) : null, lastT: refiner.lastT, options, obs: refiner.engine.observationLog.map((o) => ({ ...o, faces: o.faces.map((f) => ({ slot: f.slot, cost: arr(f.cost), labels: arr(f.labels), ids: arr(f.ids), idCost: arr(f.idCost) })) })) }));
    }
    // REAL_OBS_ONLY=1: 観測と読みを書き出したら、解き直しはしない（解き直しは obsReplay で繰り返す）
    if (process.env.REAL_OBS_ONLY) {
      console.log(out.join("\n"));
      return;
    }
    // REAL_METHODS_REUSE=1（REAL_METHODS の最初が old のとき）: 止めた時刻（REAL_METHODS_STOP）をこの結果にも渡し、方法 old の行はこの結果を
    // そのまま使う（解き直しを 2 回しない。部品の棚卸し: docs/parts.md）
    const reuse = !!refiner && !!process.env.REAL_METHODS_REUSE && process.env.REAL_METHODS?.split(",")[0] === "old";
    if (reuse && process.env.REAL_METHODS_STOP) {
      const s0 = process.env.REAL_METHODS_STOP.split(",").map((x) => Number(x) * 1000);
      refiner!.setStop({ at: s0[0], until: s0[1] ?? s0[0] });
    }
    const mainT0 = performance.now();
    // 2 回目の前に先に出す結果（Refiner.result の onQuick）と、それが出るまでの時間
    let mainQuick: { ms: number; r: RefineResult } | null = null;
    // REAL_RESULT_PROFILE=1: 止めた後の解き直し（Refiner.result）だけの関数ごとの時間
    const resultProf = process.env.REAL_RESULT_PROFILE && !cached ? await startProfile() : null;
    const res = cached ?? refiner!.result(end, undefined, (q) => (mainQuick = { ms: Math.round(performance.now() - mainT0), r: q }));
    const mainMs = Math.round(performance.now() - mainT0);
    if (resultProf) {
      const p = await resultProf();
      process.stdout.write(`止めた後の解き直しの関数ごとの時間（${mainMs}ms）\n${summarize(p.nodes, p.interval, 1, Number(process.env.TOP ?? 40))}\n`);
    }
    if (oracle && oracleTruth && process.env.REAL_ORACLE_OUT) {
      const tm = oracleTruth.moves;
      const want = canonical(tm.map((m) => m.move));
      const tStart = Uint8Array.from(oracleTruth.startState);
      const solveMs = Math.round(performance.now() - r0);
      const row = {
        name: process.env.REAL_NAME ?? file.split("/").pop(),
        mode: process.env.REAL_ORACLE,
        tags: process.env.REAL_ORACLE_TAGS ?? "L,R",
        stats: Object.fromEntries(["L", "R"].map((k) => [k, oracle.stats(k)])),
        ...(refiner
          ? {
              solved: res.solved,
              method: res.method,
              stage: res.decodeStage ?? null,
              deep: refiner.deepUsed,
              solveMs,
              readMs: Math.round(refineMs),
              refined: refiner.frames,
              moves: res.moves.length,
              inferred: res.moves.filter((m) => m.inferred).length,
              same: res.solved && (!res.startState || statesEqual(Uint8Array.from(res.startState), tStart)) && canonical(res.moves.map((m) => m.move)).join() === want.join(),
              wrongSure: res.solved ? wrongSure(res.moves, want).wrong : null,
              wrongByState: res.solved ? wrongByState(res.moves, tm, Uint8Array.from(res.startState ?? oracleTruth.startState)).wrong : null,
              wrongAt: res.solved ? wrongByState(res.moves.map((m) => ({ ...m, t: m.start })), tm, Uint8Array.from(res.startState ?? oracleTruth.startState)).at : null,
              answer: res.moves.map((m) => [m.move, Math.round(m.start), Math.round(m.end), m.inferred ? 1 : 0]),
              start: res.start,
              end: res.end,
              startUncertain: res.startUncertain,
              endUncertain: res.endUncertain,
              truthStart: tm[0].start,
              truthEnd: tm[tm.length - 1].end,
              truthMoves: tm.length,
            }
          : {}),
      };
      appendFileSync(process.env.REAL_ORACLE_OUT, `${JSON.stringify(row)}\n`);
      // REAL_ORACLE_LOG=ファイル: 入れたマス（精密解析 R。t・面・マス・ID・理由・risk・move）
      if (process.env.REAL_ORACLE_LOG) writeFileSync(process.env.REAL_ORACLE_LOG, JSON.stringify({ inj: oracle.log, reads: oracle.reads }));
    }
    if (refiner && refFile) writeFileSync(refFile, JSON.stringify(res));
    // REAL_EDGES_OUT=ファイル: タイムの端の棚卸し（docs/history.md の「タイムの端」）。端ごとに、端の手・層の向き・端のまわりの見え方・
    // リアルタイムの開始と停止の時刻（書き出しの live.startT・endT か REAL_LIVE_EDGES=開始,停止（秒））を 1 行の JSON で足す。
    // REAL_EDGE_VARIANTS=base,old,A,…: 手の時刻の案（精密解析の engine.timing。EDGE_VARIANTS）ごとに Refiner.result を出し直す（解き直しは同じ答え: 上の vi.mock）。
    // REAL_EDGE_STOP=at,until（秒）: 止めた時刻（RefineInput.stop。書き出しは書き出しのまま）
    if (refiner && process.env.REAL_EDGES_OUT) {
      const es = process.env.REAL_EDGE_STOP?.split(",").map((x) => Number(x) * 1000);
      if (es) refiner.setStop({ at: es[0], until: es[1] ?? es[0] });
      const le = process.env.REAL_LIVE_EDGES?.split(",").map((x) => Number(x) * 1000);
      const live = exp?.analysis.live ? { startT: exp.analysis.live.startT, endT: exp.analysis.live.endT, how: exp.analysis.live.how ?? null } : le ? { startT: le[0], endT: le[1], how: null } : null;
      const firstObs = refiner.engine.observationLog.find((o) => o.faces.length)?.t ?? null;
      for (const v of (process.env.REAL_EDGE_VARIANTS ?? "base").split(",")) {
        putTiming({ ...baseTiming, ...EDGE_VARIANTS[v] });
        (refiner.engine as unknown as { timingCache: Map<string, unknown> }).timingCache.clear();
        const r = v === "base" && !es && !process.env.REAL_EDGE_VARIANTS ? res : refiner.result(end);
        const ms = r.moves;
        const side = (which: "start" | "end") => {
          if (!ms.length) return null;
          const k = which === "start" ? Math.max(0, ms.findIndex((m) => !m.inferred || m.start === r.start)) : ms.length - 1;
          const m = ms[k];
          const t = which === "start" ? m.start : m.end;
          const win: [number, number] = which === "start" ? [t - 250, t + 150] : [t - 150, t + 250];
          // 案 A をこの手に直接当てた時刻（今の方法で確かな端とのずれを見るため）。観測の時刻 t0・t は、まとめる前の手（raw）の同じ手から
          const raw = (r.raw ?? []).filter((x) => moveFace(x.move) === moveFace(m.move)).sort((a, b) => Math.abs(a.start - m.start) - Math.abs(b.start - m.start))[0];
          const ft = raw ? faceTurnTiming(refiner.engine.frames, { move: raw.move, orient: m.orient, t0: raw.t0, t: raw.t }, { ...DEFAULT_TIMING, faceTurn: true }) : null;
          return { move: MOVE_NAMES[m.move], orient: m.orient, inferred: !!m.inferred, exact: m.exact, start: m.start, end: m.end, t0: raw?.t0 ?? null, t: raw?.t ?? null, ft, ...layerSide(m.move, m.orient), sight: layerSight(edgeFrames, m.move, m.orient, win[0], win[1]) };
        };
        const row = {
          name: process.env.REAL_NAME ?? file.split("/").pop(),
          variant: v,
          solved: r.solved,
          method: r.method,
          stage: r.decodeStage ?? null,
          n: ms.length,
          inferred: r.inferred,
          moves: ms.map((x) => `${MOVE_NAMES[x.move]}${x.inferred ? "?" : ""}`).join(" "),
          timed: ms.map((x) => ({ move: x.move, start: Math.round(x.start), end: Math.round(x.end), ...(x.inferred ? { inferred: true } : {}) })),
          startState: r.startState ?? null,
          start: r.start,
          end: r.end,
          gapped: !!r.gapped,
          startUncertain: r.startUncertain,
          endUncertain: r.endUncertain,
          startMoveInferred: r.startMoveInferred,
          endMoveInferred: r.endMoveInferred,
          edgeInfo: { ...refiner.edgeInfo },
          stopCut: r.stopCut ?? null,
          endApproxMs: r.endApproxMs ?? null,
          firstObs,
          live,
          stop: es ?? (exp?.analysis.input.stop ? [exp.analysis.input.stop.at, exp.analysis.input.stop.until] : null),
          raw0: r.raw?.[0] ?? null,
          rawN: r.raw?.[r.raw.length - 1] ?? null,
          edges: { start: side("start"), end: side("end") },
          app: exp?.analysis.result ? { start: exp.analysis.result.start, end: exp.analysis.result.end, startUncertain: exp.analysis.result.startUncertain, endUncertain: exp.analysis.result.endUncertain, solved: exp.analysis.result.solved, analysis: exp.solve?.analysis ?? null } : null,
        };
        appendFileSync(process.env.REAL_EDGES_OUT, `${JSON.stringify(row)}\n`);
        out.push(`端（${v}）: 開始 ${r.start === null ? "-" : (r.start / 1000).toFixed(3)}${r.startUncertain ? "（不確か）" : ""}・終了 ${r.end === null ? "-" : (r.end / 1000).toFixed(3)}${r.endUncertain ? "（不確か）" : ""}・${row.edges.start?.side ?? "-"}/${row.edges.end?.side ?? "-"}`);
      }
      putTiming(baseTiming);
      // REAL_EDGE_FRAMES=ファイル: 端（出した答えの最初・最後の手）の前後 800ms のフレームの面（格子 H・ID・指・ずれ）
      if (process.env.REAL_EDGE_FRAMES && res.moves.length) {
        const a = res.moves[0].start;
        const b = res.moves[res.moves.length - 1].end;
        writeFileSync(process.env.REAL_EDGE_FRAMES, JSON.stringify({ start: a, end: b, first: res.moves[0], last: res.moves[res.moves.length - 1], frames: edgeFrames.filter((f) => Math.abs(f.t - a) < 800 || Math.abs(f.t - b) < 800) }));
      }
    }
    // ふつうの動画（スロー撮影など）でも REAL_OUT に 1 行（本体の結果はないので app* はなし。fps 別の比べ: scripts/fps/）
    if (!exp && refiner && process.env.REAL_OUT)
      appendFileSync(process.env.REAL_OUT, `${JSON.stringify({ file, solved: res.solved, method: res.method, moves: res.moves.length, inferred: res.moves.filter((m) => m.inferred).length, movesList: res.moves.map((m) => ({ m: MOVE_NAMES[m.move], s: Math.round(m.start), e: Math.round(m.end), i: !!m.inferred })), start: res.start, end: res.end, startUncertain: res.startUncertain, endUncertain: res.endUncertain, stage: res.decodeStage ?? null, readMs: Math.round(refineMs), solveMs: Math.round(performance.now() - r0), refined: refiner.frames, recog: recogStats(), deepUsed: refiner.deepUsed, refineEvery: REFINE_EVERY, refineFps: REFINE_FPS || null, captureFps: Number(process.env.REAL_CAPTURE_FPS ?? 0) || null })}\n`);
    if (refiner?.latticeReader) out.push(`格子の追跡の読み: ${JSON.stringify(refiner.latticeReader.stats)}`);
    // 書き出した録画: 録画の設定と、本体の結果との比べ
    if (exp) {
      const a = exp.analysis;
      const rc = exp.recorder;
      const sec = (t?: number | null) => (t === undefined || t === null ? "-" : `${((t - exp.timeOriginUs / 1000) / 1000).toFixed(3)}s`);
      out.push(`書き出した録画: ${rc.codec}（${rc.hw ?? "?"}）・${(rc.bitrate / 1e6).toFixed(1)}Mbps・${rc.width}×${rc.height}・圧縮に回した ${rc.frames}・間引いた ${rc.dropped}・${exp.device?.ua ?? ""}`);
      out.push(`  時刻は録画の始まりから: 回し始め（リアルタイム）${sec(a.live?.startT)}・止めた ${sec(a.live?.endT)}（${a.live?.how ?? "-"}）・インスペクションの終わり ${sec(a.solvingFrom)}・解析の範囲の終わり ${sec(a.input.to)}・${plan?.note}`);
      const di = a.result?.decodeInfo;
      if (di) out.push(`  本体の復号: ${di.decoded} 枚（YUV のまま ${di.copied}・${di.format ?? "?"}・${di.matrix ?? "?"}・${di.fullRange ? "full" : "limited"}）・精密に処理 ${di.refined}・飛ばした ${di.gated}／手元: 精密に処理 ${refiner?.frames ?? "-"}・飛ばした ${refiner?.gated ?? "-"}${di.copied < di.decoded ? "（本体は canvas で画素にしたので、同じ画素にならない）" : ""}`);
      // REAL_APP_TRUTH=ファイル: 本体の結果を piecesBench の正解の形（buildTruth の BT_OUT と同じ { startState, moves }）で書き出す
      // （PB_TRUTH にそのフォルダを渡す。本当の正解ではなく、本体の解析と比べるため）
      if (process.env.REAL_APP_TRUTH && a.result?.solved) writeFileSync(process.env.REAL_APP_TRUTH, JSON.stringify({ startState: a.result.startState ?? a.input.state, moves: a.result.moves, note: "app" }));
      if (exp.summary) out.push(`要約（アプリ）:\n  ${summaryLines(exp.summary).join("\n  ")}`);
      if (!a.result) out.push(`  本体の結果なし（${a.error ?? (a.pending ? "解析中に書き出した" : "?")}）`);
      else if (refiner) {
        const diff = compareResults(a.result, res);
        // REAL_OUT=ファイル: 1 行の JSON（アプリの結果と同じか・手元の結果。scripts/real-table.mjs が読む）
        // 時間（Node）: 認識（精密解析に渡したフレームの処理）・解き直し（result）。段は 1 回目・深い解き直し（decodeStage）
        if (process.env.REAL_OUT) appendFileSync(process.env.REAL_OUT, `${JSON.stringify({ file, sameAsApp: sameAsApp ? diff.length === 0 : null, diff, solved: res.solved, method: res.method, moves: res.moves.length, inferred: res.moves.filter((m) => m.inferred).length, start: res.start, end: res.end, stage: res.decodeStage ?? null, appStage: a.result.decodeStage ?? null, readMs: Math.round(refineMs), solveMs: Math.round(performance.now() - r0), refined: refiner.frames, appRefined: a.result.decodeInfo?.refined ?? null, recog: recogStats(), cfg: process.env.REAL_REFINE_CFG ?? null, deepUsed: refiner.deepUsed, appSolved: a.result.solved, appInferred: a.result.moves.filter((m) => m.inferred).length, appMoves: a.result.moves.length, appStart: a.result.start, appEnd: a.result.end, startUncertain: res.startUncertain, endUncertain: res.endUncertain, refineEvery: REFINE_EVERY, refineFps: REFINE_FPS || null, movesList: res.moves.map((m) => ({ m: MOVE_NAMES[m.move], s: Math.round(m.start), e: Math.round(m.end), i: !!m.inferred })), appMovesList: a.result.moves.map((m) => ({ m: MOVE_NAMES[m.move], s: Math.round(m.start), e: Math.round(m.end), i: !!m.inferred })) })}\n`);
        out.push(sameAsApp ? `アプリの結果と同じ: ${diff.length ? "いいえ" : "はい"}` : `アプリの結果との違い（条件を変えたので参考）: ${diff.length ? "" : "なし"}`);
        for (const d of diff) out.push(`  ${d}`);
        if (process.env.REAL_EXPECT_SAME && diff.length) {
          console.log(out.join("\n"));
          throw new Error("アプリの結果と違う");
        }
      }
    }
    // REAL_STATS_OUT=ファイル: 読める量の物差し（実機の録画と x264 を同じ物差しで比べる）
    if (statOn) {
      const ref = process.env.REAL_STATS_REF ? (JSON.parse(readFileSync(process.env.REAL_STATS_REF, "utf8")) as RefineResult) : null;
      const rr = process.env.REAL_STATS_RANGE?.split(",").map((x) => Number(x) * 1000);
      const base = ref ?? res;
      const range: [number, number] | null = rr ? [rr[0], rr[1]] : base.start !== null && base.end !== null ? [base.start, base.end] : null;
      if (range) {
        // 誤読の物差しの正解の代わり: 本体の結果（書き出し）か、この解析の結果（完成まで届いたものだけ）
        const truthRes = (exp?.analysis.result?.solved ? exp.analysis.result : null) ?? (base.solved ? base : null);
        const truthState = truthRes?.startState ?? (exp ? exp.analysis.input.state : Array.from(start));
        const st = readStats(range, allTimes, statFrames, statSights, truthRes ? { state: truthState, moves: truthRes.moves } : undefined);
        const app = exp?.analysis.result;
        const row = { name: process.env.REAL_NAME ?? file.split("/").pop(), label: process.env.REAL_STATS_LABEL ?? (exp ? "実機" : "動画"), layout, ...st, solved: res.solved, method: res.method, moves: res.moves.length, inferred: res.moves.filter((m) => m.inferred).length, ...(exp ? { recorder: exp.recorder, device: exp.device?.ua, waitMs: exp.analysis.waitMs, app: app ? { solved: app.solved, inferred: app.moves.filter((m) => m.inferred).length, moves: app.moves.length } : null, analysis: exp.solve?.analysis } : {}) };
        appendFileSync(process.env.REAL_STATS_OUT!, `${JSON.stringify(row)}\n`);
        out.push(`読める量（${(range[0] / 1000).toFixed(2)}〜${(range[1] / 1000).toFixed(2)}s）: ${st.fps}fps（間隔の中央 ${st.medianMs}ms・抜け ${st.holes} か所 ${st.missing} 枚）・1 フレームに読めたマス ${st.cells}・ピース ${st.pieces}・確かな読みのない 1 秒より長い区間 ${st.gaps1}（${st.gaps1Sec} 秒）・いちばん長い ${st.longest} 秒・面が組めない ${(st.faceless * 100).toFixed(1)}%・指 ${(st.masked * 100).toFixed(1)}%${st.misread !== undefined ? `・誤読 ${(st.misread * 100).toFixed(2)}%（${st.misreadReads}）` : ""}`);
      } else out.push("読める量: 範囲が決まらない（REAL_STATS_RANGE か REAL_STATS_REF を渡す）");
    }
    // REAL_METHODS=old,v1,and・REAL_METHODS_OUT=ファイル: 同じ読みで解き直しの方法ごとに結果を 1 行ずつ足す（REAL_PIECES=1 と一緒に:
    // ピースの材料を集めるため）。タイムの端の前の決まり（端の手が inferred なら時刻も不確か）での不確かさも出す
    if (refiner && process.env.REAL_METHODS && process.env.REAL_METHODS_OUT) {
      const inp = (refiner as unknown as { input: { pieces?: boolean | "v1" | "and"; state: number[] } }).input;
      const cc0 = (inp as { confirmCheck?: "all" | "fine" | "off" }).confirmCheck;
      const ml0 = (inp as { meetLost?: RefineInputMeetLost }).meetLost;
      // REAL_METHODS_STOP=44.93,45.13（秒）: 止めた時刻（RefineInput.stop）を渡して方法ごとに出す（stopCut まで本体の流れと同じに）
      const ms0 = process.env.REAL_METHODS_STOP?.split(",").map((x) => Number(x) * 1000);
      if (ms0) refiner.setStop({ at: ms0[0], until: ms0[1] ?? ms0[0] });
      // thin（読みが薄い区間だけ候補を広げる: RefineInput.thin。REAL_THIN='{"beamWidth":512}' で上書き）: 前向きは本体ではソルブ中に進めておく分なので、
      // その設定で観測を通し直したもの（時間は fwdMs に別に出す）に差し替えてから result を呼ぶ（解き直しの時間に前向きを入れない）
      const rf = refiner as unknown as { forward: OfflineForward | null; offlineOptions(): OfflineOptions };
      const baseForward = rf.forward;
      // REAL_CAPS='{"bl1":{"backLostMs":1000},…}': 解き直しの打ち切り（RefineInput.cap）の名前。方法の名前の先頭に使う（bl1・bl1-deep5 など）
      const caps = JSON.parse(process.env.REAL_CAPS ?? "{}") as Record<string, { backLostMs?: number; bridgeSteps?: number }>;
      let oldFwdMs: number | null = null; // 今の前向き（thin でない方法で共通）を観測から通し直した時間
      for (const m of process.env.REAL_METHODS.split(",")) {
        // thin・thinA・thinF-nodeep など: REAL_THINS='{"A":{…},"F":{…}}' のその名前の設定（なければ REAL_THIN か既定）。-nodeep は 2 回目をしない。
        // -deep20m など: 2 回目を評価した候補 2000 万で打ち切る（RefineInput.deepEvals。m = 100 万）
        // -cap20 など: 2 回目の探す所を 20 秒で打ち切る（RefineInput.deepMs）。-sq3m など: 2 回目の探す所を評価した候補 300 万で（deepSearchEvals）
        const capS = /-cap(\d+(\.\d+)?)$/.exec(m)?.[1];
        const sqM = /-sq(\d+(\.\d+)?)m$/.exec(m)?.[1];
        // -ml1w1000（最後に）: RefineInput.meetLost（後ろ向きが観測と合わない観測 1 個以上の前後 1000ms。docs/history.md の「1 回目の meet の偽の確定（1×1）」）
        let mm = m;
        const mlM = /-ml(\d+)w(\d+)$/.exec(mm);
        mm = mm.replace(/-ml\d+w\d+$/, "");
        // -mloff: しない。どちらも付けなければ Refiner の入力のまま（既定は前後 1 秒。meetLost を持たない書き出しは off）
        const mlOff = /-mloff$/.test(mm);
        mm = mm.replace(/-mloff$/, "");
        (inp as { meetLost?: unknown }).meetLost = mlM ? { run: Number(mlM[1]), ms: Number(mlM[2]) } : mlOff ? "off" : ml0;
        // -ccall・-ccfine・-ccoff: 1 回目の meet 以外の答えの確定の手の確かめ（RefineInput.confirmCheck）。付けなければ Refiner の入力のまま
        // （既定は all。confirmCheck を持たない書き出しは off）
        const cc = /-cc(all|fine|off)$/.exec(mm)?.[1] as "all" | "fine" | "off" | undefined;
        const head = mm
          .replace(/-cc(all|fine|off)$/, "")
          .replace(/-(cap\d+(\.\d+)?|sq\d+(\.\d+)?m)$/, "")
          .replace(/-(eager|prev)$/, "")
          .replace(/-(nodeep|deep\d+(\.\d+)?m)$/, "");
        const deepM = /-deep(\d+(\.\d+)?)m$/.exec(mm)?.[1];
        const deepEvals = deepM ? Number(deepM) * 1e6 : undefined;
        const isThin = head.startsWith("thin");
        const tkey = head.slice(4);
        const cap = caps[head];
        inp.pieces = head === "old" || head === "light" || isThin || cap ? false : (head as "v1" | "and");
        // old は広げない（"light" が既定になる前の流れ）・light は今の既定（THIN_LIGHT）
        (inp as { thin?: unknown }).thin = isThin ? (JSON.parse(process.env.REAL_THINS ?? "{}")[tkey] ?? JSON.parse(process.env.REAL_THIN ?? "true")) : head === "light" ? "light" : false;
        (inp as { deep?: boolean }).deep = m.endsWith("-nodeep") ? false : undefined;
        (inp as { confirmCheck?: string }).confirmCheck = cc ?? cc0;
        // -eager: 1 回目の橋渡しを 2 回目の前に（RefineInput.defer: false。前の順番）
        // -prev: 前の流れ（1 回目の橋渡しを先に・2 回目の後ろ向きは時間だけ）
        (inp as { defer?: boolean }).defer = m.endsWith("-eager") || m.endsWith("-prev") ? false : undefined;
        (inp as { deepBackEvals?: number }).deepBackEvals = m.endsWith("-prev") ? Number.POSITIVE_INFINITY : undefined;
        (inp as { deepEvals?: number }).deepEvals = deepEvals;
        (inp as { deepMs?: number }).deepMs = capS ? Number(capS) * 1000 : undefined;
        (inp as { deepSearchEvals?: number }).deepSearchEvals = sqM ? Number(sqM) * 1e6 : undefined;
        (inp as { cap?: unknown }).cap = cap;
        let fwdMs: number | null = null;
        // 前向き（本体ではソルブ中に進めておく分）は方法ごとの広げ方（thin）で通し直す（解き直しの時間に前向きを入れない）
        const refeed = !inp.pieces;
        if (!refeed && !inp.pieces && oldFwdMs === null) {
          const f0 = performance.now();
          const pre = new OfflineForward(Uint8Array.from(inp.state as number[]), rf.offlineOptions());
          for (const o of refiner.engine.observationLog) pre.feed(o);
          oldFwdMs = Math.round(performance.now() - f0);
        }
        if (!refeed && !inp.pieces) fwdMs = oldFwdMs;
        if (refeed) {
          const f0 = performance.now();
          const pre = new OfflineForward(Uint8Array.from(inp.state as number[]), rf.offlineOptions());
          for (const o of refiner.engine.observationLog) pre.feed(o);
          fwdMs = Math.round(performance.now() - f0);
          rf.forward = pre;
        } else rf.forward = baseForward;
        const t0 = performance.now();
        const reused = reuse && m === "old";
        let quick: { ms: number; r: RefineResult } | null = reused ? mainQuick : null;
        const r = reused ? res : refiner.result(end, undefined, (q) => (quick = { ms: Math.round(performance.now() - t0), r: q }));
        const qr = quick as { ms: number; r: RefineResult } | null;
        const e = refiner.edgeInfo;
        const row = {
          name: process.env.REAL_NAME ?? file,
          method: m,
          used: r.method,
          quick: qr ? { ms: qr.ms, solved: qr.r.solved, gapped: !!qr.r.gapped, start: qr.r.start, end: qr.r.end, startUncertain: qr.r.startUncertain, endUncertain: qr.r.endUncertain, n: qr.r.moves.length } : null,
          solved: r.solved,
          moves: r.moves.map((x) => `${MOVE_NAMES[x.move]}${x.inferred ? "?" : ""}`).join(" "),
          inferred: r.inferred,
          start: r.start,
          end: r.end,
          startUncertain: r.startUncertain,
          endUncertain: r.endUncertain,
          startMoveInferred: r.startMoveInferred,
          endMoveInferred: r.endMoveInferred,
          oldStartUncertain: r.startUncertain || e.startByLayer,
          oldEndUncertain: r.endUncertain || (e.endByLayer && !e.endByLooks),
          ms: reused ? mainMs : Math.round(performance.now() - t0),
          piecesMs: Math.round(refiner.piecesMs),
          // まとめ（tests/debug/refinerCompare.debug.test.ts）の材料: 時刻つきの手・始まりの状態・打ち切り・完成の補い
          timed: r.moves.map((x) => ({ move: x.move, start: x.start, end: x.end, ...(x.inferred ? { inferred: true } : {}) })),
          startState: r.startState ?? null,
          forced: r.forced,
          gapped: !!r.gapped,
          stopCut: r.stopCut ?? null,
          endApproxMs: r.endApproxMs ?? null,
          stop: ms0 ?? null,
          // 調査用: 解き直しが実際に使った止めた時刻（書き出しは書き出しの値。[止めた時刻, 止めると決めた時刻]）
          stopUsed: (({ stop: x }) => (x ? [x.at, x.until] : null))((refiner as unknown as { input: { stop?: { at: number; until: number } } }).input),
          stopTried: refiner.stopTried,
          stage: r.decodeStage ?? null,
          deepTimedOut: refiner.deepTimedOut,
          fwdMs,
          cap: cap ?? null,
          deepEvals: deepEvals ?? null,
          passes: refiner.passes,
          fallback: refiner.fallback,
          confirmChecked: refiner.confirmChecked,
          meetLostChecked: refiner.meetLostChecked,
          meetLostSpans: refiner.meetLostSpans,
          confirmEdges: refiner.confirmEdges,
          stats: refiner.stats,
          recog: recogStats(),
          cfg: process.env.REAL_REFINE_CFG ?? null,
        };
        appendFileSync(process.env.REAL_METHODS_OUT, JSON.stringify(row) + "\n");
      }
    }
    // REAL_STOP=44.97 または 44.93,45.13（秒。ライブが揃ったと判断して止めた: 揃いが見え始めたフレーム・止めると決めたフレーム）。
    // "|" で区切って複数: 同じ読みで、止めた時刻で打ち切った結果も出す（RefineInput.stop。src/track/stopCut.ts）。REAL_STOP_OUT=ファイルに、
    // 打ち切らない結果と打ち切った結果を 1 行ずつ足す。REAL_TIMING_DBG=1: 打ち切った最後の手の前後のフレーム
    if (refiner && process.env.REAL_STOP) {
      const fmt = (r: RefineResult) => ({ solved: r.solved, method: r.method, n: r.moves.length, moves: r.moves.map((x) => `${MOVE_NAMES[x.move]}${x.inferred ? "?" : ""}`).join(" "), inferred: r.inferred, start: r.start, end: r.end, startUncertain: r.startUncertain, endUncertain: r.endUncertain, startState: r.startState ?? null, stopCut: r.stopCut ?? null, endApproxMs: r.endApproxMs ?? null });
      for (const spec of process.env.REAL_STOP.split("|")) {
        const [a, b] = spec.split(",").map((x) => Number(x) * 1000);
        refiner.setStop({ at: a, until: b ?? a });
        const t0 = performance.now();
        const rc = refiner.result(end);
        refiner.setStop(undefined);
        const ms = Math.round(performance.now() - t0);
        out.push(`止めた時刻（${spec} 秒）で打ち切った精密解析（${ms}ms）: ${rc.stopCut ? JSON.stringify(rc.stopCut) : "打ち切らない"}・${rc.moves.length} 手・終了 ${rc.end === null ? "-" : (rc.end / 1000).toFixed(3)}s${rc.endUncertain ? "（不確か）" : ""}・推定 ${rc.inferred}`);
        out.push(`  手順 ${fmt(rc).moves}`);
        if (process.env.REAL_TIMING_DBG) {
          const lm = rc.moves[rc.moves.length - 1];
          for (const f of refiner.engine.frames.filter((f) => f.t > lm.end - 300 && f.t < lm.end + 600)) out.push(`  DBG F ${(f.t / 1000).toFixed(3)} rest=${layerAtRest(f, lm.orient, Math.floor(lm.move / 3))} faces=${f.faces.map((x) => `${x.slot}:${(x.ids ?? []).join(",")}`).join(" ")}`);
        }
        if (process.env.REAL_ENDS) out.push(`  端の手（打ち切り）: 最後 ${JSON.stringify(rc.moves.slice(-2))} raw ${JSON.stringify(rc.raw?.slice(-3))} ${JSON.stringify(refiner.edgeInfo)}`);
        if (process.env.REAL_STOP_OUT) appendFileSync(process.env.REAL_STOP_OUT, `${JSON.stringify({ name: process.env.REAL_NAME ?? file, stop: spec, before: fmt(res), after: fmt(rc), tried: refiner.stopTried, ms })}\n`);
      }
    }
    if (rstat.frames) out.push(`精密解析の読み: 精密に処理した ${rstat.frames} 枚・面なし ${((100 * rstat.empty) / rstat.frames).toFixed(1)}%・平均 ${(rstat.faces / rstat.frames).toFixed(2)} 面・ID が読めたマス 平均 ${(rstat.ids / rstat.frames).toFixed(2)}`);
    if (refiner) out.push(`解き直しの段: ${JSON.stringify(refiner.passes)}・${JSON.stringify(refiner.stats)}`);
    out.push(`精密解析${cached ? "（書き出した結果）" : ""} ${(refineMs / frames).toFixed(1)}ms/フレーム（渡した ${refineFrames} 枚・計 ${(refineMs / 1000).toFixed(1)} 秒）・解き直し ${(performance.now() - r0).toFixed(0)}ms・${res.method}${refiner?.deepUsed ? "（2 回目の深い解き直し）" : ""}・${res.solved ? "完成まで" : "完成に届かない"}・推定した手 ${res.moves.filter((m) => m.inferred).length}${process.env.REAL_SHOW === "1" ? `・知らせ ${show.posts} 回 ${show.ms.toFixed(1)}ms` : ""}`);
    // REAL_MOTION_FRAMES=ファイル: 見えた通りの 3D の材料（当てはめのフレーム。四角ありの当てはめがあればそちら）を JSON で（layerMiss の LM_FRAMES）
    if (process.env.REAL_MOTION_FRAMES && refiner?.latticeReader) {
      const lr = refiner.latticeReader;
      const fr = (lr.motionLog.length ? lr.motionLog : lr.log).map((f) => ({ t: f.t, R: f.R, turn: f.turn, sight: Array.from(f.sight), pose: f.pose, markers: f.markers }));
      writeFileSync(process.env.REAL_MOTION_FRAMES, JSON.stringify({ cam: lr.cam, quads: lr.motionLog.length > 0, frames: fr }));
    }
    if (refiner?.gridStats.frames) out.push(`案2（格子のマスを画素で読む）: ${refiner.gridStats.frames} 枚で ${refiner.gridStats.cells} マス（1 フレーム ${(refiner.gridStats.cells / refiner.gridStats.frames).toFixed(2)}）・${(refiner.gridStats.ms / refiner.gridStats.frames).toFixed(2)}ms/フレーム`);
    if (NATIVE_SIM && refiner) {
      const ls = refiner.liveStageMs;
      const n = Math.max(1, ls.frames);
      if (process.env.REAL_NATIVE_TIMES) writeFileSync(process.env.REAL_NATIVE_TIMES, JSON.stringify(refiner.simTimes));
      out.push(`Swift の読みの代わり（${ls.frames} 枚）: 1 枚 検出と当てはめ ${(refiner.stageMs.recognize / n).toFixed(2)}ms・読みにする ${(ls.lattice / n).toFixed(2)}ms・追跡 ${(ls.track / n).toFixed(2)}ms`);
    }
    if (refiner?.stageMs.frames) {
      const sm = refiner.stageMs;
      out.push(`精密に処理した 1 フレームの内訳（${sm.frames} 枚）: 認識 ${(sm.recognize / sm.frames).toFixed(2)}ms・キューブ当てはめ ${(sm.lattice / sm.frames).toFixed(2)}ms・追跡（前向きの探索を含む） ${(sm.track / sm.frames).toFixed(2)}ms`);
      const ls = refiner.liveStageMs;
      out.push(`読みの遅れの見積もり（処理時間 ×${LAG_K}・最後のフレームの時点）: 全部 JS ${((lagJs - lagLastT) / 1000).toFixed(1)} 秒・検出は Swift ${((lagNative - lagLastT) / 1000).toFixed(1)} 秒`);
      const lr = refiner.latticeReader;
      if (lr) out.push(`キューブ当てはめの焦点距離 ${(lr.cam.f / (2 * lr.cam.cx > 2 * lr.cam.cy ? 2 * lr.cam.cx : 2 * lr.cam.cy)).toFixed(3)} × 長辺`);
      if (SHARE) out.push(`ライブの読みで済ませたフレーム ${shareUsed} 枚（録画を読んだ ${sm.frames} 枚）: 1 枚 キューブ当てはめ ${(ls.lattice / Math.max(1, ls.frames)).toFixed(2)}ms・追跡 ${(ls.track / Math.max(1, ls.frames)).toFixed(2)}ms`);
    }
    out.push(`精密解析の手順（${res.moves.length} 手） ${res.moves.map((m) => `${MOVE_NAMES[m.move]}${m.inferred ? "?" : ""}`).join(" ")}`);
    if (process.env.REAL_ENDS) out.push(`端の手: 最初 ${JSON.stringify(res.moves.slice(0, 3))} raw ${JSON.stringify(res.raw?.slice(0, 3))} / 最後 ${JSON.stringify(res.moves.slice(-2))} raw ${JSON.stringify(res.raw?.slice(-2))}`);
    out.push(`精密解析の時刻 開始 ${res.start === null ? "-" : (res.start / 1000).toFixed(3)}s${res.startUncertain ? "（不確か）" : ""}・終了 ${res.end === null ? "-" : (res.end / 1000).toFixed(3)}s${res.endUncertain ? "（不確か）" : ""}`);
    // 精密解析の手順と時刻を本当の動きとみなし、ライブが 3D に出した状態が同じだった時間の割合（回している間・その後 SETTLE_MS は除く）
    if (res.solved || !end) {
      let state: Uint8Array = Uint8Array.from(start);
      let k = 0;
      // all: 動画全体・solve: 最初の手の回し始め〜最後の手の回し終わり + 1 秒
      const acc = { all: { same: 0, counted: 0 }, solve: { same: 0, counted: 0 } };
      let worst = { from: 0, to: 0 };
      let runFrom: number | null = null;
      const s0 = res.start ?? res.moves[0]?.start ?? Infinity;
      const s1 = (res.end ?? res.moves[res.moves.length - 1]?.end ?? -Infinity) + 1000;
      for (let i = 0; i < shownLog.length; i++) {
        const { t } = shownLog[i];
        while (k < res.moves.length && res.moves[k].end <= t) state = applyMove(state, res.moves[k++].move);
        const busy = (k < res.moves.length && res.moves[k].start <= t) || (k > 0 && t - res.moves[k - 1].end < SETTLE_MS);
        if (busy) continue;
        const dt = (shownLog[i + 1]?.t ?? t) - t;
        const eq = statesEqual(state, shownLog[i].state);
        for (const [key, on] of [["all", true], ["solve", t >= s0 && t <= s1]] as const) {
          if (!on) continue;
          acc[key].counted += dt;
          if (eq) acc[key].same += dt;
        }
        if (eq) runFrom = null;
        else {
          runFrom ??= t;
          if (t + dt - runFrom > worst.to - worst.from) worst = { from: runFrom, to: t + dt };
        }
      }
      // 遅れを許した一致: 回している間も数える。時刻 t に 3D に出した状態が、t - LAG_MS から t までのどこかの本当の状態
      // （回し始めた手は回し終えたとみなしてもよい）と同じだった時間の割合。速い手順では「回していない間」がほとんどなく、上の割合は
      // 数える時間が 1 秒に満たない
      const lagged = LAGS.map((lag) => {
        let same = 0;
        let counted = 0;
        for (let i = 0; i < shownLog.length; i++) {
          const { t } = shownLog[i];
          if (t < s0 || t > s1) continue;
          const dt = (shownLog[i + 1]?.t ?? t) - t;
          let st: Uint8Array = Uint8Array.from(start);
          let ok = false;
          for (let j = 0; j <= res.moves.length && !ok; j++) {
            // j 手回した状態が、t - lag〜t の間にあったか（j 手目の回し始め <= t、j + 1 手目の回し終わり > t - lag）
            const began = j === 0 || res.moves[j - 1].start <= t;
            const still = j === res.moves.length || res.moves[j].end > t - lag;
            if (began && still && statesEqual(st, shownLog[i].state)) ok = true;
            if (j < res.moves.length) st = applyMove(st, res.moves[j].move);
          }
          counted += dt;
          if (ok) same += dt;
        }
        return `${lag}ms ${((same / Math.max(1, counted)) * 100).toFixed(1)}%`;
      });
      out.push(`ライブの 3D の一致（ソルブ中、回している間も数える。遅れを許す）: ${lagged.join("・")}`);
      const pct = (a: { same: number; counted: number }) => `${((a.same / Math.max(1, a.counted)) * 100).toFixed(1)}%（${(a.counted / 1000).toFixed(1)} 秒のうち）`;
      out.push(`ライブの 3D が精密解析の状態と同じだった時間（回している間・その後 ${SETTLE_MS}ms を除く）: ソルブ中 ${pct(acc.solve)}・全体 ${pct(acc.all)}・いちばん長く違ったまま ${((worst.to - worst.from) / 1000).toFixed(2)} 秒（${(worst.from / 1000).toFixed(2)}〜${(worst.to / 1000).toFixed(2)}s）`);
    }
  }
  if (process.env.REAL_TRUTH) {
    const truth = simplifyMoves(parseMoves(process.env.REAL_TRUTH).map((move, i) => ({ move, t: i, orient: 0 }))).map((m) => MOVE_NAMES[m.move]).join(" ");
    out.push(`正解 ${truth}・ライブ ${liveMoves === truth || statesEqual(applyMoves(start, liveMoves), applyMoves(start, truth)) ? "一致" : "違う"}`);
  }
  console.log(out.join("\n"));
}, 3600000);
