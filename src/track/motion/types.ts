// 層の動きの追跡（240fps 前提の新しい設計。docs/history.md の「層の動きを直接測る」）の型。
// 1 フレームの読み（MotionFrame: 面ごとに読めたステッカーの ID と、回転途中の形で測った本体の姿勢・回している層の角度）から、
// 層が動き出してから止まるまでを 1 つの動き（LayerMotion）にし、手を立てる。DOM もカメラも知らない
import type { FrameResult } from "../../vision/pipeline";
import { gridSpin } from "../../vision/pipeline";

export interface MotionFace {
  slot: number; // カメラフレームの面（0 上 / 1 右 / 2 正面 / 3 下 / 4 左 / 5 背面）
  ids: number[]; // 9 マス（揃った状態での facelet 番号。-1 = 読めない）
  spin?: number; // 面の格子の画像の中の向き（度、−45〜45）
  held?: boolean; // 1 列・1 枚の面
  layer?: number[]; // 回している途中の層のマス（そのマスの ID は層の格子で読んだもの）
}

export interface MotionTurn {
  slot: number; // 回している層の外側の面（カメラフレーム）
  angle: number; // 層の外向きの法線のまわりに右手で（ラジアン、−π/4〜π/4。90° ごとの区別はない）。反時計回り（外から見て）が正
  normal: [number, number, number]; // 層の外向きの法線（カメラ座標 +x 右・+y 上・+z カメラ側）。フレームをまたいで同じ層かを見る
  markers: number; // 層に合ったマーカーの数
  err: number; // 層に合ったマーカーのずれの平均（マスの間隔に対する割合）
}

export interface MotionFrame {
  t: number;
  faces: MotionFace[];
  pose: boolean; // 本体の姿勢が求まった（回転途中の形を探した）フレーム
  turn: MotionTurn | null;
}

// 1 フレームの認識の結果を、層の動きの追跡の読みにする
export function motionFrame(t: number, r: FrameResult): MotionFrame {
  const faces = r.faces.map((f) => ({ slot: f.slot, ids: f.ids ? Array.from(f.ids) : new Array(9).fill(-1), spin: gridSpin(f.H), ...(f.held ? { held: true } : {}), ...(f.layer ? { layer: [...f.layer.cells] } : {}) }));
  const sh = r.shape;
  let turn: MotionTurn | null = null;
  if (sh?.turn) {
    const R = sh.R;
    const k = sh.turn.axis;
    const s = sh.turn.layer;
    turn = { slot: sh.turn.slot, angle: sh.turn.angle * s, normal: [R[k] * s, R[3 + k] * s, R[6 + k] * s], markers: sh.turn.markers, err: sh.turn.err };
  }
  return { t, faces, pose: !!sh, turn };
}

// 層の 1 つの動き（動き出してから止まるまで）
export interface LayerMotion {
  slot: number; // 回した層の外側の面（カメラフレーム。動きの間でいちばん多かったもの）
  normal: [number, number, number];
  quarters: number; // 法線のまわりに反時計回りの 1/4 回転の数（−2〜2。0 = 戻した・揺れただけ）
  start: number; // 回し始め（角度の動きを回す前の向きまで伸ばした時刻）
  end: number; // 回し終わり
  first: number; // 層の角度を最初に測れたフレームの時刻
  last: number; // 最後に測れたフレームの時刻
  frames: number; // 角度を測れたフレームの数
  outliers: number; // つながりから外れた読み（別の向き・跳び）
  cover: number; // 回し始めから回し終わりまでの角度のうち、測れた範囲の割合（0〜1）
  path: [number, number][]; // [時刻, 回し始めの向きからの角度（度）]
  // 量の確からしさ: 回した向きで次の 90° の倍数まで届いたか（ambiguous = 途中で切れて 90° と 180° の区別がつかない・戻した）
  sure: boolean;
  by?: "spin"; // 面の格子の向きの変わりで測った（カメラを向いた面の手。省けば回転途中の形で測った層の角度）
}
