// 格子の追跡（src/track/shape/lattice.ts）を markerDump の書き出しに通し、今の精密解析の答え（正解の代わり。本当の手順とは限らない）と比べる。
//   LT_DUMP=書き出し.jsonl.gz LT_REF=答え.json [LT_FROM=秒 LT_TO=秒] [LT_OPT='{"freePenalty":0.3}'] [LT_LOG=ファイル]
//   npx vitest run -c vitest.debug.config.ts tests/debug/latticeTrack.debug.test.ts --silent=false
// 出すもの:
// - 追えたフレームの割合・1 フレームの時間
// - 読み: 1 フレームあたりの ID の数（今の認識が面に置いた数と並べる）。答えの手の間（回し終わりから 300ms 後〜次の回し始め）のフレームで、
//   答えの状態をいちばん合う向きに置いたときに食い違う数
// - 層の動き: 回し終えた層の数と、答えの手のうち、時刻が重なり（前後 60ms）・カメラから見た軸と側・1/4 回転の数が合う層の動きがあった割合
import { readFileSync, writeFileSync, appendFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { it } from "vitest";
import { MOVE_NAMES, NORMAL, ORIENTATIONS, VIEW, apply, moveAmount, moveFace } from "../../src/cube/model";
import type { MarkerObs, QuadObs } from "../../src/track/shape/fit";
import { DEFAULT_LATTICE, LatticeTracker, type LatticeOut, cameraSlots } from "../../src/track/shape/lattice";
import { type ShapeState, solvedShape, turnSlice } from "../../src/track/shape/model";
import { stickerSlot } from "../../src/track/shape/repair";
import type { RefineResult } from "../../src/vision/refine";

const FACE_AXIS = [[1, 1], [0, 1], [2, 1], [1, -1], [0, -1], [2, -1]];

it("格子の追跡", () => {
  const dumpFile = process.env.LT_DUMP;
  if (!dumpFile) return;
  const lines = gunzipSync(readFileSync(dumpFile)).toString("utf8").split("\n").filter(Boolean);
  const head = JSON.parse(lines[0]) as { width: number; height: number };
  const all = lines.slice(1).map((l) => JSON.parse(l) as { t: number; mk: number[][]; q?: number[][]; f?: [number, boolean, number[]][]; pose?: { f: number } });
  const fs = all.flatMap((f) => (f.pose ? [f.pose.f] : [])).sort((a, b) => a - b);
  const cam = { f: fs[Math.floor(fs.length / 2)], cx: head.width / 2, cy: head.height / 2 };
  const from = Number(process.env.LT_FROM ?? 0) * 1000;
  const to = Number(process.env.LT_TO ?? 1e9) * 1000;
  const frames = all.filter((f) => f.t >= from && f.t <= to);
  const ref = process.env.LT_REF ? (JSON.parse(readFileSync(process.env.LT_REF, "utf8")) as RefineResult) : null;
  const tr = new LatticeTracker(cam, { ...DEFAULT_LATTICE, ...JSON.parse(process.env.LT_OPT ?? "{}") });
  const logFile = process.env.LT_LOG;
  if (logFile) writeFileSync(logFile, "");
  // 答えの状態の時間軸（形の状態: センター固定の面の手だけ）
  const states: { t0: number; t1: number; s: ShapeState }[] = [];
  if (ref) {
    let s = solvedShape();
    let prevEnd = -Infinity;
    for (const m of ref.moves) {
      states.push({ t0: prevEnd + 300, t1: m.start, s });
      const [axis, layer] = FACE_AXIS[moveFace(m.move)];
      const amt = moveAmount(m.move);
      s = turnSlice(s, axis, layer, layer > 0 ? amt : -amt);
      prevEnd = m.end;
    }
    states.push({ t0: prevEnd + 300, t1: Infinity, s });
  }
  let k = 0;
  let tracked = 0;
  let both = 0;
  let same = 0;
  let diffFrames = 0;
  let extra = 0;
  let reads = 0;
  let placed = 0;
  let rest = 0;
  let restReads = 0;
  let restMiss = 0;
  let restMissCur = 0;
  let restPlaced = 0;
  const ms: number[] = [];
  const ends: (NonNullable<LatticeOut["ended"]> & { o: number })[] = [];
  let lastO = -1;
  let faceMap: number[] | null = null;
  const sights: { t: number; sight: Int16Array }[] = [];
  const cubeMoves: { move: number; start: number; end: number }[] = []; // LT_FACE: 格子の層の動きをキューブの手に（読みでそろえた面の対応で）
  for (const f of frames) {
    const markers: MarkerObs[] = f.mk.map((m) => ({ id: m[0], side: m[1], corners: m.slice(2, 10) }));
    const quads: QuadObs[] = (f.q ?? []).map((m) => ({ side: m[0], corners: m.slice(1, 9) }));
    const a = performance.now();
    const out = tr.step(f.t, markers, quads);
    ms.push(performance.now() - a);
    if (out.status === "track") tracked++;
    if (out.sight && process.env.LT_FACE) sights.push({ t: f.t, sight: out.sight });
    const n = out.sight ? out.sight.reduce((acc, x) => acc + (x >= 0 ? 1 : 0), 0) : 0;
    const pl = new Set((f.f ?? []).flatMap((x) => x[2].filter((y) => y >= 0))).size;
    reads += n;
    // 今の認識の置き方と同じマスか（同じ ID が両方にあるとき）。面のスロットの決め方が同じなら食い違わない
    if (out.sight) {
      const where = new Map<number, number>();
      out.sight.forEach((id, c) => id >= 0 && where.set(id, c));
      let fr = 0;
      for (const [slot, , ids] of f.f ?? [])
        ids.forEach((id, cell) => {
          if (id < 0 || !where.has(id)) return;
          both++;
          if (where.get(id) === slot * 9 + cell) same++;
          else fr++;
        });
      if (fr) diffFrames++;
      // 今の認識にない読み（足せる分）
      const have = new Set((f.f ?? []).flatMap((x) => x[2].filter((y) => y >= 0)));
      extra += [...where.keys()].filter((id) => !have.has(id)).length;
    }
    placed += pl;
    if (ref) {
      while (k < states.length && states[k].t1 <= f.t) k++;
      if (k < states.length && f.t >= states[k].t0 && out.sight) {
        const s = states[k].s;
        const idAt = new Int16Array(54).fill(-1);
        for (let id = 0; id < 54; id++) idAt[stickerSlot(s, id).slot] = id;
        let bm = Infinity;
        let bo = 0;
        for (let o = 0; o < 24; o++) {
          let miss = 0;
          for (let c = 0; c < 54; c++) if (out.sight[c] >= 0 && idAt[VIEW[o * 54 + c]] !== out.sight[c]) miss++;
          if (miss < bm) {
            bm = miss;
            bo = o;
          }
        }
        // 今の認識の読みも同じように
        const curSight = new Int16Array(54).fill(-1);
        for (const [slot, , ids] of f.f ?? []) ids.forEach((id, cell) => id >= 0 && (curSight[slot * 9 + cell] = id));
        let cm = Infinity;
        for (let o = 0; o < 24; o++) {
          let miss = 0;
          for (let c = 0; c < 54; c++) if (curSight[c] >= 0 && idAt[VIEW[o * 54 + c]] !== curSight[c]) miss++;
          cm = Math.min(cm, miss);
        }
        restMissCur += cm;
        // LT_SHOW=1: 格子の読みだけが答えと食い違う ID を出す（いちばん合う向きで）
        if (process.env.LT_SHOW && bm > 0) {
          const bad: string[] = [];
          for (let c = 0; c < 54; c++) {
            const id = out.sight[c];
            if (id < 0 || idAt[VIEW[bo * 54 + c]] === id) continue;
            const inCur = curSight.indexOf(id);
            bad.push(`${id}@${c}${inCur >= 0 ? `(今の認識 ${inCur})` : ""}`);
          }
          process.stdout.write(`食い違い ${(f.t / 1000).toFixed(3)} ${bad.join(" ")}\n`);
        }
        rest++;
        restReads += n;
        restMiss += bm;
        restPlaced += pl;
        if (n >= 4 && bm <= 1) {
          lastO = bo;
          // 格子の面 → キューブの面（格子のマスの真ん中をカメラのマス → 答えの状態の向き bo でキューブのマスに）
          const cam = cameraSlots(out.pose!);
          faceMap = Array.from({ length: 6 }, (_, lf) => Math.floor(VIEW[bo * 54 + cam[lf * 9 + 4]] / 9));
        }
      }
    }
    if (out.ended) {
      // LT_AXIS=q: 格子の軸のカメラでの向きを、読み（sight）と同じいちばん近い 24 通りの向きで決める（斜め 45° で読みとずれない）
      let cameraAxis = out.ended.cameraAxis;
      if (process.env.LT_AXIS === "q" && out.pose) {
        const R = out.pose.R;
        const M = [R[0], R[1], R[2], -R[3], -R[4], -R[5], -R[6], -R[7], -R[8]];
        let bi = 0;
        let bt = -Infinity;
        ORIENTATIONS.forEach((Q, i) => {
          let tr = 0;
          for (let j = 0; j < 9; j++) tr += Q[j] * M[j];
          if (tr > bt) {
            bt = tr;
            bi = i;
          }
        });
        const e = [0, 0, 0];
        e[out.ended.axis] = 1;
        const v = apply(ORIENTATIONS[bi], e as [number, number, number]);
        const ax = v.findIndex((x) => x !== 0);
        cameraAxis = (ax + 1) * Math.sign(v[ax]);
      }
      ends.push({ ...out.ended, cameraAxis, o: lastO });
      const { axis, layer, quarters } = out.ended;
      if (faceMap && layer !== 0) {
        const lf = FACE_AXIS.findIndex(([a, l]) => a === axis && l === layer);
        const q = (((layer > 0 ? -quarters : quarters) % 4) + 4) % 4;
        if (q) cubeMoves.push({ move: faceMap[lf] * 3 + q - 1, start: out.ended.start, end: out.ended.end });
      }
    }
    if (logFile) appendFileSync(logFile, `${JSON.stringify({ t: f.t, s: out.status[0], mk: markers.length, in: out.inliers, fh: out.freeHits, n, turn: out.turn ? [out.turn.axis, out.turn.layer, Math.round((out.turn.angle * 180) / Math.PI)] : null, end: out.ended })}\n`);
  }
  ms.sort((a, b) => a - b);
  const lines2 = [
    `## ${dumpFile}（${frames.length} フレーム・焦点距離 ${cam.f.toFixed(0)}px）`,
    `追えた ${((100 * tracked) / frames.length).toFixed(1)}%・1 フレーム 中央 ${ms[Math.floor(ms.length / 2)].toFixed(2)}ms・99% ${ms[Math.floor(ms.length * 0.99)].toFixed(2)}ms`,
    `読み: 1 フレームあたり ${(reads / frames.length).toFixed(2)}（今の認識が面に置いた ${(placed / frames.length).toFixed(2)}）`,
  ];
  lines2.push(`今の認識と同じ ID: ${both} のうち同じマス ${((100 * same) / Math.max(1, both)).toFixed(1)}%・食い違うフレーム ${((100 * diffFrames) / frames.length).toFixed(1)}%・今の認識にない読み 1 フレームあたり ${(extra / frames.length).toFixed(2)}`);
  if (ref && rest) lines2.push(`答えの手の間（${rest} フレーム）: 読み ${(restReads / rest).toFixed(2)}・答えと食い違い ${(restMiss / rest).toFixed(2)}（今の認識 ${(restPlaced / rest).toFixed(2)}・食い違い ${(restMissCur / rest).toFixed(2)}）`);
  if (ref) {
    const moves = ref.moves.filter((m) => m.start >= from && m.end <= to);
    let hit = 0;
    let hitAxis = 0;
    let sideOk = 0;
    const used = new Set<number>();
    for (const m of moves) {
      const f = moveFace(m.move);
      const amt = moveAmount(m.move) === 2 ? 2 : 1;
      let any = false;
      let full = false;
      let axisOk = false;
      ends.forEach((e, i) => {
        if (used.has(i) || e.end < m.start - 60 || e.start > m.end + 60) return;
        any = true;
        // LT_ORIENT=answer: 答えの手の向き（m.orient）でカメラの軸にする（e.o は今の認識の向きで、外れることがある）
        const o = process.env.LT_ORIENT === "answer" && (m as { orient?: number }).orient !== undefined ? (m as { orient: number }).orient : e.o;
        if (o < 0) return;
        const n = apply(ORIENTATIONS[o], NORMAL[f]);
        const ax = n.findIndex((v) => v !== 0);
        // 回っている層がカメラから見てどちら側か: 格子の層の符号 × 格子の軸のカメラでの向き（cameraAxis の符号）
        const side = Math.sign(e.cameraAxis) * Math.sign(e.layer);
        const q = Math.abs(e.quarters) % 4;
        const dq = q === 3 ? 1 : q;
        if (Math.abs(e.cameraAxis) - 1 === ax && side === n[ax]) {
          axisOk = true;
          if (dq === amt) {
            full = true;
            used.add(i);
          }
        }
      });
      if (process.env.LT_LIST && !process.env.LT_FACE) {
        const o = (m as { orient?: number }).orient ?? -1;
        const n = o >= 0 ? apply(ORIENTATIONS[o], NORMAL[f]) : [0, 0, 0];
        const ax = n.findIndex((v) => v !== 0);
        const want = `${"xyz"[ax]}${n[ax] > 0 ? "+" : "-"}${amt}`;
        const near = ends
          .filter((e) => !(e.end < m.start - 60 || e.start > m.end + 60))
          .map((e) => `${"xyz"[Math.abs(e.cameraAxis) - 1]}${Math.sign(e.cameraAxis) * Math.sign(e.layer) > 0 ? "+" : Math.sign(e.layer) === 0 ? "0" : "-"}${Math.abs(e.quarters) % 4}@${(e.start / 1000).toFixed(2)}-${(e.end / 1000).toFixed(2)}`);
        process.stdout.write(`${full ? "○" : axisOk ? "△" : any ? "×" : "・"} ${(m.start / 1000).toFixed(2)}-${(m.end / 1000).toFixed(2)} ${MOVE_NAMES[m.move]} 期待 ${want} ｜ ${near.join(" ")}\n`);
      }
      if (any) hitAxis++;
      if (full) hit++;
      if (axisOk) sideOk++;
    }
    if (process.env.LT_FACE) {
      let faceHit = 0;
      let moveHit = 0;
      let relHit = 0;
      const axisOf = (m: number) => FACE_AXIS[moveFace(m)][0];
      const used3 = new Set<number>();
      let invHit = 0;
      const used2 = new Set<number>();
      for (const m of moves) {
        const near = cubeMoves.map((c, i) => ({ c, i })).filter(({ c, i }) => !used2.has(i) && !(c.end < m.start - 60 || c.start > m.end + 60));
        const f = near.find(({ c }) => moveFace(c.move) === moveFace(m.move));
        // 軸と相対の回り（正の側の層を負の側に対して）: L と R は同じ（L = R + 持ち替え）
        const r = cubeMoves.findIndex((c, i) => !used3.has(i) && !(c.end < m.start - 60 || c.start > m.end + 60) && axisOf(c.move) === axisOf(m.move) && moveAmount(c.move) === moveAmount(m.move));
        if (r >= 0) {
          relHit++;
          used3.add(r);
        }
        if (f) faceHit++;
        const e = near.find(({ c }) => c.move === m.move);
        if (e) {
          moveHit++;
          used2.add(e.i);
        } else if (near.find(({ c }) => moveFace(c.move) === moveFace(m.move) && moveAmount(c.move) === 4 - moveAmount(m.move))) invHit++;
        if (process.env.LT_LIST) process.stdout.write(`${e ? "○" : f ? "△" : near.length ? "×" : "・"} ${(m.start / 1000).toFixed(2)}-${(m.end / 1000).toFixed(2)} ${MOVE_NAMES[m.move]} ｜ ${near.map(({ c }) => `${MOVE_NAMES[c.move]}@${(c.start / 1000).toFixed(2)}-${(c.end / 1000).toFixed(2)}`).join(" ")}\n`);
      }
      const extraMoves = cubeMoves.filter((c) => c.start >= from && c.end <= to).length - moveHit;
      lines2.push(`キューブの手にした層の動き ${cubeMoves.length}: 答えの手と軸・相対の回りが合う ${((100 * relHit) / moves.length).toFixed(1)}%（格子の手の ${((100 * relHit) / Math.max(1, cubeMoves.filter((c) => c.start >= from && c.end <= to).length)).toFixed(1)}%）・面が合う ${((100 * faceHit) / moves.length).toFixed(1)}%・手まで合う ${((100 * moveHit) / moves.length).toFixed(1)}%（逆向き ${invHit}）・答えにない ${extraMoves}`);
    }
    // LT_FACE: 答えと食い違う格子の手を読みで裁く。手の後のフレーム（回し終わり +50〜300ms、次の層の動きの前）の読みが、
    // 答えの状態と、答えの手の前の状態に格子の手を足した状態のどちらに合うか（いちばん合う向きで）
    if (process.env.LT_FACE && ref) {
      const stateAt = (t: number) => {
        let s = solvedShape();
        for (const m of ref.moves) {
          if (m.end > t) break;
          const [axis, layer] = FACE_AXIS[moveFace(m.move)];
          const amt = moveAmount(m.move);
          s = turnSlice(s, axis, layer, layer > 0 ? amt : -amt);
        }
        return s;
      };
      const missOf = (s: ShapeState, sight: Int16Array) => {
        const idAt = new Int16Array(54).fill(-1);
        for (let id = 0; id < 54; id++) idAt[stickerSlot(s, id).slot] = id;
        let bm = Infinity;
        for (let o = 0; o < 24; o++) {
          let miss = 0;
          for (let c = 0; c < 54; c++) if (sight[c] >= 0 && idAt[VIEW[o * 54 + c]] !== sight[c]) miss++;
          bm = Math.min(bm, miss);
        }
        return bm;
      };
      let ansWins = 0;
      let latWins = 0;
      let ties = 0;
      cubeMoves.forEach((c, i) => {
        if (c.start < from || c.end > to) return;
        const next = cubeMoves[i + 1]?.start ?? Infinity;
        const fr = sights.filter((x) => x.t >= c.end + 50 && x.t <= Math.min(c.end + 300, next));
        if (!fr.length) return;
        const before = stateAt(c.start - 30);
        const [axis, layer] = FACE_AXIS[moveFace(c.move)];
        const amt = moveAmount(c.move);
        const B = turnSlice(before, axis, layer, layer > 0 ? amt : -amt);
        let a = 0;
        let b = 0;
        for (const x of fr) {
          a += missOf(stateAt(x.t), x.sight);
          b += missOf(B, x.sight);
        }
        if (a === b) ties++;
        else if (a < b) ansWins++;
        else latWins++;
        if (process.env.LT_LIST) process.stdout.write(`裁き ${(c.start / 1000).toFixed(2)}-${(c.end / 1000).toFixed(2)} 格子 ${MOVE_NAMES[c.move]}: 答え ${(a / fr.length).toFixed(1)} 格子 ${(b / fr.length).toFixed(1)}（${fr.length} フレーム）\n`);
      });
      lines2.push(`読みで裁く（格子の手ごと）: 答えの方が合う ${ansWins}・格子の方が合う ${latWins}・同じ ${ties}`);
    }
    lines2.push(`層の動き: 回し終えた ${ends.length}（答えの手 ${moves.length}）・答えの手と時刻が重なる ${((100 * hitAxis) / moves.length).toFixed(1)}%・軸と側が合う ${((100 * sideOk) / moves.length).toFixed(1)}%・量まで合う ${((100 * hit) / moves.length).toFixed(1)}%`);
  }
  process.stdout.write(`${lines2.join("\n")}\n`);
}, 3_600_000);
