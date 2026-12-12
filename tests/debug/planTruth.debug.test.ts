// 手順が決まったテスト動画（scripts/real/plans の手順どおりに回して撮った動画）の正解を作り、アプリ（精密解析）の答えと比べる。
// 手の順番は手順のセットのまま（精密解析は通さない）。時刻だけを映像の読みに合わせる（tests/debug/lib/planAlign.ts: 読みが前の状態から
// 後の状態に切り替わったフレーム）。まとめて回すのは scripts/real/plan-truth.mjs（使い方は scripts/real/plans/README.md）。
//   PT_READ=読み（realVideo の REAL_RREADINGS。REAL_STILL=0 で全部のフレーム）・PT_PLANS=手順のセット（既定 scripts/real/plans/bench-3.json）
//   PT_PLAN=b3-01（省くと、読みにいちばん合う手順を選ぶ）・PT_APP=アプリの答え（書き出し cubevision-….mp4 か realVideo の REAL_REF）
//   PT_OUT=正解のファイル（buildTruth の truth/*.ref.json と同じ形 + solved・start・end。時刻は読みの時間軸）・PT_ROW=1 行の JSON を足す
//   PT_NAME=名前・PT_SLACK=0（切り替わりを置ける範囲の幅）・PT_CAP=4
// 正解を書くのは、手順どおりに回したと言えるとき: 確かな読み（5 枚続けて同じ）と食い違うフレームが 2% 以下で、最後が揃い
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { it } from "vitest";
import { MOVE_NAMES, applyMoves, isSolved, parseMoves, solvedState, statesEqual } from "../../src/cube/model";
import { contradictions, stableFrames } from "../../src/track/startCheck";
import { canonicalMoves } from "./lib/exact";
import { type AlignResult, alignPlan, editAlign } from "./lib/planAlign";
import type { Plan } from "./lib/plans";
import { loadExport } from "./lib/recording";

type M = { move: number; start: number; end: number; inferred?: boolean };
const median = (xs: number[]) => (xs.length ? [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)] : NaN);
const names = (ms: { move: number }[]) => ms.map((m) => MOVE_NAMES[m.move]).join(" ");

function loadApp(file: string): { moves: M[]; start: number | null; end: number | null; solved: boolean } | null {
  if (/\.mp4$/i.test(file)) {
    const r = loadExport(file)?.analysis.result;
    return r ? { moves: r.moves, start: r.start, end: r.end, solved: r.solved } : null;
  }
  const j = JSON.parse(readFileSync(file, "utf8"));
  const r = j.result ?? j;
  return r?.moves ? { moves: r.moves, start: r.start ?? null, end: r.end ?? null, solved: !!r.solved } : null;
}

it("手順が決まった動画の正解", () => {
  const readFile = process.env.PT_READ;
  if (!readFile) return;
  const rd = JSON.parse(readFileSync(readFile, "utf8")) as { start: number[]; readings: { t: number; faces: { slot: number; ids: number[]; w: number[] }[] }[] };
  const set = JSON.parse(readFileSync(process.env.PT_PLANS ?? "scripts/real/plans/bench-3.json", "utf8")) as { set: string; plans: Plan[] };
  const start0 = Uint8Array.from(rd.start);
  const opts = { cap: Number(process.env.PT_CAP ?? 4), slack: Number(process.env.PT_SLACK ?? 0) };
  // 手順ごとに合わせる: 読みの始まりがスクランブルの後の状態ならそこから、そうでなければ（揃いから撮った）スクランブルの間を飛ばして
  const tried: { plan: Plan; r: AlignResult; scrambled: Uint8Array; fromScramble: boolean }[] = [];
  for (const plan of set.plans.filter((p) => !process.env.PT_PLAN || p.id === process.env.PT_PLAN)) {
    const scrambled = applyMoves(solvedState(), parseMoves(plan.scramble));
    const fromScramble = statesEqual(start0, scrambled);
    const r = alignPlan(scrambled, parseMoves(plan.solution), rd.readings, { ...opts, junk: fromScramble ? 0 : 1 });
    tried.push({ plan, r, scrambled, fromScramble });
  }
  tried.sort((a, b) => a.r.cost - b.r.cost);
  const best = tried[0];
  if (!best) throw new Error("手順がない");
  const { plan, r, scrambled } = best;
  const name = process.env.PT_NAME ?? readFile.replace(/^.*\//, "").replace(/\.read\.json$/, "");
  const out: string[] = [`${name}: 手順 ${plan.id}（${plan.kind}・${plan.moves} 手）${tried.length > 1 ? `・2 番目に合う ${tried[1].plan.id} の食い違いは ${(tried[1].r.cost / Math.max(1, best.r.cost)).toFixed(1)} 倍` : ""}`];
  const moves: (M & { timeUncertain?: boolean })[] = r.moves.map((m) => ({ move: m.move, start: m.start, end: m.end, ...(m.timeUncertain ? { timeUncertain: true } : {}) }));
  // 確かめ: 手順どおりに回したか（確かな読みと食い違うフレーム。手の時刻の前後 1 手まで許す）・最後が揃いか
  const first = moves[0]?.start ?? 0;
  const frames = stableFrames(rd.readings).filter((f) => f.t >= first - 1000);
  const bad = contradictions(scrambled, moves, frames, 1);
  const lastState = r.path.length ? r.path[r.path.length - 1] : -1;
  const endSolved = lastState === moves.length;
  const followed = frames.length > 0 && bad.length <= 0.02 * frames.length && endSolved;
  const uncertain = moves.filter((m) => m.timeUncertain).length;
  const dur = moves.map((m) => m.end - m.start).filter((x) => x <= 400);
  out.push(
    `  読みのあるフレーム ${r.frames}（スクランブルの間として飛ばした ${r.junkFrames}）・1 フレームの食い違い ${r.costPerFrame.toFixed(3)}・確かな読み ${frames.length} フレームのうち手順と食い違う ${bad.length}${bad.length ? `（${bad.slice(0, 6).map((b) => (b.t / 1000).toFixed(2)).join(" ")} 秒…）` : ""}・最後のフレームが手順の終わりの状態 ${endSolved ? "はい" : "いいえ"}`,
  );
  out.push(`  時刻: 回し始め〜回し終わりの幅の中央 ${median(dur).toFixed(0)}ms・時刻が確かでない手 ${uncertain}/${moves.length}・タイム ${((moves[moves.length - 1].end - moves[0].start) / 1000).toFixed(3)} 秒（${(moves[0].start / 1000).toFixed(3)}〜${(moves[moves.length - 1].end / 1000).toFixed(3)} 秒）`);
  if (!followed) out.push("  手順どおりに回したと言えないので、正解は書かない（撮り直し）");
  const row: Record<string, unknown> = { name, plan: plan.id, kind: plan.kind, moves: moves.length, frames: r.frames, junk: r.junkFrames, costPerFrame: r.costPerFrame, stable: frames.length, bad: bad.length, endSolved, followed, uncertain, turnMedMs: median(dur), timeMs: moves[moves.length - 1].end - moves[0].start };
  // アプリの答えと比べる
  if (process.env.PT_APP) {
    const app = loadApp(process.env.PT_APP);
    if (!app) out.push("  アプリの答えがない");
    else {
      // 揃いから撮った動画の答えはスクランブルの手も含むので、解く手順の始まりより前に回し終わった手は除く
      const a = app.moves.filter((m) => m.end > first - 300);
      const al = editAlign(
        moves.map((m) => m.move),
        a.map((m) => m.move),
      );
      const paired = new Set(al.pairs.map(([, j]) => j));
      const wrongConfirmed = a.filter((m, j) => !paired.has(j) && !m.inferred).length;
      const wrongInferred = a.filter((m, j) => !paired.has(j) && m.inferred).length;
      const missed = moves.length - al.pairs.length;
      // 時刻: 正解の時刻は「回したのはこの間」という範囲なので、アプリの手の真ん中が範囲（前後 1 フレーム）に入った割合。
      // タイムの両端（最初の手の回し始め・最後の手の回し終わり）は差
      const frameMs = r.frames > 1 ? (r.times[r.times.length - 1] - r.times[0]) / (r.frames - 1) : 0;
      const inside = al.pairs.filter(([i, j]) => {
        const mid = (a[j].start + a[j].end) / 2;
        return mid >= moves[i].start - frameMs && mid <= moves[i].end + frameMs;
      }).length;
      const dStart = a.length ? a[0].start - moves[0].start : NaN;
      const dEnd = a.length ? a[a.length - 1].end - moves[moves.length - 1].end : NaN;
      const canonSame = canonicalMoves(moves.map((m) => m.move)).join() === canonicalMoves(a.map((m) => m.move)).join();
      const tApp = a.length ? a[a.length - 1].end - a[0].start : NaN;
      out.push(
        `  アプリ: ${a.length} 手（推定 ${a.filter((m) => m.inferred).length}）・完成 ${app.solved ? "はい" : "いいえ"}・手順が同じ ${canonSame ? "はい" : "いいえ"}（違い ${al.dist}: 正解にない確定の手 ${wrongConfirmed}・推定の手 ${wrongInferred}・アプリにない正解の手 ${missed}）`,
      );
      out.push(
        `  時刻: 組になった手 ${al.pairs.length} のうち、アプリの手の真ん中が正解の範囲に入った ${inside}・タイムの回し始めの差 ${dStart.toFixed(0)}ms・回し終わりの差 ${dEnd.toFixed(0)}ms・タイムの差 ${((tApp - (moves[moves.length - 1].end - moves[0].start)) / 1000).toFixed(3)} 秒`,
      );
      if (!canonSame && process.env.PT_SHOW) out.push(`  正解 ${names(moves)}\n  アプリ ${a.map((m) => `${MOVE_NAMES[m.move]}${m.inferred ? "?" : ""}`).join(" ")}`);
      Object.assign(row, { appMoves: a.length, appInferred: a.filter((m) => m.inferred).length, appSolved: app.solved, canonSame, editDist: al.dist, wrongConfirmed, wrongInferred, missed, pairs: al.pairs.length, inside, startDiffMs: dStart, endDiffMs: dEnd, timeDiffMs: tApp - (moves[moves.length - 1].end - moves[0].start) });
    }
  }
  console.log(out.join("\n"));
  if (process.env.PT_OUT && followed)
    writeFileSync(
      process.env.PT_OUT,
      JSON.stringify({
        moves,
        startState: Array.from(scrambled),
        solveStart: moves[0].start,
        method: "plan",
        solved: isSolved(applyMoves(scrambled, parseMoves(plan.solution))),
        start: moves[0].start,
        end: moves[moves.length - 1].end,
        inferred: 0,
        // 手の順番は手順のセットのとおり（確か）。時刻は読みに合わせた値（timeUncertain の手は前後の読みに挟まれた広い範囲）
        timing: "aligned",
        source: { plans: set.set, plan: plan.id, read: readFile, bad: bad.length, stable: frames.length, uncertain },
      }),
    );
  if (process.env.PT_ROW) appendFileSync(process.env.PT_ROW, `${JSON.stringify(row)}\n`);
}, 600000);
