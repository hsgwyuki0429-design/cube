// 2 層回し（Rw など）と中層回し（M など）を 1 手として見分ける（佑樹さん 12/18: 1 手で表示し、3D も 2 層まとめて回す）。
// センターを動かさない状態の表し方では、Rw は「反対の面 L ＋ キューブ全体を x」、M' は「R' L ＋ キューブ全体を x」になる（センターが
// 回った分だけ向きが変わる）。答えの手ごとの向き（RefinedMove.orient）は持ち替えをまとめて別の手に付けることがあるので使わず、
// キューブ当てはめが見た動きで決める（src/track/shape/latticeMotion.ts）: 中層回しは同時に回した反対の面の 2 手の間に真ん中の層が回った、
// 2 層回しは 1 つの面の手の間にキューブ全体が反対に回った。状態と手の列はそのまま（表示と 3D の回し方・手数だけ）
import { FACES, FACE_TURN, type Mat3, IDENTITY, NORMAL, OPPOSITE, moveAmount, moveFace, moveIndex, mul } from "./model";

export interface WideGroup {
  i: number; // 組の最初の手の番号
  n: 1 | 2; // 組の手の数（2 層回しは 1、中層回しは 2）
}

// 手の層が軸の正の向きのまわりに右手で回る 1/4 回転の数（1〜3）と軸
export function moveQuarters(move: number): { axis: number; q: number } {
  const n = NORMAL[moveFace(move)];
  const axis = n.findIndex((v) => v !== 0);
  // 時計回り（外から見て）= 外向きの法線のまわりに −1
  return { axis, q: (((-n[axis] * moveAmount(move)) % 4) + 4) % 4 };
}

const POS_FACE = [1, 0, 2]; // 軸の正の向きの面（R・U・F）
function power(m: Mat3, k: number): Mat3 {
  let out = IDENTITY;
  for (let i = 0; i < k; i++) out = mul(m, out);
  return out;
}
// キューブ全体を軸の正の向きのまわりに k（1/4 回転の数）回す変換（キューブ固定の座標）
export function axisTurn(axis: number, k: number): Mat3 {
  // FACE_TURN は正の向きの面を外から見て時計回り = 正の向きのまわりに −1
  return power(FACE_TURN[POS_FACE[axis]], (((-k) % 4) + 4) % 4);
}

// 中層回しの候補: 同じ軸の反対の面を同じ向きに（R' L）同時に回した 2 手（overlapMs まで離れていてもよい）
export function slicePair(a: { move: number; start: number; end: number }, b: { move: number; start: number; end: number }, overlapMs = 60): boolean {
  if (moveFace(b.move) !== OPPOSITE[moveFace(a.move)]) return false;
  if (moveQuarters(a.move).q !== moveQuarters(b.move).q) return false;
  return b.start < a.end + overlapMs && a.start < b.end + overlapMs;
}

// 回転行列の軸（単位ベクトル）と角度（0〜π）
export function axisAngle(M: readonly number[]): { w: number[]; th: number } {
  const c = Math.min(1, Math.max(-1, (M[0] + M[4] + M[8] - 1) / 2));
  const th = Math.acos(c);
  if (th < 1e-6) return { w: [0, 0, 0], th: 0 };
  if (th > Math.PI - 1e-3) {
    // 半回転: 軸の向きは対角から（符号は問わない）
    const d = [M[0], M[4], M[8]].map((v) => Math.sqrt(Math.max(0, (v + 1) / 2)));
    const k = d.indexOf(Math.max(...d));
    const w = [0, 0, 0];
    w[k] = d[k];
    for (let j = 0; j < 3; j++) if (j !== k) w[j] = (M[k * 3 + j] + M[j * 3 + k]) / (4 * d[k]);
    return { w, th };
  }
  const s = 2 * Math.sin(th);
  return { w: [(M[7] - M[5]) / s, (M[2] - M[6]) / s, (M[3] - M[1]) / s], th };
}

// 2 層回しの見分け: 1 つの面の手 move（L）の間に、キューブ全体（回している層を除く。カメラから見た回転 D）が、その手の軸（カメラでの向き
// axisCam: キューブの軸の正の向き）のまわりに手と反対に回った（L ＋ x = Rw。持ち替えてから回したのは手の間に回らない）
export function wideTurnSeen(move: number, D: readonly number[], axisCam: readonly number[], axisCos = 0.8, angleTol = (35 * Math.PI) / 180): boolean {
  const { q } = moveQuarters(move);
  const { w, th } = axisAngle(D);
  const cos = w[0] * axisCam[0] + w[1] * axisCam[1] + w[2] * axisCam[2];
  if (Math.abs(cos) < axisCos) return false;
  if (q === 2) return Math.abs(th - Math.PI) <= angleTol;
  // 回している層は正の向きのまわりに q、キューブ全体は −q
  const want = q === 1 ? -Math.PI / 2 : Math.PI / 2;
  return Math.abs(Math.sign(cos) * th - want) <= angleTol;
}

const SUFFIX = ["", "", "2", "'"];
// 組の表記。names は組の手の名前（キューブ固定でも持ち方基準でも同じ式: 名前の付け替えは回転なので）
export function groupLabel(names: string[]): string {
  const m = moveIndex(names[0]);
  if (names.length === 1) return `${FACES[OPPOSITE[moveFace(m)]]}w${SUFFIX[moveAmount(m)]}`;
  const { axis, q } = moveQuarters(m);
  // 真ん中の層は外の 2 層と反対に回る（軸の正の向きのまわりに −q）。M は L、E は D と同じ向き（正の向きのまわりに +1）、S は F と
  // 同じ向き（正の向きのまわりに −1）
  const k = (4 - q) % 4;
  const amt = axis === 2 ? (4 - k) % 4 : k;
  return `${"MES"[axis]}${SUFFIX[amt]}`;
}

// 手ごとの表記（組の最初の手は組の表記、組の 2 手目は空）
export function groupLabels(names: string[], groups: WideGroup[] | undefined): string[] {
  const out = [...names];
  for (const g of groups ?? []) {
    if (g.i + g.n > names.length) continue;
    out[g.i] = groupLabel(names.slice(g.i, g.i + g.n));
    for (let k = 1; k < g.n; k++) out[g.i + k] = "";
  }
  return out;
}

// 組の 2 手目（前の手と一緒に回す）か
export function joinedMoves(count: number, groups: WideGroup[] | undefined): boolean[] {
  const out = new Array<boolean>(count).fill(false);
  for (const g of groups ?? []) for (let k = 1; k < g.n; k++) if (g.i + k < count) out[g.i + k] = true;
  return out;
}

// 手数（中層回しの 2 手を 1 手に数える）
export function countMoves(count: number, groups: WideGroup[] | undefined): number {
  let n = count;
  for (const g of groups ?? []) if (g.i + g.n <= count) n -= g.n - 1;
  return n;
}
