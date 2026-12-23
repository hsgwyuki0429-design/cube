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

// 地（背景）と、文字・線の色。明るい 6 色と暗い 6 色で、明るい色と暗い色の組み合わせならどれも読める（tests/accent.test.ts）
export const BASES = [
  ["white", "白", "#ffffff", false],
  ["cream", "クリーム", "#fff3d6", false],
  ["pink", "うすいピンク", "#ffdbe6", false],
  ["mint", "うすい緑", "#d3f5df", false],
  ["sky", "うすい水色", "#d3ebff", false],
  ["gray", "うすい灰色", "#dcdce0", false],
  ["black", "黒", "#000000", true],
  ["navy", "紺", "#101f4d", true],
  ["forest", "深い緑", "#0b3b2a", true],
  ["wine", "ワイン", "#57102a", true],
  ["purple", "紫", "#381560", true],
  ["brown", "こげ茶", "#40250f", true],
] as const;

export interface BasePick {
  paper: string;
  ink: string;
}

const base = (id: string) => BASES.find(([b]) => b === id);

/** 地か文字の色を選ぶ。どちらも明るい（暗い）色になって読めなくなるときは、もう片方を、選ぶ前のこちらの色に入れ替える */
export function pickBase(now: BasePick, key: keyof BasePick, id: string): BasePick {
  const other = key === "paper" ? "ink" : "paper";
  const clash = base(id)?.[3] === base(now[other])?.[3];
  return { ...now, [key]: id, ...(clash ? { [other]: now[key] } : {}) };
}

// 明るさの差（WCAG のコントラスト比）
const lum = (hex: string): number => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
export const contrast = (a: string, b: string): number => (Math.max(lum(a), lum(b)) + 0.05) / (Math.min(lum(a), lum(b)) + 0.05);

/** 画面に使う色。保存された値が分からない・読めない組み合わせなら白と黒 */
export function baseColors(pick: BasePick, accent: string): { paper: string; ink: string; onAccent: string; dark: boolean } {
  let p = base(pick.paper);
  let i = base(pick.ink);
  if (!p || !i || p[3] === i[3]) [p, i] = [base("white")!, base("black")!];
  return { paper: p[2], ink: i[2], onAccent: contrast(i[2], accentColor(accent)) >= 4.5 ? i[2] : "#000000", dark: p[3] };
}
