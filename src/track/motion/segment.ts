// 層の動きを区切る: フレームごとに測った「回している層と角度」（MotionFrame.turn）を、同じ層が続けて見えた間でつなぎ、
// 1 つの動き（動き出してから止まるまで）にする。
//
// 1 フレームの角度は 90° ごとの区別がつかない（−45°〜45°）。240fps なら 1 フレームの間に層は数度しか回らないので、前のフレームからの
// 変化を足していけば回し始めからの角度になる（つなぐ）。回した量（90° か 180° か）と向きは、角度が動いた向きと、最初・最後に測れた
// 角度から決める: 層は止まった向き（90° の倍数）から動き出し、動いた向きに次の 90° の倍数で止まる。動き出しを指で隠して途中から測れても、
// 動いた向きが分かれば回し始めの向きは「測れた角度の手前の 90° の倍数」と決まる。
// DOM もカメラも知らない
import type { LayerMotion, MotionFrame } from "./types";

export interface SegmentOptions {
  gapMs: number; // 同じ層がこれより長く測れなければ、つながりを切る
  sameLayer: number; // 同じ層とみなす法線の向きの一致（内積の下限）
  maxSpeed: number; // 層の回る速さの上限（度/ms）。前のフレームからこれより大きく跳んだ角度はつながりに入れない
  stepSlack: number; // 跳びの許し（度）
  backTol: number; // 回している向きと逆に戻ってよい角度（度。読みの揺れ）
  minFrames: number; // これより少ないフレームしか測れなかったつながりは捨てる（読み違い）
  minSpan: number; // 角度がこれ（度）より動かなかったつながりは捨てる
  wobble: number; // 動き出した向きと最後の向きの差がこれ（度）より小さく、角度がこれの 2 倍より動かなければ「戻した・揺れた」（量 0）
  sureGap: number; // 回し始め・回し終わりの 90° の倍数からこれ（度）以内まで測れていれば、量は確か
  // 面の回り方（カメラを向いた面を回す手: 層の側面が写らないので回転途中の形では測れない。面の格子の画像の中の向き MotionFace.spin で測る）
  spin: boolean;
  spinSpeed: number; // 動いているとみなす向きの変わる速さ（度/ms）
  spinTotal: number; // これ（度）より回らなければ手にしない
  spinTol: number; // 回った角度が 90° の倍数からこれ（度）以内なら量は確か
  spinOther: number; // ほかの面の向きもこの割合以上同じ向きに変われば、キューブごと回した（手にしない）
}

export const DEFAULT_SEGMENT: SegmentOptions = { gapMs: 40, sameLayer: 0.85, maxSpeed: 3.5, stepSlack: 8, backTol: 4, minFrames: 3, minSpan: 12, wobble: 20, sureGap: 40, spin: true, spinSpeed: 0.12, spinTotal: 40, spinTol: 25, spinOther: 0.4 };

// カメラフレームの面の外向きの法線（0 上 / 1 右 / 2 正面 / 3 下 / 4 左 / 5 背面）
const SLOT_NORMAL: [number, number, number][] = [
  [0, 1, 0],
  [1, 0, 0],
  [0, 0, 1],
  [0, -1, 0],
  [-1, 0, 0],
  [0, 0, -1],
];

const DEG = 180 / Math.PI;
const wrap90 = (deg: number) => {
  let x = deg;
  while (x > 45) x -= 90;
  while (x <= -45) x += 90;
  return x;
};
const dot = (a: number[], b: number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

interface Track {
  normal: [number, number, number];
  slots: Map<number, number>;
  lastT: number;
  lastRaw: number; // 最後に測った角度（度、−45〜45）
  u: number; // つないだ角度（度）
  path: [number, number][]; // いちばん近い向きでつないだ角度（揺れの見分けだけに使う）
  raw: [number, number][]; // [時刻, 測った角度（度、−45〜45）]
}

// frames は時刻の順。frameMs: フレームの間隔（ms。つながりを切る長さの下限に使う: 低い fps でも 3.5 フレームまでは切らない）
export function segmentMotions(frames: readonly MotionFrame[], o: Partial<SegmentOptions> = {}, frameMs = 0): LayerMotion[] {
  const opt = { ...DEFAULT_SEGMENT, ...o };
  const gap = Math.max(opt.gapMs, frameMs * 3.5);
  const open: Track[] = [];
  const closed: Track[] = [];
  for (const f of frames) {
    for (let i = open.length - 1; i >= 0; i--)
      if (f.t - open[i].lastT > gap) {
        closed.push(open[i]);
        open.splice(i, 1);
      }
    const tr = f.turn;
    if (!tr) continue;
    const raw = tr.angle * DEG;
    let best: Track | null = null;
    let bestDot = opt.sameLayer;
    for (const k of open) {
      const d = dot(k.normal, tr.normal);
      if (d > bestDot) {
        bestDot = d;
        best = k;
      }
    }
    if (best) {
      best.u += wrap90(raw - best.lastRaw);
      best.lastRaw = raw;
      best.lastT = f.t;
      best.normal = tr.normal;
      best.slots.set(tr.slot, (best.slots.get(tr.slot) ?? 0) + 1);
      best.path.push([f.t, best.u]);
      best.raw.push([f.t, raw]);
    } else open.push({ normal: tr.normal, slots: new Map([[tr.slot, 1]]), lastT: f.t, lastRaw: raw, u: raw, path: [[f.t, raw]], raw: [[f.t, raw]] });
  }
  closed.push(...open);
  const out: LayerMotion[] = [];
  for (const k of closed) {
    const m = toMotion(k, opt);
    if (m) out.push(m);
  }
  if (opt.spin) out.push(...spinMotions(frames, out, opt, gap));
  return out.sort((a, b) => a.start - b.start);
}

// 面の回り方で測る動き: 面の格子の画像の中の向き（90° ごとの区別がない）を前のフレームからの変化でつなぎ、向きが変わり続けた間を
// 1 つの動きにする。画像の中で反時計回り（y が下なので角度が減る向き）は、カメラ側を向いた面の外向きの法線のまわりに反時計回り。
// ほかの面の向きも同じように変わればキューブごと回した（持ち替え）。ほかの面が写っていなければ、持ち替えと見分けられない（量は確かにしない）。
// 回転途中の形で同じ面の層の動きを測れていれば、そちらを使う
function spinMotions(frames: readonly MotionFrame[], layers: readonly LayerMotion[], o: SegmentOptions, gap: number): LayerMotion[] {
  const out: LayerMotion[] = [];
  // 面ごとの、フレームの順のつないだ向き
  const series: { t: number; u: number }[][][] = Array.from({ length: 6 }, () => []);
  const lastSpin: (number | null)[] = new Array(6).fill(null);
  const lastT: number[] = new Array(6).fill(Number.NEGATIVE_INFINITY);
  for (const f of frames)
    for (const face of f.faces) {
      if (face.spin === undefined || face.layer || face.slot > 5) continue;
      if (face.ids.filter((v) => v >= 0).length < 3) continue;
      const s = face.slot;
      const runs = series[s];
      if (lastSpin[s] === null || f.t - lastT[s] > gap) runs.push([{ t: f.t, u: face.spin }]);
      else {
        const run = runs[runs.length - 1];
        run.push({ t: f.t, u: run[run.length - 1].u + wrap90(face.spin - lastSpin[s]!) });
      }
      lastSpin[s] = face.spin;
      lastT[s] = f.t;
    }
  // 時刻 t0〜t1 の面 s の向きの変わり（測れなければ null）
  const change = (s: number, t0: number, t1: number): number | null => {
    for (const run of series[s]) {
      const a = run.find((p) => p.t >= t0 - 1);
      const b = [...run].reverse().find((p) => p.t <= t1 + 1);
      if (a && b && b.t > a.t && b.t - a.t >= (t1 - t0) * 0.6) return b.u - a.u;
    }
    return null;
  };
  for (let s = 0; s < 6; s++)
    for (const run of series[s]) {
      let i = 1;
      while (i < run.length) {
        const speed = (k: number) => (run[k].u - run[k - 1].u) / Math.max(1e-6, run[k].t - run[k - 1].t);
        if (Math.abs(speed(i)) < o.spinSpeed) {
          i++;
          continue;
        }
        const dir = Math.sign(speed(i));
        let j = i;
        // 同じ向きに動き続ける間（1 フレームの止まりは許す）
        while (j + 1 < run.length && (dir * speed(j + 1) >= o.spinSpeed || (j + 2 < run.length && dir * speed(j + 2) >= o.spinSpeed && dir * speed(j + 1) > -o.spinSpeed))) j++;
        const a = run[i - 1];
        const b = run[j];
        i = j + 1;
        const total = b.u - a.u;
        if (Math.abs(total) < o.spinTotal) continue;
        const turns = Math.round(total / 90);
        if (!turns) continue;
        // 画像の中で反時計回り（角度が減る）= 法線のまわりに反時計回り = quarters が正
        let q = -turns;
        if (q > 2) q -= 4;
        if (q < -2) q += 4;
        // 同じ面の層の動きを回転途中の形で測れている
        if (layers.some((m) => m.slot === s && m.quarters !== 0 && m.start < b.t && m.end > a.t)) continue;
        // ほかの面も同じ向きに回った: キューブごと回した
        let others = 0;
        let rotated = false;
        for (let k = 0; k < 6; k++) {
          if (k === s) continue;
          const c = change(k, a.t, b.t);
          if (c === null) continue;
          others++;
          if (Math.sign(c) === Math.sign(total) && Math.abs(c) >= o.spinOther * Math.abs(total)) rotated = true;
        }
        if (rotated) continue;
        const sure = others > 0 && Math.abs(total - 90 * turns) <= o.spinTol;
        const path = run.slice(Math.max(0, run.indexOf(a)), run.indexOf(b) + 1).map((p): [number, number] => [p.t, Math.round(-(p.u - a.u) * 10) / 10]);
        out.push({ slot: s, normal: SLOT_NORMAL[s], quarters: q, start: a.t, end: b.t, first: a.t, last: b.t, frames: path.length, outliers: 0, cover: 1, path, sure, by: "spin" });
      }
    }
  return out;
}

// 直線の当てはめ（時刻 → 角度）で、角度 target になる時刻
function reach(pts: [number, number][], target: number): number | null {
  if (pts.length < 2) return null;
  const n = pts.length;
  const mt = pts.reduce((s, p) => s + p[0], 0) / n;
  const mu = pts.reduce((s, p) => s + p[1], 0) / n;
  let num = 0;
  let den = 0;
  for (const [t, u] of pts) {
    num += (t - mt) * (u - mu);
    den += (t - mt) * (t - mt);
  }
  if (!den) return null;
  const slope = num / den;
  if (Math.abs(slope) < 0.05) return null;
  return mt + (target - mu) / slope;
}

// 測った角度（90° ごとの区別がない）を、一方の向きに回り続ける角度の並びとしてつなぐ。読み違い（向きが逆・跳び）を飛ばして、いちばん
// 多くのフレームを通る並びを選ぶ（動的計画法）。層は回し始めから回し終わりまで同じ向きに回る（行き過ぎの戻りは backTol まで）
const SHIFTS = [-3, -2, -1, 0, 1, 2, 3];
function monotonicChain(raw: [number, number][], s: number, o: SegmentOptions): { pts: [number, number][]; n: number; jump: number } {
  const n = raw.length;
  const K = SHIFTS.length;
  const best = new Int32Array(n * K);
  const jump = new Float64Array(n * K); // 同じ数なら、跳びの合計の小さい並び
  const from = new Int32Array(n * K).fill(-1);
  for (let i = 0; i < n; i++)
    for (let a = 0; a < K; a++) {
      const ui = raw[i][1] + 90 * SHIFTS[a];
      let b = 1;
      let bj = 0;
      let bf = -1;
      for (let j = Math.max(0, i - 24); j < i; j++) {
        const dt = raw[i][0] - raw[j][0];
        const lim = o.stepSlack + o.maxSpeed * dt;
        for (let c = 0; c < K; c++) {
          const v = best[j * K + c];
          if (!v) continue;
          const d = ui - (raw[j][1] + 90 * SHIFTS[c]);
          if (s * d < -o.backTol || Math.abs(d) > lim) continue;
          const nv = v + 1;
          const nj = jump[j * K + c] + Math.abs(d);
          if (nv > b || (nv === b && nj < bj)) {
            b = nv;
            bj = nj;
            bf = j * K + c;
          }
        }
      }
      best[i * K + a] = b;
      jump[i * K + a] = bj;
      from[i * K + a] = bf;
    }
  let end = -1;
  for (let x = 0; x < n * K; x++) if (end < 0 || best[x] > best[end] || (best[x] === best[end] && jump[x] < jump[end])) end = x;
  const pts: [number, number][] = [];
  for (let x = end; x >= 0; x = from[x]) {
    const i = Math.floor(x / K);
    pts.push([raw[i][0], raw[i][1] + 90 * SHIFTS[x % K]]);
  }
  pts.reverse();
  return { pts, n: best[end], jump: jump[end] };
}

function toMotion(k: Track, o: SegmentOptions): LayerMotion | null {
  const raw = k.raw;
  if (raw.length < o.minFrames) return null;
  let slot = -1;
  let cnt = 0;
  for (const [s, c] of k.slots)
    if (c > cnt) {
      cnt = c;
      slot = s;
    }
  const up = monotonicChain(raw, 1, o);
  const down = monotonicChain(raw, -1, o);
  // 揺れただけ（行って戻った）: どちらの向きの並びも半分ほどしか通らず、つないだ角度が元に戻る
  const near = k.path.map((x) => x[1]);
  const net = near[near.length - 1] - near[0];
  const span = Math.max(...near) - Math.min(...near);
  const base = { slot, normal: k.normal, first: raw[0][0], last: raw[raw.length - 1][0], frames: raw.length };
  if (span < o.minSpan) return null;
  if (Math.abs(net) < o.wobble && Math.max(up.n, down.n) < 0.8 * raw.length) {
    return { ...base, outliers: 0, quarters: 0, start: raw[0][0], end: raw[raw.length - 1][0], cover: 0, path: k.path, sure: false };
  }
  const ch = up.n > down.n || (up.n === down.n && up.jump <= down.jump) ? up : down;
  const s = ch === up ? 1 : -1;
  const p = ch.pts;
  if (p.length < o.minFrames) return null;
  const us = p.map((x) => x[1]);
  const lo = Math.min(...us);
  const hi = Math.max(...us);
  if (hi - lo < o.minSpan) return null;
  const first = us[0];
  const last = us[us.length - 1];
  // 回し始めの向き: 最初に測れた角度の、動いた向きの手前の 90° の倍数。回し終わり: 最後に測れた角度の先の 90° の倍数
  const k0 = s > 0 ? Math.floor(first / 90 + 1e-9) : Math.ceil(first / 90 - 1e-9);
  const k1 = s > 0 ? Math.ceil(last / 90 - 1e-9) : Math.floor(last / 90 + 1e-9);
  let q = k1 - k0;
  if (q > 2) q -= 4;
  if (q < -2) q += 4;
  const a0 = k0 * 90;
  const a1 = k1 * 90;
  const sure = Math.abs(first - a0) <= o.sureGap && Math.abs(a1 - last) <= o.sureGap && q !== 0;
  const cover = q ? Math.min(1, (hi - lo) / (Math.abs(q) * 90)) : 0;
  const head = p.slice(0, Math.min(4, p.length));
  const tail = p.slice(Math.max(0, p.length - 4));
  // 回し始め・回し終わり: 最初・最後の数フレームの角度の動きを 90° の倍数まで伸ばす（測れた所から 60ms より遠くへは伸ばさない）
  const t0 = reach(head, a0);
  const t1 = reach(tail, a1);
  const start = t0 === null ? p[0][0] : Math.min(p[0][0], Math.max(p[0][0] - 60, t0));
  const end = t1 === null ? p[p.length - 1][0] : Math.max(p[p.length - 1][0], Math.min(p[p.length - 1][0] + 60, t1));
  const path = p.map(([t, u]): [number, number] => [t, Math.round((u - a0) * 10) / 10]);
  return { ...base, first: p[0][0], last: p[p.length - 1][0], frames: p.length, outliers: raw.length - p.length, quarters: q, start, end, cover, path, sure };
}
