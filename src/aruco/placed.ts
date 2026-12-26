// シールの貼った位置（ID ごとのマスの真ん中からのずれと傾き: src/track/shape/placement.ts）を端末に残す。覚えていなければ何も直さない。
// 覚えたときのシールの大きさと違う大きさを選んでいる間は使わない（貼り替えたら覚え直す）
import { chosenSticker } from "./design";

export interface Placed {
  sticker: string; // 覚えたときのシールの大きさ（design.ts の key）
  table: number[]; // ID ごとに 3 つ（右・下・傾き）
  learned: number; // 覚えた枚数（ほかは真ん中にまっすぐとみなす）
  date: string;
}
const KEY = "cv-placement";

export function savedPlacement(): Placed | null {
  try {
    const p = JSON.parse(localStorage.getItem(KEY) ?? "null") as Placed | null;
    if (p && p.sticker === chosenSticker() && Array.isArray(p.table) && p.table.length === 162 && p.table.every(Number.isFinite)) return p;
  } catch {
    // Node・Worker・こわれた値は、覚えていないのと同じ
  }
  return null;
}
export function savePlacement(p: Placed | null): void {
  try {
    if (p) localStorage.setItem(KEY, JSON.stringify(p));
    else localStorage.removeItem(KEY);
  } catch {
    // 端末に覚えられない
  }
}

// 覚えている間は、前に覚えた位置で直さない（写ったままの四隅から覚える）
let paused = false;
export const pausePlacement = (on: boolean): void => void (paused = on);
export const placementPaused = (): boolean => paused;
export const placementNow = (): number[] | undefined => (paused ? undefined : savedPlacement()?.table);
