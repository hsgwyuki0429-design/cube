// ステッカーの中のマーカーの配置（大きさ・個数・暗いマスの色）。符号（codes.ts）とは別に選ぶ。
// 座標はステッカーの左上 = (0, 0)、右下 = (1, 1)。マーカーの辺 side は黒い枠を含む模様の辺（ステッカーの辺 = 1）。
// 今のステッカー（standard）は色の縁 8% の内側いっぱいに 1 個（辺 0.84）。小さくすると、空いた部分はステッカーの色になる。
// 本体の重い依存を持たない（印刷用スクリプト scripts/aruco-stickers.mjs に同じ値がある。tests/aruco.test.ts で照合）
import { type Lab, deltaE76, rgbToLab } from "../vision/color";
import { type StickerScheme, codesOf } from "./codes";
import { PRINT_COLORS } from "./palette";

export type Ink = "black" | "shade";

export interface StickerDesign {
  key: string;
  label: string;
  side: number; // マーカーの辺（ステッカーの辺 = 1）
  at: [number, number][]; // マーカーの中心
  ink: Ink; // 暗いマス（黒い枠を含む）: 黒 / ステッカーと同じ色の濃い色
  bare?: "but-centers" | "all" | "all54"; // 枠なしの模様だけ（センターだけ枠あり / 全部 / 全部で 54 枚とも違う形。codes.ts の BARE54_CODES・ALL54_CODES。読めるのは iPhone アプリの Swift だけ）
  anyLight?: true; // 明るいマスが面の色とは限らない（小さいシールは白や明るめの青でも刷る）: 写った色で読みを確かめない・色で補わない
}

export const INK_BLACK = "#1a1a1a"; // 印刷用 PDF の黒
export const SHADE = 0.35; // 濃い同色: 印刷色の各チャンネル × これ

const CENTER: [number, number][] = [[0.5, 0.5]];

const BASE: Omit<StickerDesign, "ink">[] = [
  { key: "standard", label: "現状（1 個・幅 1）", side: 0.84, at: CENTER },
  { key: "half", label: "1 個・幅 1/2", side: 0.42, at: CENTER },
  { key: "third", label: "1 個・幅 1/3", side: 0.28, at: CENTER },
];

export const DESIGNS: StickerDesign[] = [
  ...BASE.map((d) => ({ ...d, ink: "black" as const })),
  ...BASE.map((d) => ({ ...d, key: `${d.key}-shade`, label: `${d.label}・濃い同色`, ink: "shade" as const })),
];
export const STANDARD_DESIGN = DESIGNS[0];

// 小さいシール（黒い枠の外側の一辺 mm。枠の外に余白はなく、まわりはキューブ本体の色）。大きさを足す・変えるのはここだけ。
// 座標の「ステッカー」は、今の 16mm のステッカーの場所（本体の色が見えている所）と考える
const STICKER_MM = 16;
export const SMALL_MM = [12, 10.7, 9.5, 7.7, 6.7] as const;
const small = (mm: number, more: string): StickerDesign => ({ key: `mm${Math.round(mm * 10)}`, label: `${mm}mm（面積は今の ${Math.round((mm / 13.44) ** 2 * 100)}%${more}）`, side: mm / STICKER_MM, at: CENTER, ink: "black", anyLight: true });
// 枠なし（模様だけ）にした版（iPhone アプリだけ）。模様の一辺 = 枠ありの枠の外側の一辺
export const BARE_MM = 6.7;
export const SMALL_DESIGNS: StickerDesign[] = [
  ...SMALL_MM.map((mm) => small(mm, mm < 9 ? "・速い所は読めないかも" : "")),
  { ...small(BARE_MM, ""), key: "mm67c", label: `${BARE_MM}mm・枠はセンターだけ（iPhone アプリだけ）`, bare: "but-centers" },
  { ...small(BARE_MM, ""), key: "mm67n", label: `${BARE_MM}mm・枠なし（iPhone アプリだけ）`, bare: "all" },
  { ...small(BARE_MM, ""), key: "mm67a", label: `${BARE_MM}mm・枠なし・54 枚ぜんぶ違う模様（iPhone アプリだけ）`, bare: "all54" },
];

// キューブ当てはめ（src/track/shape・native/detect）はマーカーを今のシール（standard・一辺 13.4mm）の寸法で考える。小さいシールは、
// 当てはめに渡す前に四隅を真ん中を中心に広げて今の大きさに直す（Swift は LiveDetector.markerScale が検出のすぐ後で同じことをする）
export const markerScale = (d: StickerDesign): number => STANDARD_DESIGN.side / d.side;
export function growCorners(c: readonly number[], k: number): number[] {
  const x = (c[0] + c[2] + c[4] + c[6]) / 4;
  const y = (c[1] + c[3] + c[5] + c[7]) / 4;
  return c.map((v, i) => (i % 2 ? y + (v - y) * k : x + (v - x) * k));
}
export function standardSize<T extends { corners: number[]; side: number }>(ms: T[], d: StickerDesign): T[] {
  const k = markerScale(d);
  return k === 1 ? ms : ms.map((m) => ({ ...m, corners: growCorners(m.corners, k), side: m.side * k }));
}
// 知らない配置（消した 4 個の quad-half など）は黙って 1 個にせず止める（4 個の材料は c0d7c79 の版で測る）
export function designOf(key: string): StickerDesign {
  const d = DESIGNS.find((x) => x.key === key) ?? SMALL_DESIGNS.find((x) => x.key === key);
  if (!d) throw new Error(`ステッカーの配置 ${key} はない（4 個の配置は 2026-12-11 に消した。4 個の材料は c0d7c79 の版で測る）`);
  return d;
}

export const hexRgb = (h: string): [number, number, number] => [1, 3, 5].map((i) => Number.parseInt(h.slice(i, i + 2), 16)) as [number, number, number];

// 暗いマスの色（sRGB）
export function inkRgb(d: StickerDesign, face: number): [number, number, number] {
  if (d.ink === "black") return hexRgb(INK_BLACK);
  return hexRgb(PRINT_COLORS[face]).map((v) => Math.round(v * SHADE)) as [number, number, number];
}

const popcount = (x: number) => {
  let k = 0;
  while (x) (x &= x - 1), k++;
  return k;
};

// ID ごとの明るいマスの割合（枠を含む 5×5 のうち）。3×3 の符号のみ（4×4 の 54 種類は 6×6 の 16 ビットで近似しない）
function lightRate(scheme: StickerScheme): number[] {
  return codesOf(scheme).map((c) => popcount(c) / 25);
}

export interface DesignLook {
  colorArea: number; // ステッカーのうち印刷色（明るい色）の面積の割合（54 枚の平均）
  meanDeltaE: number; // 離れて見たときの平均色と印刷色の差（ΔE76、54 枚の平均）。小さいほど無地のステッカーに近い
  minPairDeltaE: number; // 6 色の平均色どうしの差の最小（見分けやすさ）
  pairs: { pair: string; dE: number }[]; // 紛れやすい組（白–黄・赤–橙・黄–橙）の差
}

// 離れて見た色: 線形の光で面積の割合に混ぜる
const toLinear = (v: number) => {
  const c = v / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
};
const toSrgb = (c: number) => Math.round(255 * (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055));
function mix(a: [number, number, number], b: [number, number, number], wa: number): Lab {
  const m = [0, 1, 2].map((k) => toSrgb(wa * toLinear(a[k]) + (1 - wa) * toLinear(b[k])));
  return rgbToLab(m[0], m[1], m[2]);
}

// 人に見える色（印刷色の面積・離れて見た色）。scheme の符号の明るいビットの数で ID ごとに計算する
export function designLook(d: StickerDesign, scheme: StickerScheme = "unique54"): DesignLook {
  const rates = lightRate(scheme);
  const n = rates.length;
  const faceOf = (id: number) => (scheme === "aruco12" ? id % 6 : Math.floor(id / 9));
  const markerArea = d.at.length * d.side * d.side;
  let area = 0;
  let dE = 0;
  const sums: Lab[] = Array.from({ length: 6 }, () => [0, 0, 0]);
  const counts = new Array(6).fill(0);
  for (let id = 0; id < n; id++) {
    const f = faceOf(id);
    const light = 1 - markerArea + markerArea * rates[id];
    area += light / n;
    const print = hexRgb(PRINT_COLORS[f]);
    const seen = mix(print, inkRgb(d, f), light);
    dE += deltaE76(seen, rgbToLab(...print)) / n;
    for (let k = 0; k < 3; k++) sums[f][k] += seen[k];
    counts[f]++;
  }
  const means = sums.map((s, f) => s.map((v) => v / counts[f]) as Lab);
  let minPair = Infinity;
  for (let i = 0; i < 6; i++) for (let j = i + 1; j < 6; j++) minPair = Math.min(minPair, deltaE76(means[i], means[j]));
  const names = ["白", "赤", "緑", "黄", "橙", "青"];
  const pairs = [
    [0, 3],
    [1, 4],
    [3, 4],
  ].map(([i, j]) => ({ pair: `${names[i]}–${names[j]}`, dE: deltaE76(means[i], means[j]) }));
  return { colorArea: area, meanDeltaE: dE, minPairDeltaE: minPair, pairs };
}

// 対応するステッカー: 各ステッカーに 54 種類（マスごとに違う 3×3 の符号）の色付き ArUco マーカーを、1 枚に大きいマーカー 1 個
// （standard。cubevision_unique54_designs.pdf の 2 ページ目・16mm。src/aruco/codes.ts・この DESIGNS）。ライブ・精密解析・スキャン・
// 開始と停止・デモの合成キューブまで同じ配置。記録（Solve.stickers）と書き出しに残す。
// 4 個の配置（quad-half）は 2026-12-11 に消した（docs/history.md の「4 個の配置を消した」。その前の版は c0d7c79）
// 小さいシール（SMALL_DESIGNS）は試し: ?sticker=mm67 か、設定の「開発・試し用」の「シールの大きさ」（端末の cv-sticker）で選ぶ。
// Worker には認識の設定（PipelineConfig.arucoDesign）で届く
export interface StickerChoice {
  stickers: "unique54";
  arucoDesign: string;
}
const STICKER_KEY = "cv-sticker";
const isChoice = (v: string | null): v is string => v === STANDARD_DESIGN.key || SMALL_DESIGNS.some((d) => d.key === v);
export function chosenSticker(): string {
  const q = typeof location === "undefined" ? null : new URLSearchParams(location.search).get("sticker");
  if (isChoice(q)) return q;
  try {
    const v = localStorage.getItem(STICKER_KEY);
    if (isChoice(v)) return v;
  } catch {
    // Node・Worker・端末に覚えられないときは今のシール
  }
  return STANDARD_DESIGN.key;
}
export function setChosenSticker(key: string): void {
  try {
    localStorage.setItem(STICKER_KEY, key);
  } catch {
    // 覚えられなくても次に URL で
  }
}
export const STICKERS: StickerChoice = {
  stickers: "unique54",
  get arucoDesign() {
    return chosenSticker();
  },
};
// 認識の設定（PipelineConfig の一部）: 符号・配置と検出器。専用の検出（src/aruco/quadDetect.ts。OpenCV を読み込まない）で読む
// （arucoQuad: true）。arucoQuad を省いたときの既定（usesQuad）は OpenCV のままなので、配置だけを指定したテスト・比較は OpenCV
export const stickerPipeline = (c: StickerChoice = STICKERS): StickerChoice & { arucoQuad: true } => ({ ...c, arucoQuad: true });
// テスト・比べる用: 配置を名前で（standard・half・third。消した 4 個の配置などの知らない名前は designOf が止める）
export const stickerPipelineOf = (key: string): { stickers: "unique54"; arucoDesign: string; arucoQuad: true } => ({ stickers: "unique54", arucoDesign: designOf(key).key, arucoQuad: true });
