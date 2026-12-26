// 手の正確な開始・終了時刻をフレームの記録から求める。
//
// 観測（色の並びが変わったこと）は回転の途中（約45°）で起きるので、そのままでは開始は遅く、終了は早く出る。
// ここでは回した層のステッカーだけを見て、
//   開始 = その層が止まっていた最後のフレームと、次のフレームの中間
//   終了 = 回転後に再び止まった最初のフレームと、その前のフレームの中間
// とする（誤差はフレーム間隔の半分程度）。「止まっている」= 層のセルがすべて読めて、セル内の色のばらつきが小さい
// （回転中はサンプル点がステッカーの隙間にかかり、ばらつきが急に大きくなる）。手で隠れたセルは使わない。
import { dot3 as dot } from "../lib/util";
import { NORMAL, VIEW, faceletGeometry, moveFace } from "../cube/model";
import type { Lab } from "../vision/color";
import type { DecodedMove } from "./types";

export interface LoggedFace {
  slot: number;
  labs: Lab[];
  valid: boolean[];
  spread?: number[];
  masked?: boolean[]; // 手で隠れている（判定に使わない）
  shift?: ([number, number] | null)[]; // 読んだマーカーの本体の格子からのずれ（マスの間隔 = 1。src/vision/arucoFrame.ts の cellShifts）
  ids?: number[]; // 読んだステッカー（-1 = 読めない）
  spin?: number; // 面の格子の画像の中の向き（度、−45〜45。90° ごとの区別はない。src/vision/pipeline.ts の gridSpin）
}

export interface LoggedFrame {
  t: number;
  faces: LoggedFace[];
}

export interface TimingOptions {
  restSpread: number; // これ以下のばらつきなら止まっている
  onsetDelta: number; // 静止時からこれ以上色が変わったら動き出した
  searchMs: number; // 観測の前後をどこまで探すか
  endAfterMs: number; // 回し終わりの前の動きは、観測からこれだけ後までに見え始めたものだけ使う
  // 動き出しを探すのは、前の見え方が最後に確認できた時刻（t0）からこれだけ前まで。層が回り始めても 20〜30° までは
  // 前の見え方のままなので、本当の開始は t0 の少し前にある（それより前の変化は指の動きなど）
  onsetWindowMs: number;
  shiftDelta: number; // 読んだマーカーの本体の格子からのずれ（LoggedFace.shift）がこれ以上変わったら動いた（マスの間隔 = 1）
  refs?: Lab[]; // キューブの 6 色。分かっていれば、どの色からも遠いセル（指・手）を判定に使わない
  // 案 A（既定オフ）: カメラを向いた面（正面のスロット）を回す手は、層の側面が周りの面の縁にしか写らない。その面のマーカーが止まって読めた
  // フレームと、動いている（格子の向きが変わった・ぶれて読めない）フレームの境で、側面から決まらなかった回し始め・回し終わりを決める
  // （faceTurnTiming。docs/history.md の「タイムの端」）
  faceTurn?: boolean;
  faceReads?: number; // 止まっているとみなす、面のマーカーが直接読めたマスの数（既定 5）
  faceSpinDeg?: number; // 1 フレーム（17ms）で格子の向きがこれ以上変われば動いている（既定 4°）
  faceGapMs?: number; // 止まったフレームと動いているフレームの間がこれより長ければ決めない（既定 50ms）
  faceCreepDeg?: number; // 回り始め・回り終わりの、ゆっくり回っているとみなす 1 フレーム（17ms）の向きの変化（既定 1.2°）
  faceTurnMs?: number; // 動き出しから回した後の並びで読めるまでがこれより長ければ決めない（既定 90° 200ms・180° 320ms）
  // 案 A2（faceTurn と一緒に）: 側面から決まった回し始めより、回す面が止まって回す前の並びで読めた所が後なら、面の方を使う（側面のマスは
  // キューブ全体を動かしただけでも動く: 実機 202148 で回し始めを 217ms 早く確定していた）
  faceTurnLater?: boolean;
}

// onsetWindowMs: ArUco の面の色は代表色なので、層が回り始めても ID が読めている（格子に追従する・ID なし追跡と色で補う）間は前の見え方の
// ままで、t0 が回し終わり近くになる。回転の長さ（遅い手で 300ms ほど）より長く遡る（止まっていたフレームを見つけたらそこで止める）
export const DEFAULT_TIMING: TimingOptions = { restSpread: 22, onsetDelta: 9, searchMs: 450, endAfterMs: 200, onsetWindowMs: 350, shiftDelta: 0.18 };
// 精密解析の手の時刻（controller.engineOptions → EngineOptions.timing）: カメラを向いた面の手は面そのものの回り方でも決める（案 A2）。
// ライブは使わない（開始の判定・3D で層を回して見せるのは MoveTiming.moved を見るが、ライブでは測っていない）。docs/history.md の「タイムの端」
export const REFINE_TIMING: Partial<TimingOptions> = { faceTurn: true, faceTurnLater: true };

type Shift = [number, number] | null | undefined;
// 比べるフレームが離れている（精密解析の軽い検査で間を飛ばした）ほど、キューブ全体の動きで見え方が変わり、格子からのずれも揺れる
// （奥の斜めの面で 200ms 離れると 0.13 ほど）。離れた分だけ動いたとみなすずれを大きくする
// 逆に、フレームの間が 33ms より短い（60fps 以上）ときは、回している層も 1 フレームでは少ししか動かない（90° を 170ms で回して
// 60fps なら外側のマスで 0.16〜0.24）ので、間に比例して小さくする（1/4 まで。120fps の合成動画でタイムの誤差 −21 → −12ms）。ぶれたマーカーも読める検出（src/aruco/quadDetect.ts）
// では、回している途中の隣り合う 2 枚を「止まっている」とみて回し終わりが 60ms 早く出ていた
function shiftLimit(gapMs: number, opts: TimingOptions): number {
  const fast = gapMs > 0 ? Math.min(1, Math.max(0.25, gapMs / 33)) : 1;
  return opts.shiftDelta * fast * (1 + Math.max(0, gapMs - 50) / 150);
}
// マーカーが動いた: 隣のフレーム（基準）で読めていたマーカーが読めない、またはずれが shiftDelta 以上変わった
function shiftMoved(a: Shift, ref: Shift, opts: TimingOptions, gapMs: number): boolean {
  if (!ref) return false;
  if (!a) return true;
  return Math.hypot(a[0] - ref[0], a[1] - ref[1]) >= shiftLimit(gapMs, opts);
}


// キューブの色らしいか（指や手が乗ったセルは、どの色からも遠い）
export function cubeLike(lab: Lab, refs?: Lab[]): boolean {
  if (!refs) return true;
  let best = Infinity;
  for (const r of refs) best = Math.min(best, Math.hypot((lab[0] - r[0]) / 2, lab[1] - r[1], lab[2] - r[2]));
  return best < 30;
}

// 姿勢 o のとき、カメラの面 slot のセル cell が、面 face そのもののステッカーか（その面を回すと面ごと回る）
export function cellOnFace(o: number, slot: number, cell: number, face: number): boolean {
  return dot(faceletGeometry(VIEW[(o * 6 + slot) * 9 + cell]).normal, NORMAL[face]) === 1;
}

// 姿勢 o のとき、カメラの面 slot のセル cell が、キューブ固定の面 face の層の「側面」のステッカーか。
// 回している面そのもののステッカーは面ごと回るだけで、格子の検出が追従してしまい動きが見えないので使わない
const inLayer = new Map<number, boolean>();
export function cellInLayer(o: number, slot: number, cell: number, face: number): boolean {
  const key = ((o * 6 + slot) * 9 + cell) * 6 + face;
  let v = inLayer.get(key);
  if (v === undefined) {
    const { pos, normal } = faceletGeometry(VIEW[(o * 6 + slot) * 9 + cell]);
    v = dot(pos, NORMAL[face]) === 1 && dot(normal, NORMAL[face]) !== 1;
    inLayer.set(key, v);
  }
  return v;
}

const labDist = (a: Lab, b: Lab) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

// セルが止まっているか: 隣のフレーム（near）と色もセル内のばらつきもほぼ同じ。隣と比べられなければ、ばらつきが小さいこと。
// 映り込みでばらつきが常に大きいセルも、隣と同じなら止まっている。回り始めの 1 フレームは色の動きが小さくても
// ばらつきが大きく変わる（サンプル点が隙間や隣のステッカーにかかる）ので、それも動きとみなす
// マーカーのずれがある（ArUco の）フレームでは、マーカーで決める: 両方で読めて動いていなければ止まっている、動いたなら動いている、
// 片方だけで読めたら「見失った」（回している途中のぶれ・小さいマーカーの読み落とし）、どちらでも読めなければ分からない（null）。
// マーカーが読めないマスの色は色で補った・ID なし追跡で引き継いだもので、回している途中でも前の色のままなので、止まっている証拠に
// ならない（回し終わりが早く出ていた）
const STILL = 1;
const MOVED = 0;
const LOST = -1;
function cellState(f: LoggedFace, cell: number, near: LoggedFace | undefined, opts: TimingOptions, gapMs = 0): number | null {
  if (f.shift) {
    // 隣のフレームと比べられなければ分からない（回している途中に 1 枚だけ読めたマーカーを、止まっていると取り違えないように）
    if (!near || !near.shift || near.masked?.[cell]) return null;
    const a = f.shift[cell];
    const b = near.shift[cell];
    if (!a && !b) return null;
    if (!a || !b) return LOST;
    // 両方でマーカーが読めたら位置のずれだけで決める（回している途中の層の印 spread は使わない: 指が離れた直後のマーカーの位置の
    // ずれで、回していない列を層として分けることがあり、回し始めが 1〜2 フレーム早く出ていた）
    return Math.hypot(a[0] - b[0], a[1] - b[1]) < shiftLimit(gapMs, opts) ? STILL : MOVED;
  }
  if (!f.valid[cell]) return MOVED;
  const s = f.spread?.[cell] ?? 0;
  if (!near || !near.valid[cell] || near.masked?.[cell]) return s <= opts.restSpread ? STILL : MOVED;
  return labDist(f.labs[cell], near.labs[cell]) <= opts.onsetDelta && Math.abs(s - (near.spread?.[cell] ?? 0)) <= opts.restSpread / 2 ? STILL : MOVED;
}

// 層のセルのうち、見えている数と止まっている数（見えていなければ null）。near は比べる隣のフレーム（前か後）
function layerStill(frame: LoggedFrame, orient: number, face: number, opts: TimingOptions, near?: LoggedFrame): { seen: number; still: number; moved: number; lost: number } | null {
  let seen = 0;
  let still = 0;
  let moved = 0;
  let lost = 0;
  for (const f of frame.faces) {
    const n = near?.faces.find((x) => x.slot === f.slot);
    for (let cell = 0; cell < 9; cell++) {
      if (!cellInLayer(orient, f.slot, cell, face)) continue;
      if (f.masked?.[cell]) continue;
      // 指が乗っている（キューブの色でない）セルは、止まっているかどうかの判断に使わない
      if (f.valid[cell] && !cubeLike(f.labs[cell], opts.refs)) continue;
      const s = cellState(f, cell, n, opts, near ? Math.abs(frame.t - near.t) : 0);
      if (s === null) continue;
      seen++;
      if (s === STILL) still++;
      else if (s === MOVED) moved++;
      else lost++;
    }
  }
  return seen ? { seen, still, moved, lost } : null;
}

// true: 層が止まっている / false: 動いている / null: 層が見えていない
export function layerAtRest(frame: LoggedFrame, orient: number, face: number, opts: TimingOptions = DEFAULT_TIMING, near?: LoggedFrame): boolean | null {
  // 指先の縁や反射が1枚にかかり続けても判定できるよう、層のセルの 3/4 以上が止まっていれば止まっているとみなす
  // マーカーを見失ったマスは動いた証拠としては弱い（小さいマーカーは止まっていても読み落とす）: 動いたマスがなく、見失ったのが
  // 半分までなら止まっている。回している層は、読めたマーカーが動くか、ぶれて全部読めなくなる
  const r = layerStill(frame, orient, face, opts, near);
  if (!r) return null;
  return r.still >= Math.ceil(r.seen * 0.75) || (r.moved === 0 && r.still > 0 && r.lost * 2 <= r.seen);
}

function indexAtOrBefore(frames: LoggedFrame[], t: number): number {
  let lo = 0;
  let hi = frames.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (frames[mid].t <= t) {
      ans = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return ans;
}

export interface MoveTiming {
  start: number;
  end: number;
  exact: boolean; // 開始を、層が見えていてフレームから決められた
  endExact: boolean; // 終了を、層が止まって見えたフレームから決められた（見えていなければ観測の時刻のまま）
  moved: boolean; // 層が動き出したフレームを見つけた（exact でも、静止の終わりしか分からないことがある）
}

// タイムの端の手の時刻（「どの手か」と「いつか」を分ける）: 端の手が inferred（手順を 1 つに決められない）でも、その手の層が動き出して
// 止まったのがフレームから分かれば、時刻は確か。開始は動き出しと回し始め（moved・exact）、終わりは動き出しと回し終わり（moved・endExact）。
// 層を見るのは決めた手の面: 回す量の違い（U と U2）なら層の時刻は同じ。別の面の手だった（U2 と D2 の取り違え）なら、その層は動かず
// moved にならないので確かにはならない。timing: 手の時刻（moveTiming か、覚えておく engine.timing）
export function edgeTiming(m: DecodedMove, side: "start" | "end", timing: (m: DecodedMove) => MoveTiming | null): { tm: MoveTiming | null; sure: boolean } {
  const tm = timing(m.inferred ? { ...m, inferred: false } : m);
  return { tm, sure: !!tm && tm.moved && (side === "start" ? tm.exact : tm.endExact) };
}

// 1 手で層が動いて見える長さの上限
const turnMs = (m: DecodedMove, opts: TimingOptions) => opts.faceTurnMs ?? (m.move % 3 === 1 ? 320 : 200);

export function moveTiming(frames: LoggedFrame[], m: DecodedMove, opts: TimingOptions = DEFAULT_TIMING): MoveTiming {
  const t0 = m.t0 ?? m.t;
  const fallback = { start: t0, end: m.t, exact: false, endExact: false, moved: false };
  if (!frames.length || m.inferred) return fallback;
  const face = moveFace(m.move);
  // 開始: t0 から遡って、層が止まっていた最後のフレーム
  let i = indexAtOrBefore(frames, t0);
  if (i < 0) return fallback;
  let restIdx = -1;
  // 回した後のステッカー（観測の時刻から少しの間に読めたもの）。t0 が回し終わりより後のこともあるので、層の側面のマスに
  // 回した後と同じステッカーが見えている「止まっている」フレームは回し終わった後のもので、回し始めの前の静止ではない
  const post = new Map<string, number>();
  for (let k = Math.max(0, indexAtOrBefore(frames, m.t)); k < frames.length && frames[k].t <= m.t + 100; k++)
    for (const f of frames[k].faces)
      f.ids?.forEach((id, cell) => {
        const key = `${f.slot}:${cell}`;
        // 格子からずれて読めたマーカーは、まだ回っている途中のもの（回す前のステッカーがぶれて読めた）なので使わない: 観測が回している
        // 途中に出ると、回す前の静止まで「回し終わった後」とみて、回し始めを決められなかった
        const sh = f.shift?.[cell];
        if (f.shift && (!sh || Math.hypot(sh[0], sh[1]) >= opts.shiftDelta / 2)) return; // マーカーが読めていないマスの ID は前のフレームから引き継いだもの
        if (id >= 0 && !post.has(key) && cellInLayer(m.orient, f.slot, cell, face)) post.set(key, id);
      });
  const afterMove = (k: number) => {
    let same = 0;
    let diff = 0;
    for (const f of frames[k].faces)
      f.ids?.forEach((id, cell) => {
        const p = post.get(`${f.slot}:${cell}`);
        if (id < 0 || p === undefined) return;
        if (id === p) same++;
        else diff++;
      });
    return same > diff;
  };
  for (let k = i; k >= 0 && frames[k].t >= t0 - opts.onsetWindowMs; k--) {
    const r = layerAtRest(frames[k], m.orient, face, opts, frames[k - 1]);
    if (r === true && afterMove(k)) continue;
    if (r === true) {
      restIdx = k;
      break;
    }
  }
  let start = t0;
  let exact = false;
  let moved = false;
  if (restIdx >= 0) {
    // 動き出し: 静止していたフレームを基準に、層のセル（その時点で止まっていたもの）のどれかが
    // 変わり始めた最初のフレーム。少しの回転でもサンプルの色が動くので、ばらつきより早く分かる
    const base = frames[restIdx];
    const ref = new Map<string, { lab: Lab; spread: number; shift: Shift }>();
    for (const f of base.faces) {
      const n = frames[restIdx - 1]?.faces.find((x) => x.slot === f.slot);
      for (let cell = 0; cell < 9; cell++) {
        if (!cellInLayer(m.orient, f.slot, cell, face) || f.masked?.[cell]) continue;
        if (cellState(f, cell, n, opts, frames[restIdx - 1] ? base.t - frames[restIdx - 1].t : 0) !== STILL || !cubeLike(f.labs[cell], opts.refs)) continue;
        ref.set(`${f.slot}:${cell}`, { lab: f.labs[cell], spread: f.spread?.[cell] ?? 0, shift: f.shift?.[cell] });
      }
    }
    // 指がセルの上を横切っただけで「動き出した」としないよう、層のセルが 2 つ以上（基準が 1 つなら 1 つ）
    // 変わり、次に比べられるフレームでも変わったままのときだけ動き出しとする。
    // 変わった = 読めない・色が動いた・ばらつきが静止時から大きく変わった（映り込みのあるセルは静止時から大きい）
    const need = ref.size >= 2 ? 2 : 1;
    const changedAt = (k: number): { changed: number; compared: number; read: number } | null => {
      let changed = 0;
      let compared = 0;
      let read = 0;
      for (const f of frames[k].faces)
        for (let cell = 0; cell < 9; cell++) {
          const r = ref.get(`${f.slot}:${cell}`);
          if (!r || f.masked?.[cell]) continue;
          compared++;
          if (f.shift ? f.shift[cell] : f.valid[cell]) read++;
          const s = f.spread?.[cell] ?? 0;
          // マーカーの位置のずれが両方で分かるマスは、ずれで決める（cellState と同じ）
          const byShift = !!f.shift?.[cell] && !!r.shift;
          const spreadMoved = !byShift && (s > Math.max(opts.restSpread, r.spread + opts.restSpread / 2) || s < r.spread - opts.restSpread / 2);
          if (!f.valid[cell] || spreadMoved || shiftMoved(f.shift?.[cell], r.shift, opts, frames[k].t - base.t) || labDist(f.labs[cell], r.lab) > opts.onsetDelta) changed++;
        }
      return compared ? { changed, compared, read } : null;
    };
    // n 個以上（比べられたマスが n より少なければその全部）変わったか。比べられなければ null（指で隠れたマスは比べない）
    const enough = (k: number, n: number): boolean | null => {
      const c = changedAt(k);
      return c ? c.changed >= Math.min(n, c.compared) : null;
    };
    let onset = -1;
    for (let k = restIdx + 1; k < frames.length && frames[k].t <= m.t; k++) {
      if (!enough(k, need)) continue;
      // 次に層が見えるフレーム（指で隠れたフレームは飛ばす）
      let next: boolean | null = null;
      for (let j = k + 1; j < frames.length && frames[j].t <= m.t + opts.searchMs && next === null; j++) next = enough(j, need);
      if (next === false) continue;
      onset = k;
      break;
    }
    // 止まっていた最後のフレームの後、1 手より長く層のマーカーが 1 枚も読めなければ、指で隠れただけかもしれず、いつ動いたかは分からない
    let again = restIdx + 1;
    while (again < frames.length && frames[again].t <= m.t && !changedAt(again)?.read) again++;
    const hidden = again < frames.length && frames[again].t - base.t > turnMs(m, opts);
    if (onset > 0 && !hidden) {
      // 回り始めの 1〜2 フレームは、変わるセルが 1 つだけのことがある（少し回っただけ）。確かめた動き出しから、
      // 層が見えるフレームを 2 つまで遡り、1 つでも変わっていればそこを動き出しとする。マーカーの位置で見るときは、層は
      // 一緒に動くので動き出しと同じ数（遠い・斜めの面のマーカーは 1 つだけなら止まっていても揺れる）
      const backNeed = frames[onset].faces.some((f) => f.shift) ? need : 1;
      let prev = onset - 1;
      for (let steps = 0; steps < 2; ) {
        while (prev > restIdx && changedAt(prev) === null) prev--;
        if (prev <= restIdx || !enough(prev, backNeed)) break;
        onset = prev--;
        steps++;
      }
      // 動き出しは、最後に変わっていなかった（層が見えた）フレームと、動き出しのフレームの間
      start = (frames[Math.max(prev, restIdx)].t + frames[onset].t) / 2;
      exact = true;
      moved = true;
    } else if (restIdx + 1 < frames.length && !hidden) {
      start = (frames[restIdx].t + frames[restIdx + 1].t) / 2;
      exact = true;
    }
  }
  // 終了: 動き出した後、再び止まった最初のフレーム（観測時刻の少し後まで探す）。回転の後半は観測の後も続くが、
  // 観測から endAfterMs を過ぎてから動き始めたように見えるのは指などなので使わない。回転の間ずっと層が隠れていたら、
  // 観測の時刻と、その後はじめて止まって見えたフレームの中間（離れすぎていれば観測の時刻のまま）
  let end = m.t;
  let endExact = false;
  i = restIdx >= 0 ? restIdx + 1 : Math.max(0, indexAtOrBefore(frames, t0));
  let lastMoving = -1;
  const restAt = (k: number) => layerAtRest(frames[k], m.orient, face, opts, frames[k + 1]);
  // 見えている 1 枚だけで止まって見えたフレーム（回転途中にたまたま一様だった）は、次に層が見えるフレームでも
  // 止まっていれば止まったとする。2 枚以上で止まって見えたら、その後に指が動いても止まったまま
  const confirmed = (k: number) => {
    if ((layerStill(frames[k], m.orient, face, opts, frames[k + 1])?.seen ?? 0) >= 2) return true;
    for (let j = k + 1; j < frames.length && frames[j].t <= m.t + opts.searchMs + 100; j++) {
      const r = restAt(j);
      if (r !== null) return r;
    }
    return true;
  };
  for (let k = i; k < frames.length && frames[k].t <= m.t + opts.searchMs; k++) {
    const r = restAt(k);
    if (r === false) {
      if (lastMoving >= 0 || frames[k].t <= m.t + opts.endAfterMs) lastMoving = k;
    } else if (r === true && !confirmed(k)) {
      if (lastMoving >= 0) lastMoving = k;
    } else if (r === true && lastMoving >= 0 && frames[k].t >= start) {
      end = (frames[lastMoving].t + frames[k].t) / 2;
      endExact = true;
      break;
    } else if (r === true && lastMoving < 0 && frames[k].t >= m.t) {
      if (frames[k].t - m.t <= opts.endAfterMs) {
        end = (m.t + frames[k].t) / 2;
        endExact = true;
      }
      break;
    }
  }
  // 案 A: 側面から決まらなかった端を、回す面そのもので（カメラを向いた面）
  if (opts.faceTurn && (!moved || !endExact || opts.faceTurnLater)) {
    const ft = faceTurnTiming(frames, m, opts);
    if (ft.start !== null && (!moved || (opts.faceTurnLater && ft.start > start))) {
      start = ft.start;
      exact = true;
      moved = true;
    }
    if (!endExact && ft.end !== null && ft.end >= start) {
      end = ft.end;
      endExact = true;
      moved = true;
    }
  }
  return { start, end: Math.max(start, end), exact, endExact, moved };
}

// 案 A: カメラを向いた面を回す手の回し始め・回し終わり（決まらなければ null）。回す面が正面（スロット 2）に見えているフレームだけを見る。
//   読める = その面のマーカーが faceReads 枚以上直接読めた（格子の向き spin が当てになる）
//   はっきり動いている = 面が組めない（ぶれ）・面のマーカーがほとんど読めず指でもない・格子の向きが前の読めたフレームから faceSpinDeg 以上変わった
//   分からない = 正面が別の面・指で隠れた（ここを挟んだら決めない）
// 回り始め・回り終わりはゆっくりなので（1 フレーム 2〜4°）、はっきり動いているフレームから、同じ向きに faceCreepDeg 以上ずつ回っている
// 読めるフレームを遡った（進んだ）所を境にする。キューブ全体のゆっくりした傾き（1 フレーム 0.5° ほど）は境にしない。
// 回し始め = 回す前の並び（面の ID が観測の t0 以前に近い）で止まっていた最後のフレームと次のフレームの間。回し終わり = 回した後の並び
// （t 以後に近い）で止まった最初のフレームと前のフレームの間
export function faceTurnTiming(frames: LoggedFrame[], m: DecodedMove, opts: TimingOptions = DEFAULT_TIMING): { start: number | null; end: number | null } {
  const none = { start: null, end: null };
  const face = moveFace(m.move);
  if (!frames.length || m.inferred || !cellOnFace(m.orient, 2, 4, face)) return none;
  const t0 = m.t0 ?? m.t;
  const center = face * 9 + 4;
  const R = opts.faceReads ?? 5;
  const SPIN = opts.faceSpinDeg ?? 4;
  const CREEP = opts.faceCreepDeg ?? 1.2;
  const GAP = opts.faceGapMs ?? 50;
  // 1 つの手で面が動いて見える長さの上限。画質が低いと止まった面もマーカーが読めず「はっきり動いている」に見えるので、前にキューブ全体を
  // 傾けた所から本当の回し始めまでがつながって見える（IMG_5047 の 1.5Mbps: 動き出しから回した後の並びまで 260ms 以上）
  const TURN = turnMs(m, opts);
  const from = Math.max(0, indexAtOrBefore(frames, t0 - opts.onsetWindowMs));
  let to = from;
  while (to + 1 < frames.length && frames[to + 1].t <= m.t + opts.searchMs) to++;
  // 回す面（正面に見えていて、センターがこの面か、センターが読めない）
  const turning = (k: number): LoggedFace | null => {
    const f = frames[k].faces.find((x) => x.slot === 2);
    if (!f) return null;
    const c = f.ids?.[4] ?? -1;
    return c === center || c < 0 ? f : null;
  };
  const reads = (f: LoggedFace) => (f.shift ? f.shift.filter(Boolean).length : 0);
  const readable = (k: number) => {
    const f = turning(k);
    return f && f.spin !== undefined && reads(f) >= R ? f : null;
  };
  // 向きの差（−45〜45°。90° ごとの区別はないので、その範囲に折る）
  const step = (a: number, b: number) => {
    let d = (((b - a) % 90) + 90) % 90;
    if (d > 45) d -= 90;
    return d;
  };
  const per = (k: number, j: number) => Math.max(1, Math.abs(frames[k].t - frames[j].t) / 17);
  // フレーム k の様子: 1 = 読める、0 = はっきり動いている（ぶれ）、-1 = 分からない
  const state = (k: number): number => {
    if (!frames[k].faces.length) return 0;
    const f = turning(k);
    if (!f) return -1;
    if (f.spin !== undefined && reads(f) >= R) return 1;
    return f.masked?.some(Boolean) ? -1 : 0;
  };
  // 読めるフレーム k と前の読めるフレーム j（40ms 以内）の向きの変わり方（1 フレームあたり）。比べられなければ null
  const rate = (j: number, k: number): number | null => {
    if (j < 0 || state(j) !== 1 || state(k) !== 1 || frames[k].t - frames[j].t > 40) return null;
    return step(readable(j)!.spin!, readable(k)!.spin!) / per(k, j);
  };
  const moving = (k: number) => {
    const s = state(k);
    if (s === 0) return true;
    const r = s === 1 ? rate(k - 1, k) : null;
    return r !== null && Math.abs(r) >= SPIN;
  };
  // 回す前・後の並び: t0 以前・t 以後でいちばん近い、回す面が読めたフレームの ID
  let pre: number[] | null = null;
  let post: number[] | null = null;
  for (let k = from; k <= to; k++) {
    const f = readable(k);
    if (!f?.ids) continue;
    if (frames[k].t <= t0) pre = f.ids;
    else if (frames[k].t >= m.t && !post) post = f.ids;
  }
  const near = (k: number): "pre" | "post" | null => {
    const ids = turning(k)?.ids;
    if (!ids) return null;
    let a = 0;
    let b = 0;
    for (let c = 0; c < 9; c++) {
      if (c === 4 || ids[c] < 0) continue;
      if (pre && ids[c] === pre[c]) a++;
      if (post && ids[c] === post[c]) b++;
    }
    return a > b ? "pre" : b > a ? "post" : null;
  };
  // 回し始めを探す所: 回した後の並びで止まって読めた最初のフレーム P より前で、回す前の並びで止まって読めた最後のフレーム（seenPre）の
  // 後の、はっきり動いている最初のフレーム M。回す前の並びのままキューブ全体を傾けた（画像の中で回した）動きは、その後にまた止まるので
  // M にならない（IMG_5047: 回し始めの 300ms 前に全体が 12° 傾いて止まり、それを回し始めにしていた）。M と P の間の分からないフレーム
  // （速く回している間はマーカーが読めず指と区別できない）は構わない: 境（止まっていた最後のフレームと動き出し）は読めるフレームで決める
  let P = -1;
  for (let k = from; k <= to && P < 0; k++) if (state(k) === 1 && near(k) === "post" && !moving(k)) P = k;
  let seenPre = -1;
  for (let k = from; k < P; k++) if (state(k) === 1 && near(k) === "pre" && !moving(k)) seenPre = k;
  let M = -1;
  for (let k = seenPre + 1; seenPre >= 0 && k < P && M < 0; k++) if (moving(k)) M = k;
  // ゆっくり回っている（読めるフレームで、前の読めるフレームから同じ向きに CREEP 以上）
  let dir = 0;
  const creeping = (j: number, k: number) => {
    const r = rate(j, k);
    if (r === null || Math.abs(r) < CREEP || (dir && Math.sign(r) !== dir)) return false;
    dir = Math.sign(r);
    return true;
  };
  let start: number | null = null;
  if (M > 0) {
    if (state(M) === 1) dir = Math.sign(rate(M - 1, M) ?? 0);
    // M から、ゆっくり回っている読めるフレームを遡る。first = 動き出した最初のフレーム
    let first = M;
    while (first - 1 > from && creeping(first - 2, first - 1)) first--;
    // その前のフレームが回す前の並びで止まっていた（前の読めるフレームと向きがほぼ同じ）ときだけ。指で隠れたフレームで遡りが止まったら決めない
    const prev = first - 1;
    const still = prev > 0 ? rate(prev - 1, prev) : null;
    if (prev >= 0 && near(prev) === "pre" && still !== null && Math.abs(still) < CREEP && frames[first].t - frames[prev].t <= GAP && frames[P].t - frames[first].t <= TURN)
      start = (frames[prev].t + frames[first].t) / 2;
  }
  // 回し終わり: 回し始め（決まらなければ t0）より後で、回した後の並びで読めた最初のフレーム k の前がはっきり動いていて、k から同じ向きに
  // ゆっくり回っている間を進んだ所（rest = 次の読めるフレームと向きが CREEP 未満しか違わない最初のフレーム）
  let end: number | null = null;
  for (let k = Math.max(from + 1, indexAtOrBefore(frames, start ?? t0) + 1); k <= to; k++) {
    if (state(k) === -1) break;
    if (state(k) !== 1 || near(k) !== "post" || !moving(k - 1)) continue;
    // 動いて見えた間の始め（その前の止まって読めたフレームの次）から k までが長すぎれば決めない
    let j = k - 1;
    while (j > from && !(state(j) === 1 && !moving(j))) j--;
    if (frames[k].t - frames[j + 1].t > TURN) break;
    let rest = k;
    while (rest + 1 < frames.length && creeping(rest, rest + 1)) rest++;
    const r = rest + 1 < frames.length ? rate(rest, rest + 1) : null;
    if (r !== null && Math.abs(r) < CREEP && frames[rest].t - frames[rest - 1].t <= GAP) end = (frames[rest - 1].t + frames[rest].t) / 2;
    break;
  }
  return { start, end: start !== null && end !== null && end < start ? null : end };
}
