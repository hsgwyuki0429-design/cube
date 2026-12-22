// アクセントの色（設定の「アクセントの色」: 次に回す手・今の画面・自己ベストなど）。どれも上に黒い文字が読める明るさ
export const ACCENTS = [
  ["yellow", "黄色", "#ffd60a"],
  ["amber", "琥珀色", "#ffb000"],
  ["orange", "オレンジ", "#ff8a1f"],
  ["pink", "ピンク", "#ff6fb5"],
  ["green", "緑", "#3ee07a"],
  ["cyan", "水色", "#3dd6ff"],
  ["lime", "ライム", "#c6f432"],
] as const;

export const accentColor = (accent: string): string => (ACCENTS.find(([id]) => id === accent) ?? ACCENTS[0])[2];
