// スマートキューブ（MoYu。src/smartcube）をつないだまま計測した書き出しから、精密解析を通らない正解を作り、アプリの答えと比べる。
// 手の順番と「キューブが回ったと知らせた時刻」はキューブのもの。映像との時刻のずれ（Bluetooth の遅れ・時計の違い）は、映像の読みで
// 手ごとの切り替わりの範囲（tests/debug/lib/planAlign.ts）を出し、いちばん多くの手が範囲に入る 1 つのずらしで決める。
// まとめて回すのは scripts/real/smartcube-truth.mjs（使い方は docs/native.md の「スマートキューブ」）。
//   SC_READ=読み（realVideo の REAL_RREADINGS。REAL_STILL=0・REAL_REFINE_GATE=0 で全部のフレーム）
//   SC_EXPORT=書き出し（cubevision-….mp4。スマートキューブの記録が入ったもの）。SC_LOG=記録だけ別のファイル（設定画面の「記録を書き出す」の .json）
//   SC_OUT=正解のファイル（planTruth と同じ形: buildTruth の truth/*.ref.json + solved・start・end。時刻は本体の時間軸）・SC_ROW=1 行の JSON を足す
//   SC_NAME=名前・SC_HALF_MS=300（キューブの時計でこれ以内に続いた同じ面の 2 手を 1 つの 180° にまとめる）
// ずらしは「手が範囲に入る」幅の真ん中（キューブがどの角度で知らせるか分からないので、±数十 ms は決まらない。時刻の正解は start・end の範囲）。
// 正解を書くのは: キューブの手が映像の確かな読みと 2% より多く食い違わず、最後がキューブの記録の終わりの状態のとき。
// 面の名前がアプリと違う（キューブの白・緑の向きとマーカーの貼り方が違う）ときは 24 通りの付け替えから合うものを選ぶ
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { it } from "vitest";
import { type CubeState, MOVE_NAMES, NUM_ORIENTATIONS, applyMoves, invertMoves, isSolved, moveFace, relativeMove, solvedState, statesEqual } from "../../src/cube/model";
import { type SmartCubeLog, decodeLog, fitClock, moveTimes } from "../../src/smartcube/record";
import { contradictions, stableFrames } from "../../src/track/startCheck";
import { canonicalMoves } from "./lib/exact";
import { alignPlan, editAlign } from "./lib/planAlign";
import { loadExport, loadSmartCubeLog } from "./lib/recording";

type Q = { move: number; cubeT: number | undefined; name: string; recovered: boolean };
const median = (xs: number[]) => (xs.length ? [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)] : NaN);

// いちばん多くの区間 [lo, hi] に入る値（区間の端を並べて数える。同じ数なら幅の真ん中）
export function bestShift(iv: [number, number][]): { shift: number; inside: number } {
  const ev: [number, number][] = [];
  for (const [lo, hi] of iv) ev.push([lo, 1], [hi, -1]);
  ev.sort((a, b) => a[0] - b[0] || b[1] - a[1]);
  let n = 0;
  let best = -1;
  let from = 0;
  let to = 0;
  for (let i = 0; i < ev.length; i++) {
    n += ev[i][1];
    if (n > best) {
      best = n;
      from = ev[i][0];
      to = ev[i + 1]?.[0] ?? from;
    }
  }
  return { shift: (from + to) / 2, inside: Math.max(0, best) };
}

it("スマートキューブの正解", () => {
  const readFile = process.env.SC_READ;
  if (!readFile) return;
  const rd = JSON.parse(readFileSync(readFile, "utf8")) as { start: number[]; readings: { t: number; faces: { slot: number; ids: number[]; w: number[] }[] }[] };
  const src = process.env.SC_LOG ?? process.env.SC_EXPORT;
  if (!src) throw new Error("SC_EXPORT か SC_LOG が要る");
  const log = loadSmartCubeLog(src) as SmartCubeLog | null;
  if (!log) throw new Error(`スマートキューブの記録がない: ${src}`);
  const name = process.env.SC_NAME ?? readFile.replace(/^.*\//, "").replace(/\.read\.json$/, "");
  const dec = decodeLog(log);
  const fit = fitClock(dec.moves);
  const ts = moveTimes(dec.moves, fit);
  const out: string[] = [`${name}: キューブ ${log.name}（MAC ${dec.mac ?? "?"}・形 ${dec.format ?? "?"}）・手 ${dec.moves.length}・抜け ${dec.gaps.length}（取り戻せなかった ${dec.gaps.filter((g) => g.lost).length}）・読めないパケット ${dec.bad}/${dec.rx}`];
  for (const [run, r] of fit.runs) out.push(`  時計 ${run}: 合わせた知らせ ${r.samples}・遅れの揺れ（中央 − 最小）${r.jitterMs.toFixed(0)}ms・長さ ${(r.spanMs / 1000).toFixed(1)} 秒`);
  const t0 = rd.readings[0]?.t ?? 0;
  const t1 = rd.readings[rd.readings.length - 1]?.t ?? 0;
  // 読みの範囲（の少し前から）の手。キューブの時計の手は 1 つ目の時計合わせの値で並べる
  const start0 = Uint8Array.from(rd.start);
  // 映像の始まりの状態になった手の次から（キューブの状態で探す。スクランブルの最後の手は読みの始まりの直前なので、時刻だけで切ると混ざる）
  let from = -1;
  const st0 = [...dec.states].reverse().find((x) => x.t <= t0 - 3000) ?? dec.states[0];
  if (st0) {
    let cs: CubeState = Uint8Array.from([...st0.facelets].map((ch) => "URFDLB".indexOf(ch)));
    dec.moves.forEach((m, i) => {
      const t = ts[i] ?? m.hostMs;
      if (t === undefined || t <= st0.t || t > t0 + 1500) return;
      cs = applyMoves(cs, m.moves);
      if (statesEqual(cs, start0)) from = i + 1;
    });
  }
  // キューブの状態が本物とずれていても（眠っている間に回した手は届かない）、手は合っている: 揃った所から手を逆に戻して、映像の始まりの状態になる所を探す
  if (from < 0) {
    for (let e = dec.moves.length - 1; e >= 0 && from < 0; e--) {
      const te = ts[e];
      if (te === undefined || te > t1 + 300) continue;
      if (te < t0) break;
      let cs: CubeState = solvedState();
      for (let i = e; i >= 0 && from < 0; i--) {
        cs = applyMoves(cs, invertMoves(dec.moves[i].moves));
        const t = ts[i];
        if (t === undefined || t < t0 - 3000) break;
        if (statesEqual(cs, start0)) from = i;
      }
    }
    if (from >= 0) out.push("  キューブが思っている状態は本物とずれている（眠っている間の手など）。揃った所から逆に戻して始まりを見つけた");
  }
  const qs: Q[] = [];
  dec.moves.forEach((m, i) => {
    const t = ts[i];
    if (t === undefined || (from >= 0 ? i < from : t < t0 - 300) || t > t1 + 300) return;
    for (const mv of m.moves) qs.push({ move: mv, cubeT: fit.runs.has(m.run) ? t : undefined, name: m.name, recovered: m.recovered });
  });
  const lostIn = dec.gaps.filter((g) => g.lost && g.t >= t0 && g.t <= t1).length;
  if (!qs.length) throw new Error("読みの範囲にキューブの手がない（時刻が合っていない？）");
  if (lostIn) out.push(`  読みの範囲に取り戻せなかった抜けが ${lostIn}: この記録は正解にしない`);
  // 面の付け替え: まずそのまま、合わなければ 24 通り
  const tryO = (o: number) => {
    const ms = qs.map((q) => relativeMove(q.move, o));
    const r = alignPlan(start0, ms, rd.readings, { cap: 4, slack: 0, junk: 1 });
    const frames = stableFrames(rd.readings).filter((f) => f.t >= (r.moves[0]?.start ?? t0) - 1000);
    const bad = contradictions(start0, r.moves, frames, 1);
    return { o, ms, r, frames, bad };
  };
  let best = tryO(0);
  if (best.bad.length > 0.02 * best.frames.length) {
    for (let o = 1; o < NUM_ORIENTATIONS; o++) {
      const x = tryO(o);
      if (x.r.cost < best.r.cost) best = x;
    }
    out.push(`  面の付け替え: ${best.o === 0 ? "そのまま（合う付け替えなし）" : `姿勢 ${best.o}（キューブの面の名前とマーカーの面が違う）`}`);
  }
  const { r, frames, bad } = best;
  // キューブが思っている始まりの状態（読みの範囲の前の最後の状態 + その後の手）と、映像の始まりの状態（付け替えなしのときだけ比べる）
  if (best.o === 0 && from >= 0) out.push("  キューブが思っている始まりの状態が映像の始まりと同じ");
  else if (best.o === 0) {
    const st = [...dec.states].reverse().find((x) => x.t <= t0);
    if (st) {
      let cs: CubeState = Uint8Array.from([...st.facelets].map((ch) => "URFDLB".indexOf(ch)));
      dec.moves.forEach((m, i) => {
        const t = ts[i] ?? m.hostMs;
        if (t !== undefined && t > st.t && t < t0 - 300) cs = applyMoves(cs, m.moves);
      });
      out.push(`  キューブが思っている始まりの状態が映像の始まりと${statesEqual(cs, start0) ? "同じ" : "違う（キューブの状態がずれている。手順は使えるが、つなぐ前に揃えてからつなぎ直すとよい）"}`);
    }
  }
  const endSolved = r.path.length > 0 && r.path[r.path.length - 1] === qs.length;
  const followed = !lostIn && frames.length > 0 && bad.length <= 0.02 * frames.length && endSolved;
  // 映像の範囲とのずらし（時刻が確かな手だけ）
  const iv: [number, number][] = [];
  r.moves.forEach((m, i) => {
    const c = qs[i].cubeT;
    if (c !== undefined && !m.timeUncertain && !m.before && !m.after) iv.push([m.start - c, m.end - c]);
  });
  const { shift, inside } = bestShift(iv);
  const pos = r.moves.map((m, i) => (qs[i].cubeT === undefined ? NaN : (qs[i].cubeT! + shift - m.start) / Math.max(1, m.end - m.start))).filter(Number.isFinite);
  out.push(
    `  読み ${r.frames} フレーム（スクランブルの間 ${r.junkFrames}）・確かな読み ${frames.length} のうち食い違う ${bad.length}・最後がキューブの終わりの状態 ${endSolved ? "はい" : "いいえ"}`,
  );
  out.push(`  ずらし ${shift.toFixed(0)}ms（キューブの時刻 + ずらし = 映像の時刻）: 時刻の確かな ${iv.length} 手のうち範囲に入る ${inside}・範囲の中の位置（0 = 回し始め・1 = 回し終わり）の中央 ${median(pos).toFixed(2)}`);
  // 正解の手（同じ面が続いた 2 手はキューブの時計で近ければ 180° にまとめる）
  const halfMs = Number(process.env.SC_HALF_MS ?? 300);
  type M = { move: number; start: number; end: number; cubeT?: number[]; cubeMoves?: number[]; timeUncertain?: boolean; recovered?: boolean };
  const moves: M[] = [];
  r.moves.forEach((m, i) => {
    const q = qs[i];
    const mv = best.ms[i];
    const c = q.cubeT !== undefined ? q.cubeT + shift : undefined;
    const last = moves[moves.length - 1];
    const lastQ = i > 0 ? qs[i - 1] : undefined;
    if (last && moveFace(last.move) === moveFace(mv) && last.move % 3 !== 1 && (last.move % 3) === (mv % 3) && c !== undefined && lastQ?.cubeT !== undefined && q.cubeT! - lastQ.cubeT <= halfMs) {
      last.move = moveFace(mv) * 3 + 1;
      last.cubeMoves = [mv, mv]; // 180° を回した向き（途中の 90° の状態が決まる）
      last.end = m.end;
      last.cubeT = [...(last.cubeT ?? []), c];
      if (m.timeUncertain) last.timeUncertain = true;
      return;
    }
    moves.push({ move: mv, start: m.start, end: m.end, ...(c !== undefined ? { cubeT: [c] } : {}), ...(m.timeUncertain ? { timeUncertain: true } : {}), ...(q.recovered ? { recovered: true } : {}) });
  });
  const row: Record<string, unknown> = { name, cube: log.name, mac: dec.mac, format: dec.format, quarters: qs.length, moves: moves.length, gaps: dec.gaps.length, lostIn, relabel: best.o, stable: frames.length, bad: bad.length, endSolved, followed, shiftMs: shift, inside, timed: iv.length };
  if (!followed) out.push("  キューブの手と映像の読みが合わないので、正解は書かない");
  // アプリの答えと比べる（書き出しのとき）
  if (process.env.SC_EXPORT && /\.mp4$/i.test(process.env.SC_EXPORT)) {
    const res = loadExport(process.env.SC_EXPORT)?.analysis.result;
    if (res) {
      const first = moves[0]?.start ?? 0;
      const a = res.moves.filter((m: { end: number }) => m.end > first - 300);
      const al = editAlign(
        moves.map((m) => m.move),
        a.map((m: { move: number }) => m.move),
      );
      const paired = new Set(al.pairs.map(([, j]) => j));
      const wrongConfirmed = a.filter((m: { inferred?: boolean }, j: number) => !paired.has(j) && !m.inferred).length;
      const canonSame = canonicalMoves(moves.map((m) => m.move)).join() === canonicalMoves(a.map((m: { move: number }) => m.move)).join();
      // キューブが 90° ごとに知らせた時刻と比べる（正解の start・end は読みの間の範囲なので、最後の手が隠れると 1 秒以上広い）。始めは回し切るまでの分だけ負になる
      const last = moves[moves.length - 1];
      const dStart = a.length ? a[0].start - (moves[0].cubeT?.[0] ?? moves[0].start) : NaN;
      const dEnd = a.length ? a[a.length - 1].end - (last.cubeT?.[last.cubeT.length - 1] ?? last.end) : NaN;
      out.push(`  アプリ: ${a.length} 手・手順が同じ ${canonSame ? "はい" : "いいえ"}（違い ${al.dist}・正解にない確定の手 ${wrongConfirmed}）・回し始めの差 ${dStart.toFixed(0)}ms・回し終わりの差 ${dEnd.toFixed(0)}ms`);
      if (!canonSame && process.env.SC_SHOW) out.push(`  正解 ${moves.map((m) => MOVE_NAMES[m.move]).join(" ")}\n  アプリ ${a.map((m: { move: number; inferred?: boolean }) => `${MOVE_NAMES[m.move]}${m.inferred ? "?" : ""}`).join(" ")}`);
      Object.assign(row, { appMoves: a.length, canonSame, editDist: al.dist, wrongConfirmed, startDiffMs: dStart, endDiffMs: dEnd });
    }
  }
  console.log(out.join("\n"));
  if (process.env.SC_OUT && followed)
    writeFileSync(
      process.env.SC_OUT,
      JSON.stringify({
        moves,
        startState: Array.from(start0),
        solveStart: moves[0].start,
        method: "smartcube",
        solved: isSolved(applyMoves(start0, best.ms)),
        start: moves[0].start,
        end: moves[moves.length - 1].end,
        inferred: 0,
        // 手の順番はキューブのもの（確か）。start・end は映像の読みが切り替わった範囲、cubeT はキューブが知らせた時刻を映像の時間軸にずらしたもの（180° は cubeMoves の 2 手）
        timing: "smartcube",
        source: { log: src, read: readFile, cube: log.name, mac: dec.mac, format: dec.format, shiftMs: shift, inside, timed: iv.length, bad: bad.length, stable: frames.length, relabel: best.o },
      }),
    );
  if (process.env.SC_ROW) appendFileSync(process.env.SC_ROW, `${JSON.stringify(row)}\n`);
}, 600000);
