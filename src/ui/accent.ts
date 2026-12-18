// アクセントの色（設定の「アクセントの色」: 次に回す手・今のブロック・自己ベストなど）。auto は見た目ごとの既定
// （ブルータリズムは黄色・ターミナル風は琥珀色・雑誌は赤）。赤のほかは黒い文字が読める明るさ（雑誌は文字の色に使う）
export const ACCENTS = [
  ["auto", "見た目に合わせる", ""],
  ["yellow", "黄色", "#ffd60a"],
  ["amber", "琥珀色", "#ffb000"],
  ["orange", "オレンジ", "#ff8a1f"],
  ["pink", "ピンク", "#ff6fb5"],
  ["green", "緑", "#3ee07a"],
  ["cyan", "水色", "#3dd6ff"],
  ["lime", "ライム", "#c6f432"],
  ["red", "赤", "#d11f2a"],
] as const;

export type AccentId = (typeof ACCENTS)[number][0];

// その見た目で使う色
export function accentColor(look: string, accent: string): string {
  const c = ACCENTS.find(([id]) => id === accent)?.[2];
  if (c) return c;
  return look === "terminal" ? "#ffb000" : look === "magazine" ? "#d11f2a" : "#ffd60a";
}
