// 「見やすい向き」の見せ方: スローで、いまそろえているピース（クロスのエッジ・F2L のペア）をずっと追う。持ち方と手の名前は「手順の向き」
// （solveShow.ts）のまま、見る場所だけを左右・上下に動かす。DOM も three.js も知らない
// - 見る場所: 手の前・途中・後ごとに、ピースの色の面がいちばんよく見え、いちばん動かないものを選ぶ（動的計画法）。隣り合う場所の差は
//   キューブから見た角度で数えるので、持ち替え（y）は見る場所の側で打ち消され、絵としては回らない
// - 時間（Pace）: 手は選んだ速さまで遅く、止まっている間は実際の速さで（全部を遅くすると、止まりが長すぎた）
import type { F2LStep } from "./f2l";
import { type CubeState, type Mat3, NORMAL, OPPOSITE, ORIENTATIONS, apply, faceletGeometry, moveAmount, moveFace, mul } from "./model";
import type { SolveShow, ShowStep } from "./solveShow";

const RAD = Math.PI / 180;

// ---- 時間 ----

export interface Pace {
  wall: (t: number) => number; // ソルブの時刻（ms）→ 再生の時間
  at: (w: number) => number;
}
export const evenPace = (slow: number): Pace => ({ wall: (t) => t * slow, at: (w) => w / slow });

const TURN_MAX = 650; // 1 つの動きを、これより長く引き延ばさない（ms）
export function easyPace(show: SolveShow, slow: number): Pace {
  const ts = [0];
  const ws = [0];
  const to = (t: number, w: number) => {
    ts.push(t);
    ws.push(ws[ws.length - 1] + w);
  };
  for (const s of show.steps) {
    const last = ts[ts.length - 1];
    if (s.t0 > last) to(s.t0, s.t0 - last);
    const a = Math.max(last, s.t0);
    if (s.t1 > a) to(s.t1, Math.max(s.t1 - a, Math.min((s.t1 - a) * slow, TURN_MAX)));
  }
  // 端の外は実際の速さのまま続ける
  const map = (from: number[], into: number[]) => (x: number) => {
    const n = from.length - 1;
    if (x <= from[0]) return into[0] + x - from[0];
    if (x >= from[n]) return into[n] + x - from[n];
    let lo = 0;
    let hi = n;
    while (hi - lo > 1) {
      const m = (lo + hi) >> 1;
      if (from[m] <= x) lo = m;
      else hi = m;
    }
    return into[lo] + ((into[hi] - into[lo]) * (x - from[lo])) / Math.max(1e-9, from[hi] - from[lo]);
  };
  return { wall: map(ts, ws), at: map(ws, ts) };
}

// ---- 追うピース ----

const GEOM = Array.from({ length: 54 }, (_, i) => faceletGeometry(i));
const PIECES: number[][] = (() => {
  const by = new Map<string, number[]>();
  GEOM.forEach((g, i) => by.set(g.pos.join(), [...(by.get(g.pos.join()) ?? []), i]));
  return [...by.values()];
})();
const key = (colors: number[]) => [...colors].sort().join();
const find = (s: CubeState, colors: number[]) => PIECES.find((ids) => key(ids.map((i) => s[i])) === key(colors))!;

// k 手回した後に追うピース（facelet の組）: クロスができるまでは、まだ入っていないクロスのエッジ。F2L の間は、入れているペア
export function trackedPieces(s: CubeState, face: number, k: number, cross: number, step: F2LStep | null): number[][] {
  if (k < cross) {
    const edges = [0, 1, 2, 3, 4, 5].filter((f) => f !== face && f !== OPPOSITE[face]).map((f) => find(s, [face, f]));
    const left = edges.filter((ids) => ids.some((i) => s[i] !== Math.floor(i / 9)));
    return left.length ? left : edges;
  }
  return step ? step.slots.flatMap(([a, b]) => [find(s, [face, a, b]), find(s, [a, b])]) : [];
}

// ---- 見る場所 ----

export interface Eye {
  lat: number; // 上から見下ろす角（rad）
  lon: number; // 右へ回り込む角
}
export const eyeDir = ({ lat, lon }: Eye): number[] => [Math.cos(lat) * Math.sin(lon), Math.sin(lat), Math.cos(lat) * Math.cos(lon)];
const DIST = 12.5; // 目までの距離（src/ui/cubeScene.ts の EYE_DIST）

// 色の面がどれだけこちらを向いているか（−1〜1。遠近を入れる）。turn: 回している層と角（rad、面の外から見て時計回り）
export function facing(facelet: number, hold: Mat3, eye: Eye, turn?: { face: number; angle: number }): number {
  let pos: readonly number[] = GEOM[facelet].pos;
  let n: readonly number[] = GEOM[facelet].normal;
  if (turn && dot(pos, NORMAL[turn.face]) > 0.5) {
    pos = about(pos, NORMAL[turn.face], -turn.angle);
    n = about(n, NORMAL[turn.face], -turn.angle);
  }
  const p = apply(hold, [pos[0] + n[0] / 2, pos[1] + n[1] / 2, pos[2] + n[2] / 2]);
  const m = apply(hold, [n[0], n[1], n[2]]);
  const e = eyeDir(eye).map((x, i) => x * DIST - p[i]);
  return dot(m, e) / Math.hypot(...e);
}
const dot = (a: readonly number[], b: readonly number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
function about(v: readonly number[], n: readonly number[], th: number): number[] {
  const c = Math.cos(th);
  const s = Math.sin(th);
  const d = dot(v, n) * (1 - c);
  const x = [n[1] * v[2] - n[2] * v[1], n[2] * v[0] - n[0] * v[2], n[0] * v[1] - n[1] * v[0]];
  return [0, 1, 2].map((i) => v[i] * c + x[i] * s + n[i] * d);
}

// ピースの見え方（0〜1）: いちばんよく見える 2 枚の色の平均
const seenWell = (d: number) => Math.min(1, Math.max(0, (d - 0.12) / 0.4));
function pieceSeen(ids: number[], hold: Mat3, eye: Eye, turn?: { face: number; angle: number }): number {
  const v = ids.map((i) => seenWell(facing(i, hold, eye, turn))).sort((a, b) => b - a);
  return 0.5 * v[0] + 0.5 * (v[1] ?? 0);
}

const LONS = [-60, -48, -36, -24, -12, 0, 12, 24, 36, 48, 60];
const LATS = [20, 32, 44];
const EYES: Eye[] = LATS.flatMap((lat) => LONS.map((lon) => ({ lat: lat * RAD, lon: lon * RAD })));
const HOME: Eye = { lat: 32 * RAD, lon: 24 * RAD }; // 追うものがないとき（OLL・PLL）
const LOOK = 3; // 見えないことの重さ（1 秒あたり）
const MOVE = 0.55; // 見る場所を 1 rad 動かすことの重さ
const AWAY = 0.12; // いつもの場所から離れる重さ（1 秒・1 rad あたり）

// 目の向きを正面に持ってくる回転（世界 → 画面）
const view = ({ lat, lon }: Eye): Mat3 => mul([1, 0, 0, 0, Math.cos(lat), -Math.sin(lat), 0, Math.sin(lat), Math.cos(lat)], [Math.cos(lon), 0, -Math.sin(lon), 0, 1, 0, Math.sin(lon), 0, Math.cos(lon)]);
const between = (a: Mat3, b: Mat3) => Math.acos(Math.min(1, Math.max(-1, (a.reduce((s, x, i) => s + x * b[i], 0) - 1) / 2)));

export interface EasyInput {
  show: SolveShow;
  states: CubeState[]; // k 手回した後
  moves: number[];
  face: number; // クロスの面
  cross: number; // クロスができた手の数（分からなければ 0）
  plan: (F2LStep | null)[];
  pace: Pace;
}

export interface EyeKey {
  t: number; // ソルブの時刻（ms）
  hold: number;
  eye: Eye;
}

// 見る場所の並び（動きの始め・途中・終わりごと）
export function easyEyes({ show, states, moves, face, cross, plan, pace }: EasyInput): EyeKey[] {
  type At = { t: number; hold: number; pieces: number[][]; turn?: { face: number; angle: number } };
  const at: At[] = [];
  const pieces = (k: number) => trackedPieces(states[k], face, k, cross, plan[k] ?? null);
  show.steps.forEach((s: ShowStep, i) => {
    const k0 = s.from;
    const k1 = s.from + s.moves.length;
    if (i === 0 || s.t0 - show.steps[i - 1].t1 > 120) at.push({ t: s.t0, hold: s.hold0, pieces: pieces(k0) });
    if (s.moves.length) {
      const m = moves[s.moves[0]];
      const q = [1, 2, -1][moveAmount(m) - 1];
      at.push({ t: (s.t0 + s.t1) / 2, hold: s.hold0, pieces: pieces(k0), turn: { face: moveFace(m), angle: (q * Math.PI) / 4 } });
    }
    at.push({ t: s.t1, hold: s.hold1, pieces: pieces(k1) });
  });
  if (!at.length) return [];
  const wall = at.map((a) => pace.wall(a.t));
  const own = (j: number): number[] => {
    const a = at[j];
    const sec = Math.min(1200, ((wall[j + 1] ?? wall[j] + 200) - (wall[j - 1] ?? wall[j] - 200)) / 2) / 1000;
    const H = ORIENTATIONS[a.hold];
    return EYES.map((e) => {
      const seen = a.pieces.length ? a.pieces.reduce((s, ids) => s + pieceSeen(ids, H, e, a.turn), 0) / a.pieces.length : 1;
      const worst = a.pieces.length ? Math.min(...a.pieces.map((ids) => pieceSeen(ids, H, e, a.turn))) : 1;
      const away = Math.abs(e.lon - HOME.lon) + 1.5 * Math.abs(e.lat - HOME.lat);
      return sec * (LOOK * (1 - (seen + worst) / 2) + (a.pieces.length ? AWAY : 6 * AWAY) * away);
    });
  };
  const full = new Map<number, Mat3[]>();
  const views = (h: number) => {
    if (!full.has(h)) full.set(h, EYES.map((e) => mul(view(e), ORIENTATIONS[h])));
    return full.get(h)!;
  };
  const gaps = new Map<string, number[][]>();
  const gap = (a: number, b: number) => {
    const id = `${a},${b}`;
    if (!gaps.has(id)) gaps.set(id, views(b).map((x) => views(a).map((y) => MOVE * between(x, y))));
    return gaps.get(id)!;
  };
  let cost = own(0);
  const back: number[][] = [];
  for (let j = 1; j < at.length; j++) {
    const g = gap(at[j - 1].hold, at[j].hold);
    const from: number[] = [];
    cost = own(j).map((c, x) => {
      let best = Infinity;
      let y0 = 0;
      for (let y = 0; y < EYES.length; y++) if (cost[y] + g[x][y] < best) [best, y0] = [cost[y] + g[x][y], y];
      from.push(y0);
      return best + c;
    });
    back.push(from);
  }
  let x = cost.indexOf(Math.min(...cost));
  const out: EyeKey[] = new Array(at.length);
  for (let j = at.length - 1; j >= 0; j--) {
    out[j] = { t: at[j].t, hold: at[j].hold, eye: EYES[x] };
    if (j) x = back[j - 1][x];
  }
  return out;
}

// ---- なめらかな向き ----

export const EASY_STEP = 30; // ms（再生の時間）
const SIGMA = 260; // ms

// 再生の時間 EASY_STEP ごとの、キューブ → 画面の向き（四元数 [x, y, z, w]）。見る場所の間をつなぎ、前後 SIGMA でならす
export function easyPath(keys: EyeKey[], pace: Pace, end: number): number[][] {
  if (!keys.length) return [];
  const qs = keys.map((k) => quat(mul(view(k.eye), ORIENTATIONS[k.hold])));
  for (let i = 1; i < qs.length; i++) if (qdot(qs[i], qs[i - 1]) < 0) qs[i] = qs[i].map((v) => -v);
  const ws = keys.map((k) => pace.wall(k.t));
  const raw: number[][] = [];
  let i = 0;
  const n = Math.ceil(pace.wall(end) / EASY_STEP) + 1;
  for (let j = 0; j < n; j++) {
    const w = j * EASY_STEP;
    while (i + 1 < ws.length && ws[i + 1] <= w) i++;
    if (w <= ws[0] || i + 1 >= ws.length) raw.push(w <= ws[0] ? qs[0] : qs[i]);
    else {
      const u = (w - ws[i]) / Math.max(1e-6, ws[i + 1] - ws[i]);
      raw.push(norm(qs[i].map((v, c) => v + (qs[i + 1][c] - v) * u)));
    }
  }
  const R = Math.ceil((2.5 * SIGMA) / EASY_STEP);
  const g = Array.from({ length: 2 * R + 1 }, (_, x) => Math.exp(-0.5 * (((x - R) * EASY_STEP) / SIGMA) ** 2));
  return raw.map((_, j) => {
    const v = [0, 0, 0, 0];
    for (let x = -R; x <= R; x++) {
      const q = raw[Math.min(raw.length - 1, Math.max(0, j + x))];
      for (let c = 0; c < 4; c++) v[c] += g[x + R] * q[c];
    }
    return norm(v);
  });
}
const qdot = (a: number[], b: number[]) => a.reduce((s, x, i) => s + x * b[i], 0);
const norm = (q: number[]) => {
  const l = Math.hypot(...q) || 1;
  return q.map((v) => v / l);
};
function quat(m: Mat3): number[] {
  const [a, b, c, d, e, f, g, h, i] = m;
  const w = 1 + a + e + i;
  if (w > 0.1) return norm([h - f, c - g, d - b, w]);
  if (a >= e && a >= i) return norm([1 + a - e - i, b + d, c + g, h - f]);
  if (e >= i) return norm([b + d, 1 - a + e - i, f + h, c - g]);
  return norm([c + g, f + h, 1 - a - e + i, d - b]);
}
