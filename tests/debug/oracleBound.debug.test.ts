// 読めないマスに正解の ID を入れたときの上限（docs/history.md の「読めないマスに正解の ID を入れたときの上限」。回すのは scripts/real/oracle-bound.mjs）の
// 正解の時刻を直す: buildTruth の手の時刻は観測の時刻（回し始め = 回し終わり。本当に回した時刻より 100〜250ms 遅い）なので、そのままライブの 3D の
// 一致の正解にすると、早く正しく出したライブを「違う」と数える。正解の手順はそのままで、途中の状態がアプリの答え（書き出しの精密解析。手の時刻は
// 層の動きから）と同じになる所で区切り、区切りの間の正解の手にアプリの手の時刻を当てる（数が同じなら 1 手ずつ、違えば区切りの間を等分）。
// 同じ状態にならない所（アプリの答えが違う所・打ち消し合う手）は buildTruth の時刻のまま。
//   ORACLE_TRUTH=正解（truth/*.json か cam2 の .ref.json）ORACLE_APP=アプリの答え（realVideo の REAL_APP_TRUTH）ORACLE_TIMED=書き出す先
//   npx vitest run -c vitest.debug.config.ts tests/debug/oracleBound.debug.test.ts --silent=false
import { readFileSync, writeFileSync } from "node:fs";
import { it } from "vitest";
import { type CubeState, applyMove, statesEqual } from "../../src/cube/model";

type M = { move: number; start: number; end: number; inferred?: boolean };

// groups: 区切りの間（正解の手の番号 from〜to-1）と、その時刻の決め方（one: 1 手ずつ・split: 区切りの間を等分した（時刻は当て推量）・keep: アプリの手が
// なく buildTruth の時刻のまま）。oracleTap の「回している最中のマス」（/safe）は split の間を区切りの間のどこでも回しうるとみる
export type RetimeGroup = { from: number; to: number; how: "one" | "split" | "keep" };
export function retime(start: CubeState, truth: M[], app: M[]): { moves: M[]; matched: number; maxGroup: number; groups: RetimeGroup[] } {
  const S: CubeState[] = [start];
  for (const m of truth) S.push(applyMove(S[S.length - 1], m.move));
  const A: CubeState[] = [start];
  for (const m of app) A.push(applyMove(A[A.length - 1], m.move));
  // 正解の状態 k → アプリの状態 i（前から、前の i 以上でいちばん早いもの）
  const pairs: [number, number][] = [[0, 0]];
  let i0 = 0;
  for (let k = 1; k <= truth.length; k++) {
    for (let i = i0 + 1; i <= app.length; i++)
      if (statesEqual(S[k], A[i])) {
        pairs.push([k, i]);
        i0 = i;
        break;
      }
  }
  const out = truth.map((m) => ({ ...m }));
  let matched = 0;
  let maxGroup = 0;
  const groups: RetimeGroup[] = [];
  for (let p = 1; p < pairs.length; p++) {
    const [ka, ia] = pairs[p - 1];
    const [kb, ib] = pairs[p];
    const g = kb - ka;
    const h = ib - ia;
    groups.push({ from: ka, to: kb, how: !h ? "keep" : g === h ? "one" : "split" });
    if (!h) continue;
    maxGroup = Math.max(maxGroup, g);
    if (g === h)
      for (let r = 0; r < g; r++) {
        out[ka + r].start = app[ia + r].start;
        out[ka + r].end = app[ia + r].end;
      }
    else {
      const s0 = app[ia].start;
      const s1 = app[ib - 1].end;
      for (let r = 0; r < g; r++) {
        out[ka + r].start = s0 + ((s1 - s0) * r) / g;
        out[ka + r].end = s0 + ((s1 - s0) * (r + 1)) / g;
      }
    }
    matched += g;
  }
  // 時刻の順を保つ（直さなかった手が前後の直した手を追い越さない）
  for (let k = 1; k < out.length; k++) if (out[k].start < out[k - 1].start) out[k].start = out[k].end = Math.max(out[k].end, out[k - 1].start);
  const last = pairs[pairs.length - 1][0];
  if (last < truth.length) groups.push({ from: last, to: truth.length, how: "keep" });
  return { moves: out, matched, maxGroup, groups };
}

it("正解の手の時刻をアプリの答えに合わせる", () => {
  const tf = process.env.ORACLE_TRUTH;
  if (!tf) return;
  const truth = JSON.parse(readFileSync(tf, "utf8")) as { startState: number[]; moves: M[] };
  const app = JSON.parse(readFileSync(process.env.ORACLE_APP!, "utf8")) as { startState: number[]; moves: M[] };
  const start = Uint8Array.from(truth.startState);
  if (!statesEqual(start, Uint8Array.from(app.startState))) process.stdout.write("始まりの状態がアプリと違う（時刻は直せる所だけ）\n");
  const r = retime(start, truth.moves, app.moves);
  writeFileSync(process.env.ORACLE_TIMED!, JSON.stringify({ ...truth, moves: r.moves, retimed: { matched: r.matched, maxGroup: r.maxGroup, of: truth.moves.length, from: tf, groups: r.groups } }));
  process.stdout.write(`時刻を直した手 ${r.matched}/${truth.moves.length}（アプリの答え ${app.moves.length} 手・同じ状態の区切りの間のいちばん多い手 ${r.maxGroup}）\n`);
});
