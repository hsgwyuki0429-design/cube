// 写っているのに使えていない面（docs/history.md の「写っているのに使えていない面」）: liveMiss の LM_GAIN・LM_GAIN_ORACLE の部品。
// 本体は変えない。正解（精密解析の答えから作った状態と、読みに一番合うカメラの姿勢）を使って、
//   (1) 置き方の決まらないフレームで、どの読み（ライブの面・1 列の面・精密解析の検出）に「その面の層の外」のステッカーがあるかを数える
//   (2) 隣の面を正解の ID と向きで作って読みに足し、置き方が決まったら・検出した分を使えたらの上限を測る
import { NORMAL, VIEW, type Vec3, faceOfNormal, faceletAt, faceletGeometry } from "../../../src/cube/model";
import { EXPECT_ROT } from "../../../src/track/pieces/model";
import { CELL_TURN, type SightFace, isCenter } from "../../../src/track/sight";

export interface GainCalib {
  sign: number;
  phi0: number[];
}

// カメラの面のスロット s が姿勢 o で見せる面と、格子の回し方（liveMiss の SLOT_FACE と同じ）
export const SLOT_FACE2 = new Int8Array(24 * 6 * 2).fill(-1);
for (let o = 0; o < 24; o++)
  for (let s = 0; s < 6; s++) {
    const face = Math.floor(VIEW[(o * 6 + s) * 9 + 4] / 9);
    for (let r = 0; r < 4; r++) {
      let ok = true;
      for (let c = 0; c < 9 && ok; c++) {
        const p = VIEW[(o * 6 + s) * 9 + c];
        if (Math.floor(p / 9) !== face || CELL_TURN[r * 9 + c] !== p % 9) ok = false;
      }
      if (ok) {
        SLOT_FACE2[(o * 6 + s) * 2] = face;
        SLOT_FACE2[(o * 6 + s) * 2 + 1] = r;
      }
    }
  }

const add3 = (a: Vec3, b: Vec3, k = 1): Vec3 => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k];
const sub3 = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const POS = Array.from({ length: 54 }, (_, p) => faceletGeometry(p).pos);

// facelet p のキュービーが面 F の層にいるか
export const inLayer = (p: number, F: number) => POS[p][0] * NORMAL[F][0] + POS[p][1] * NORMAL[F][1] + POS[p][2] * NORMAL[F][2] === 1;

// 正解の状態 P（マス → ステッカーの ID）からステッカーの ID → マス
export function locOf(P: Uint8Array): Int16Array {
  const loc = new Int16Array(54).fill(-1);
  for (let p = 0; p < 54; p++) loc[P[p]] = p;
  return loc;
}

// 読みの面（main）の格子のマス c に見えている facelet（姿勢 o・スロット main.slot から）
const cellFacelet = (o: number, slot: number, c: number) => VIEW[(o * 6 + slot) * 9 + c];

// main の外枠の辺 k（0 上・1 右・2 下・3 左）の向こうにある隣の面を、正解の ID と向きで作る。cells: 入れるマスの facelet（null = 全部）
// 外枠は main の外枠を 1 面分ずらしたもの（隣の辺がぴったり重なる: liveFrame の touching）。格子の向きは main と同じ並び（開いた形）
export function neighborFace(main: SightFace, o: number, k: number, P: Uint8Array, turns: Int8Array, calib: GainCalib, want: ((p: number) => boolean) | null): { face: SightFace; nb: number } | null {
  if (main.quad?.length !== 8) return null;
  const mainFace = SLOT_FACE2[(o * 6 + main.slot) * 2];
  if (mainFace < 0) return null;
  const nM = NORMAL[mainFace];
  const p4 = POS[cellFacelet(o, main.slot, 4)];
  const colM = sub3(POS[cellFacelet(o, main.slot, 5)], p4);
  const rowM = sub3(POS[cellFacelet(o, main.slot, 7)], p4);
  const mid = [1, 5, 7, 3][k];
  const nN = sub3(POS[cellFacelet(o, main.slot, mid)], nM);
  const nb = faceOfNormal(nN);
  const neg = (v: Vec3): Vec3 => [-v[0], -v[1], -v[2]];
  const [rowN, colN] = k === 0 ? [nM, colM] : k === 1 ? [rowM, neg(nM)] : k === 2 ? [neg(nM), colM] : [rowM, nM];
  const fl: number[] = [];
  for (let c = 0; c < 9; c++) {
    const pos = add3(add3(nN, rowN, Math.floor(c / 3) - 1), colN, (c % 3) - 1);
    fl.push(faceletAt(pos, nN));
  }
  if (fl.some((p) => p < 0 || Math.floor(p / 9) !== nb)) return null;
  let rr = -1;
  for (let r = 0; r < 4; r++) if (fl.every((p, c) => CELL_TURN[r * 9 + c] === p % 9)) rr = r;
  if (rr < 0) return null;
  const ids = new Array<number>(9).fill(-1);
  const rot = new Array<number>(9).fill(-1);
  fl.forEach((p, c) => {
    if (want && !want(p)) return;
    const s = P[p];
    ids[c] = s;
    rot[c] = c === 4 ? (((((calib.phi0[nb] + calib.sign * turns[nb]) % 4) + 4) % 4) + rr) & 3 : (EXPECT_ROT[s * 54 + p] + rr) & 3;
  });
  if (ids.every((x) => x < 0)) return null;
  const q = main.quad;
  const d =
    k === 0 ? [q[0] - q[6], q[1] - q[7]] : k === 1 ? [q[2] - q[0], q[3] - q[1]] : k === 2 ? [q[6] - q[0], q[7] - q[1]] : [q[0] - q[2], q[1] - q[3]];
  const quad = q.map((v, i) => v + d[i & 1]);
  let slot = -1;
  for (let s = 0; s < 6; s++) if (SLOT_FACE2[(o * 6 + s) * 2] === nb) slot = s;
  return { face: { slot: slot < 0 ? main.slot : slot, ids, rot, quad }, nb };
}

// 置き方を決める面（センター 1 つ・直接読んだ）
export function centerFaceOf(faces: SightFace[]): SightFace | null {
  let best: SightFace | null = null;
  let n = -1;
  for (const f of faces) {
    if (f.held || f.quad?.length !== 8 || f.ids[4] < 0 || f.rot[4] < 0 || !isCenter(f.ids[4])) continue;
    const k = f.ids.filter((x) => x >= 0).length;
    if (k > n) {
      n = k;
      best = f;
    }
  }
  return best;
}
