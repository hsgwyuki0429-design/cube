// 新しいソルブの前に合わせる、スマホの角度の目標（カメラが見下ろす角度。0° = 水平・90° = 真下）。その人の直近のソルブで 2 面がいちばん長く
// 見えた角度（Solve.bestDown）の中央の値。はじめは 45° を 2 本分混ぜ、1 本ごとのぶれで飛び回らないようにする（docs/history.md の「スマホの角度」）
import type { Solve } from "./storage";
import type { ViewAngle } from "../cube/viewAngle";

export const FIRST_DOWN = 45;
const FIRST_COUNT = 2;
const RECENT = 5;
export const FIT_DEG = 3; // これより近ければ合った
export const SHOW_DEG = 8; // これより離れているときだけ、合わせる画面を出す

// solves は新しい順
export function targetDown(solves: Pick<Solve, "bestDown">[]): number {
  const mine = solves.map((s) => s.bestDown).filter((x): x is number => x !== undefined);
  const xs = [...mine, ...new Array<number>(FIRST_COUNT).fill(FIRST_DOWN)].slice(0, RECENT).sort((a, b) => a - b);
  const m = xs.length >> 1;
  return Math.round(xs.length % 2 ? xs[m] : (xs[m - 1] + xs[m]) / 2);
}

// 計算の角度は持っているキューブから、センサーの角度は地面から測るので、動かす分だけをソルブ中の傾きに足す
export const bestDownOf = (phoneDown: number, a: Pick<ViewAngle, "now" | "best">): number => Math.round(Math.max(10, Math.min(80, phoneDown + a.best - a.now)));
