// Swift に移したキューブ当てはめ（native/detect の Lattice.swift）が JS（src/track/shape/lattice.ts の LatticeTracker）と全く同じ答えになるか
// 照らすための材料を書き出す。合成の並び（キューブの 54 枚のマーカーを、傾き・場所を動かしながら層を回して写し、ずれ・読み落とし・
// 読み間違い・ID の読めない四角・見えない間を足したもの）と、markerDump の書き出し（実物のスロー撮影のマーカー。手元だけ）を
// JS の LatticeTracker に通し、入力（時刻・カメラ・マーカー・四角）と答え（状態・姿勢・層・読み・回し終わり）を Float64 のまま書く。
// 数学の関数（Math.sin・cos・acos・hypot）の値も書く（Swift の値と 1 ビットでも違えば答えがずれるので、まずそこを照らす）。
//   NLAT_OUT=フォルダ [NLAT_N=合成の並びの数（既定 6）] [NLAT_FRAMES=1 本のフレーム数（既定 1500）] [NLAT_DUMP=dump.jsonl.gz,…] [NLAT_DUMP_N=フレーム数]
//   npx vitest run -c vitest.debug.config.ts tests/debug/nativeLattice.debug.test.ts --silent=false
// その後: cd native/detect && CUBELATTICE_FIXTURES=フォルダ swift test --filter Lattice・swift run -c release cubedetect-bench lattice フォルダ（1 フレームの時間）
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { gunzipSync } from "node:zlib";
import { it } from "vitest";
import type { Camera, MarkerObs, QuadObs } from "../../src/track/shape/fit";
import { expRot, mulRR } from "../../src/track/shape/fit";
import { ORIENTATIONS, apply, faceletAt } from "../../src/cube/model";
import { type LatticeOut, LatticeTracker, SLOTS } from "../../src/track/shape/lattice";

interface Frame {
  t: number;
  cam: Camera;
  markers: MarkerObs[];
  quads: QuadObs[];
}

// 書き方（全部 Float64・リトルエンディアン）: フレームごとに
//   入力: t, f, cx, cy, マーカーの数, 四角の数, マーカーごとに (id, side, 四隅 8), 四角ごとに (side, 四隅 8)
//   答え: 状態（0 lost・1 track・2 coast）, 姿勢 R 9・t 3（なければ NaN）, 層 (axis, layer, angle)（なければ NaN）, turnStart,
//         inliers, outliers, quadHits, freeHits, 読み 54（なければ全部 NaN）, 回し終わり (axis, layer, quarters, start, end, cameraAxis)（なければ NaN）
function encode(frames: Frame[], outs: LatticeOut[]): Float64Array {
  const v: number[] = [];
  frames.forEach((fr, i) => {
    v.push(fr.t, fr.cam.f, fr.cam.cx, fr.cam.cy, fr.markers.length, fr.quads.length);
    for (const m of fr.markers) v.push(m.id, m.side, ...m.corners);
    for (const q of fr.quads) v.push(q.side, ...q.corners);
    const o = outs[i];
    v.push(o.status === "lost" ? 0 : o.status === "track" ? 1 : 2);
    if (o.pose) v.push(...o.pose.R, ...o.pose.t);
    else for (let k = 0; k < 12; k++) v.push(Number.NaN);
    if (o.turn) v.push(o.turn.axis, o.turn.layer, o.turn.angle);
    else v.push(Number.NaN, Number.NaN, Number.NaN);
    v.push(o.turnStart, o.inliers, o.outliers, o.quadHits, o.freeHits);
    if (o.sight) v.push(...o.sight);
    else for (let k = 0; k < 54; k++) v.push(Number.NaN);
    const e = o.ended;
    if (e) v.push(e.axis, e.layer, e.quarters, e.start, e.end, e.cameraAxis);
    else for (let k = 0; k < 6; k++) v.push(Number.NaN);
  });
  return Float64Array.from(v);
}

function run(frames: Frame[]): LatticeOut[] {
  const cam = { ...frames[0].cam };
  const tr = new LatticeTracker(cam);
  return frames.map((fr) => {
    cam.f = fr.cam.f; // 本体（LatticeReader）は 30 フレームに 1 回焦点距離を変える
    cam.cx = fr.cam.cx;
    cam.cy = fr.cam.cy;
    return tr.step(fr.t, fr.markers, fr.quads);
  });
}

// 決まった乱数（mulberry32）
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// 合成の並び: 54 枚のマーカー（ID = 揃えたときのマス）の真ん中と四隅をキューブの座標で持ち、層を回して動かす
function synthetic(seed: number, frames: number, withQuads: boolean): Frame[] {
  const r = rng(seed);
  const gauss = () => Math.sqrt(-2 * Math.log(1 - r())) * Math.cos(2 * Math.PI * r());
  const W = 1280;
  const H = 720;
  const st = SLOTS.map((sl, id) => ({ id, c: [...sl.c], n: [...sl.n], k: sl.corners[0].map((p) => [...p]) }));
  const rotAxis = (v: number[], axis: number, a: number) => {
    const cs = Math.cos(a);
    const sn = Math.sin(a);
    if (axis === 0) return [v[0], cs * v[1] - sn * v[2], sn * v[1] + cs * v[2]];
    if (axis === 1) return [cs * v[0] + sn * v[2], v[1], -sn * v[0] + cs * v[2]];
    return [cs * v[0] - sn * v[1], sn * v[0] + cs * v[1], v[2]];
  };
  let R = expRot([0.5 + 0.3 * r(), 0.6 * (r() - 0.5), 0.2 * (r() - 0.5)]);
  let T = [0.6 * (r() - 0.5), 0.6 * (r() - 0.5), 14 + 4 * r()];
  let w = [0, 0, 0];
  let f = 0.85 * W;
  // 層の回し: 回し始め・長さ・軸・層・量
  let turn: { axis: number; layer: number; q: number; t0: number; dur: number } | null = null;
  let nextTurn = 100 + 200 * r();
  let gapUntil = -1;
  const out: Frame[] = [];
  let t = 0;
  for (let i = 0; i < frames; i++) {
    t += 1000 / 240 + 0.3 * (r() - 0.5);
    if (i % 30 === 0) f = 0.85 * W * (1 + 0.04 * (r() - 0.5));
    // 姿勢をゆっくり動かす
    w = w.map((x) => 0.97 * x + 0.0015 * gauss());
    R = mulRR(expRot(w), R);
    T = [T[0] + 0.01 * gauss(), T[1] + 0.01 * gauss(), Math.min(19, Math.max(12, T[2] + 0.02 * gauss()))];
    T[0] = Math.max(-1.5, Math.min(1.5, T[0]));
    T[1] = Math.max(-1, Math.min(1, T[1]));
    if (!turn && t > nextTurn) {
      const axis = Math.floor(3 * r());
      const lr = r();
      turn = { axis, layer: lr < 0.15 ? 0 : lr < 0.575 ? -1 : 1, q: r() < 0.2 ? 2 : r() < 0.5 ? 1 : -1, t0: t, dur: 50 + 110 * r() };
    }
    let angle = 0;
    if (turn) {
      const u = Math.min(1, (t - turn.t0) / (turn.dur * Math.abs(turn.q)));
      angle = (turn.q * Math.PI) / 2 * (0.5 - 0.5 * Math.cos(Math.PI * u));
      if (u >= 1) {
        // 回し終えた: 点を回して整数に戻す
        for (const s of st) {
          if (Math.round(s.c[turn.axis] - 0.5 * s.n[turn.axis]) !== turn.layer) continue;
          const a = (turn.q * Math.PI) / 2;
          s.c = rotAxis(s.c, turn.axis, a).map((x) => Math.round(x * 2) / 2);
          s.n = rotAxis(s.n, turn.axis, a).map(Math.round);
          s.k = s.k.map((p) => rotAxis(p, turn!.axis, a));
        }
        turn = null;
        angle = 0;
        nextTurn = t + (r() < 0.3 ? 0 : 250 * r());
      }
    }
    if (gapUntil < 0 && r() < 0.0015) gapUntil = t + 200 + 600 * r(); // 隠れる（400ms を超えると見失う）
    const markers: MarkerObs[] = [];
    const quads: QuadObs[] = [];
    if (gapUntil > 0 && t < gapUntil) {
      out.push({ t, cam: { f, cx: W / 2, cy: H / 2 }, markers, quads });
      continue;
    }
    gapUntil = -1;
    const drop = 0.15 + 0.3 * r(); // このフレームで読み落とす割合
    for (const s of st) {
      const moving = turn && Math.round(s.c[turn.axis] - 0.5 * s.n[turn.axis]) === turn.layer;
      const tf = (p: number[]) => (moving ? rotAxis(p, turn!.axis, angle) : p);
      const c = tf(s.c);
      const n = tf(s.n);
      const pc = [0, 1, 2].map((k) => R[3 * k] * c[0] + R[3 * k + 1] * c[1] + R[3 * k + 2] * c[2] + T[k]);
      const nc = [0, 1, 2].map((k) => R[3 * k] * n[0] + R[3 * k + 1] * n[1] + R[3 * k + 2] * n[2]);
      const facing = -(nc[0] * pc[0] + nc[1] * pc[1] + nc[2] * pc[2]) / Math.hypot(pc[0], pc[1], pc[2]);
      if (facing < 0.25 || r() < drop) continue;
      const corners: number[] = [];
      for (const p of s.k.map(tf)) {
        const q = [0, 1, 2].map((k) => R[3 * k] * p[0] + R[3 * k + 1] * p[1] + R[3 * k + 2] * p[2] + T[k]);
        corners.push(W / 2 + (f * q[0]) / q[2] + 0.4 * gauss(), H / 2 + (f * q[1]) / q[2] + 0.4 * gauss());
      }
      let side = 0;
      for (let k = 0; k < 4; k++) side += Math.hypot(corners[2 * k] - corners[(2 * k + 2) % 8], corners[2 * k + 1] - corners[(2 * k + 3) % 8]) / 4;
      if (corners.some((x, k) => x < 0 || x > (k % 2 ? H : W))) continue;
      if (withQuads && r() < 0.12) {
        quads.push({ corners, side });
        continue;
      }
      // 読み間違い: 同じ種類の別の ID
      let id = s.id;
      if (r() < 0.015) id = (Math.floor(54 * r() / 9) * 9 + (id % 9) + 54) % 54;
      markers.push({ id, corners, side });
    }
    // 外れの四角（キューブの外）
    if (withQuads && r() < 0.1) {
      const x = W * r();
      const y = H * r();
      const sd = 20 + 30 * r();
      quads.push({ corners: [x, y, x + sd, y, x + sd, y + sd, x, y + sd], side: sd });
    }
    out.push({ t, cam: { f, cx: W / 2, cy: H / 2 }, markers, quads });
  }
  return out;
}

function fromDump(file: string, n: number): Frame[] {
  const lines = gunzipSync(readFileSync(file)).toString("utf8").split("\n").filter(Boolean);
  const head = JSON.parse(lines[0]) as { width: number; height: number };
  const all = lines.slice(1).map((l) => JSON.parse(l) as { t: number; mk: number[][]; q?: number[][]; pose?: { f: number } });
  const fs = all.flatMap((f) => (f.pose ? [f.pose.f] : [])).sort((a, b) => a - b);
  const cam = { f: fs[Math.floor(fs.length / 2)], cx: head.width / 2, cy: head.height / 2 };
  return all.slice(0, n).map((f) => ({
    t: f.t,
    cam,
    markers: f.mk.map((m) => ({ id: m[0], side: m[1], corners: m.slice(2, 10) })),
    quads: (f.q ?? []).map((m) => ({ side: m[0], corners: m.slice(1, 9) })),
  }));
}

function mathVectors(): Float64Array {
  const r = rng(7);
  const v: number[] = [];
  const N = 20000;
  v.push(N);
  for (let i = 0; i < N; i++) {
    // 当てはめで使う範囲: 層の角度（数回転まで）・小さい回転
    const x = i % 2 ? (r() - 0.5) * 12 : (r() - 0.5) * 0.02;
    v.push(x, Math.sin(x), Math.cos(x));
  }
  for (let i = 0; i < N; i++) {
    const x = i % 2 ? 2 * r() - 1 : 1 - 1e-6 * r();
    v.push(x, Math.acos(x));
  }
  for (let i = 0; i < N; i++) {
    const a = (r() - 0.5) * 10 ** (4 * r() - 2);
    const b = (r() - 0.5) * 10 ** (4 * r() - 2);
    const c = (r() - 0.5) * 10 ** (4 * r() - 2);
    v.push(a, b, c, Math.hypot(a, b, c));
  }
  for (let i = 0; i < N; i++) {
    const d = Array.from({ length: 7 }, () => (r() - 0.5) * 1e-3);
    v.push(...d, Math.hypot(...d), Math.hypot(...d.slice(0, 6)));
  }
  return Float64Array.from(v);
}

it("Swift のキューブ当てはめと照らす材料を書き出す", () => {
  const out = process.env.NLAT_OUT;
  if (!out) throw new Error("NLAT_OUT=フォルダ");
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, "math.f64"), mathVectors());
  // 決まった表: 24 通りの向き・向きごとのカメラから見たマス・マスの真ん中と四隅
  writeFileSync(
    join(out, "tables.f64"),
    Float64Array.from([
      ...ORIENTATIONS.flat(),
      ...ORIENTATIONS.flatMap((Q) => SLOTS.map((sl) => faceletAt(apply(Q, sl.pos), apply(Q, sl.n)))),
      ...SLOTS.flatMap((sl) => [...sl.c, ...sl.n, sl.kind, ...sl.corners.flat(2)]),
    ]),
  );
  const n = Number(process.env.NLAT_N ?? 6);
  const len = Number(process.env.NLAT_FRAMES ?? 1500);
  const write = (name: string, frames: Frame[]) => {
    const t0 = performance.now();
    const outs = run(frames);
    const ms = (performance.now() - t0) / frames.length;
    writeFileSync(join(out, `${name}.lat`), encode(frames, outs));
    const st = { track: 0, coast: 0, lost: 0 };
    for (const o of outs) st[o.status]++;
    const ended = outs.filter((o) => o.ended).length;
    console.log(`${name}: ${frames.length} フレーム・track ${st.track}・coast ${st.coast}・lost ${st.lost}・回し終わり ${ended}・JS ${ms.toFixed(2)}ms/フレーム`);
  };
  for (let i = 0; i < n; i++) write(`syn${i}`, synthetic(1000 + i, len, i % 2 === 1));
  const dumpN = Number(process.env.NLAT_DUMP_N ?? 1e9);
  for (const file of (process.env.NLAT_DUMP ?? "").split(",").filter(Boolean)) write(basename(file).replace(/\..*$/, ""), fromDump(file, dumpN));
});
