// ソルブの「見せる動き」: 精密解析の答え（手順と時刻）と、カメラから見えていた向きから、解いた人から見た動きを組み立てる。
// 測った向き・時刻をそのまま描くと、読みの揺れ・一瞬の傾き・重なった時刻がそのまま出て、何が起きているか分からなかった（2026-12-22）。
// - 正面: キューブは手順を覚えて回すので、手順のまとまりの間は正面が変わらない。手ごとの正面を、見えていた向き・回しやすい手の名前・
//   覚えた手順（PLL・OLL）との一致・持ち替えの少なさから、全体でいちばん無理のない並びに決める（動的計画法）
// - 持ち替え: 正面が変わる所に、1 つの動きとして置く（手と手の間のいちばん長い止まりの中）
// - 時刻: 手の順番は変えず、計測した時刻にできるだけ近く、重ならない時刻に並べ直す（遅れを溜めない）
// 状態と手の列は変えない。DOM も three.js も知らない
import { toCenterMoves } from "./algorithms";
import { crossDone } from "./analysis";
import { type AlgName, SHOW_ALGS } from "./algNames";
import { type CubeState, type Mat3, FACES, MOVE_NAMES, NUM_ORIENTATIONS, OPPOSITE, ORIENTATIONS, ROTATION, applyMove, cubeFaceAt, moveAmount, moveFace, mul, orientationIndex, relativeMove, transpose } from "./model";
import { type WideGroup, groupLabel } from "./wideMoves";

export interface ShowMove {
  move: number; // キューブ固定の手
  s: number; // 回し始め（ms、計測開始から）
  t: number; // 回し終わり
  orient: number | null; // そのときカメラから見えていた向き
}

export interface ShowInput {
  start: CubeState;
  moves: ShowMove[];
  timeMs: number;
  crossFace: number; // クロスの面（分からなければ −1）
  poses?: number[][]; // カメラから見えていた向き [ms, x, y, z, w]（Solve.motion.poses か Solve.poses）
  flip?: boolean; // 解いた人はカメラの反対側から見ていた（インカメラ）
  wide?: WideGroup[]; // 当てはめが見た 2 層回し・中層回し
  tight?: boolean; // 手の長さの下限を短くし、計測した時刻にいちばん近く並べる（動画と比べるとき）
}

// 1 つの動き（手・2 層回し・中層回し・持ち替え）
export interface ShowStep {
  label: string; // 正面を基準にした名前（"R"・"M'"・"y" など）
  moves: number[]; // 回す手の番号（持ち替えは空・中層回しは 2 つ）
  from: number; // この動きの前に回し終えている手の数
  t0: number;
  t1: number;
  hold0: number; // 前と後の持ち方（キューブ固定 → 解いた人から見た向き。違えば動きの間にキューブ全体も回る）
  hold1: number;
  part: number; // まとまりの番号
}

// 手順のまとまり（手順の行に一度に出す単位）
export interface ShowPart {
  name: string; // 覚えた手順の名前（"T-perm" など。分からなければ ""）
  from: number; // steps の範囲
  to: number;
}

export interface SolveShow {
  steps: ShowStep[];
  parts: ShowPart[];
  body: number[][]; // 見せる向き [ms, x, y, z, w]（キューブ固定 → 解いた人から見た向き）。BODY_STEP ごと。読みが足りなければ空
  tilt: number[] | null; // body から引いた、カメラの見下ろしといつもの傾き（x y z w）。body の前に掛けると、カメラの映像と同じ角度になる
}

const DEG = 180 / Math.PI;
const pairOf = (k: number) => (k % 4 + 4) % 4;

// 覚えた手順を、キューブ固定の手・書いてある名前・持ち方の変わり方に分けたもの
interface AlgToken {
  label: string;
  n: number; // 手の数（持ち替え 0・中層回し 2）
  turn: Mat3; // この名前の後に持ち方に掛かる回転（なければ単位行列）
}
interface Alg {
  name: AlgName;
  moves: number[]; // 持ち方 0 で始めたときの手
  key: string[]; // 比べる用（反対の面の 2 手は順番によらない）
  tokens: AlgToken[];
}
const I3: Mat3 = [1, 0, 0, 0, 1, 0, 0, 0, 1];
const pow = (m: Mat3, k: number): Mat3 => {
  let o = I3;
  for (let i = 0; i < pairOf(k); i++) o = mul(m, o);
  return o;
};
// 手の番号の並び → 比べる用の並び（続けて回す反対の面の 2 手は面の番号の順に）
function canon(ms: number[]): number[] {
  const out = [...ms];
  for (let i = 0; i + 1 < out.length; i++)
    if (moveFace(out[i + 1]) === OPPOSITE[moveFace(out[i])] && out[i] > out[i + 1]) [out[i], out[i + 1]] = [out[i + 1], out[i]];
  return out;
}
const AXIS_OF: Record<string, ["x" | "y" | "z", number]> = {
  R: ["x", 1], L: ["x", -1], M: ["x", -1], U: ["y", 1], D: ["y", -1], E: ["y", -1], F: ["z", 1], B: ["z", -1], S: ["z", 1],
};
function parseAlg(name: AlgName, text: string): Alg {
  const tokens = text.split(/\s+/).map((tok): AlgToken => {
    const base = tok[0];
    const q = (tok.includes("2") ? 2 : 1) * (tok.includes("'") ? -1 : 1);
    if ("xyz".includes(base)) return { label: tok, n: 0, turn: pow(ROTATION[base as "x"], q) };
    const wide = base === base.toLowerCase() || tok[1] === "w";
    if (!wide && !"MES".includes(base)) return { label: tok, n: 1, turn: I3 };
    const [ax, sg] = AXIS_OF[base.toUpperCase()];
    return { label: wide && tok[1] !== "w" ? `${base.toUpperCase()}w${tok.slice(1)}` : tok, n: wide ? 1 : 2, turn: pow(ROTATION[ax], q * sg) };
  });
  const moves = toCenterMoves(text);
  return { name, moves, key: canon(moves).map(String), tokens };
}
let algs: Alg[] | null = null;
const allAlgs = () => (algs ??= SHOW_ALGS.map(([name, text]) => parseAlg(name, text)));

// 持ち方 o の後に、見ている人から見た回転 turn を掛けた持ち方
const turned = (o: number, turn: Mat3) => orientationIndex(mul(turn, ORIENTATIONS[o]));

// 持ち替え a → b の名前（y・x'・"x y" など）と、かかる手間
interface Regrip { label: string; cost: number }
const REGRIP: Regrip[][] = (() => {
  const single: [string, Mat3, number][] = [];
  for (const ax of ["y", "x", "z"] as const)
    for (const [k, suf] of [[1, ""], [3, "'"], [2, "2"]] as const) single.push([ax + suf, pow(ROTATION[ax], k), (ax === "y" ? 0 : 1) + (k === 2 ? 1 : 0)]);
  return ORIENTATIONS.map((_, a) => {
    const row: Regrip[] = Array.from({ length: NUM_ORIENTATIONS }, () => ({ label: "", cost: Infinity }));
    row[a] = { label: "", cost: 0 };
    for (const [l, m, c] of single) {
      const b = turned(a, m);
      if (c + 3 < row[b].cost) row[b] = { label: l, cost: c + 3 };
    }
    for (const [l1, m1, c1] of single)
      for (const [l2, m2, c2] of single) {
        const b = turned(turned(a, m1), m2);
        if (c1 + c2 + 5 < row[b].cost) row[b] = { label: `${l1} ${l2}`, cost: c1 + c2 + 5 };
      }
    return row;
  });
})();

// 回しやすさ: 正面を決めたまま回すときの面ごとの手間（覚えた手順はほとんど R・U・F・L）
const EASE = [0, 0, 0.35, 0.6, 0.25, 1.4]; // U R F D L B

const quatMat = ([, x, y, z, w]: number[]): Mat3 => [
  1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w),
  2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w),
  2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y),
];
// 行優先の回転行列 → 四元数 [x, y, z, w]
function quatOf(m: readonly number[]): number[] {
  const t = [1 + m[0] - m[4] - m[8], 1 - m[0] + m[4] - m[8], 1 - m[0] - m[4] + m[8], 1 + m[0] + m[4] + m[8]];
  const k = t.indexOf(Math.max(...t));
  const s = 2 * Math.sqrt(t[k]);
  if (k === 3) return [(m[7] - m[5]) / s, (m[2] - m[6]) / s, (m[3] - m[1]) / s, s / 4];
  if (k === 0) return [s / 4, (m[1] + m[3]) / s, (m[2] + m[6]) / s, (m[7] - m[5]) / s];
  if (k === 1) return [(m[1] + m[3]) / s, s / 4, (m[5] + m[7]) / s, (m[2] - m[6]) / s];
  return [(m[2] + m[6]) / s, (m[5] + m[7]) / s, s / 4, (m[3] - m[1]) / s];
}
const angle = (a: readonly number[], b: readonly number[]) => {
  let tr = 0;
  for (let i = 0; i < 9; i++) tr += a[i] * b[i];
  return Math.acos(Math.min(1, Math.max(-1, (tr - 1) / 2)));
};

// カメラは上から見下ろすので、正面を立てて持っていても映像では傾いて見える。その見下ろす角度（x 軸のまわり、rad）を、向きの記録全体で
// いちばんよく 24 通りの持ち方に乗る値に決める
function cameraPitch(mats: Mat3[]): number {
  let best = 0;
  let cost = Infinity;
  for (let d = 0; d <= 50; d += 5) {
    const th = d / DEG;
    const T = pitch(th);
    let c = 0;
    for (const m of mats) {
      const r = mul(transpose(T), m);
      c += Math.min(0.6, Math.min(...ORIENTATIONS.map((Q) => angle(r, Q))));
    }
    if (c < cost) [best, cost] = [th, c];
  }
  return best;
}
const pitch = (th: number): Mat3 => [1, 0, 0, 0, Math.cos(th), -Math.sin(th), 0, Math.sin(th), Math.cos(th)];

interface Seen {
  quat: Q4[]; // 見下ろしを除いた向き
  weight: number[]; // 読みの重さ（0〜1。速く回っているように見える読みほど軽い）
  cost: number[][]; // [手][持ち方]
  times: number[]; // 向きの記録の時刻と、[記録][持ち方] の食い違い（0〜1）
  near: number[][];
  tilt: Mat3[]; // カメラの見下ろしを除いた向き
  pitch: number; // 除いた見下ろし（x 軸のまわり、rad）
}
// 手ごとの、持ち方 o と見えていた向きの食い違い（0〜1）と、その重さ。手の前後の向きを使う: 続けて回している間は前後 160ms、止まっている
// 間は止まりの半分（600ms まで。長く同じ向きで見えていたほど重く）。離れた読み（一瞬の傾き・読み違い）は 90° で頭打ちにする
function seenCost(input: ShowInput, opt: BodyOptions): Seen {
  const { moves, flip } = input;
  const F = flip ? mul(ROTATION.y, ROTATION.y) : I3; // 反対側から見ていたら y2
  const poses = (input.poses ?? []).filter((p) => p.length >= 5);
  const mats = poses.map((p) => mul(F, quatMat(p)));
  const down = cameraPitch(mats.filter((_, i) => i % 4 === 0));
  const T = transpose(pitch(down));
  const tilt = mats.map((m) => mul(T, m));
  const quat = tilt.map((m) => qunit(quatOf(m) as Q4));
  const weight = readWeight(poses.map((p) => p[0]), quat, moves, opt);
  const near = tilt.map((r) => ORIENTATIONS.map((Q) => Math.min(1, angle(r, Q) / (Math.PI / 2))));
  const cost = moves.map((m, i) => {
    const s = Math.min(m.s, m.t);
    const before = Math.min(600, Math.max(160, i ? (s - moves[i - 1].t) / 2 : 160));
    const after = Math.min(600, Math.max(160, i + 1 < moves.length ? (moves[i + 1].s - m.t) / 2 : 160));
    const w = 1 + (before + after - 320) / 300;
    const out = new Array<number>(NUM_ORIENTATIONS).fill(0);
    let n = 0;
    for (let j = 0; j < poses.length; j++) {
      if (poses[j][0] < s - before || poses[j][0] > m.t + after) continue;
      const g = 0.05 + weight[j];
      for (let o = 0; o < NUM_ORIENTATIONS; o++) out[o] += g * near[j][o];
      n += g;
    }
    if (n) return out.map((v) => (w * v) / n);
    if (m.orient === null) return out;
    const Q0 = mul(F, ORIENTATIONS[m.orient]);
    return ORIENTATIONS.map((Q) => Math.min(1, angle(Q0, Q) / (Math.PI / 2)));
  });
  return { cost, times: poses.map((p) => p[0]), near, tilt, quat, weight, pitch: down };
}

// 持ち替え a → b の時刻: 前後の手の間（lo〜hi）で、前は a・後は b がいちばんよく合う分け目。向きの記録がなければ真ん中
function regripTime(seen: Seen, a: number, b: number, lo: number, hi: number): number {
  const idx = seen.times.map((_, j) => j).filter((j) => seen.times[j] >= lo && seen.times[j] <= hi);
  if (idx.length < 4) return (lo + hi) / 2;
  let c = idx.reduce((s, j) => s + seen.near[j][b], 0);
  let best = c;
  let at = seen.times[idx[0]];
  for (const j of idx) {
    c += seen.near[j][a] - seen.near[j][b];
    if (c < best) [best, at] = [c, seen.times[j]];
  }
  return at;
}

const W_SEEN = 1.6; // 見えていた向きの重さ（1 手あたり）
const W_DOWN = 1.5; // クロスの後、クロスの面が下でない
const W_DOWN_CROSS = 0.35; // クロスの間（まだ決まっていないので軽く）
const ALG_GAIN = 1.1; // 覚えた手順と丸ごと一致したときに 1 手あたり安くする

interface Edge {
  from: number;
  o0: number;
  label: string[];
  n: number[];
  holds: number[]; // 名前ごとの後の持ち方
  alg: Alg | null;
  start: number; // この辺の始まりの持ち方（o0 と違えば、この前に持ち替え）
}

// 手 a と b の間の止まりの見込み（ms）: 時刻の幅は観測の幅なので、いちばん短いときと長いときの真ん中
const pauseOf = (a: ShowMove, b: ShowMove) => Math.max(0, (b.s - a.t + (b.t - a.s - 220)) / 2);

// 手ごとの正面を決める。戻り値は動きの列（時刻なし）
function holdPath(input: ShowInput, seenAll: Seen): { label: string; moves: number[]; from: number; hold0: number; hold1: number; alg: number; name: string }[] {
  const ms = input.moves;
  const n = ms.length;
  const seen = seenAll.cost;
  // クロスができた後か
  const crossed: boolean[] = [];
  let st = input.start;
  let done = input.crossFace >= 0 && crossDone(st, input.crossFace);
  for (const m of ms) {
    crossed.push(done);
    st = applyMove(st, m.move);
    done ||= input.crossFace >= 0 && crossDone(st, input.crossFace);
  }
  const down = ORIENTATIONS.map((_, o) => input.crossFace < 0 || cubeFaceAt(o, 3) === input.crossFace);
  const moveCost = (i: number, o: number, alg: boolean) =>
    W_SEEN * seen[i][o] + (alg ? 0 : EASE[moveFace(relativeMove(ms[i].move, o))] + (down[o] ? 0 : crossed[i] ? W_DOWN : W_DOWN_CROSS));
  // 覚えた手順と一致する所: [始まり][持ち方]
  const hits = new Map<number, { o: number; alg: Alg }[]>();
  const names = ms.map((m) => m.move);
  for (const alg of allAlgs()) {
    const L = alg.moves.length;
    for (let i = 0; i + L <= n; i++)
      for (let o = 0; o < NUM_ORIENTATIONS; o++) {
        // 持ち方 o で始めたときの手 = 手順の手を o で読み替えたもの
        if (moveFace(relativeMove(names[i], o)) % 3 !== moveFace(alg.moves[0]) % 3) continue;
        const rel = canon(names.slice(i, i + L).map((m) => relativeMove(m, o)));
        if ((down[o] || !crossed[i]) && rel.every((m, k) => String(m) === alg.key[k])) hits.set(i, [...(hits.get(i) ?? []), { o, alg }]);
      }
  }
  const wide = new Map((input.wide ?? []).map((g) => [g.i, g]));
  const cost: number[][] = Array.from({ length: n + 1 }, () => new Array(NUM_ORIENTATIONS).fill(Infinity));
  const back: (Edge | null)[][] = Array.from({ length: n + 1 }, () => new Array(NUM_ORIENTATIONS).fill(null));
  cost[0].fill(0);
  const put = (i: number, o: number, c: number, e: Edge) => {
    if (c < cost[i][o] - 1e-9) {
      cost[i][o] = c;
      back[i][o] = e;
    }
  };
  for (let i = 0; i < n; i++) {
    // 前の手との間が短いほど持ち替えは起きにくい
    const gap = i ? pauseOf(ms[i - 1], ms[i]) : 1000;
    const slow = 4 * Math.exp(-gap / 220) - 1.5;
    for (let o = 0; o < NUM_ORIENTATIONS; o++) {
      // 持ち替えてから（しなくても）この手に入る
      let p = o;
      let c0 = cost[i][o];
      if (i) for (let a = 0; a < NUM_ORIENTATIONS; a++) {
        const c = cost[i][a] + REGRIP[a][o].cost + slow;
        if (a !== o && c < c0) [p, c0] = [a, c];
      }
      if (c0 === Infinity) continue;
      const head = { from: i, o0: p, start: o };
      put(i + 1, o, c0 + moveCost(i, o, false), { ...head, label: [MOVE_NAMES[relativeMove(ms[i].move, o)]], n: [1], holds: [o], alg: null });
      const g = wide.get(i);
      if (g && i + g.n <= n) {
        const rel = ms.slice(i, i + g.n).map((m) => relativeMove(m.move, o));
        const lab = groupLabel(rel.map((m) => MOVE_NAMES[m]));
        const [ax, sg] = AXIS_OF[lab[0]];
        const q = (lab.includes("2") ? 2 : 1) * (lab.includes("'") ? -1 : 1) * sg;
        const o1 = turned(o, pow(ROTATION[ax], q));
        put(i + g.n, o1, c0 + 0.4 + W_SEEN * seen[i][o1], { ...head, label: [lab], n: [g.n], holds: [o1], alg: null });
      }
      for (const h of hits.get(i) ?? []) {
        if (h.o !== o) continue;
        const holds: number[] = [];
        let k = i;
        let cur = o;
        let c = 0;
        for (const tk of h.alg.tokens) {
          for (let j = 0; j < tk.n; j++) c += 0.5 * moveCost(k++, cur, true);
          cur = turned(cur, tk.turn);
          holds.push(cur);
        }
        if (!down[o]) c += 3;
        put(k, cur, c0 + c - ALG_GAIN * h.alg.moves.length, { ...head, label: h.alg.tokens.map((x) => x.label), n: h.alg.tokens.map((x) => x.n), holds, alg: h.alg });
      }
    }
  }
  // たどる
  const out: ReturnType<typeof holdPath> = [];
  let i = n;
  let o = cost[n].indexOf(Math.min(...cost[n]));
  let no = 0;
  while (i > 0) {
    const e = back[i][o]!;
    const seg: typeof out = [];
    if (e.start !== e.o0) seg.push({ label: REGRIP[e.o0][e.start].label, moves: [], from: e.from, hold0: e.o0, hold1: e.start, alg: -1, name: "" });
    let k = e.from;
    let cur = e.start;
    const id = e.alg ? no++ : -1;
    e.label.forEach((label, j) => {
      seg.push({ label, moves: Array.from({ length: e.n[j] }, (_, x) => k + x), from: k, hold0: cur, hold1: e.holds[j], alg: id, name: e.alg?.name ?? "" });
      k += e.n[j];
      cur = e.holds[j];
    });
    out.unshift(...seg);
    i = e.from;
    o = e.o0;
  }
  return out;
}

// 動きの長さ（ms）: 詰まった所での下限と、間があいているときの上限
// tight: 動画と並べるとき。下限を短くして、速い手順（15 手を 1.1 秒など）でも 3D が動画より先に進まないように
const minLen = (moves: number[], ms: ShowMove[], tight = false) => (!moves.length ? (tight ? 90 : 190) : moveAmount(ms[moves[0]].move) === 2 ? (tight ? 70 : 135) : tight ? 45 : 95);
const maxLen = (moves: number[], ms: ShowMove[]) => {
  if (!moves.length) return 420;
  const span = Math.max(...moves.map((i) => ms[i].t)) - Math.min(...moves.map((i) => ms[i].s));
  const half = moveAmount(ms[moves[0]].move) === 2;
  return Math.min(half ? 300 : 220, Math.max(half ? 200 : 150, span));
};

// 動きの真ん中の時刻を決める: 順番を変えず・重ならないように（隣との間 ≥ 長さの下限の平均）、計測した真ん中にいちばん近く
// （重み付きの単調回帰。混んだ所は前と後ろに同じだけ広がるので、遅れが溜まらない）
export function spreadTimes(want: number[], weight: number[], len: number[], lo: number, hi: number): number[] {
  const n = want.length;
  const off = [0];
  for (let i = 1; i < n; i++) off.push(off[i - 1] + (len[i - 1] + len[i]) / 2);
  const total = off[n - 1] + (len[0] + len[n - 1]) / 2;
  // 全部は入らない（とても短い記録）なら縮める
  const k = total > hi - lo ? (hi - lo) / total : 1;
  const blocks: { v: number; w: number; n: number }[] = [];
  for (let i = 0; i < n; i++) {
    blocks.push({ v: want[i] - off[i] * k, w: weight[i], n: 1 });
    while (blocks.length > 1 && blocks[blocks.length - 2].v > blocks[blocks.length - 1].v) {
      const b = blocks.pop()!;
      const a = blocks.pop()!;
      blocks.push({ v: (a.v * a.w + b.v * b.w) / (a.w + b.w), w: a.w + b.w, n: a.n + b.n });
    }
  }
  const min = lo + (len[0] * k) / 2;
  const max = hi - (len[n - 1] * k) / 2 - off[n - 1] * k;
  return blocks.flatMap((b) => new Array<number>(b.n).fill(Math.min(max, Math.max(min, b.v)))).map((v, i) => v + off[i] * k);
}

const PART_GAP = 450; // これより長い止まりは、手順のまとまりを分ける
const PART_MAX = 16; // 手順の行に一度に出す動きの数

export function solveShow(input: ShowInput, phaseAt: number[] = [], body: BodyOptions = DEFAULT_BODY): SolveShow {
  const ms = input.moves;
  if (!ms.length) return { steps: [], parts: [], body: [], tilt: null };
  const seen = seenCost(input, body);
  const path = holdPath(input, seen);
  const mid = (i: number) => (Math.min(ms[i].s, ms[i].t) + ms[i].t) / 2;
  const want: number[] = [];
  const weight: number[] = [];
  path.forEach((p) => {
    if (p.moves.length) {
      want.push(p.moves.reduce((s, i) => s + mid(i), 0) / p.moves.length);
      weight.push(1 / (60 + Math.max(...p.moves.map((i) => ms[i].t - ms[i].s))));
    } else {
      const a = p.from ? ms[p.from - 1] : ms[0];
      const b = ms[Math.min(p.from, ms.length - 1)];
      want.push(regripTime(seen, p.hold0, p.hold1, Math.min(a.s + 100, b.s), Math.max(b.t - 100, a.t)));
      weight.push(1 / 250);
    }
  });
  const lens = path.map((p) => minLen(p.moves, ms, input.tight));
  const at = spreadTimes(want, weight, lens, Math.min(0, ms[0].s), Math.max(input.timeMs, 1));
  // 長さ: 隣との境まで（下限の比で分ける）広げ、長さの上限で止める
  const steps: ShowStep[] = path.map((p, i) => {
    const room = (j: number) => (j < 0 || j >= at.length ? Infinity : (Math.abs(at[j] - at[i]) * lens[i]) / (lens[i] + lens[j]));
    const half = Math.min(maxLen(p.moves, ms) / 2, room(i - 1), room(i + 1));
    return { label: p.label, moves: p.moves, from: p.from, t0: at[i] - half, t1: at[i] + half, hold0: p.hold0, hold1: p.hold1, part: 0 };
  });
  // まとまり: 覚えた手順の始め・終わり、フェーズの境、長い止まり、持ち替えの前で分ける
  const parts: ShowPart[] = [];
  const cut = new Set(phaseAt);
  let prevCut = -1;
  steps.forEach((s, i) => {
    const p = path[i];
    const q = path[i - 1];
    const phase = cut.has(s.from) && s.from !== prevCut && (s.from > 0 || i === 0);
    const fresh = !q || p.alg !== q.alg || (p.alg < 0 && (phase || s.t0 - steps[i - 1].t1 > PART_GAP || !p.moves.length || i - parts[parts.length - 1].from >= PART_MAX));
    if (phase) prevCut = s.from;
    if (fresh && !(q && !q.moves.length && p.alg < 0)) parts.push({ name: p.name, from: i, to: i + 1 });
    else parts[parts.length - 1].to = i + 1;
  });
  // 覚えた手順の直前の、上の面を合わせるだけの手（U・U2・U'）は、その手順と一緒に見せる（一瞬だけの行にしない）。最後に残ったものは前と一緒に
  const only = (p: ShowPart) => steps.slice(p.from, p.to).every((s) => s.label[0] === "U" && s.moves.length === 1);
  for (let k = parts.length - 1; k >= 0; k--) {
    const next = parts[k + 1];
    if (!only(parts[k])) continue;
    if (next && !cut.has(steps[next.from].from) && steps[next.from].t0 - steps[next.from - 1].t1 < 2 * PART_GAP) {
      next.from = parts[k].from;
      parts.splice(k, 1);
    } else if (!next && k > 0) {
      parts[k - 1].to = parts[k].to;
      parts.splice(k, 1);
    }
  }
  parts.forEach((p, k) => {
    for (let i = p.from; i < p.to; i++) steps[i].part = k;
  });
  return { steps, parts, ...bodyOf(seen, steps, Math.max(input.timeMs, 1), body) };
}

const SAME = ORIENTATIONS.findIndex((m) => m.every((v, i) => v === I3[i])); // 読み替えなし

// 見せる向き: 映像から読んだキューブの向きを、そのままなぞる（佑樹さん 2026-12-22「もう少し読んでいるキューブの向きに忠実に」）。
// 正面（持ち方）は手の名前と、向きの読みを直す手がかりにだけ使い、傾き・持ち替えの途中・手を回しながらの動きは読みのとおりに出す。
// - 指で弾いた層の回転を、当てはめがキューブ全体の回転と見ることがある（1 秒に 800° を超える）。止まった所の向きは正しいので、速く回った
//   ように見える読みほど軽くして、前後の読みでつなぐ
// - 当てはめの格子は 90° 回しても同じ形なので、24 通りの読み替えのうち、時間のつながりと持ち方への近さでいちばん無理のないものを選ぶ
// - いつもの傾き（全体の中央の値）を引く。引いた分は tilt に残し、描く側で戻すとカメラと同じ角度になる（src/ui/SolveCube.tsx）
// - 中層回し・2 層回しで持ち方が変わる分は、読みではなく動きの進みで回す（層の動きとずれないように）
export const BODY_STEP = 20;
export interface BodyOptions {
  sigma: number; // ならす幅（ms）
  fast: number; // これ（度/秒）より速く回った読みを軽くする
  hold: number; // 読み替えを選ぶときの、持ち方から離れる手間（rad² あたり）
  relabel: number; // 90° 単位で読み替える手間
  jump: number; // 向きが急に飛ぶ手間の上限（16ms で 90° 飛ぶと 10 くらい。低いと、答えが手を見落とした所で 90° 回って戻る）
  turnFast: number; // 回している手の軸のまわりの回転は、これより速ければ軽くする
}
export const DEFAULT_BODY: BodyOptions = { sigma: 45, fast: 600, turnFast: 300, hold: 0.15, relabel: 0.8, jump: 12 };

type Q4 = [number, number, number, number]; // x y z w
const qmul = (a: Q4, b: Q4): Q4 => [
  a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
  a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
  a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
  a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
];
const qinv = (a: Q4): Q4 => [-a[0], -a[1], -a[2], a[3]];
const qdot = (a: Q4, b: Q4) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3];
const qang = (a: Q4, b: Q4) => 2 * Math.acos(Math.min(1, Math.abs(qdot(a, b))));
const qunit = (a: Q4): Q4 => {
  const n = Math.hypot(...a) || 1;
  return [a[0] / n, a[1] / n, a[2] / n, a[3] / n];
};
const qslerp = (a: Q4, b: Q4, k: number): Q4 => {
  const s = qdot(a, b) < 0 ? -1 : 1;
  const th = Math.acos(Math.min(1, Math.abs(qdot(a, b))));
  if (th < 1e-5) return a;
  const [x, y] = [Math.sin((1 - k) * th) / Math.sin(th), (s * Math.sin(k * th)) / Math.sin(th)];
  return qunit([0, 1, 2, 3].map((i) => a[i] * x + b[i] * y) as Q4);
};
const AXIS_OF_FACE = [1, 0, 2, 1, 0, 2]; // U R F D L B の軸（x y z）
const HOLDQ = ORIENTATIONS.map((m) => qunit(quatOf(m) as Q4));

// 動きの進み（0〜1）→ 層の進み。動き出しと止まりがはっきり分かり、行き過ぎない
export const beat = (u: number) => (u < 0.5 ? 2 * u * u : 1 - 2 * (1 - u) * (1 - u));

// 読みの重さ: 格子として（90° の読み替えを除いて）どれだけ速く回っているか。指で弾いた層の回転を、当てはめがキューブ全体の回転と見た所は速い
function readWeight(times: number[], q: Q4[], ms: ShowMove[], o: BodyOptions): number[] {
  const speed = (a: number, b: number): { v: number; ax: number; vax: number } => {
    const d = qmul(qinv(q[a]), q[b]); // キューブ固定の向きで見た回転
    let best = Infinity;
    let e: Q4 = d;
    for (const S of HOLDQ) {
      const x = qmul(d, S);
      const th = qang(x, [0, 0, 0, 1]);
      if (th < best) [best, e] = [th, x];
    }
    const dt = Math.max(1, times[b] - times[a]);
    const v = [Math.abs(e[0]), Math.abs(e[1]), Math.abs(e[2])];
    const ax = v.indexOf(Math.max(...v));
    return { v: (best * DEG * 1000) / dt, ax, vax: (2 * Math.asin(Math.min(1, v[ax])) * DEG * 1000) / dt };
  };
  const step = q.map((_, j) => (j + 1 < q.length && times[j + 1] - times[j] <= 80 ? speed(j, j + 1) : null));
  let mi = 0;
  return q.map((_, j) => {
    const t = times[j];
    while (mi < ms.length && ms[mi].t + 60 < t) mi++;
    let g = 1;
    for (const s of [step[j - 1], step[j]]) {
      if (!s) continue;
      g = Math.min(g, 1 / (1 + (s.v / o.fast) ** 4));
      let turning = false;
      for (let k = mi; k < ms.length && ms[k].s - 60 <= t; k++) turning ||= AXIS_OF_FACE[moveFace(ms[k].move)] === s.ax;
      if (turning) g = Math.min(g, 1 / (1 + (s.vax / o.turnFast) ** 4));
    }
    return g;
  });
}

const TURN_40 = ((800 * 40) / 1000 / 180) * Math.PI; // 速い持ち替え（800°/秒）で 40ms に回る角度
function bodyOf(seen: Seen, steps: ShowStep[], end: number, o: BodyOptions): Pick<SolveShow, "body" | "tilt"> {
  const n = seen.times.length;
  const none = { body: [], tilt: null };
  if (n < 10) return none;
  // 中層回し・2 層回しで変わった持ち方の分（G）。持ち替えは読みに入っている
  const wide = steps.filter((s) => s.moves.length && s.hold0 !== s.hold1).map((s) => ({ s, d: qmul(HOLDQ[s.hold1], qinv(HOLDQ[s.hold0])) }));
  const wideAt = (t: number): Q4 => {
    let g: Q4 = [0, 0, 0, 1];
    for (const { s, d } of wide) if (t > s.t0) g = qmul(t >= s.t1 ? d : qslerp([0, 0, 0, 1], d, beat((t - s.t0) / (s.t1 - s.t0))), g);
    return g;
  };
  const inWide = (t: number) => wide.some(({ s }) => t > s.t0 - 60 && t < s.t1 + 60);
  // 決めた持ち方の動き（読みがない所と、読み替えを選ぶときの手がかり）
  let hi = 0;
  const holdAt = (t: number): [Q4, Q4] => {
    if (hi && steps[hi].t0 > t) hi = 0;
    while (hi + 1 < steps.length && steps[hi + 1].t0 <= t) hi++;
    const s = steps[hi];
    // 持ち替えの前後は、どちらの持ち方でもよい
    const near = steps.slice(Math.max(0, hi - 1), hi + 2).find((x) => !x.moves.length && t > x.t0 - 250 && t < x.t1 + 250) ?? s;
    return near.moves.length ? (t < s.t0 ? [HOLDQ[s.hold0], HOLDQ[s.hold0]] : [HOLDQ[s.hold1], HOLDQ[s.hold1]]) : [HOLDQ[near.hold0], HOLDQ[near.hold1]];
  };
  const q = seen.quat;
  const w = seen.weight.map((x, j) => (inWide(seen.times[j]) ? 0 : x));
  // 2. 読み替えを選ぶ（軽い読みは選ぶのに使わない）
  const keep = q.map((_, j) => j).filter((j) => w[j] > 0.3);
  if (keep.length < 10) return none;
  const cand = keep.map((j, i) => {
    const span = i ? Math.min(1, (seen.times[j] - seen.times[keep[i - 1]]) / 40) : 1; // 読みの細かさによらず、時間あたりで数える
    const g = qinv(wideAt(seen.times[j]));
    const h = holdAt(seen.times[j]);
    const all = HOLDQ.map((S, x) => {
      const c = qmul(q[j], S);
      const d = Math.min(qang(c, h[0]), qang(c, h[1]));
      return { q: qmul(g, c), own: span * (o.hold * d * d + (x === SAME ? 0 : o.relabel)) };
    });
    return [all[SAME], ...all.filter((_, x) => x !== SAME).sort((a, b) => a.own - b.own).slice(0, 7)];
  });
  let cost = cand[0].map((c) => c.own);
  const back: number[][] = [];
  for (let j = 1; j < keep.length; j++) {
    const gap = Math.max(0.2, (seen.times[keep[j]] - seen.times[keep[j - 1]]) / 40);
    const from: number[] = [];
    cost = cand[j].map((c) => {
      let best = Infinity;
      let k = 0;
      cand[j - 1].forEach((p, y) => {
        const v = cost[y] + Math.min(o.jump, 0.5 * gap * (qang(p.q, c.q) / gap / TURN_40) ** 2);
        if (v < best) [best, k] = [v, y];
      });
      from.push(k);
      return best + c.own;
    });
    back.push(from);
  }
  const pts: { t: number; q: Q4; w: number }[] = new Array(keep.length);
  let k = cost.indexOf(Math.min(...cost));
  for (let j = keep.length - 1; j >= 0; j--) {
    pts[j] = { t: seen.times[keep[j]], q: cand[j][k].q, w: w[keep[j]] };
    if (j) k = back[j - 1][k];
  }
  // 3. 前後の読みから離れた読み（短い読み違い）を外す: 前後 60ms の読みとの角度の中央の値が大きい
  const ok = pts.filter((p, j) => {
    const d: number[] = [];
    for (let x = j - 1; x >= 0 && p.t - pts[x].t <= 60; x--) d.push(qang(p.q, pts[x].q));
    for (let x = j + 1; x < pts.length && pts[x].t - p.t <= 60; x++) d.push(qang(p.q, pts[x].q));
    return d.length < 2 || d.sort((a, b) => a - b)[d.length >> 1] < 0.3;
  });
  // 4. ならす（読みが少ない所は幅を広げる）
  let lo = 0;
  const mean = (t: number): Q4 | null => {
    while (lo < ok.length && ok[lo].t < t - 1200) lo++;
    for (let s = o.sigma; s < 400; s *= 1.6) {
      let ref: Q4 | null = null;
      const v = [0, 0, 0, 0];
      let sum = 0;
      for (let i = lo; i < ok.length && ok[i].t <= t + 3 * s; i++) {
        const p = ok[i];
        if (p.t < t - 3 * s) continue;
        const g = p.w * Math.exp(-0.5 * ((p.t - t) / s) ** 2);
        ref ??= p.q;
        const sg = qdot(ref, p.q) < 0 ? -g : g;
        for (let c = 0; c < 4; c++) v[c] += sg * p.q[c];
        sum += g;
      }
      if (sum > 1.2) return qunit(v as Q4);
    }
    return null;
  };
  const raw: { t: number; q: Q4 | null }[] = [];
  for (let t = 0; t <= end + BODY_STEP; t += BODY_STEP) raw.push({ t, q: mean(t) });
  // 5. いつもの傾き（持ち方からの回転の中央の値）を引き、中層回しの分を戻す
  const med = (xs: number[]) => xs.sort((a, b) => a - b)[xs.length >> 1] ?? 0;
  const dev: number[][] = [];
  for (const p of raw) {
    const h = holdAt(p.t);
    if (!p.q || h[0] !== h[1]) continue;
    const d = qmul(qmul(wideAt(p.t), p.q), qinv(h[0]));
    const s = d[3] < 0 ? -1 : 1;
    const th = 2 * Math.acos(Math.min(1, Math.abs(d[3])));
    const f = th < 1e-4 ? 2 : th / Math.sin(th / 2);
    if (th < Math.PI / 3) dev.push([d[0] * s * f, d[1] * s * f, d[2] * s * f]);
  }
  const b = [0, 1, 2].map((c) => med(dev.map((d) => d[c])));
  const th = Math.hypot(...b);
  const base: Q4 = th < 1e-6 ? [0, 0, 0, 1] : [...b.map((x) => (-x / th) * Math.sin(th / 2)), Math.cos(th / 2)] as Q4;
  // 読みがない所は決めた持ち方のまま。幅を広げた所・読みのない所との境を、もう一度ならす
  const path = raw.map((p) => (p.q ? qmul(base, qmul(wideAt(p.t), p.q)) : holdAt(p.t)[1]));
  const K = [0.06, 0.24, 0.4, 0.24, 0.06];
  for (let pass = 0; pass < 2; pass++) {
    const from = [...path];
    path.forEach((c, j) => {
      const v = [0, 0, 0, 0];
      K.forEach((g, x) => {
        const p = from[Math.min(from.length - 1, Math.max(0, j + x - 2))];
        const sg = qdot(c, p) < 0 ? -g : g;
        for (let i = 0; i < 4; i++) v[i] += sg * p[i];
      });
      path[j] = qunit(v as Q4);
    });
  }
  return { body: path.map((c, j) => [raw[j].t, ...c]), tilt: qmul([Math.sin(seen.pitch / 2), 0, 0, Math.cos(seen.pitch / 2)], qinv(base)) };
}

// 時刻 t の動き: 回し終えた手の数 k・今の動き（なければ −1）・その進み u（0〜1、そのままの割合）
export function showAt(show: SolveShow, t: number): { step: number; active: boolean; u: number } {
  let i = -1;
  while (i + 1 < show.steps.length && show.steps[i + 1].t0 <= t) i++;
  if (i < 0) return { step: -1, active: false, u: 0 };
  const s = show.steps[i];
  const u = Math.min(1, (t - s.t0) / Math.max(1, s.t1 - s.t0));
  return { step: i, active: u < 1, u };
}

// 手ごとの、見せる時刻（重なりをほどいた後の動きの始まりと終わり）。最初の回し始めと最後の回し終わり（= タイムの両端）はそのまま。
// 計測した時刻は手どうしが重なることがあり（4 手が 0.1 秒に入るなど）、段階の区切り・時間は 3D と合うこちらから出す
export function shownTimes(show: SolveShow, n: number, start: number, end: number): { start: number; end: number }[] {
  const out = Array.from({ length: n }, () => ({ start, end }));
  for (const s of show.steps) for (const i of s.moves) out[i] = { start: Math.max(start, s.t0), end: Math.min(end, s.t1) };
  if (n) {
    out[0].start = start;
    out[n - 1].end = end;
  }
  return out;
}

export const holdName = (o: number) => `${FACES[cubeFaceAt(o, 0)]}上 ${FACES[cubeFaceAt(o, 2)]}前`;
