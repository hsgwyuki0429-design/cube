// 2 台目のカメラ（cam2）の精密解析から、実機の書き出しと同じソルブの正解（手順と時刻）を作り、アプリの結果と比べる。
// cam2 の区間（揃い → スクランブル → インスペクション → ソルブ → 揃い）を元の画質で精密解析した結果（realVideo の REAL_REF。時刻は cam2 の
// 動画の ms）を読み、いちばん長い手の間をインスペクションとして、その後の手をソルブとする。手はキューブに固定した向き（センターの面）なので、
// キューブを見る向きの違う 2 台でもそのまま比べられる。時刻は、ファイルの時刻（cam2 の作成時刻・書き出しの記録の日時）で大まかに合わせ、
// 手の並びで細かく合わせて（同じ手の回し始めが重なるずれ）、書き出しの時間軸（本体の ms）に直す。
//   CAM2_REF=cam2 の区間の精密解析（REAL_REF）・CAM2_EXPORT=書き出し（cubevision-….mp4。なければ cam2 の時間軸のまま正解を書く）
//   CAM2_EPOCH=cam2 の動画の始まりの時刻（Unix ms。ffprobe の creation_time）・CAM2_START=区間の始まりの状態のファイル（startState。既定は揃い）
//   CAM2_TRUTH_OUT=正解のファイル（cam2 が完成まで届き、両方のカメラの確かな読みでアプリの答えより食い違いが多くないときだけ。buildTruth の truth/*.ref.json と同じ形 + RefineResult の solved・start・end。idFunnel・markerFirst の
//     正解、realVideo の REAL_REF（REAL_REFINE=0）・REAL_STATS_REF にそのまま使える）・CAM2_ROW_OUT=1 行の JSON を足す
//   CAM2_READ=cam2 の精密解析の読み（realVideo の REAL_RREADINGS。時刻は cam2）・CAM2_APP_READ=書き出しの精密解析の読み（同じく。書き出しの時間軸）:
//     両方のカメラの確かな読み（src/track/startCheck.ts の stableFrames: 5 枚続けて同じ）と、アプリの答え・cam2 の答えが食い違うフレームを数える
//     （手の時刻の前後 1 手まで許す）。2 つの答えが違うとき、どちらが読みに合うかの手がかり
//   CAM2_NAME=名前（表の行）・CAM2_SOLVE_FROM=秒（cam2 の時刻。ソルブの始まりを手の間で決めずに指定する）
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { it } from "vitest";
import { type CubeState, MOVE_NAMES, applyMove, solvedState } from "../../src/cube/model";
import type { RefineResult } from "../../src/vision/refine";
import { contradictions, stableFrames } from "../../src/track/startCheck";
import { canonicalMoves } from "./lib/exact";
import { loadExport } from "./lib/recording";

type M = { move: number; start: number; end: number; inferred?: boolean };

// いちばん長い手の間（その後をソルブとする）。ソルブの手が 10 手より少なくなる間は使わない
export function solveSplit(moves: M[]): number {
  let best = -1;
  let gap = -Infinity;
  for (let i = 0; i + 1 < moves.length; i++) {
    const g = moves[i + 1].start - moves[i].end;
    if (g > gap && moves.length - (i + 1) >= 10) {
      gap = g;
      best = i + 1;
    }
  }
  return Math.max(0, best);
}

// 時刻のずれ: a の手（書き出しの時刻）と b の手（cam2 の時刻 + off）で、同じ手の回し始めが tol 以内に重なる数がいちばん多い off
export function alignOffset(a: M[], b: M[], center: number, span: number, tol = 100): { off: number; matched: number } {
  const score = (off: number) => {
    let n = 0;
    let err = 0;
    let j = 0;
    for (const m of b) {
      const t = m.start + off;
      while (j < a.length && a[j].start < t - tol) j++;
      for (let k = j; k < a.length && a[k].start <= t + tol; k++)
        if (a[k].move === m.move) {
          n++;
          err += Math.abs(a[k].start - t);
          break;
        }
    }
    return { n, err };
  };
  let best = { off: center, matched: -1, err: Infinity };
  for (let off = center - span; off <= center + span; off += 5) {
    const s = score(off);
    if (s.n > best.matched || (s.n === best.matched && s.err < best.err)) best = { off, matched: s.n, err: s.err };
  }
  return { off: best.off, matched: best.matched };
}

// 2 つの手順の並べ（編集距離の後ろたどり）。同じ手は組、違う所は塊にまとめる
export function alignMoves(a: M[], b: M[]): { pairs: [number, number][]; chunks: { a: number[]; b: number[] }[]; dist: number } {
  const n = a.length;
  const m = b.length;
  const D = Array.from({ length: n + 1 }, (_, i) => Array.from({ length: m + 1 }, (_, j) => (i === 0 ? j : j === 0 ? i : 0)));
  for (let i = 1; i <= n; i++) for (let j = 1; j <= m; j++) D[i][j] = Math.min(D[i - 1][j] + 1, D[i][j - 1] + 1, D[i - 1][j - 1] + (a[i - 1].move === b[j - 1].move ? 0 : 1));
  const pairs: [number, number][] = [];
  const chunks: { a: number[]; b: number[] }[] = [];
  let cur: { a: number[]; b: number[] } | null = null;
  let i = n;
  let j = m;
  while (i > 0 || j > 0) {
    if (i > 0 && j > 0 && a[i - 1].move === b[j - 1].move && D[i][j] === D[i - 1][j - 1]) {
      pairs.push([i - 1, j - 1]);
      if (cur) chunks.push(cur);
      cur = null;
      i--;
      j--;
      continue;
    }
    cur ??= { a: [], b: [] };
    if (i > 0 && j > 0 && D[i][j] === D[i - 1][j - 1] + 1) {
      cur.a.unshift(i - 1);
      cur.b.unshift(j - 1);
      i--;
      j--;
    } else if (i > 0 && D[i][j] === D[i - 1][j] + 1) {
      cur.a.unshift(i - 1);
      i--;
    } else {
      cur.b.unshift(j - 1);
      j--;
    }
  }
  if (cur) chunks.push(cur);
  return { pairs: pairs.reverse(), chunks: chunks.reverse(), dist: D[n][m] };
}

const stateAt = (start: CubeState, moves: M[], t: number) => {
  let s = start;
  for (const m of moves) if (m.end <= t) s = applyMove(s, m.move);
  return s;
};
const same = (a: CubeState, b: CubeState) => a.every((x, i) => x === b[i]);
const median = (xs: number[]) => {
  const s = [...xs].sort((x, y) => x - y);
  return s.length ? s[Math.floor(s.length / 2)] : Number.NaN;
};

it("cam2 から正解を作り、アプリの結果と比べる", () => {
  const refFile = process.env.CAM2_REF;
  if (!refFile) return;
  const ref = JSON.parse(readFileSync(refFile, "utf8")) as RefineResult;
  const start0: CubeState = process.env.CAM2_START ? Uint8Array.from((JSON.parse(readFileSync(process.env.CAM2_START, "utf8")) as { startState: number[] }).startState) : solvedState();
  const all = ref.moves as M[];
  const name = process.env.CAM2_NAME ?? refFile.split("/").pop()!;
  const out: string[] = [];
  // ソルブの始まり: CAM2_SOLVE_FROM（cam2 の秒）か、いちばん長い手の間
  const k = process.env.CAM2_SOLVE_FROM ? all.findIndex((m) => m.start >= Number(process.env.CAM2_SOLVE_FROM) * 1000) : solveSplit(all);
  let insState: CubeState = start0;
  for (let i = 0; i < k; i++) insState = applyMove(insState, all[i].move);
  const solve = all.slice(k);
  const inspect = k > 0 ? [all[k - 1].end, solve[0]?.start ?? Number.NaN] : [Number.NaN, solve[0]?.start ?? Number.NaN];
  out.push(
    `${name}: cam2 の精密解析 ${ref.method}・${ref.solved ? "完成まで" : "完成に届かない"}・${all.length} 手（推定 ${all.filter((m) => m.inferred).length}）。スクランブル ${k} 手・インスペクション ${(inspect[0] / 1000).toFixed(2)}〜${(inspect[1] / 1000).toFixed(2)} 秒（cam2）・ソルブ ${solve.length} 手（推定 ${solve.filter((m) => m.inferred).length}）・${((solve[solve.length - 1]?.end - solve[0]?.start) / 1000).toFixed(2)} 秒`,
  );
  const row: Record<string, unknown> = { name, cam2Ref: refFile, method: ref.method, solved: ref.solved, scramble: k, solveMoves: solve.length, inferred: solve.filter((m) => m.inferred).length, cam2SolveStart: solve[0]?.start, cam2SolveEnd: solve[solve.length - 1]?.end };
  let off = 0;
  const exp = process.env.CAM2_EXPORT ? loadExport(process.env.CAM2_EXPORT) : null;
  if (exp) {
    const a = exp.analysis;
    const app = (a.result?.moves ?? []) as M[];
    const meta = exp as unknown as { solve?: { date?: number } };
    // 大まかに: 記録の日時（止めたときの Date.now()）≒ リアルタイムの止めた時刻（a.live.endT）
    const epoch = Number(process.env.CAM2_EPOCH ?? Number.NaN);
    const date = meta.solve?.date ?? Number.NaN;
    const coarse = Number.isFinite(epoch) && Number.isFinite(date) && a.live?.endT !== undefined ? epoch - (date - a.live.endT) : Number.NaN;
    // 細かく: 最初の手を重ねたずれの近く ±3 秒で、同じ手の回し始めがいちばん多く重なるずれ
    const first = app.length && solve.length ? app[0].start - solve[0].start : coarse;
    const al = alignOffset(app, solve, Number.isFinite(first) ? first : 0, 3000);
    off = al.off;
    // 重なった手の回し始めの差の中央で詰める
    const d: number[] = [];
    for (const m of solve) {
      const t = m.start + off;
      const hit = app.find((x) => x.move === m.move && Math.abs(x.start - t) <= 100);
      if (hit) d.push(hit.start - t);
    }
    off += Math.round(median(d) || 0);
    out.push(`  時刻のずれ: cam2 + ${(off / 1000).toFixed(3)} 秒 = 書き出しの時間軸（ファイルの時刻だけなら ${Number.isFinite(coarse) ? `${(coarse / 1000).toFixed(3)} 秒・差 ${((off - coarse) / 1000).toFixed(2)} 秒` : "-"}）・回し始めが 100ms 以内で重なった手 ${al.matched}/${solve.length}`);
    row.offsetMs = off;
    row.coarseMs = Number.isFinite(coarse) ? coarse : null;
    row.matched = al.matched;
    // 始まりの状態: cam2 のスクランブルの後と、書き出しの解析の始まりの状態（案内のスクランブル）
    const expState = Uint8Array.from(a.input.state);
    const diffFacelets = expState.reduce((n, x, i) => n + (x === insState[i] ? 0 : 1), 0);
    out.push(`  始まりの状態（cam2 のスクランブルの後と書き出しの解析の始まり）: ${diffFacelets ? `違う（${diffFacelets} マス）` : "同じ"}`);
    row.startDiff = diffFacelets;
    // アプリの結果と比べる（手順はキューブに固定した向き。まとめた形でも）
    const tru = solve.map((m) => ({ ...m, start: m.start + off, end: m.end + off }));
    const al2 = alignMoves(app, tru);
    const ca = canonicalMoves(app.map((m) => m.move));
    const cb = canonicalMoves(tru.map((m) => m.move));
    const canonSame = ca.length === cb.length && ca.every((x, i) => x === cb[i]);
    // まとめた形（同じ面をまとめ、向かいの面の順をそろえる）での編集距離
    const canonDist = alignMoves(ca.map((move) => ({ move, start: 0, end: 0 })), cb.map((move) => ({ move, start: 0, end: 0 }))).dist;
    const nm = (xs: M[], idx: number[]) => idx.map((i) => `${MOVE_NAMES[xs[i].move]}${xs[i].inferred ? "?" : ""}`).join(" ") || "（なし）";
    const sec = (t: number) => ((t - exp.timeOriginUs / 1000) / 1000).toFixed(2);
    const dS = al2.pairs.map(([i, j]) => Math.abs(app[i].start - tru[j].start));
    const dE = al2.pairs.map(([i, j]) => Math.abs(app[i].end - tru[j].end));
    // 状態で照らす: 50ms ごとに、アプリの手順の状態と正解の状態が同じだった割合（手を回している間とその後 300ms は数えない）
    let n = 0;
    let ok = 0;
    const t0 = Math.min(app[0]?.start ?? Infinity, tru[0]?.start ?? Infinity);
    const t1 = Math.max(app[app.length - 1]?.end ?? -Infinity, tru[tru.length - 1]?.end ?? -Infinity);
    const sApp = Uint8Array.from(a.result?.startState ?? a.input.state);
    const firstBad: number[] = [];
    for (let t = t0; t <= t1; t += 50) {
      if (tru.some((m) => t >= m.start - 50 && t <= m.end + 300) || app.some((m) => t >= m.start - 50 && t <= m.end + 300)) continue;
      n++;
      if (same(stateAt(sApp, app, t), stateAt(insState, tru, t))) ok++;
      else if (firstBad.length < 1) firstBad.push(t);
    }
    const timeApp = app.length ? app[app.length - 1].end - app[0].start : Number.NaN;
    const timeTru = tru.length ? tru[tru.length - 1].end - tru[0].start : Number.NaN;
    out.push(
      `  アプリの結果と: 手順 ${al2.dist === 0 ? "同じ" : `違う（編集距離 ${al2.dist}・まとめた形で${canonSame ? "同じ" : `も違う: ${canonDist}`}）`}・アプリ ${app.length} 手（推定 ${app.filter((m) => m.inferred).length}）/ cam2 ${tru.length} 手・状態が同じだった時間 ${n ? ((ok / n) * 100).toFixed(1) : "-"}%${firstBad.length ? `（最初に違ったのは ${sec(firstBad[0])} 秒）` : ""}`,
    );
    out.push(`  時刻: 組になった手 ${al2.pairs.length} の回し始めの差の中央 ${median(dS).toFixed(0)}ms・90% ${[...dS].sort((x, y) => x - y)[Math.floor(dS.length * 0.9)] ?? "-"}ms・回し終わり ${median(dE).toFixed(0)}ms。タイム アプリ ${(timeApp / 1000).toFixed(3)} 秒・cam2 ${(timeTru / 1000).toFixed(3)} 秒（差 ${((timeApp - timeTru) / 1000).toFixed(3)} 秒）・記録 ${exp.summary?.timeMs !== undefined ? (exp.summary.timeMs / 1000).toFixed(3) : "-"} 秒`);
    for (const c of al2.chunks) out.push(`    違う所 ${c.a.length ? `${sec(app[c.a[0]].start)}〜${sec(app[c.a[c.a.length - 1]].end)} 秒` : c.b.length ? `${sec(tru[c.b[0]].start)} 秒あたり` : ""}: アプリ ${nm(app, c.a)} / cam2 ${nm(tru, c.b)}`);
    // 両方のカメラの確かな読みで照らす（ソルブの間: 最初の手の 0.5 秒前〜最後の手の 0.5 秒後）
    const sureOf = (f: string | undefined, shift: number) => {
      if (!f) return null;
      const rd = JSON.parse(readFileSync(f, "utf8")) as { readings: { t: number; faces: { slot: number; ids?: number[]; w?: number[] }[] }[] };
      return stableFrames(rd.readings.map((r) => ({ ...r, t: r.t + shift }))).filter((fr) => fr.t >= t0 - 500 && fr.t <= t1 + 500);
    };
    const checks: Record<string, { frames: number; app: number; cam2: number; appAt: number[]; cam2At: number[] }> = {};
    for (const [label, fr] of [
      ["cam2", sureOf(process.env.CAM2_READ, off)],
      ["アプリ", sureOf(process.env.CAM2_APP_READ, 0)],
    ] as const) {
      if (!fr) continue;
      const ba = contradictions(sApp, app, fr, 1);
      const bc = contradictions(insState, tru, fr, 1);
      checks[label] = { frames: fr.length, app: ba.length, cam2: bc.length, appAt: ba.slice(0, 8).map((b) => Number(sec(b.t))), cam2At: bc.slice(0, 8).map((b) => Number(sec(b.t))) };
      out.push(`  ${label}の確かな読み ${fr.length} フレームと食い違う: アプリの答え ${ba.length}${ba.length ? `（${ba.slice(0, 6).map((b) => sec(b.t)).join(" ")} 秒…）` : ""}・cam2 の答え ${bc.length}${bc.length ? `（${bc.slice(0, 6).map((b) => sec(b.t)).join(" ")} 秒…）` : ""}`);
    }
    row.checks = checks;
    Object.assign(row, { export: process.env.CAM2_EXPORT, appMoves: app.length, appInferred: app.filter((m) => m.inferred).length, editDist: al2.dist, canonSame, canonDist, sameStatePct: n ? (ok / n) * 100 : null, startDiffMedMs: median(dS), endDiffMedMs: median(dE), timeApp, timeCam2: timeTru, chunks: al2.chunks.map((c) => ({ at: c.a.length ? app[c.a[0]].start : c.b.length ? tru[c.b[0]].start : null, app: nm(app, c.a), cam2: nm(tru, c.b) })) });
  }
  // 正解（buildTruth の形 + RefineResult の端）: 時刻は書き出しの時間軸（書き出しがなければ cam2 の）
  const moves = solve.map((m) => ({ move: m.move, start: m.start + off, end: m.end + off, ...(m.inferred ? { inferred: true } : {}) }));
  // 正解にするのは、cam2 が完成まで届き、書き出しがあれば両方のカメラの確かな読みのどちらでもアプリの答えより食い違いが多くないとき
  // （2 台は別の向きから見ているので、cam2 だけで解いた答えが本当とは限らない: 5 本目は cam2 も完成したが、両方の読みでアプリの答えの方が合った）
  const checks = (row.checks ?? {}) as Record<string, { app: number; cam2: number }>;
  const worse = Object.entries(checks).filter(([, c]) => c.cam2 > c.app).map(([k]) => k);
  row.truth = ref.solved && !worse.length;
  if (ref.solved && worse.length) out.push(`  cam2 の答えは完成したが、${worse.join("・")}の確かな読みにアプリの答えの方が合うので、正解は書かない`);
  if (process.env.CAM2_TRUTH_OUT && ref.solved && !worse.length)
    writeFileSync(
      process.env.CAM2_TRUTH_OUT,
      JSON.stringify({ moves, startState: Array.from(insState), solveStart: moves[0]?.start, method: `cam2-${ref.method}`, solved: true, start: moves[0]?.start ?? null, end: moves[moves.length - 1]?.end ?? null, inferred: moves.filter((m) => m.inferred).length, source: { cam2: refFile, offsetMs: off, export: process.env.CAM2_EXPORT ?? null, checks } }),
    );
  if (!ref.solved) out.push("  cam2 の精密解析が完成に届かないので、正解は書かない");
  console.log(out.join("\n"));
  if (process.env.CAM2_ROW_OUT) appendFileSync(process.env.CAM2_ROW_OUT, `${JSON.stringify(row)}\n`);
}, 600000);
