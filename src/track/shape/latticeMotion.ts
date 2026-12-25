// 見えた通りの 3D 再生の材料（佑樹さんの設計メモ: 3D 再生は「見え方が全部同じ」）: 格子の追跡がフレームごとに出した姿勢と回っている層の
// 角度を、精密解析の答え（手順と時刻）のキューブの向きに直す。
// - poses: [時刻 ms, x, y, z, w] キューブ固定 → カメラ（デコーダのカメラフレーム: x 右・y 上・z 手前）の四元数。controller.poseLog と同じ形
// - curves: 答えの手ごとに、その手の層が実際に回った進み（0〜1 = 回し始め〜回し終わり）の時刻ごとの値。格子の追跡がその手の層の回転を
//   見たときだけ
// 格子は 24 通りに回しても同じ形なので、格子の向きとキューブ固定の向きの対応は、そのフレームの読み（格子のマス → ID）と答えの状態から
// いちばん多く合う向きで決める。DOM もカメラも知らない
import { type CubeState, NORMAL, ORIENTATIONS, apply, applyMove, faceletAt, faceletGeometry, moveAmount, moveFace } from "../../cube/model";
import { stickerIds } from "../../cube/stickers";
import { type WideGroup, axisTurn, moveQuarters, slicePair, wideTurnSeen } from "../../cube/wideMoves";
import type { Camera, MarkerObs, Pose } from "./fit";
import { latticeCost, refineLattice } from "./lattice";
import { type AnswerRedoOptions, type AnswerTurn, DEFAULT_ANSWER_REDO, DEFAULT_REDO, type RedoOptions, redoByAnswer, redoLayerTurns } from "./layerRedo";

export interface LatticeFrame {
  t: number;
  R: number[]; // 格子 → カメラ（画像処理の向き: x 右・y 下・z 奥）
  turn: { axis: number; layer: number; angle: number } | null; // 角度は回し始めからの合計（格子の軸のまわりに右手）
  sight: Int16Array; // 格子のマス → ID（-1 = なし）
  // 層の進みを答えの手の層に絞って測り直すとき（fillCurves）: そのフレームの格子の姿勢と、読めたマーカー
  pose?: Pose;
  markers?: MarkerObs[];
}

export interface MotionTrack {
  poses: number[][];
  curves: { i: number; pts: number[][] }[]; // i: 答えの手の番号。pts: [時刻 ms, 進み]
  // 2 層回し・中層回しとして 1 手にまとめる手の組（src/cube/wideMoves.ts）。中層回しの 2 手は同じ進みで一緒に回し、その間の向きは
  // センターと一緒に回る（外の 2 層がカメラから見て止まったまま）
  wide?: WideGroup[];
}

const camRot = (R: number[]) => [R[0], R[1], R[2], -R[3], -R[4], -R[5], -R[6], -R[7], -R[8]];
function mul(a: readonly number[], b: readonly number[]): number[] {
  const o = new Array(9).fill(0);
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) o[r * 3 + c] = a[r * 3] * b[c] + a[r * 3 + 1] * b[3 + c] + a[r * 3 + 2] * b[6 + c];
  return o;
}
// 行優先の回転行列 → 四元数 [x, y, z, w]
export function quatOf(m: readonly number[]): number[] {
  const tr = m[0] + m[4] + m[8];
  let x: number, y: number, z: number, w: number;
  if (tr > 0) {
    const s = Math.sqrt(tr + 1) * 2;
    w = s / 4;
    x = (m[7] - m[5]) / s;
    y = (m[2] - m[6]) / s;
    z = (m[3] - m[1]) / s;
  } else if (m[0] > m[4] && m[0] > m[8]) {
    const s = Math.sqrt(1 + m[0] - m[4] - m[8]) * 2;
    w = (m[7] - m[5]) / s;
    x = s / 4;
    y = (m[1] + m[3]) / s;
    z = (m[2] + m[6]) / s;
  } else if (m[4] > m[8]) {
    const s = Math.sqrt(1 + m[4] - m[0] - m[8]) * 2;
    w = (m[2] - m[6]) / s;
    x = (m[1] + m[3]) / s;
    y = s / 4;
    z = (m[5] + m[7]) / s;
  } else {
    const s = Math.sqrt(1 + m[8] - m[0] - m[4]) * 2;
    w = (m[3] - m[1]) / s;
    x = (m[2] + m[6]) / s;
    y = (m[5] + m[7]) / s;
    z = s / 4;
  }
  return [x, y, z, w];
}

// ORIENTATIONS[o] をキューブ固定 → 格子とみたときの、キューブ固定のマス → 格子のマス
const TO_LATTICE: Uint8Array[] = ORIENTATIONS.map((Q) =>
  Uint8Array.from({ length: 54 }, (_, f) => {
    const g = faceletGeometry(f);
    return faceletAt(apply(Q, g.pos), apply(Q, g.normal));
  }),
);

export interface MotionOptions {
  every: number; // poses の間隔（ms）
  minAgree: number; // 向きを決めるのに要る、答えの状態と合う ID の数
  // 格子の追跡が層の回転を見つけられなかった答えの手を、その手の層だけに絞って測り直す（fillCurves。カメラがあるときだけ）。
  // 回していない層のマーカーで姿勢を、回した層に見えているマーカーでその層の角度を決める（佑樹さん 12/18）
  fill: boolean;
  fillGain: number; // 回っているとした方が、回っていないとしたときよりこれだけ合う（latticeCost の単位: 合わないマーカー 1 枚 = 1）
  // 案B: 見えている層だけが短い時間で 90° 回ったのを「体が回った」でなく「その層を回した」と決め直す（layerRedo.ts。null で決め直さない）
  redo: RedoOptions | null;
  pad?: number; // 答えの手の時刻の前後これだけ（ms）の回っているフレームを、その手の進みにする（既定 30）
  lastPad?: number; // 最後の手だけ、回し終わりの後をこれだけ（ms）見る（既定 pad と同じ。Refiner.timeByCurves がタイムの終わりを直すのに使う）
  firstPad?: number; // 最初の手だけ、回し始めの前をこれだけ（ms）見る（既定 pad と同じ。同じくタイムの始まりに）
  // 渡すと、層の進みを見た手ごとに、その手の面の外向きの法線がカメラを向いた度合い（デコーダのカメラフレームの z の平均。1 = 真正面）を入れる
  facing?: Map<number, number>;
  // 調べ用（tests/debug/layerMiss.debug.test.ts の LM_WHY）: 使ったフレーム（案B の決め直しの後）と、フレームごとの格子 ↔ キューブ固定の向き
  trace?: { frames?: LatticeFrame[]; frameO?: number[] };
  // 答えの手に合わせた決め直し（layerRedo.ts の redoByAnswer。null でしない）: 層の進みが取れなかった手の間に、当てはめが体の回転と見た
  // その手の層の軸のまわりの回転を、その層を回したことにして作り直す
  answerRedo?: AnswerRedoOptions | null;
}
export const DEFAULT_MOTION: MotionOptions = { every: 8, minAgree: 3, fill: true, fillGain: 0.3, redo: DEFAULT_REDO, answerRedo: DEFAULT_ANSWER_REDO };

// t0〜t1 の間に格子の姿勢（回している層を除く）がカメラから見て回った回転（デコーダのカメラフレーム。前後 200ms にフレームがなければ null）
export function bodyRotOf(frames: LatticeFrame[]): (t0: number, t1: number) => number[] | null {
  return (t0, t1) => {
    const ia = frameAt(frames, t0, true);
    const ib = frameAt(frames, t1, false);
    if (ia < 0 || ib < 0) return null;
    const a = frames[ia];
    const b = frames[ib];
    // R_b · R_aᵀ を画像処理の向き（y 下・z 奥）→ デコーダのカメラフレーム（y 上・z 手前）に
    const D = mul(b.R, [a.R[0], a.R[3], a.R[6], a.R[1], a.R[4], a.R[7], a.R[2], a.R[5], a.R[8]]);
    const f = [1, -1, -1];
    return D.map((v, k) => v * f[Math.floor(k / 3)] * f[k % 3]);
  };
}
// 時刻 t の直前（before）・直後のフレームの番号（200ms より離れていれば −1）
function frameAt(frames: LatticeFrame[], t: number, before: boolean): number {
  let lo = 0;
  let hi = frames.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (frames[mid].t < t) lo = mid + 1;
    else hi = mid;
  }
  // lo = t 以上の最初のフレーム
  const j = before ? (frames[lo]?.t === t ? lo : lo - 1) : lo;
  return j >= 0 && j < frames.length && Math.abs(frames[j].t - t) <= 200 ? j : -1;
}

// 中層回しの区間の前後の余り（答えの 2 手の時刻は観測の時刻のことが多く、層が回ったのはその前後）
const SLICE_PAD = 150;

// キューブ固定の座標の軸 axis のまわりに th（ラジアン、右手）回す行列
function axisRot(axis: number, th: number): number[] {
  const c = Math.cos(th);
  const s = Math.sin(th);
  if (axis === 0) return [1, 0, 0, 0, c, -s, 0, s, c];
  if (axis === 1) return [c, 0, s, 0, 1, 0, -s, 0, c];
  return [c, -s, 0, s, c, 0, 0, 0, 1];
}

// 答えの向き（手ごとの orient）が、手 i〜i+n−1 のあたりでキューブ全体を G だけ回した分だけ変わったか。答えは持ち替えを前後の別の手に
// まとめて付けることがあるので、前 2 手と後 2 手の間で見る（向きがなければ確かめない）
export function orientTurned(moves: readonly { orient?: number }[], i: number, n: number, G: readonly number[]): boolean {
  if (moves.some((m) => m.orient === undefined)) return true;
  for (let a = Math.max(0, i - 2); a < i; a++)
    for (let b = i; b < Math.min(moves.length, i + n + 2); b++) {
      const want = mul(ORIENTATIONS[moves[a].orient!], G);
      if (ORIENTATIONS[moves[b].orient!].every((v, k) => v === want[k])) return true;
    }
  return false;
}

export function buildMotion(given: LatticeFrame[], moves: { move: number; start: number; end: number; orient?: number }[], start: CubeState | number[], o: MotionOptions = DEFAULT_MOTION, cam?: Camera): MotionTrack {
  if (o.answerRedo) {
    const trace: { frames?: LatticeFrame[]; frameO?: number[] } = {};
    const first = buildMotion(given, moves, start, { ...o, answerRedo: null, fill: false, facing: undefined, trace }, cam);
    const have = new Set(first.curves.map((c) => c.i));
    const want: AnswerTurn[] = [];
    moves.forEach((m, i) => {
      if (have.has(i)) return;
      const j = frameAt(trace.frames!, m.start - o.answerRedo!.pad, true);
      const q = j >= 0 ? trace.frameO![j] : -1;
      if (q < 0) return;
      const n2 = apply(ORIENTATIONS[q], NORMAL[moveFace(m.move)]);
      const axis = n2.findIndex((v) => v !== 0);
      const amt = moveAmount(m.move);
      want.push({ start: m.start, end: m.end, axis, layer: n2[axis], deg: amt === 2 ? 180 : amt === 1 ? -90 : 90 });
    });
    const r = want.length ? redoByAnswer(trace.frames!, want, !!o.redo?.turnFrames, o.answerRedo) : null;
    if (r?.done.length) return buildMotion(r.frames, moves, start, { ...o, answerRedo: null, redo: null }, cam);
    return buildMotion(given, moves, start, { ...o, answerRedo: null }, cam);
  }
  const frames = o.redo ? redoLayerTurns(given, o.redo).frames : given;
  // 中層回しの候補（同時に回した反対の面の 2 手）。その区間は向きの決め直しをせず、真ん中の層（格子の層 0）が回ったのが見えたら
  // 中層回しとし、終わったら外の 2 層を回してセンターが回った分の向きにする
  const slices: { g: WideGroup; axis: number; q: number; s: number; e: number; L0: number; pts: number[][]; from: number; to: number; curve: number[][] | null }[] = [];
  for (let i = 0; i + 1 < moves.length; i++) {
    if (!slicePair(moves[i], moves[i + 1])) continue;
    const { axis, q } = moveQuarters(moves[i].move);
    // 答えの向きもセンターが回った分だけ変わっている
    if (!orientTurned(moves, i, 2, axisTurn(axis, -q))) continue;
    slices.push({ g: { i, n: 2 }, axis, q, s: Math.min(moves[i].start, moves[i + 1].start), e: Math.max(moves[i].end, moves[i + 1].end), L0: -1, pts: [], from: -1, to: -1, curve: null });
    i++;
  }
  let si = 0;
  // k 手回した後の、ID → キューブ固定のマス
  const where: Int16Array[] = [];
  let st = Uint8Array.from(start) as CubeState;
  for (let k = 0; k <= moves.length; k++) {
    const ids = stickerIds(st);
    const w = new Int16Array(54).fill(-1);
    ids.forEach((id, f) => id >= 0 && (w[id] = f));
    where.push(w);
    if (k < moves.length) st = applyMove(st, moves[k].move);
  }
  const poses: number[][] = [];
  const curves = new Map<number, number[][]>();
  const faceZ = new Map<number, number[]>();
  let k = 0;
  let lastO = -1;
  let lastT = -Infinity;
  const frameO: number[] = []; // フレームごとの格子 ↔ キューブ固定の向き（-1 = まだ決まらない）
  const poseFrame = new Map<number, LatticeFrame>(); // poses の番号 → そのフレーム
  for (const fr of frames) {
    // 回し終えた手の数（回している間は回す前の状態。回っている層の読みは 1/4 回転の倍数の近くだけなので、多くは合う）
    while (k < moves.length && moves[k].end <= fr.t) k++;
    const w = where[k];
    let bo = -1;
    let bn = 0;
    let n = 0;
    for (let s = 0; s < 54; s++) if (fr.sight[s] >= 0) n++;
    for (let q = 0; q < 24; q++) {
      let a = 0;
      const T = TO_LATTICE[q];
      for (let s = 0; s < 54; s++) {
        const id = fr.sight[s];
        if (id >= 0 && w[id] >= 0 && T[w[id]] === s) a++;
      }
      if (a > bn || (a === bn && q === lastO)) {
        bn = a;
        bo = q;
      }
    }
    // 中層回しの区間に入った・出た
    let sl = slices[si];
    // 向きが決まらないまま過ぎた中層回しは扱わない
    while (sl && sl.L0 < 0 && fr.t > sl.e + SLICE_PAD) sl = slices[++si];
    if (sl && sl.L0 < 0 && lastO >= 0 && fr.t >= sl.s - SLICE_PAD) {
      sl.L0 = lastO;
      sl.from = poses.length;
    }
    if (sl && sl.L0 >= 0 && fr.t > sl.e + SLICE_PAD) {
      // 真ん中の層が回ったのが見えた: センター（キューブ全体）が外の 2 層と反対に回った後の向き
      sl.curve = sl.pts.length >= 3 ? cleanCurve(sl.pts) : null;
      if (sl.curve) lastO = ORIENTATIONS.findIndex((Q) => Q.every((v, j) => v === mul(ORIENTATIONS[sl!.L0], axisTurn(sl!.axis, -sl!.q))[j]));
      sl.to = poses.length;
      si++;
      sl = slices[si];
    }
    const inSlice = !!sl && sl.L0 >= 0;
    if (!inSlice && bn >= o.minAgree && bn >= 0.6 * n) lastO = bo;
    frameO.push(lastO);
    if (lastO < 0) continue;
    const L = ORIENTATIONS[lastO];
    if (fr.t - lastT >= o.every) {
      const q = quatOf(mul(camRot(fr.R), L));
      poseFrame.set(poses.length, fr);
      poses.push([Math.round(fr.t * 10) / 10, ...q.map((v) => Math.round(v * 10000) / 10000)]);
      lastT = fr.t;
    }
    // 中層回し: 真ん中の層（格子の層 0）の角度から進み（外の 2 層がセンターに対して回った割合）
    if (inSlice && fr.turn && fr.turn.layer === 0) {
      const e = apply(ORIENTATIONS[sl!.L0], [0, 1, 2].map((k) => (k === sl!.axis ? 1 : 0)) as [number, number, number]);
      const ax = e.findIndex((v) => v !== 0);
      if (ax === fr.turn.axis) {
        // 外の 2 層はセンターに対して軸の正の向きのまわりに q（1/4 回転）回る = 真ん中の層は外に対して −q
        const full = sl!.q === 2 ? Math.PI : sl!.q === 1 ? Math.PI / 2 : -Math.PI / 2;
        const mid = e[ax] * fr.turn.angle;
        const u = sl!.q === 2 ? Math.abs(mid) / Math.PI : -mid / full;
        sl!.pts.push([Math.round(fr.t * 10) / 10, Math.round(Math.max(-0.2, Math.min(1.2, u)) * 1000) / 1000]);
      }
    }
    // 答えの手の層が回っているフレーム: 進み = 外から見た回転の角度 / 手の角度
    if (!fr.turn) continue;
    for (let i = Math.max(0, k - 1); i < Math.min(moves.length, k + 2); i++) {
      const m = moves[i];
      if (fr.t < m.start - (i === 0 ? (o.firstPad ?? o.pad ?? 30) : (o.pad ?? 30)) || fr.t > m.end + (i === moves.length - 1 ? (o.lastPad ?? o.pad ?? 30) : (o.pad ?? 30))) continue;
      const n2 = apply(L, NORMAL[moveFace(m.move)]);
      const ax = n2.findIndex((v) => v !== 0);
      const sign = n2[ax];
      if (ax !== fr.turn.axis || fr.turn.layer !== sign) continue;
      const amt = moveAmount(m.move);
      const out = sign * fr.turn.angle; // 外向きの法線のまわりの角度
      const u = amt === 2 ? Math.abs(out) / Math.PI : out / (amt === 1 ? -Math.PI / 2 : Math.PI / 2);
      const pts = curves.get(i) ?? [];
      // 1/4 回しは 45° を越えたあたりで格子が隣の 1/4 に乗り換えて角度が 90° 戻ることがあるので、ここでは丸めず unwrapTurn でつなぐ
      pts.push([Math.round(fr.t * 10) / 10, Math.round((amt === 2 ? Math.max(-0.2, Math.min(1.2, u)) : u) * 1000) / 1000]);
      curves.set(i, pts);
      if (o.facing) {
        const C = camRot(fr.R);
        const z = C[6] * n2[0] + C[7] * n2[1] + C[8] * n2[2];
        const f = faceZ.get(i) ?? [0, 0];
        faceZ.set(i, [f[0] + z, f[1] + 1]);
      }
    }
  }
  if (o.trace) {
    o.trace.frames = frames;
    o.trace.frameO = frameO;
  }
  const out: MotionTrack["curves"] = [];
  const seenSlices = slices.filter((x) => x.curve);
  const inGroup = new Set(seenSlices.flatMap((x) => [x.g.i, x.g.i + 1]));
  for (const [i, pts] of curves) {
    if (inGroup.has(i)) continue;
    const c = cleanCurve(moveAmount(moves[i].move) === 2 ? pts : unwrapTurn(pts));
    if (c) out.push({ i, pts: c });
    const z = faceZ.get(i);
    if (c && z && o.facing) o.facing.set(i, z[0] / z[1]);
  }
  // 中層回し: 2 手とも同じ進みで回し、その間の向きはセンターと一緒に回す（外の 2 層がカメラから見て止まったまま）
  for (const x of seenSlices) {
    const c = x.curve!;
    out.push({ i: x.g.i, pts: c }, { i: x.g.i + 1, pts: c });
    const ease = curveEase(c);
    const uAt = (t: number) => ease((t - c[0][0]) / Math.max(1e-6, c[c.length - 1][0] - c[0][0]));
    const full = x.q === 2 ? Math.PI : x.q === 1 ? Math.PI / 2 : -Math.PI / 2;
    const L0 = ORIENTATIONS[x.L0];
    for (let j = x.from; j < (x.to < 0 ? poses.length : x.to); j++) {
      const p = poses[j];
      const fr = poseFrame.get(j);
      if (!fr) continue;
      const q = quatOf(mul(mul(camRot(fr.R), L0), axisRot(x.axis, -uAt(p[0]) * full)));
      poses[j] = [p[0], ...q.map((v) => Math.round(v * 10000) / 10000)];
    }
  }
  if (cam && o.fill) {
    const have = new Set([...out.map((c) => c.i), ...inGroup]);
    for (let i = 0; i < moves.length; i++) {
      if (have.has(i)) continue;
      const c = fillCurve(frames, frameO, moves[i], cam, o);
      if (c) out.push({ i, pts: c });
    }
  }
  // 2 層回し: 1 つの面の手の間に、キューブ全体（格子の姿勢）がその手の軸のまわりに手と反対に回った（L ＋ x = Rw）
  const wide: WideGroup[] = seenSlices.map((x) => x.g);
  const rot = bodyRotOf(frames);
  for (let i = 0; i < moves.length; i++) {
    if (inGroup.has(i)) continue;
    const m = moves[i];
    const a = frameAt(frames, m.start - 80, true);
    if (a < 0 || frameO[a] < 0) continue;
    const D = rot(m.start - 80, m.end + 80);
    if (!D) continue;
    const { axis, q } = moveQuarters(m.move);
    if (!orientTurned(moves, i, 1, axisTurn(axis, -q))) continue;
    const e: [number, number, number] = [0, 0, 0];
    e[axis] = 1;
    const axisCam = apply(camRot(frames[a].R), apply(ORIENTATIONS[frameO[a]], e));
    if (wideTurnSeen(m.move, D, axisCam)) wide.push({ i, n: 1 });
  }
  wide.sort((a, b) => a.i - b.i);
  return { poses, curves: out.sort((a, b) => a.i - b.i), ...(wide.length ? { wide } : {}) };
}

// 答えの手 m の層だけが回っているとして、回し始め〜回し終わりの前後のフレームで層の角度を測る（fill）。1/4 回転の倍数の近くは
// 格子が同じ形で 0 と 1 を分けられないので、はっきり途中（0.1〜0.9）の所だけ点にし、cleanCurve で 0〜1 の曲線にする
const STEPS = Array.from({ length: 9 }, (_, k) => 0.1 + (0.8 * k) / 8);
function fillCurve(frames: LatticeFrame[], frameO: number[], m: { move: number; start: number; end: number }, cam: Camera, o: MotionOptions): number[][] | null {
  const amt = moveAmount(m.move);
  const pts: number[][] = [];
  for (let j = 0; j < frames.length; j++) {
    const fr = frames[j];
    if (fr.t < m.start - 60) continue;
    if (fr.t > m.end + 60) break;
    if (!fr.pose || !fr.markers?.length || frameO[j] < 0) continue;
    const n2 = apply(ORIENTATIONS[frameO[j]], NORMAL[moveFace(m.move)]);
    const axis = n2.findIndex((v) => v !== 0);
    const sign = n2[axis];
    const base = latticeCost(cam, fr.pose, null, fr.markers, []);
    // 回っていないとして全部のマーカーが合う: 回した層に途中の角度のマーカーが見えていない（測れない）
    if (base.inliers >= fr.markers.length) continue;
    const c0 = base.cost;
    // 外向きの法線のまわりの角度 = 進み × 手の角度（半回転はどちら向きでも）
    const dirs = amt === 2 ? [-Math.PI, Math.PI] : [amt === 1 ? -Math.PI / 2 : Math.PI / 2];
    let best: { u: number; cost: number; free: number } | null = null;
    for (const full of dirs)
      for (const u of STEPS) {
        const turn = { axis, layer: sign, angle: sign * u * full };
        const r = latticeCost(cam, fr.pose, turn, fr.markers, []);
        if (!best || r.cost < best.cost) best = { u, cost: r.cost, free: r.freeHits };
      }
    if (!best || best.u < 0.1 || best.u > 0.9 || !best.free) continue;
    // 姿勢と角度を一緒に合わせ直す（回していない層のマーカーで姿勢、回した層のマーカーで角度）
    const full = amt === 2 ? Math.PI : amt === 1 ? -Math.PI / 2 : Math.PI / 2;
    const r = refineLattice(cam, fr.pose, { axis, layer: sign, angle: sign * best.u * full }, fr.markers, []);
    const cost = latticeCost(cam, r.pose, r.turn, fr.markers, []);
    if (!r.turn || !cost.freeHits || !cost.bodyHits || cost.cost + o.fillGain > c0) continue;
    const u = amt === 2 ? Math.abs(r.turn.angle) / Math.PI : (sign * r.turn.angle) / full;
    if (u < 0.1 || u > 0.9) continue;
    pts.push([Math.round(fr.t * 10) / 10, Math.round(u * 1000) / 1000]);
  }
  return pts.length >= 2 ? cleanCurve(pts) : null;
}

// 1/4 回しの進みの点（時刻の順）を、格子が回し途中で隣の 1/4 に乗り換えて進みが 1 戻った所でつなぐ（45° を越えると、回っている層は
// 隣の 1/4 から −45° 回っているのと同じ形に見える）。乗り換えとみなすのは、回し途中（0.3〜0.65）から 0.2 以下に戻ったときだけ
// （回し終えた後に同じ層の次の手が始まって 0 に戻るのはつながない）。最後に −0.2〜1.2 に収める
export function unwrapTurn(pts: number[][]): number[][] {
  let add = 0;
  let prev = Number.NaN;
  const out: number[][] = [];
  for (const [t, u0] of pts) {
    let u = u0 + add;
    if (prev >= 0.3 && prev <= 0.65 && prev - u > 0.3 && u <= 0.2 && add === 0) {
      add = 1;
      u += 1;
    }
    prev = u;
    out.push([t, Math.round(Math.max(-0.2, Math.min(1.2, u)) * 1000) / 1000]);
  }
  return out;
}

// 1 手の進みの点を、0 で始まり 1 で終わる、時刻とともに減らない曲線にする（見えた通りの 3D 再生でそのまま使う）。
// - いちばん回った所（山）より後は捨てる（同じ層の次の手・回し終えた後の読みが続いて付く）。山の手前で最後に 0.05 以下だった所から
// - 途中の小さな戻り（読みの揺れ）はそれまでの最大で埋める
// - 回し始め・回し終わりの所が写っていなければ、端の 2 点の傾きで 0・1 まで延ばす（60ms まで。延ばせなければ 1 フレームあけて置く）
// 使えない（3 点未満・山が 0.5 未満）なら null
export function cleanCurve(raw: number[][]): number[][] | null {
  const pts = [...raw].sort((a, b) => a[0] - b[0]);
  let top = 0;
  for (let j = 1; j < pts.length; j++) if (pts[j][1] > pts[top][1]) top = j;
  if (pts[top][1] < 0.5) return null;
  let from = 0;
  for (let j = top; j >= 0; j--)
    if (pts[j][1] <= 0.05) {
      from = j;
      break;
    }
  const kept = pts.slice(from, top + 1).map((p) => [p[0], Math.min(1, Math.max(0, p[1]))]);
  if (kept.length < 3) return null;
  for (let j = 1; j < kept.length; j++) kept[j][1] = Math.max(kept[j][1], kept[j - 1][1]);
  const r = (v: number) => Math.round(v * 10) / 10;
  const a = kept[0];
  if (a[1] > 0.02) {
    const b = kept[1];
    const slope = b[0] > a[0] ? (b[1] - a[1]) / (b[0] - a[0]) : 0;
    const back = slope > 0 ? Math.min(60, a[1] / slope) : 4;
    kept.unshift([r(a[0] - Math.max(4, back)), 0]);
  } else kept[0][1] = 0;
  const z = kept[kept.length - 1];
  if (z[1] < 0.98) {
    const y = kept[kept.length - 2];
    const slope = z[0] > y[0] ? (z[1] - y[1]) / (z[0] - y[0]) : 0;
    const ahead = slope > 0 ? Math.min(60, (1 - z[1]) / slope) : 4;
    kept.push([r(z[0] + Math.max(4, ahead)), 1]);
  } else z[1] = 1;
  return kept;
}

// 曲線 pts（cleanCurve の形）の、回し始めからの割合 tau（0〜1）での進み（リザルト画面の 3D の回し方）
export function curveEase(pts: number[][]): (tau: number) => number {
  const t0 = pts[0][0];
  const span = Math.max(1e-6, pts[pts.length - 1][0] - t0);
  return (tau) => {
    if (tau <= 0) return 0;
    if (tau >= 1) return 1;
    const t = t0 + tau * span;
    let j = 1;
    while (j < pts.length - 1 && pts[j][0] < t) j++;
    const a = pts[j - 1];
    const b = pts[j];
    const k = b[0] > a[0] ? (t - a[0]) / (b[0] - a[0]) : 1;
    return a[1] + (b[1] - a[1]) * Math.min(1, Math.max(0, k));
  };
}
