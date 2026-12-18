// 推定になった手のまわりで、フレームの読み取りがどうだったかを調べる（佑樹さん 12/18「推定のところのフレームの読み取りを詳しく」）。
// 解き直しだけ回す（latticeReplay と同じ材料・同じ足し方）→ 答えの手ごとに、なぜ推定か（見えない手を足した・後ろ向きの読みとの食い違い
// meetLost・確かめ）と、その手の前後のフレームで
// - 今の認識の読み（精密解析が処理したフレーム）: ID の数・回した層の ID の数・回した層が 1 枚も読めない時間
// - 格子の追跡（240fps の全フレーム）: カメラを向いた回した層のマスのうち、読めた（ID）・形だけ見えた（ID の読めない四角 = ぶれ・斜め・小さい）・
//   何もない（指などで隠れた）の割合、面の傾き、キューブ全体の回る速さ、見失ったフレーム
// を出す。比べるために確定の手（ソルブ中）の同じ数字の中央も出す。
//   IW_FRAMES=frames.jsonl.gz IW_DUMP=dumpq.jsonl.gz [IW_MODE=base|lattice] [IW_SOLVE=秒] [IW_OUT=結果.json]
//   npx vitest run -c vitest.debug.config.ts tests/debug/inferredWhy.debug.test.ts --silent=false
import { readFileSync, writeFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { it } from "vitest";
import { stickerPipelineOf } from "../../src/aruco/design";
import { ARUCO_REFS } from "../../src/aruco/palette";
import { type CubeState, MOVE_NAMES, NORMAL, ORIENTATIONS, VIEW, apply, applyMove, faceletAt, faceletGeometry, moveFace, solvedState } from "../../src/cube/model";
import { stickerIds } from "../../src/cube/stickers";
import { ARUCO_OBSERVER } from "../../src/track/observer";
import { type MarkerObs, type Pose, type QuadObs, facingCos } from "../../src/track/shape/fit";
import { type LatticeOut, LatticeTracker, SLOTS, matchLattice } from "../../src/track/shape/lattice";
import { type LatticeReadStats, mergeSight } from "../../src/track/shape/latticeRead";
import { REFINE_TIMING } from "../../src/track/timing";
import type { FrameResult } from "../../src/vision/pipeline";
import { Refiner } from "../../src/vision/refine";

const TO_LATTICE: Uint8Array[] = ORIENTATIONS.map((Q) =>
  Uint8Array.from({ length: 54 }, (_, f) => {
    const g = faceletGeometry(f);
    return faceletAt(apply(Q, g.pos), apply(Q, g.normal));
  }),
);
const VISIBLE = Math.cos((75 * Math.PI) / 180); // これより斜めのマスは「見えない向き」

interface LatFrame {
  t: number;
  pose: Pose | null;
  turning: boolean;
  slotId: Int16Array; // 格子のマス → 読めた ID（-1 なし・-2 ID の読めない四角）
  facing: Float32Array; // 格子のマスがカメラを向いている度合い（cos）
}

const med = (xs: number[]) => {
  const s = xs.filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  return s.length ? s[Math.floor(s.length / 2)] : Number.NaN;
};

it("推定の手のまわりの読み取り", () => {
  const framesFile = process.env.IW_FRAMES;
  if (!framesFile) return;
  const mode = process.env.IW_MODE ?? "base";
  const solveFrom = Number(process.env.IW_SOLVE ?? 0) * 1000;
  const frames = gunzipSync(readFileSync(framesFile))
    .toString("utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l) as { t: number; faces: FrameResult["faces"]; turn?: FrameResult["turn"] });
  const lines = gunzipSync(readFileSync(process.env.IW_DUMP!)).toString("utf8").split("\n").filter(Boolean);
  const head = JSON.parse(lines[0]) as { width: number; height: number };
  const all = lines.slice(1).map((l) => JSON.parse(l) as { t: number; mk: number[][]; q?: number[][]; pose?: { f: number } });
  const fs = all.flatMap((f) => (f.pose ? [f.pose.f] : [])).sort((a, b) => a - b);
  const cam = { f: fs[Math.floor(fs.length / 2)], cx: head.width / 2, cy: head.height / 2 };
  // 格子の追跡を全部のフレームに
  const tr = new LatticeTracker(cam);
  const lat = new Map<number, LatticeOut>();
  const lf: LatFrame[] = [];
  for (const f of all) {
    const markers: MarkerObs[] = f.mk.map((m) => ({ id: m[0], side: m[1], corners: m.slice(2, 10) }));
    const quads: QuadObs[] = (f.q ?? []).map((m) => ({ side: m[0], corners: m.slice(1, 9) }));
    const out = tr.step(f.t, markers, quads);
    lat.set(Math.round(f.t * 0.24), out);
    const slotId = new Int16Array(54).fill(-1);
    const facing = new Float32Array(54);
    if (out.pose) {
      for (const m of matchLattice(cam, out.pose, out.turn, markers, quads)) slotId[m.slot] = m.obs < markers.length ? markers[m.obs].id : -2;
      for (let s = 0; s < 54; s++) facing[s] = facingCos(out.pose, SLOTS[s].c, SLOTS[s].n);
    }
    lf.push({ t: f.t, pose: out.pose, turning: !!out.turn, slotId, facing });
  }
  // 解き直し（latticeReplay と同じ）
  const refiner = new Refiner(null as never, {
    state: Array.from(solvedState()),
    refs: ARUCO_REFS,
    from: 0,
    to: Number.POSITIVE_INFINITY,
    engine: { observer: ARUCO_OBSERVER, timing: { ...REFINE_TIMING }, decoder: { beamWidth: 32, maxMovesPerStep: 3, rotationCost: 1.5 } },
    pipeline: { ...stickerPipelineOf("standard") },
  });
  const stats: LatticeReadStats = { frames: 0, added: 0, newFaces: 0, rotated: 0, conflicts: 0, skipped: 0 };
  let keep: { o: number; R: number[] } | null = null;
  const curIds: { t: number; ids: number[] }[] = [];
  const used: { t: number; faces: FrameResult["faces"] }[] = []; // 解き直しに渡した読み（lattice なら格子の読みを足した後）
  for (const f of frames) {
    let r: FrameResult = { faces: f.faces, quads: [], ...(f.turn ? { turn: f.turn } : {}) };
    curIds.push({ t: f.t, ids: f.faces.flatMap((x) => (x.ids ?? []).filter((y, k) => y >= 0 && x.valid[k])) });
    const out = lat.get(Math.round(f.t * 0.24));
    if (mode === "lattice" && out?.sight && out.pose) {
      const mk = out.inliers + out.outliers;
      if (!(out.outliers > Math.max(1, 0.25 * mk))) {
        const m = mergeSight(r, out.sight, out.pose, cam, keep, stats, { newFaces: true, needAlign: false });
        keep = m.keep;
        r = m.result;
      }
    }
    used.push({ t: f.t, faces: r.faces });
    refiner.replay(f.t, r);
  }
  const res = refiner.result(solvedState());
  const raw = res.raw ?? [];
  const spans = refiner.meetLostSpans;
  const why = (m: (typeof res.moves)[number]) => {
    if (!m.inferred) return "確定";
    const f = moveFace(m.move);
    if (raw.some((x) => x.inferred && moveFace(x.move) === f && x.start <= m.end + 1 && x.end >= m.start - 1)) return "見えない手を足した";
    if (spans.some((x) => m.start < x.to && m.end > x.from)) return "後ろ向きと食い違い";
    return "確かめ（2 回目・橋渡し）";
  };
  // k 手回した後の、ID → キューブ固定のマス
  const where: Int16Array[] = [];
  let st = Uint8Array.from(res.startState ?? solvedState()) as CubeState;
  for (let k = 0; k <= res.moves.length; k++) {
    const w = new Int16Array(54).fill(-1);
    stickerIds(st).forEach((id, f) => id >= 0 && (w[id] = f));
    where.push(w);
    if (k < res.moves.length) st = applyMove(st, res.moves[k].move);
  }
  // 格子の向き（キューブ固定 → 格子）をフレームごとに、答えの状態といちばん合う向きで
  let lastO = -1;
  let k = 0;
  const latO: number[] = [];
  for (const fr of lf) {
    while (k < res.moves.length && res.moves[k].end <= fr.t) k++;
    const w = where[k];
    let bo = -1;
    let bn = 0;
    let n = 0;
    for (let s = 0; s < 54; s++) if (fr.slotId[s] >= 0) n++;
    for (let q = 0; q < 24; q++) {
      let a = 0;
      for (let s = 0; s < 54; s++) {
        const id = fr.slotId[s];
        if (id >= 0 && w[id] >= 0 && TO_LATTICE[q][w[id]] === s) a++;
      }
      if (a > bn || (a === bn && q === lastO)) {
        bn = a;
        bo = q;
      }
    }
    if (bn >= 3 && bn >= 0.6 * n) lastO = bo;
    latO.push(lastO);
  }
  const inLayer = (f: number, face: number) => {
    const p = faceletGeometry(f).pos;
    const nn = NORMAL[face];
    return p[0] * nn[0] + p[1] * nn[1] + p[2] * nn[2] === 1;
  };
  const longest = (ts: number[], ok: boolean[]) => {
    let best = 0;
    let from = -1;
    for (let j = 0; j < ts.length; j++) {
      if (!ok[j]) {
        if (from < 0) from = j;
        best = Math.max(best, ts[j] - ts[from] + (j + 1 < ts.length ? ts[j + 1] - ts[j] : 4));
      } else from = -1;
    }
    return best;
  };
  const rows = res.moves.map((m, i) => {
    const face = moveFace(m.move);
    const a = m.start - 150;
    const b = Math.max(m.end, m.start) + 150;
    const w = where[i];
    const layerIds = new Set<number>();
    for (let id = 0; id < 54; id++) if (w[id] >= 0 && inLayer(w[id], face) && id % 9 !== 4) layerIds.add(id);
    // 今の認識
    const cf = curIds.filter((x) => x.t >= a && x.t <= b);
    const cAll = cf.map((x) => x.ids.length);
    const cLay = cf.map((x) => x.ids.filter((id) => layerIds.has(id)).length);
    // 格子
    let vis = 0;
    let read = 0;
    let quad = 0;
    let none = 0;
    let restVis = 0;
    let restRead = 0;
    let lost = 0;
    let away = 0;
    let tilt = 0;
    let tiltN = 0;
    let n = 0;
    const speeds: number[] = [];
    const lts: number[] = [];
    const lok: boolean[] = [];
    lf.forEach((fr, j) => {
      if (fr.t < a || fr.t > b) return;
      n++;
      lts.push(fr.t);
      const o = latO[j];
      if (!fr.pose || o < 0) {
        lost++;
        lok.push(false);
        return;
      }
      let v = 0;
      let rd = 0;
      for (let f = 0; f < 54; f++) {
        if (f % 9 === 4) continue;
        const s = TO_LATTICE[o][f];
        const c = fr.facing[s];
        const mine = inLayer(f, face);
        if (c < VISIBLE) continue;
        if (mine) {
          v++;
          vis++;
          tilt += Math.acos(Math.min(1, c));
          tiltN++;
          if (fr.slotId[s] >= 0) {
            read++;
            rd++;
          } else if (fr.slotId[s] === -2) quad++;
          else none++;
        } else {
          restVis++;
          if (fr.slotId[s] >= 0) restRead++;
        }
      }
      if (!v) away++;
      lok.push(rd > 0);
      // キューブ全体の回る速さ（約 20ms 前の姿勢と比べる: 1 フレームごとだと姿勢の揺れが大きく出る）
      const back = lf[j - 5];
      if (back?.pose && fr.t - back.t < 40) {
        const P = back.pose.R;
        const R = fr.pose.R;
        let tr2 = 0;
        for (let r = 0; r < 3; r++) for (let c2 = 0; c2 < 3; c2++) tr2 += P[r * 3 + c2] * R[r * 3 + c2];
        const ang = Math.acos(Math.max(-1, Math.min(1, (tr2 - 1) / 2)));
        speeds.push((ang * 180) / Math.PI / ((fr.t - back.t) / 1000));
      }
    });
    return {
      i,
      move: MOVE_NAMES[m.move],
      start: Math.round(m.start),
      end: Math.round(m.end),
      why: why(m),
      cur: { frames: cf.length, ids: med(cAll), layer: med(cLay), layerZero: cf.length ? cLay.filter((x) => !x).length / cf.length : Number.NaN, gapMs: Math.round(longest(cf.map((x) => x.t), cLay.map((x) => x > 0))) },
      lat: {
        frames: n,
        lost: n ? lost / n : Number.NaN,
        away: n ? away / n : Number.NaN,
        layerVis: n - lost ? vis / (n - lost) : Number.NaN,
        read: vis ? read / vis : Number.NaN,
        quad: vis ? quad / vis : Number.NaN,
        none: vis ? none / vis : Number.NaN,
        restRead: restVis ? restRead / restVis : Number.NaN,
        tiltDeg: tiltN ? ((tilt / tiltN) * 180) / Math.PI : Number.NaN,
        speedDps: Math.round(med(speeds)),
        gapMs: Math.round(longest(lts, lok)),
      },
    };
  });
  const sol = rows.filter((r) => r.start >= solveFrom);
  const fmt = (x: number, d = 2) => (Number.isFinite(x) ? x.toFixed(d) : "-");
  const summ = (rs: typeof rows) =>
    `${rs.length} 手: 今の読み ID ${fmt(med(rs.map((r) => r.cur.ids)), 0)}・層 ${fmt(med(rs.map((r) => r.cur.layer)), 0)}・層 0 枚 ${fmt(med(rs.map((r) => r.cur.layerZero)))}・層が読めない最長 ${fmt(med(rs.map((r) => r.cur.gapMs)), 0)}ms ｜ 格子 見失い ${fmt(med(rs.map((r) => r.lat.lost)))}・層が見えない向き ${fmt(med(rs.map((r) => r.lat.away)))}・向いている層のマス ${fmt(med(rs.map((r) => r.lat.layerVis)), 1)}・読めた ${fmt(med(rs.map((r) => r.lat.read)))}・形だけ ${fmt(med(rs.map((r) => r.lat.quad)))}・何もない ${fmt(med(rs.map((r) => r.lat.none)))}・残りの層の読めた ${fmt(med(rs.map((r) => r.lat.restRead)))}・傾き ${fmt(med(rs.map((r) => r.lat.tiltDeg)), 0)}°・全体の速さ ${fmt(med(rs.map((r) => r.lat.speedDps)), 0)}°/s・層が読めない最長 ${fmt(med(rs.map((r) => r.lat.gapMs)), 0)}ms`;
  const out = [`## ${framesFile} ${mode}: ${res.moves.length} 手（推定 ${res.moves.filter((m) => m.inferred).length}）・${res.method}・${res.decodeStage}・完成 ${res.solved ? "○" : "×"}`];
  out.push(`後ろ向きと食い違った区間: ${spans.map((x) => `${(x.from / 1000).toFixed(2)}〜${(x.to / 1000).toFixed(2)}`).join(" ") || "なし"}`);
  out.push(`確定（ソルブ）の中央 ${summ(sol.filter((r) => r.why === "確定"))}`);
  out.push(`推定の中央 ${summ(sol.filter((r) => r.why !== "確定"))}`);
  for (const r of sol.filter((x) => x.why !== "確定"))
    out.push(
      `${r.i} ${r.move} ${(r.start / 1000).toFixed(2)}〜${(r.end / 1000).toFixed(2)} ${r.why} ｜ 今 ${r.cur.frames}枚 ID ${r.cur.ids} 層 ${r.cur.layer} 層0 ${fmt(r.cur.layerZero)} 最長 ${r.cur.gapMs}ms ｜ 格子 失 ${fmt(r.lat.lost)} 向かない ${fmt(r.lat.away)} マス ${fmt(r.lat.layerVis, 1)} 読 ${fmt(r.lat.read)} 形 ${fmt(r.lat.quad)} 無 ${fmt(r.lat.none)} 残り ${fmt(r.lat.restRead)} 傾 ${fmt(r.lat.tiltDeg, 0)}° 速 ${r.lat.speedDps} 最長 ${r.lat.gapMs}ms`,
    );
  // 後ろ向きと食い違った区間: フレームごとに、今の認識が読んだ ID が答えの状態（その時刻の前後の状態・いちばん合う向き）と何枚食い違うか（50ms ごと）
  const idsOf: Int16Array[] = [];
  st = Uint8Array.from(res.startState ?? solvedState()) as CubeState;
  for (let j = 0; j <= res.moves.length; j++) {
    idsOf.push(Int16Array.from(stickerIds(st)));
    if (j < res.moves.length) st = applyMove(st, res.moves[j].move);
  }
  const mism = (f: (typeof used)[number]) => {
    let kk = 0;
    while (kk < res.moves.length && res.moves[kk].end <= f.t) kk++;
    const cands = [kk];
    for (let j = kk; j < res.moves.length && res.moves[j].start <= f.t; j++) cands.push(j + 1);
    if (kk > 0 && f.t - res.moves[kk - 1].end < 30) cands.push(kk - 1);
    let n = 0;
    let best = 0;
    for (const x of f.faces) x.ids?.forEach((id, c) => id >= 0 && x.valid[c] && n++);
    for (const kc of cands)
      for (let o = 0; o < 24; o++) {
        let a = 0;
        for (const x of f.faces) x.ids?.forEach((id, c) => id >= 0 && x.valid[c] && idsOf[kc][VIEW[(o * 6 + x.slot) * 9 + c]] === id && a++);
        best = Math.max(best, a);
      }
    // 面ごとに別々の向きを許したときの食い違い（これが小さければ、中身は答えと合っていて面の置き方だけが違う = 置き方の読み違い）
    let faceMiss = 0;
    for (const x of f.faces) {
      let fn = 0;
      let fb = 0;
      x.ids?.forEach((id, c) => id >= 0 && x.valid[c] && fn++);
      for (const kc of cands)
        for (let o = 0; o < 24; o++) {
          let a = 0;
          x.ids?.forEach((id, c) => id >= 0 && x.valid[c] && idsOf[kc][VIEW[(o * 6 + x.slot) * 9 + c]] === id && a++);
          fb = Math.max(fb, a);
        }
      faceMiss += fn - fb;
    }
    return { n, miss: n - best, faceMiss };
  };
  for (const sp of spans) {
    const bins: string[] = [];
    for (let t = sp.from; t < sp.to; t += 50) {
      const fs2 = used.filter((f) => f.t >= t && f.t < t + 50).map(mism);
      if (!fs2.length) continue;
      const n = fs2.reduce((s2, x) => s2 + x.n, 0) / fs2.length;
      const bad = fs2.filter((x) => x.miss >= 2).length;
      bins.push(`${(t / 1000).toFixed(2)}:${n.toFixed(0)}/${bad ? `×${bad}` : "○"}`);
    }
    out.push(`区間 ${(sp.from / 1000).toFixed(2)}〜${(sp.to / 1000).toFixed(2)} の読み（50ms ごと: 平均の ID 数 / 答えと 2 枚以上食い違うフレーム数）: ${bins.join(" ")}`);
  }
  // IW_WINDOWS='36.5-36.9,38.75-38.9': その区間を、今の認識だけの読みと解き直しに渡した読みの両方で（50ms ごと）
  for (const w of (process.env.IW_WINDOWS ?? "").split(",").filter(Boolean)) {
    const [a1, b1] = w.split("-").map((x) => Number(x) * 1000);
    const line = (src: { t: number; faces: FrameResult["faces"] }[]) => {
      const bins: string[] = [];
      for (let t = a1; t < b1; t += 50) {
        const fs2 = src.filter((f) => f.t >= t && f.t < t + 50).map(mism);
        if (!fs2.length) continue;
        const n = fs2.reduce((s2, x) => s2 + x.n, 0) / fs2.length;
        const bad = fs2.filter((x) => x.miss >= 2).length;
        const place = fs2.filter((x) => x.miss >= 2 && x.faceMiss < 2).length;
        bins.push(`${(t / 1000).toFixed(2)}:${n.toFixed(0)}/${bad ? `×${bad}/${fs2.length}（置き方${place}）` : "○"}`);
      }
      return bins.join(" ");
    };
    out.push(`窓 ${w} 今の認識だけ: ${line(frames)}`);
    out.push(`窓 ${w} 渡した読み: ${line(used)}`);
  }
  process.stdout.write(`${out.join("\n")}\n`);
  if (process.env.IW_OUT) writeFileSync(process.env.IW_OUT, JSON.stringify({ rows, spans, solveFrom, method: res.method, stage: res.decodeStage }));
}, 3_600_000);
