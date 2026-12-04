// 本体の流れ（Refiner.result: 解き直し・端の時刻・stopCut）を方法ごとに並べる（精密解析 4: 既定の切り替えの判断）。
// 材料は realVideo.debug.test.ts の REAL_PIECES=1 REAL_METHODS=old,and REAL_METHODS_OUT=rows.jsonl（REAL_NAME=名前、止めた時刻は
// REAL_METHODS_STOP）の行。正解は piecesBench と同じ（truthOf: PB_TRUTH・PB_BM。T-perm 2 本の時刻は PB_BM の原画質の精密解析から）。
//   RC_ROWS=rows.jsonl PB_TRUTH=$BENCH/truth PB_BM=$BENCH/bm npx vitest run -c vitest.debug.config.ts tests/debug/refinerCompare.debug.test.ts --silent=false
//   RC_OUT=ファイル: 1 行ごとのまとめ（JSON）を足す
// マーカーを先に読む M3（realVideo の REAL_ROW_OUT の行: recMs・weakFrames・obs があれば）: 正解のソルブの範囲（最初の手の回し始め〜最後の手の
// 回し終わり）で、精密解析の認識の 1 フレームの時間・面 0 のフレームの弱い読み・観測の数と観測のない区間（1 秒より長い）、弱い観測の
// 読みの正しさ（直前の面の観測から正解の状態でいちばん合う姿勢を決め、弱い観測の時刻の正解の状態（回している手の前後・100ms のずれまで）で照らす）
// 記録の状態は timer.ts の analyzeRecordingInner と同じ決め方（止め方は見え方・追跡: 手動・GAN タイマーではない）:
//   完成までつながった → 両端の時刻が確か = done、どちらかが不確か = partial（一部推定）
//   つながらない → フレームから決められた端（最初の手の回し始め・後ろ向きに追えた最後の手の回し終わり）があれば partial、なければ failed（速報値）
// 完成 = つながった かつ 始まりの状態が渡したものと同じ（piecesBench と同じ）。確定 = まとめた形で正解と対応する確定の手 / 正解の手（まとめた形。
// 届かない本は 0）。タイムの誤差 = (end − start) − 正解の (最後の手の回し終わり − 最初の手の回し始め)。止めた時刻があれば正解も
// 止めた時刻の後の手を除く（stopCut と同じ: 止めた時刻 + 250ms までに揃った所）。done の本だけ
import { appendFileSync, readFileSync, readdirSync } from "node:fs";
import { it } from "vitest";
import { type CubeState, VIEW, applyMove, isSolved, solvedState, statesEqual } from "../../src/cube/model";
import { stickerIdAt } from "../../src/cube/stickers";
import { canonical } from "../../src/track/pieces/decode";
import { STOP_AFTER_MS } from "../../src/track/stopCut";
import { editDistance, truthOf, wrongByState, wrongSure } from "./piecesBench.debug.test";

type Row = {
  name: string;
  method: string;
  used?: string;
  solved: boolean;
  inferred: number;
  start: number | null;
  end: number | null;
  startUncertain: boolean;
  endUncertain: boolean;
  ms: number;
  piecesMs: number;
  timed: { move: number; start: number; end: number; inferred?: boolean }[];
  startState: number[] | null;
  forced: number;
  gapped: boolean;
  stopCut: { how: string; dropped: number } | null;
  stop: number[] | null;
  decodeStage?: string | null;
  recMs?: [number, number, number][];
  weakFrames?: (number | string | boolean)[][];
  obs?: [number, number, number[][]][];
};

const pct = (xs: number[], q: number) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(q * s.length))];
};

// M3 の材料のまとめ（正解のソルブの範囲 [r0, r1]）
function markerFirstStats(r: Row, start: CubeState, moves: { move: number; start: number; end: number }[], r0: number, r1: number) {
  if (!r.recMs || !r.obs) return null;
  const inR = (t: number) => t >= r0 && t <= r1;
  const rec = r.recMs.filter((x) => inR(x[0]));
  const rec0 = rec.filter((x) => x[2] === 0);
  const wf = (r.weakFrames ?? []).filter((x) => inR(x[0] as number));
  const sum = (xs: (number | string | boolean)[][], k: number) => xs.reduce((n, x) => n + (x[k] as number), 0);
  const group = (xs: (number | string | boolean)[][]) => ({ n: xs.length, withMarkers: xs.filter((x) => (x[7] as number) > 0).length, prior: xs.filter((x) => x[2]).length, own: xs.filter((x) => x[4]).length, pose: xs.filter((x) => x[5]).length, stickers: sum(xs, 6) });
  // 前の姿勢がなかった面 0 のフレーム（マーカーあり）: 直前に処理したフレームが 100ms より前だった（間引き）か、直前 100ms は処理したが面がなかったか
  const recT = r.recMs.map((x) => x[0]);
  let noPriorThin = 0;
  let noPriorNoFace = 0;
  for (const x of wf) {
    if (x[2] || !((x[7] as number) > 0)) continue;
    const t = x[0] as number;
    const i = recT.indexOf(t);
    if (i > 0 && t - recT[i - 1] > 100) noPriorThin++;
    else noPriorNoFace++;
  }
  const obs = r.obs.filter((o) => inR(o[0]));
  const ts = obs.map((o) => o[0]).sort((a, b) => a - b);
  const gaps: number[] = [];
  let prev = r0;
  for (const t of ts) {
    if (t > prev) gaps.push(t - prev);
    prev = Math.max(prev, t);
  }
  if (r1 > prev) gaps.push(r1 - prev);
  const g1 = gaps.filter((g) => g > 1000);
  // 弱い観測の読みの正しさ
  const prefix: CubeState[] = [start];
  for (const m of moves) prefix.push(applyMove(prefix[prefix.length - 1], m.move));
  const known = moves.every((m) => !Number.isNaN(m.start));
  const span = (t: number): [number, number] => {
    // 回し終えた手（t − 100ms まで）〜回し始めた手（t + 100ms まで）
    let i0 = 0;
    while (i0 < moves.length && moves[i0].end <= t - 100) i0++;
    let i1 = i0;
    while (i1 < moves.length && moves[i1].start <= t + 100) i1++;
    return [i0, i1];
  };
  let orient = -1;
  let ok = 0;
  let bad = 0;
  let unknown = 0;
  if (known)
    for (const o of r.obs) {
      const [t, weak, faces] = o;
      const [i0, i1] = span(t);
      if (!weak) {
        // 面の観測: 正解の状態でいちばん合う姿勢（3 つ以上・8 割以上が合い、ほかの姿勢より多い）
        let best = -1;
        let bn = 0;
        let second = 0;
        let tot = 0;
        for (let k = 0; k < 24; k++) {
          let m = 0;
          for (let i = i0; i <= i1; i++) {
            let c = 0;
            let n = 0;
            for (const f of faces)
              for (let cell = 0; cell < 9; cell++) {
                const id = f[1 + cell];
                if (id < 0) continue;
                n++;
                if (stickerIdAt(prefix[i], VIEW[(k * 6 + f[0]) * 9 + cell]) === id) c++;
              }
            tot = n;
            m = Math.max(m, c);
          }
          if (m > bn) {
            second = bn;
            bn = m;
            best = k;
          } else if (m > second) second = m;
        }
        orient = bn >= 3 && bn >= 0.8 * tot && bn > second ? best : -1;
        continue;
      }
      if (!inR(t)) continue;
      for (const f of faces)
        for (let cell = 0; cell < 9; cell++) {
          const id = f[1 + cell];
          if (id < 0) continue;
          if (orient < 0) {
            unknown++;
            continue;
          }
          let hit = false;
          for (let i = i0; i <= i1 && !hit; i++) hit = stickerIdAt(prefix[i], VIEW[(orient * 6 + f[0]) * 9 + cell]) === id;
          if (hit) ok++;
          else bad++;
          // RC_DUMP=1: 弱い観測の読みごと（時刻・スロット・マス・ID・正しいか・回している手の数）
          if (process.env.RC_DUMP) process.stdout.write(`W ${r.name} ${r.method} ${(t / 1000).toFixed(3)} ${f[0]}:${cell}:${id} ${hit ? "ok" : "BAD"} moves ${i0}-${i1} o${orient}\n`);
        }
    }
  return {
    rec: { n: rec.length, med: pct(rec.map((x) => x[1]), 0.5), p99: pct(rec.map((x) => x[1]), 0.99), n0: rec0.length, med0: pct(rec0.map((x) => x[1]), 0.5), p990: pct(rec0.map((x) => x[1]), 0.99) },
    weakFrames: { none: group(wf.filter((x) => x[1] === "none")), dropped: group(wf.filter((x) => x[1] !== "none")), noPriorThin, noPriorNoFace },
    obs: { face: obs.filter((o) => !o[1]).length, weak: obs.filter((o) => o[1]).length, gaps1: g1.length, gaps1Sec: Math.round(g1.reduce((a, b) => a + b, 0)) / 1000, longest: Math.round(Math.max(0, ...gaps)) / 1000 },
    weakRead: { ok, bad, unknown },
  };
}

it("本体の流れを方法ごとに並べる", () => {
  const file = process.env.RC_ROWS;
  if (!file) return;
  const rows = readFileSync(file, "utf8").trim().split("\n").map((l) => JSON.parse(l) as Row);
  const bmDir = process.env.PB_BM;
  for (const r of rows) {
    const base = r.name.slice(0, 8);
    // 4970・4971 は揃った状態から（REAL_START なし）。ほかは正解の始まりの状態
    const t = truthOf(r.name, Array.from(solvedState()));
    if (!t) throw new Error(`正解がない: ${r.name}`);
    let tm = t.moves;
    if (tm.some((m) => Number.isNaN(m.start)) && bmDir) {
      const rf = readdirSync(bmDir).find((f) => f.startsWith(base));
      const ref = JSON.parse(readFileSync(`${bmDir}/${rf}`, "utf8")) as { moves: { move: number; start: number; end: number }[] };
      if (ref.moves.length === tm.length) tm = tm.map((m, i) => ({ ...m, start: ref.moves[i].start, end: ref.moves[i].end }));
    }
    // 止めた時刻の後の正解の手を除く（タイムの誤差だけに使う）
    let tEnd = tm.length;
    if (r.stop) {
      let s: CubeState = t.start;
      let last = -1;
      tm.forEach((m, i) => {
        s = applyMove(s, m.move);
        if (isSolved(s) && m.end <= r.stop![0] + STOP_AFTER_MS) last = i + 1;
      });
      if (last > 0) tEnd = last;
    }
    const truthTime = tm[tEnd - 1].end - tm[0].start;
    const want = canonical(t.moves.map((m) => m.move));
    const startDiff = !!r.startState && !statesEqual(Uint8Array.from(r.startState), t.start);
    const solved = r.solved && !startDiff;
    const ms = r.timed.map((m) => ({ move: m.move, inferred: m.inferred, t: m.start }));
    const got = canonical(ms.map((m) => m.move));
    const dist = editDistance(got, want);
    const ws = solved ? wrongSure(ms, want) : { wrong: 0, ok: 0 };
    const bs = solved ? wrongByState(ms, t.moves, t.start) : { wrong: 0, at: [] };
    // 記録の状態（timer.ts）
    let analysis: "done" | "partial" | "failed";
    if (!r.solved || !r.timed.length || r.start === null || r.end === null) {
      const begin = r.timed.length && r.start !== null && !r.startUncertain;
      const finish = r.gapped && r.end !== null && !r.endUncertain;
      analysis = begin || finish ? "partial" : "failed";
    } else analysis = !r.startUncertain && !r.endUncertain ? "done" : "partial";
    const timeErr = analysis === "done" && r.start !== null && r.end !== null ? Math.round(r.end - r.start - truthTime) : null;
    // 端ごとの誤差（解析 − 正解）。正解の時刻のない T-perm は PB_BM から
    const startErr = r.start !== null && !Number.isNaN(tm[0].start) ? Math.round(r.start - tm[0].start) : null;
    const endErr = r.end !== null && !Number.isNaN(tm[tEnd - 1].end) ? Math.round(r.end - tm[tEnd - 1].end) : null;
    const out = {
      name: r.name,
      method: r.method,
      used: r.used ?? "",
      quality: /orig/.test(r.name) ? "orig" : (r.name.match(/_(\d+k)/)?.[1] ?? "?"),
      solved,
      startDiff,
      same: solved && dist === 0,
      dist,
      n: want.length,
      okSure: ws.ok,
      wrongSure: ws.wrong,
      wrongByState: bs.wrong,
      wrongByStateAt: bs.at,
      inferred: r.inferred,
      analysis,
      liveEdges: [...(r.startUncertain ? ["start"] : []), ...(r.endUncertain ? ["end"] : [])],
      timeErr,
      startErr,
      endErr,
      stopCut: r.stopCut,
      ms: r.ms,
      piecesMs: r.piecesMs,
      forced: r.forced,
      decodeStage: r.decodeStage ?? null,
      mf: markerFirstStats(r, t.start, tm, tm[0].start, tm[tEnd - 1].end),
    };
    process.stdout.write(
      `${r.name.padEnd(26)} ${r.method.padEnd(4)} ${(r.used ?? "").padEnd(14)} ${solved ? "完成" : startDiff ? "始まり違い" : "未完"} ${out.same ? "同じ" : `距離 ${dist}`} 確定 ${ws.ok}/${want.length} 間違い ${ws.wrong}/${bs.wrong} 推定 ${r.inferred} ${analysis}${out.liveEdges.length ? `(${out.liveEdges.join(",")})` : ""} 誤差 ${timeErr ?? "-"}ms（始め ${startErr ?? "-"}・終わり ${endErr ?? "-"}） ${(r.ms / 1000).toFixed(1)}秒${r.stopCut ? ` 打ち切り ${r.stopCut.how}:${r.stopCut.dropped}` : ""}\n`,
    );
    if (process.env.RC_OUT) appendFileSync(process.env.RC_OUT, `${JSON.stringify(out)}\n`);
  }
});
