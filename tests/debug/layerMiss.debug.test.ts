// キューブ当てはめが回っている層を取り違えたフレームと、見えた通りの 3D で層の進みが取れた手を、答え（精密解析の手と時刻）の手の窓の中で
// 数える（docs/history.md の「当てはめの層の取り違え」）。markerDump の書き出しを LatticeTracker に通す（四角ありは dumpq）。
//   LM_DUMP=dump.jsonl.gz LM_F=焦点距離（5667 1102・5669 971.5） LM_ANS=答え.json LM_SOLVE=ソルブの始まりの秒（5667 18.5・5669 29.0）
//   [LM_OPTS='{"freePenalty":0.3}'（LatticeOptions）] [LM_NOREDO=1（案B の決め直しをしない）] [LM_REDO='{"turnFrames":true}'（RedoOptions）] [LM_LIST=1（手ごと）] [LM_AT=39.2,39.9（取り違えたフレーム）]
//   [LM_SPOTS=1（前後の手の層を見たフレーム）] [LM_TRACE=45.9,46.5（フレームごと）]
//   npx vitest run -c vitest.debug.config.ts tests/debug/layerMiss.debug.test.ts --silent=false
// 手ごとの行（LM_LIST）の終わりの 2 文字は、層の進みが取れたか（fill なし・あり）。「時刻がありえる手だけ」（違う軸の手と 10ms 以上同時・25ms 未満の
// 手を除く）の数え方は history の節を見る
import { readFileSync, writeFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { it } from "vitest";
import { MOVE_NAMES, NORMAL, ORIENTATIONS, apply, applyMove, faceletAt, faceletGeometry, moveFace, solvedState } from "../../src/cube/model";
import { stickerIds } from "../../src/cube/stickers";
import type { MarkerObs, QuadObs } from "../../src/track/shape/fit";
import { LatticeTracker, type LatticeOut, SLOTS, SlotProj, cameraSlots, latticeCost, projectSlots, refineLattice } from "../../src/track/shape/lattice";
import { DEFAULT_MOTION, type LatticeFrame, buildMotion } from "../../src/track/shape/latticeMotion";
import { DEFAULT_REDO, redoLayerTurns } from "../../src/track/shape/layerRedo";
import { DEFAULT_INHERIT, IdInheritor } from "../../src/track/shape/inherit";

const TO_LATTICE: Uint8Array[] = ORIENTATIONS.map((Q) =>
  Uint8Array.from({ length: 54 }, (_, f) => {
    const g = faceletGeometry(f);
    return faceletAt(apply(Q, g.pos), apply(Q, g.normal));
  }),
);
const deg = (R: number[], S: number[]) => {
  // R·Sᵀ の回転角
  let tr = 0;
  for (let i = 0; i < 3; i++) for (let k = 0; k < 3; k++) tr += R[i * 3 + k] * S[i * 3 + k];
  return (Math.acos(Math.max(-1, Math.min(1, (tr - 1) / 2))) * 180) / Math.PI;
};
const pct = (a: number[], q: number) => {
  const s = [...a].sort((x, y) => x - y);
  return s.length ? s[Math.min(s.length - 1, Math.floor(q * s.length))] : Number.NaN;
};

// LM_FRAMES=ファイル（realVideo の REAL_MOTION_FRAMES）: 当てはめは通さず、書き出したフレームで見えた通りの 3D の層の進みだけ数える。
// LM_START（答えが揃った状態から始まらないとき）・LM_NOFILL=1・LM_PAD=ms・LM_CURVES_OUT=ファイル（手ごとの曲線の始めと終わりと facing。curveTiming の測り）
it("書き出したフレームで層の進み", () => {
  const file = process.env.LM_FRAMES;
  if (!file) return;
  const d = JSON.parse(readFileSync(file, "utf8")) as { cam: { f: number; cx: number; cy: number }; quads: boolean; frames: (Omit<LatticeFrame, "sight"> & { sight: number[] })[] };
  const frames: LatticeFrame[] = d.frames.map((f) => ({ ...f, sight: Int16Array.from(f.sight) }));
  const ans = JSON.parse(readFileSync(process.env.LM_ANS!, "utf8")) as { moves: { move: number; start: number; end: number }[] };
  const solveFrom = Number(process.env.LM_SOLVE ?? 0) * 1000;
  const redo = process.env.LM_NOREDO ? null : { ...DEFAULT_REDO, ...(d.quads ? { turnFrames: true } : {}), ...JSON.parse(process.env.LM_REDO ?? "{}") };
  // LM_START=ファイル（{"startState":[…]}。目で読んだ正解の .ref.json など）: 答えが揃った状態から始まらないとき
  const startState = process.env.LM_START ? (JSON.parse(readFileSync(process.env.LM_START, "utf8")).startState as number[]) : solvedState();
  const facing = new Map<number, number>();
  const mo = buildMotion(frames, ans.moves as never, startState, { ...DEFAULT_MOTION, redo, facing, ...(process.env.LM_NOFILL ? { fill: false } : {}), ...(process.env.LM_PAD ? { pad: Number(process.env.LM_PAD) } : {}) }, d.cam);
  if (process.env.LM_CURVES_OUT) writeFileSync(process.env.LM_CURVES_OUT, JSON.stringify(mo.curves.map((c) => ({ i: c.i, t0: c.pts[0][0], t1: c.pts[c.pts.length - 1][0], z: facing.get(c.i) }))));
  const got = new Set(mo.curves.map((c) => c.i));
  const solve = ans.moves.flatMap((m, i) => (m.start >= solveFrom ? [i] : []));
  // LM_WHY=1: 層の進みが取れなかった手の、その時刻の当てはめの様子（向き・回った層・見えていた層のマーカー）
  if (process.env.LM_WHY) {
    const trace: { frames?: LatticeFrame[]; frameO?: number[] } = {};
    buildMotion(frames, ans.moves as never, startState, { ...DEFAULT_MOTION, redo, fill: false, trace }, d.cam);
    const fr = trace.frames!;
    const fo = trace.frameO!;
    const geo = Array.from({ length: 54 }, (_, k) => faceletGeometry(k));
    const rows: string[] = [];
    for (const i of solve) {
      if (got.has(i)) continue;
      const m = ans.moves[i];
      const pad = Number(process.env.LM_WHY_PAD ?? 30);
      const win = fr.map((f, j) => [f, j] as const).filter(([f]) => f.t >= m.start - pad && f.t <= m.end + pad);
      const wide = fr.map((f, j) => [f, j] as const).filter(([f]) => f.t >= m.start - 200 && f.t <= m.end + 200);
      const o = win.length ? fo[win[0][1]] : -1;
      if (o < 0) {
        rows.push(`${MOVE_NAMES[m.move]}@${(m.start / 1000).toFixed(2)} 向きが決まらない`);
        continue;
      }
      const n2 = apply(ORIENTATIONS[o], NORMAL[moveFace(m.move)]);
      const ax = n2.findIndex((v) => v !== 0);
      const sg = n2[ax];
      const mine = (f: LatticeFrame) => !!f.turn && f.turn.axis === ax && f.turn.layer === sg;
      const other = (f: LatticeFrame) => !!f.turn && !mine(f);
      const maxU = Math.max(0, ...win.filter(([f]) => mine(f)).map(([f]) => Math.abs(f.turn!.angle) / ((m.move % 3 === 1 ? 2 : 1) * (Math.PI / 2))));
      const lay = (f: LatticeFrame) => {
        let face = 0;
        let side = 0;
        for (let k = 0; k < 54; k++)
          if (f.sight[k] >= 0 && geo[k].pos[ax] === sg) {
            if (geo[k].normal[ax] === sg) face++;
            else side++;
          }
        return [face, side];
      };
      const ls = win.map(([f]) => lay(f));
      const avg = (k: number) => (ls.length ? ls.reduce((a, b) => a + b[k], 0) / ls.length : 0);
      const ids = win.length ? win.reduce((a, [f]) => a + f.sight.filter((v) => v >= 0).length, 0) / win.length : 0;
      const C = win.length ? [-win[0][0].R[6], -win[0][0].R[7], -win[0][0].R[8]] : [0, 0, 0];
      const facingZ = C[0] * n2[0] + C[1] * n2[1] + C[2] * n2[2];
      const otherAx = [...new Set(win.filter(([f]) => other(f)).map(([f]) => `${f.turn!.axis}${f.turn!.layer > 0 ? "+" : f.turn!.layer < 0 ? "-" : "0"}`))].join("/");
      // fill の各段で落ちた数（latticeMotion.ts の fillCurve と同じ順）
      const fillWhy: Record<string, number> = {};
      const bump = (k: string) => (fillWhy[k] = (fillWhy[k] ?? 0) + 1);
      const amtF = m.move % 3 === 1 ? 2 : m.move % 3 === 2 ? -1 : 1;
      for (const [f] of fr.map((f, j) => [f, j] as const).filter(([f]) => f.t >= m.start - 60 && f.t <= m.end + 60)) {
        if (!f.pose || !f.markers?.length) {
          bump("姿勢なし");
          continue;
        }
        const base = latticeCost(d.cam, f.pose, null, f.markers, []);
        if (base.inliers >= f.markers.length) {
          bump("回さずに全部合う");
          continue;
        }
        const fullF = amtF === 2 ? Math.PI : amtF === 1 ? -Math.PI / 2 : Math.PI / 2;
        let best: { u: number; cost: number; free: number } | null = null;
        for (let q = 0; q < 9; q++) {
          const u = 0.1 + (0.8 * q) / 8;
          const r = latticeCost(d.cam, f.pose, { axis: ax, layer: sg, angle: sg * u * fullF }, f.markers, []);
          if (!best || r.cost < best.cost) best = { u, cost: r.cost, free: r.freeHits };
        }
        if (!best || !best.free) {
          bump("回した層に合うマーカーなし");
          continue;
        }
        const r = refineLattice(d.cam, f.pose, { axis: ax, layer: sg, angle: sg * best.u * fullF }, f.markers, []);
        const cost = latticeCost(d.cam, r.pose, r.turn, f.markers, []);
        if (!r.turn || !cost.freeHits || !cost.bodyHits) {
          bump("合わせ直すと層か体のマーカーなし");
          continue;
        }
        if (cost.cost + 0.3 > base.cost) {
          bump(`回さない方が合う`);
          continue;
        }
        const u = amtF === 2 ? Math.abs(r.turn.angle) / Math.PI : (sg * r.turn.angle) / fullF;
        if (u < 0.1 || u > 0.9) {
          bump("進みが端");
          continue;
        }
        bump("点になる");
      }
      const ownW = wide.filter(([f]) => mine(f));
      const span = ownW.length ? `その層の回転の時刻 ${(ownW[0][0].t - m.start).toFixed(0)}〜${(ownW[ownW.length - 1][0].t - m.end).toFixed(0)}ms（正解の始め・終わりから）・角度 ${ownW.map(([f]) => ((f.turn!.angle * 180) / Math.PI).toFixed(0)).join(",")}` : "";
      rows.push(
        `${span}\n${MOVE_NAMES[m.move]}@${(m.start / 1000).toFixed(2)}〜${(m.end / 1000).toFixed(2)} 層 ${ax}${sg > 0 ? "+" : "-"} カメラ向き ${facingZ.toFixed(2)}・フレーム ${win.length}・その層の回転 ${win.filter(([f]) => mine(f)).length}（最大 ${maxU.toFixed(2)}）・前後 200ms では ${wide.filter(([f]) => mine(f)).length}・別の層 ${win.filter(([f]) => other(f)).length}${otherAx ? `（${otherAx}）` : ""}・回転なし ${win.filter(([f]) => !f.turn).length}・層の面 ${avg(0).toFixed(1)} 側面 ${avg(1).toFixed(1)}・ID ${ids.toFixed(1)}・fill ${JSON.stringify(fillWhy)}`,
      );
    }
    console.log(`取れなかった手の様子\n${rows.join("\n")}`);
  }
  const n = solve.filter((i) => got.has(i)).length;
  console.log(`書き出したフレーム ${frames.length} 枚（四角あり ${d.quads}）・層の進みが取れた手 ${n}/${solve.length}（${((100 * n) / solve.length).toFixed(0)}%）・取れなかった手 ${solve.filter((i) => !got.has(i)).map((i) => `${MOVE_NAMES[ans.moves[i].move]}@${(ans.moves[i].start / 1000).toFixed(2)}`).join(" ")}`);
});

it("当てはめの層の取り違え", () => {
  const file = process.env.LM_DUMP;
  if (!file) return;
  const lines = gunzipSync(readFileSync(file)).toString("utf8").split("\n").filter(Boolean);
  const head = JSON.parse(lines[0]) as { width: number; height: number };
  const cam = { f: Number(process.env.LM_F), cx: head.width / 2, cy: head.height / 2 };
  const tr = new LatticeTracker(cam, JSON.parse(process.env.LM_OPTS ?? "{}"));
  const ans = JSON.parse(readFileSync(process.env.LM_ANS!, "utf8")) as { moves: { move: number; start: number; end: number; orient?: number }[] };
  const moves = ans.moves;
  const solveFrom = Number(process.env.LM_SOLVE ?? 0) * 1000;
  const outs: LatticeOut[] = [];
  const mks: MarkerObs[][] = [];
  const qds: QuadObs[][] = [];
  // 案4（inherit.ts）: ID の読めない四角に前のフレームの ID を引き継ぐ（LM_INHERIT='{}' か '{"maxAge":12}'）
  const inheritor = process.env.LM_INHERIT ? new IdInheritor({ ...DEFAULT_INHERIT, ...JSON.parse(process.env.LM_INHERIT) }) : null;
  const t0 = performance.now();
  for (const l of lines.slice(1)) {
    const f = JSON.parse(l) as { t: number; mk: number[][]; q?: number[][] };
    const markers: MarkerObs[] = f.mk.map((m) => ({ id: m[0], side: m[1], corners: m.slice(2, 10) }));
    const quads: QuadObs[] = (f.q ?? []).map((m) => ({ side: m[0], corners: m.slice(1, 9) }));
    const inh = inheritor?.step(markers, quads);
    const o = inh ? tr.step(f.t, inh.markers, inh.quads) : tr.step(f.t, markers, quads);
    // sight はカメラのマスの番号 → 格子のマスの番号に
    if (o.sight && o.pose) {
      const snap = cameraSlots(o.pose);
      const sg = new Int16Array(54);
      for (let k = 0; k < 54; k++) sg[k] = o.sight[snap[k]];
      o.sight = sg;
    }
    outs.push(o);
    mks.push(inh ? inh.markers : markers);
    qds.push(inh ? inh.quads : quads);
  }
  const ms = (performance.now() - t0) / outs.length;
  // 見えた通りの 3D と同じ物差し（層の進みが取れた手）
  const frames: LatticeFrame[] = [];
  outs.forEach((o, j) => o.status === "track" && o.pose && o.sight && frames.push({ t: o.t, R: o.pose.R, turn: o.turn, sight: o.sight, pose: o.pose, markers: mks[j] }));
  // 案B（layerRedo.ts）で決め直した区間
  const redoOpt = { ...DEFAULT_REDO, ...JSON.parse(process.env.LM_REDO ?? "{}") };
  const segs = process.env.LM_NOREDO ? [] : redoLayerTurns(frames, redoOpt).segments.map((g) => ({ s: g.from, e: g.to, axis: g.axis, layer: g.layer, th: g.deg }));
  const solveIdx = moves.flatMap((m, i) => (m.start >= solveFrom ? [i] : []));
  const res: string[] = [];
  for (const fill of [false, true]) {
    const mo = buildMotion(frames, moves, solvedState(), { ...DEFAULT_MOTION, fill, redo: process.env.LM_NOREDO ? null : redoOpt }, cam);
    const got = new Set(mo.curves.map((c) => c.i));
    // 時刻がありえる手（違う軸の手と 10ms 以上同時に回っていない・25ms 以上かけて回した）だけ
    const axOf = (mv: number) => [1, 0, 2, 1, 0, 2][moveFace(mv)];
    const plaus = solveIdx.filter((i) => {
      const a = moves[i];
      if (a.end - a.start < 25) return false;
      return !moves.some((b, x) => x !== i && axOf(b.move) !== axOf(a.move) && Math.min(a.end, b.end) - Math.max(a.start, b.start) > 10);
    });
    const ok = plaus.filter((i) => got.has(i)).length;
    res.push(`${fill ? "fill あり" : "fill なし"} ${solveIdx.filter((i) => got.has(i)).length}/${solveIdx.length}・時刻がありえる手だけ ${ok}/${plaus.length}（${((100 * ok) / plaus.length).toFixed(0)}%）`);
    (globalThis as { got?: Record<string, Set<number>> }).got = { ...((globalThis as { got?: Record<string, Set<number>> }).got ?? {}), [fill ? "on" : "off"]: got };
  }
  // フレームごとの格子 ↔ キューブ固定の向き（buildMotion と同じ決め方）
  const where: Int16Array[] = [];
  let st = solvedState();
  for (let k = 0; k <= moves.length; k++) {
    const w = new Int16Array(54).fill(-1);
    stickerIds(st).forEach((id, f) => id >= 0 && (w[id] = f));
    where.push(w);
    if (k < moves.length) st = applyMove(st, moves[k].move);
  }
  let k = 0;
  let lastO = -1;
  const frameO: number[] = [];
  const doneK: number[] = [];
  for (const o of outs) {
    while (k < moves.length && moves[k].end <= o.t) k++;
    doneK.push(k);
    if (o.status !== "track" || !o.sight) {
      frameO.push(lastO);
      continue;
    }
    let bo = -1;
    let bn = 0;
    let n = 0;
    for (let s = 0; s < 54; s++) if (o.sight[s] >= 0) n++;
    for (let q = 0; q < 24; q++) {
      let a = 0;
      for (let s = 0; s < 54; s++) {
        const id = o.sight[s];
        if (id >= 0 && where[k][id] >= 0 && TO_LATTICE[q][where[k][id]] === s) a++;
      }
      if (a > bn || (a === bn && q === lastO)) {
        bn = a;
        bo = q;
      }
    }
    if (bn >= 3 && bn >= 0.6 * n) lastO = bo;
    frameO.push(lastO);
  }
  // 答えの手の窓の中のフレーム
  type Cat = "ok" | "none" | "wrong" | "coast";
  const cnt: Record<Cat, number> = { ok: 0, none: 0, wrong: 0, coast: 0 };
  const cls = { a: 0, i: 0, u: 0, e: 0 };
  const visN: number[] = [];
  const readN: number[] = [];
  const bodyOk: number[] = [];
  const bodyWrong: number[] = [];
  const bodyNone: number[] = [];
  const perMove: { i: number; ok: number; wrong: number; none: number; n: number; still: number[]; turning: number[] }[] = [];
  const P = new SlotProj();
  const at = process.env.LM_AT?.split(",").map((x) => Number(x) * 1000);
  let j0 = 0;
  for (const i of solveIdx) {
    const m = moves[i];
    const pm = { i, ok: 0, wrong: 0, none: 0, n: 0, still: [] as number[], turning: [] as number[] };
    while (j0 < outs.length && outs[j0].t < m.start) j0++;
    // 回し始めの前の姿勢（層が回っていないフレーム）
    let pre = -1;
    for (let j = j0 - 1; j >= 0 && outs[j].t > m.start - 300; j--)
      if (outs[j].status === "track" && !outs[j].turn) {
        pre = j;
        break;
      }
    for (let j = j0; j < outs.length && outs[j].t <= m.end; j++) {
      const o = outs[j];
      const q = frameO[j];
      if (q < 0) continue;
      // 答えの手の層（格子の座標）
      const n2 = apply(ORIENTATIONS[q], NORMAL[moveFace(m.move)]);
      const ax = n2.findIndex((v) => v !== 0);
      const sign = n2[ax];
      pm.n++;
      {
        let a = 0;
        let b = 0;
        for (const mk of mks[j]) {
          const f = where[doneK[j]][mk.id];
          if (f < 0) continue;
          if (SLOTS[TO_LATTICE[q][f]].pos[ax] === sign) b++;
          else a++;
        }
        pm.still.push(a);
        pm.turning.push(b);
      }
      let cat: Cat;
      if (o.status !== "track") cat = "coast";
      else if (!o.turn) cat = "none";
      else if (o.turn.axis === ax && o.turn.layer === sign) cat = "ok";
      else cat = "wrong";
      cnt[cat]++;
      if (cat === "ok") pm.ok++;
      if (cat === "wrong") pm.wrong++;
      if (cat === "none") pm.none++;
      // 体の動き（前のフレームとの角度）
      if (o.pose && j > 0 && outs[j - 1].pose && outs[j - 1].status === "track") {
        const d = deg(o.pose.R, outs[j - 1].pose!.R);
        (cat === "ok" ? bodyOk : cat === "wrong" ? bodyWrong : bodyNone).push(d);
      }
      if (cat !== "wrong") continue;
      const g = globalThis as { kinds?: Record<string, number> };
      g.kinds = g.kinds ?? {};
      const nb = [i - 2, i - 1, i + 1, i + 2].some((ii) => {
        if (ii < 0 || ii >= moves.length) return false;
        const v = apply(ORIENTATIONS[q], NORMAL[moveFace(moves[ii].move)]);
        const a2 = v.findIndex((x) => x !== 0);
        return a2 === o.turn!.axis && v[a2] === o.turn!.layer;
      });
      if (process.env.LM_SPOTS && nb) {
        const ii = [i - 2, i - 1, i + 1, i + 2].find((x) => {
          if (x < 0 || x >= moves.length) return false;
          const v = apply(ORIENTATIONS[q], NORMAL[moveFace(moves[x].move)]);
          const a2 = v.findIndex((y) => y !== 0);
          return a2 === o.turn!.axis && v[a2] === o.turn!.layer;
        })!;
        res.push(`SPOT ${o.t.toFixed(1)} 答え 手${i} ${MOVE_NAMES[m.move]} ${m.start.toFixed(0)}〜${m.end.toFixed(0)} ／ 当てはめは 手${ii} ${MOVE_NAMES[moves[ii].move]} ${moves[ii].start.toFixed(0)}〜${moves[ii].end.toFixed(0)} の層 角度 ${((o.turn!.angle * 180) / Math.PI).toFixed(0)}° 回し始め ${o.turnStart.toFixed(0)}`);
      }
      {
        // 同じ時刻に窓がかかる別の手（物理的には違う軸の層は同時に回らない）
        const other = moves.flatMap((mm, x) => (x !== i && o.t >= mm.start - 30 && o.t <= mm.end + 30 ? [x] : []));
        const layerOf = (x: number) => {
          const v = apply(ORIENTATIONS[q], NORMAL[moveFace(moves[x].move)]);
          const a2 = v.findIndex((y) => y !== 0);
          return [a2, v[a2]];
        };
        const hit = other.some((x) => {
          const [a2, s2] = layerOf(x);
          return a2 === o.turn!.axis && s2 === o.turn!.layer;
        });
        const g2 = globalThis as { ov?: Record<string, number> };
        g2.ov = g2.ov ?? {};
        const key = hit ? "同じ時刻に窓がかかる別の手の層" : other.length ? "別の手の窓もかかるが層は違う" : "窓はこの手だけ";
        g2.ov[key] = (g2.ov[key] ?? 0) + 1;
      }
      g.kinds = g.kinds ?? {};
      g.kinds[nb ? "前後 2 手の層" : "前後 2 手にもない層"] = (g.kinds[nb ? "前後 2 手の層" : "前後 2 手にもない層"] ?? 0) + 1;
      const kind = o.turn!.axis === ax ? (o.turn!.layer === 0 ? "同じ軸・真ん中" : "同じ軸・反対の層") : "違う軸";
      g.kinds[kind] = (g.kinds[kind] ?? 0) + 1;
      // 答えの層で当てはめ直したときの値と、選んだ答えの値（どちらも回っている層の罰 0.3 込み）
      {
        const prevPose = outs[j - 1]?.pose ?? o.pose!;
        let bestTrue = Number.POSITIVE_INFINITY;
        for (let a = -90; a <= 90; a += 6) {
          const r = refineLattice(cam, prevPose, { axis: ax, layer: sign, angle: (a * Math.PI) / 180 }, mks[j], qds[j]);
          const c = latticeCost(cam, r.pose, r.turn, mks[j], qds[j]);
          if (r.turn && (!c.freeHits || !c.bodyHits)) continue;
          bestTrue = Math.min(bestTrue, c.cost);
        }
        const chosen = latticeCost(cam, o.pose!, o.turn, mks[j], qds[j]).cost;
        const gg = globalThis as { cmp?: Record<string, number> };
        gg.cmp = gg.cmp ?? {};
        const key = !Number.isFinite(bestTrue) ? "答えの層は当てはまらない" : bestTrue < chosen - 0.05 ? "答えの層の方が合う（探し漏れ）" : bestTrue <= chosen + 0.5 ? "ほぼ同じ（差 0.5 以内）" : "選んだ方が合う";
        gg.cmp[key] = (gg.cmp[key] ?? 0) + 1;
      }
      // 止まっている層のマス: 見える（回し始めの前の姿勢で写す）・読めた（このフレームの ID が答えではそこにある）
      const pose = pre >= 0 ? outs[pre].pose! : o.pose!;
      projectSlots(cam, pose, null, P);
      let vis = 0;
      for (let s = 0; s < 54; s++) if (SLOTS[s].pos[ax] !== sign && P.ok[s]) vis++;
      const kk = doneK[j];
      let read = 0;
      for (const mk of mks[j]) {
        const f = where[kk][mk.id];
        if (f < 0) continue;
        const s = TO_LATTICE[q][f];
        if (SLOTS[s].pos[ax] !== sign) read++;
      }
      visN.push(vis);
      readN.push(read);
      if (vis === 0) cls.a++;
      else if (read === 0) cls.i++;
      else if (read < 3) cls.u++;
      else cls.e++;
      if (at && o.t >= at[0] && o.t <= at[1])
        res.push(`  ${(o.t / 1000).toFixed(3)} 手 ${i} ${MOVE_NAMES[m.move]} 答えの層 ${ax}/${sign} 当てはめ ${o.turn!.axis}/${o.turn!.layer} ${((o.turn!.angle * 180) / Math.PI).toFixed(0)}° 見える ${vis} 読めた ${read} 体 ${o.pose && outs[j - 1].pose ? deg(o.pose.R, outs[j - 1].pose!.R).toFixed(1) : "-"}°`);
    }
    perMove.push(pm);
  }
  if (process.env.LM_TRACE) {
    const [a, b] = process.env.LM_TRACE.split(",").map((x) => Number(x) * 1000);
    outs.forEach((o, j) => {
      if (o.t < a || o.t > b) return;
      const q = frameO[j];
      const kk = doneK[j];
      const mv = moves.find((mm) => o.t >= mm.start - 30 && o.t <= mm.end + 30);
      let onLayer = -1;
      let lay = "";
      if (mv && q >= 0) {
        const n2 = apply(ORIENTATIONS[q], NORMAL[moveFace(mv.move)]);
        const ax = n2.findIndex((v) => v !== 0);
        lay = `${MOVE_NAMES[mv.move]}=${ax}/${n2[ax]}`;
        onLayer = mks[j].filter((mk) => where[kk][mk.id] >= 0 && SLOTS[TO_LATTICE[q][where[kk][mk.id]]].pos[ax] === n2[ax]).length;
      }
      const d = j > 0 && o.pose && outs[j - 1].pose ? deg(o.pose.R, outs[j - 1].pose!.R).toFixed(1) : "-";
      res.push(`T ${(o.t / 1000).toFixed(3)} ${o.status} ${o.turn ? `${o.turn.axis}/${o.turn.layer} ${((o.turn.angle * 180) / Math.PI).toFixed(0)}°` : "-"} 合う ${o.inliers} 外れ ${o.outliers} 四角 ${o.quadHits} 体 ${d}° 答え ${lay} その層のマーカー ${onLayer}`);
    });
  }
  const tot = cnt.ok + cnt.none + cnt.wrong + cnt.coast;
  res.push(`1 フレーム ${ms.toFixed(2)}ms${inheritor ? `・引き継いだ ID ${inheritor.inherited}（1 フレーム ${(inheritor.inherited / outs.length).toFixed(2)}）` : ""}`);
  if (!process.env.LM_NOREDO) {
    // 決め直した区間が答えの手（その層）と重なるか
    let hit = 0;
    const extra: string[] = [];
    for (const g of segs) {
      const t0 = frames[g.s].t;
      const t1 = frames[g.e].t;
      const m = moves.find((mm) => mm.start - 60 <= t1 && mm.end + 60 >= t0);
      if (m) hit++;
      else extra.push(`${(t0 / 1000).toFixed(2)}〜${(t1 / 1000).toFixed(2)} 軸 ${g.axis}/${g.layer} ${g.th.toFixed(0)}°`);
    }
    res.push(`案B: 決め直した区間 ${segs.length}（答えの手と重なる ${hit}・答えの手がない ${extra.length}）`);
    for (const x of extra) res.push(`  答えの手がない: ${x}`);
  }
  res.push(`手の窓のフレーム ${tot}: 合う ${cnt.ok}（${((100 * cnt.ok) / tot).toFixed(1)}%）・回っていない ${cnt.none}・取り違え ${cnt.wrong}（${((100 * cnt.wrong) / tot).toFixed(1)}%）・見失い ${cnt.coast}`);
  res.push(`取り違えのフレームの止まっている層: (ア) 見えない ${cls.a}・(イ) 見えるが読めない ${cls.i}・(ウ) 読めたが 1〜2 枚 ${cls.u}・(エ) 3 枚以上読めた ${cls.e}`);
  res.push(`取り違えの中身: ${JSON.stringify((globalThis as { kinds?: Record<string, number> }).kinds)}`);
  res.push(`取り違えの時刻: ${JSON.stringify((globalThis as { ov?: Record<string, number> }).ov)}`);
  // 答えの中で、違う軸の手と 10ms 以上同時に回っていることになっている手
  let clash = 0;
  for (const i of solveIdx) {
    const a = moves[i];
    const ax = (mv: number) => [1, 0, 2, 1, 0, 2][moveFace(mv)];
    if (moves.some((b, x) => x !== i && ax(b.move) !== ax(a.move) && Math.min(a.end, b.end) - Math.max(a.start, b.start) > 10)) clash++;
  }
  res.push(`答えで違う軸の手と 10ms 以上重なる手: ${clash}/${solveIdx.length}`);
  res.push(`答えの層で当てはめ直すと: ${JSON.stringify((globalThis as { cmp?: Record<string, number> }).cmp)}`);
  res.push(`  見えるマス 中央 ${pct(visN, 0.5)}・読めた 中央 ${pct(readN, 0.5)}・10% ${pct(readN, 0.1)}・90% ${pct(readN, 0.9)}`);
  res.push(`体の動き（度/フレーム） 合う: 中央 ${pct(bodyOk, 0.5).toFixed(2)}・90% ${pct(bodyOk, 0.9).toFixed(2)}・99% ${pct(bodyOk, 0.99).toFixed(2)} ／ 取り違え: 中央 ${pct(bodyWrong, 0.5).toFixed(2)}・90% ${pct(bodyWrong, 0.9).toFixed(2)} ／ 回っていない: 中央 ${pct(bodyNone, 0.5).toFixed(2)}・90% ${pct(bodyNone, 0.9).toFixed(2)}`);
  // 手ごと: 窓の中で取り違えが 1 枚でもある手・合うが過半の手
  const G = (globalThis as { got?: Record<string, Set<number>> }).got!;
  res.push(`手ごと: 取り違えあり ${perMove.filter((p) => p.wrong > 0).length}・合うフレームあり ${perMove.filter((p) => p.ok > 0).length}・合うが過半 ${perMove.filter((p) => p.ok * 2 > p.n).length} / ${perMove.length}`);
  if (process.env.LM_LIST)
    for (const p of perMove)
      res.push(`  手 ${p.i} ${MOVE_NAMES[moves[p.i].move]} ${(moves[p.i].start / 1000).toFixed(2)} 合う ${p.ok} 取り違え ${p.wrong} なし ${p.none} / ${p.n} 止まった層 ${pct(p.still, 0.5)}（2 枚以上 ${p.still.filter((x) => x >= 2).length}・3 枚以上 ${p.still.filter((x) => x >= 3).length}） 回る層 ${pct(p.turning, 0.5)}${G.off.has(p.i) ? " ✓" : " ・"}${G.on.has(p.i) ? "✓" : "・"}`);
  process.stdout.write(`${res.join("\n")}\n`);
}, 1_800_000);
