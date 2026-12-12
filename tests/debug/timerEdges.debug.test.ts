// タイマーの開始・停止の判定を、実物の動画でライブが処理したフレームの読み（realVideo.debug.test.ts の REAL_READINGS。sight 付き）に
// 通し直して、前の判定（tests/debug/lib/oldTimer.ts）と今の判定（src/app/startDetect.ts・stopDetect.ts）を並べる。本当の手の時刻は
// 精密解析の結果（REAL_REF で書き出したもの）。ライブの追跡は本体と同じ設定で、インスペクションの始まりにスクランブルの状態から始める
// （本体ではスクランブルの状態に着いたときにインスペクションになる）。
//   TE_DIR=~/rv TE_SETS="4970:15:0,5046:15:10.10"（名前:fps:インスペクションの始まり（秒）。read-名前-fps.json・ref-名前.json）
//   TE_DUMP=1（開始・停止を決めたときの様子）・TE_MIN=10・TE_HOLD=200（今の停止の枚数・続く長さ）
//   TE_TRACE=1（本当の回し終わりの 800ms 前〜1 秒後のフレームごとの見え方と追跡）・TE_ONE=0（1 面の見え方の追跡の揃いを待たない: ?stopone=0。既定は本体と同じ 400）・
//   TE_FULL・TE_BREAK・TE_BREAKN（揃いが落ち着いたフレーム settledAt の決まり: ?stopsettle。TE_EDGES_OUT の settle）
//   実機の書き出しを、アプリが実際に処理したフレームで: node scripts/real/app-readings.mjs 書き出しのフォルダ 出力 → TE_DIR=出力 TE_SETS=（出た行）
// 出すもの（1 本ごと・合計）:
//   開始: 決めた時刻 − 本当の回し始め（遅れ。負 = 回す前に始めた: 間違って始まった）、開始の時刻の誤差
//   停止: 決めた時刻 − 本当の回し終わり（遅れ。負 = 間違って止まった）、止まらなかった。間違って止める判定の回数は、本当の最初の手を
//         回し終えてから最後の手の回し終わりまで判定を回し続け、止めると決めた回数（決めたらやり直す）
import { appendFileSync, readFileSync } from "node:fs";
import { it } from "vitest";
import { ARUCO_REFS } from "../../src/aruco/palette";
import { type CubeState, applyMove } from "../../src/cube/model";
import { StartDetector } from "../../src/app/startDetect";
import { StopDetector } from "../../src/app/stopDetect";
import { solvedView } from "../../src/track/homeView";
import { TrackerEngine, type TrackUpdate } from "../../src/track/engine";
import type { FrameReading } from "../../src/track/observer";
import type { SightFrame } from "../../src/track/sight";
import { slotsPlausible } from "../../src/track/slotCheck";
import type { RefineResult } from "../../src/vision/refine";
import { OldStartDetector, OldStopDetector } from "./lib/oldTimer";
import { ARUCO_OBSERVER, LIVE_OBSERVER } from "../../src/track/observer";
import { LIVE_TRACKED_ORIENT } from "../../src/track/orient";

// 本体のライブ（src/app/controller.ts の liveEngineOptions。liveReplay.debug.test.ts と同じ）
// ソルブ中のライブの状態の推定（EngineOptions.pieces）は、本体と同じく今の判定で始めたフレームから有効にする。
// TE_OLD=1: 推定を使わない（向きを別に追う版: 2026-11-22 の #113）・TE_OLD=2: さらに向きも追わない（その前）
const OLD = process.env.TE_OLD ?? "";
const liveEngineOptions = () => ({ observer: { ...ARUCO_OBSERVER, ...LIVE_OBSERVER }, decoder: { priorWeight: 0, confirmMargin: 1, deepHyps: 4, bridgeDepth: 5, ...(OLD === "2" ? {} : { trackedOrient: LIVE_TRACKED_ORIENT }) }, snapToView: true, recover: true, orient: OLD !== "2", ...(OLD ? {} : { pieces: false }) });

type Reading = FrameReading & { sight?: SightFrame };

interface Edge {
  decided: number | null; // 決めたフレームの時刻
  at: number | null; // 開始・停止の時刻
  note?: string;
  liveEnd?: number;
  settle?: number | null; // 揃いが落ち着いたフレーム（StopDetector.settledAt）
}

// 判定の組: 開始は前・今、停止は「前（追跡 + 色）」「今（ID + 照らした追跡）」と、追跡に頼らない経路だけのもの
type StopKind = "old" | "neu" | "oldLook" | "neuId";
const KINDS: { kind: StopKind; label: string; start: "old" | "neu" }[] = [
  { kind: "old", label: "前", start: "old" },
  { kind: "neu", label: "今", start: "neu" },
  { kind: "oldLook", label: "前（色だけ）", start: "old" },
  { kind: "neuId", label: "今（ID だけ）", start: "neu" },
];
const TOL_STOP = 100; // 精密解析の回し終わりは画素で詰めた時刻なので、フレームの時刻がこれだけ前でも間違いにしない
const TOL_START = 50;

class Stopper {
  private oldS = new OldStopDetector();
  private newS = new StopDetector({ min: Number(process.env.TE_MIN) || undefined, holdMs: process.env.TE_HOLD ? Number(process.env.TE_HOLD) : undefined, full: Number(process.env.TE_FULL) || undefined, breakReads: Number(process.env.TE_BREAK) || undefined, breakFrames: Number(process.env.TE_BREAKN) || undefined, oneFaceMs: process.env.TE_ONE ? Number(process.env.TE_ONE) : 400 });
  constructor(readonly kind: StopKind) {}
  reset(): void {
    this.oldS.reset();
    this.newS.reset();
  }
  // 止めると決めたら止める時刻と経路
  private track: TrackUpdate | null = null; // 最後の追跡の更新（本体の controller.store の track）
  push(t: number, sight: SightFrame | undefined, looks: boolean | undefined, u: TrackUpdate | null, status: string | undefined): { at: number; how: string; stop?: { at: number; until: number }; liveEnd?: number; settle?: number | null } | null {
    const k = this.kind;
    if (u) this.track = u;
    const lastEnd = (x: TrackUpdate) => (x.moves.length ? x.moves[x.moves.length - 1].t : t);
    if (k === "old" || k === "oldLook") {
      const a = this.oldS.frame(t, looks, status);
      if (a !== null) return { at: a, how: "色" };
      if (k === "old" && u?.solved) return { at: lastEnd(u), how: "追跡" };
      return null;
    }
    const a = this.newS.frame(t, sight);
    if (a !== null) return { at: a, how: "ID", stop: { at: a, until: t }, settle: this.newS.settledAt() };
    // 本体と同じ順（timer.ts）: 追跡の更新で揃っていなければ、1 面の見え方で待っていた揃いをやめる。待っていた揃いはフレームの見え方で止める
    if (k === "neu" && u && !u.solved) this.newS.trackedUnsolved();
    const cur = this.track;
    if (k === "neu" && cur && this.newS.trackedReady()) return { at: lastEnd(cur), how: "追跡（1 面で待った）", stop: { at: t, until: t }, liveEnd: cur.timings?.[cur.timings.length - 1]?.end ?? lastEnd(cur), settle: this.newS.settledAt() };
    // stop: 本体のタイマーが精密解析に渡す止めた時刻（timer.ts の finish: 追跡で止めたらその観測の時刻）
    // liveEnd: 本体の記録の止めた時刻（timer.ts の finish の endT: 追跡で止めたら最後の手の回し終わり。TE_EDGES_OUT に出す）
    if (k === "neu" && u?.solved && this.newS.trackedSolved(u.observation.t)) return { at: lastEnd(u), how: "追跡", stop: { at: u.observation.t, until: u.observation.t }, liveEnd: u.timings?.[u.timings.length - 1]?.end ?? lastEnd(u), settle: this.newS.settledAt() };
    return null;
  }
}

it("タイマーの開始・停止（前の判定と今の判定）", () => {
  const dir = (process.env.TE_DIR ?? `${process.env.HOME}/rv`).replace(/^~/, process.env.HOME ?? "");
  const sets = (process.env.TE_SETS ?? "4970:15:0").split(",").map((s) => {
    const [name, fps, from] = s.split(":");
    return { name, fps, from: Number(from ?? 0) * 1000 };
  });
  const dump = !!process.env.TE_DUMP;
  const rows: string[] = [];
  const tot = Object.fromEntries(KINDS.map((k) => [k.kind, { early: 0, lateStart: [] as number[], startErr: [] as number[], falseStop: 0, noStop: 0, stopLag: [] as number[], wrongStop: 0 }]));
  for (const set of sets) {
    const rd = JSON.parse(readFileSync(`${dir}/read-${set.name}-${set.fps}.json`, "utf8")) as { start: number[]; readings: Reading[] };
    const ref = JSON.parse(readFileSync(`${dir}/ref-${set.name}.json`, "utf8")) as RefineResult;
    // インスペクションの始まりの状態（本当の手順で、その時刻までに回し終えた手）と、本当の回し始め・回し終わり
    let target: CubeState = Uint8Array.from(rd.start);
    let first = -1;
    for (let i = 0; i < ref.moves.length; i++) {
      const m = ref.moves[i];
      if (m.end <= set.from) target = applyMove(target, m.move);
      else if (first < 0 && m.start >= set.from - 50) first = i;
    }
    if (first < 0) throw new Error(`${set.name}: インスペクションの後に手がない`);
    const truthStart = ref.moves[first].start;
    const truthEnd = ref.moves[ref.moves.length - 1].end;
    // TE_ENGINE='{"piecesMix":true}'・TE_PIECES='{"resyncN":3}'（案 2・案 1: docs/history.md の「ライブの外れの内訳」）
    const engine = new TrackerEngine(target, ARUCO_REFS, { ...liveEngineOptions(), ...JSON.parse(process.env.TE_ENGINE || "{}") });
    const readyMoves = 0; // 追跡はインスペクションの始まりから
    const oldStart = new OldStartDetector();
    oldStart.reset(0);
    const newStart = new StartDetector();
    const start: Record<"old" | "neu", Edge> = { old: { decided: null, at: null }, neu: { decided: null, at: null } };
    const stops = KINDS.map((k) => ({ ...k, s: new Stopper(k.kind), probe: new Stopper(k.kind), edge: { decided: null, at: null } as Edge, wrong: 0, wrongAt: [] as string[] }));
    let last: TrackUpdate | null = null;
    for (const r of rd.readings) {
      if (r.t < set.from) continue;
      const sight = r.sight;
      // 本体の Worker と同じ: スロットがありえないフレームは追跡に何も見えなかったとして渡す
      const dropped = !!sight && r.faces.length > 0 && !slotsPlausible(sight);
      const reading: FrameReading = dropped ? { ...r, faces: [] } : r;
      // 面の割り当てで捨てたフレームの面（?unslotted=1 の本体と同じ。読みに unslotted があれば渡す。TE_UNSLOTTED=0 で渡さない）
      const unslotted = process.env.TE_UNSLOTTED === "0" ? undefined : (r as Reading & { unslotted?: SightFrame }).unslotted;
      const u = engine.push(reading, sight, unslotted);
      if (u) last = u;
      const looks = reading.faces.length ? engine.looksSolved(reading) : undefined;
      const status = last?.status;
      // ---- 開始 ----（本体と同じ順: フレームの見え方 → 追跡の更新）
      if (start.old.decided === null && u) {
        const at = oldStart.push(u, target, readyMoves);
        if (at !== null) start.old = { decided: r.t, at, note: `${u.moves.length - readyMoves} 手・確定 ${u.confirmed - readyMoves}・作り変え ${u.base?.n ?? 0}` };
      }
      if (start.neu.decided === null) {
        newStart.frame(r.t, sight, target);
        if (u) {
          const at = newStart.push(u, readyMoves);
          if (at !== null && !OLD) engine.setOptions({ pieces: process.env.TE_PIECES ? JSON.parse(process.env.TE_PIECES) : true });
          if (at !== null) start.neu = { decided: r.t, at, note: (u.timings ?? []).slice(readyMoves).map((x, i) => `${u.moves[readyMoves + i]?.move}${x?.moved ? "m" : ""}${x?.exact ? `@${((x.start - r.t) / 1000).toFixed(2)}` : `~${(((u.moves[readyMoves + i]?.t0 ?? r.t) - r.t) / 1000).toFixed(2)}`}`).join(" ") };
        }
      }
      // TE_TRACE=1: 本当の回し終わりの 800ms 前〜1 秒後のフレームごとの見え方と追跡（停止の時刻のずれを調べる）
      if (process.env.TE_TRACE && r.t >= truthEnd - 800 && r.t <= truthEnd + 1000) {
        const v = sight?.faces.length ? solvedView(sight) : null;
        const tm = last?.timings?.[last.timings.length - 1];
        const lm = last?.moves[last.moves.length - 1];
        console.log(`  ${set.name} ${((r.t - truthEnd) / 1000).toFixed(3)} 面${sight?.faces.length ?? 0}${dropped ? "×" : ""} ${v ? `${v.ok ? "揃" : "違"} home ${v.home}/${v.faces}面 read ${v.read}${v.placed ? ` [${v.placed.map((p) => `${"URFDLB"[p.face]}${p.r}:${p.n}`).join(" ")}]` : ""}` : "-"}${u ? ` 観測 ${((u.observation.t - truthEnd) / 1000).toFixed(3)} solved ${u.solved ? 1 : 0} 手 ${last!.moves.length} 最後 ${lm?.move}@${(((lm?.t ?? 0) - truthEnd) / 1000).toFixed(3)} 時刻 ${tm ? `${((tm.start - truthEnd) / 1000).toFixed(3)}〜${((tm.end - truthEnd) / 1000).toFixed(3)} ${tm.exact ? "e" : ""}${tm.endExact ? "E" : ""}${tm.moved ? "m" : ""}` : "-"}` : ""}`);
      }
      // ---- 停止（それぞれの開始の後）と、間違って止める判定（本当の最初の手の回し終わりの 100ms 後から、最後の手の回し終わりの 100ms 前まで）----
      for (const x of stops) {
        const st = start[x.start];
        if (st.decided !== null && r.t > st.decided && x.edge.decided === null) {
          const e = x.s.push(r.t, sight, looks, u, status);
          if (e) x.edge = { decided: r.t, at: e.at, note: e.how, ...(e.liveEnd !== undefined ? { liveEnd: e.liveEnd } : {}), settle: e.settle ?? null };
          // TE_STOPS_OUT=ファイル: 今の判定で止めた時刻を 1 行ずつ（realVideo の REAL_STOP に渡す）
          if (e && x.kind === "neu" && e.stop && process.env.TE_STOPS_OUT) appendFileSync(process.env.TE_STOPS_OUT, `${JSON.stringify({ name: set.name, fps: set.fps, how: e.how, ...e.stop })}\n`);
        }
        if (r.t >= ref.moves[first].end + 100 && r.t < truthEnd - TOL_STOP) {
          const e = x.probe.push(r.t, sight, looks, u, status);
          if (e) {
            x.wrong++;
            x.wrongAt.push(`${(r.t / 1000).toFixed(2)}s${e.how}`);
            x.probe.reset();
          }
        }
      }
    }
    const f = (x: number | null) => (x === null ? "-" : `${x >= 0 ? "+" : ""}${(x / 1000).toFixed(2)}`);
    const line = [`${set.name}@${set.fps}`];
    for (const x of stops) {
      const s = start[x.start];
      const e = x.edge;
      const t = tot[x.kind];
      const sd = s.decided === null ? null : s.decided - truthStart;
      const ed = e.decided === null ? null : e.decided - truthEnd;
      if (sd !== null && sd < -TOL_START) t.early++;
      else if (sd !== null) t.lateStart.push(sd);
      if (s.at !== null) t.startErr.push(s.at - truthStart);
      if (e.decided === null) t.noStop++;
      else if (ed! < -TOL_STOP) t.falseStop++;
      else t.stopLag.push(ed!);
      t.wrongStop += x.wrong;
      const startPart = x.kind === "old" || x.kind === "neu" ? `開始 ${f(sd)}（時刻 ${f(s.at === null ? null : s.at - truthStart)}${s.note ? `・${s.note}` : ""}） ` : "";
      line.push(`${x.label}: ${startPart}停止 ${f(ed)}（時刻 ${f(e.at === null ? null : e.at - truthEnd)}${e.note ? `・${e.note}` : ""}） 間違い ${x.wrong}${dump && x.wrongAt.length ? `（${x.wrongAt.slice(0, 6).join(" ")}）` : ""}`);
    }
    rows.push(line.join(" | "));
    // TE_EDGES_OUT=ファイル: 今の判定のリアルタイムの開始・停止の時刻（本体の記録の startT・endT と同じ決め方）を 1 行ずつ（タイムの端の棚卸し:
    // realVideo の REAL_LIVE_EDGES に渡す）
    if (process.env.TE_EDGES_OUT) {
      const e = stops.find((x) => x.kind === "neu")!.edge;
      appendFileSync(process.env.TE_EDGES_OUT, `${JSON.stringify({ name: set.name, fps: set.fps, startT: start.neu.at, startDecided: start.neu.decided, endT: e.liveEnd ?? e.at, settle: e.settle ?? null, stopDecided: e.decided, how: e.note ?? null, truthStart, truthEnd })}\n`);
    }
  }
  const med = (a: number[]) => (a.length ? [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)] : NaN);
  const max = (a: number[]) => (a.length ? Math.max(...a) : NaN);
  for (const k of KINDS) {
    const t = tot[k.kind];
    const startPart = k.kind === "old" || k.kind === "neu" ? `早く始まった ${t.early}/${sets.length}・始まるまでの遅れ 中央 ${(med(t.lateStart) / 1000).toFixed(2)}s 最大 ${(max(t.lateStart) / 1000).toFixed(2)}s・開始の時刻の誤差 中央 ${(med(t.startErr) / 1000).toFixed(2)}s 範囲 ${(Math.min(...t.startErr) / 1000).toFixed(2)}〜${(max(t.startErr) / 1000).toFixed(2)}s・` : "";
    rows.push(`${k.label}: ${startPart}間違って止まった ${t.falseStop}・止まらなかった ${t.noStop}・止まるまで 中央 ${(med(t.stopLag) / 1000).toFixed(2)}s 最大 ${(max(t.stopLag) / 1000).toFixed(2)}s・間違って止める判定 ${t.wrongStop}`);
  }
  console.log(rows.join("\n"));
}, 600000);
