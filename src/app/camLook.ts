// カメラの撮り方（シャッターの上限・明るさの目標・ライト。ネイティブのカメラだけ: FrameServer.swift の setLook）と、どれが一番よく読めるかの自動の比べ。
// 比べ（設定の「撮り方を自動で比べる」）は、ソルブごとに撮り方を替えて ROUNDS 回りし、読めたマーカーの数などを端末に残す。結果は書き出しにも入る
// （メタデータの camTrial）ので、終わってから 1 本送れば全部の表が届く。既定をどうするかは、その表を見て決める（アプリは勝手に選ばない）
import { decodeLat } from "../track/shape/latticeWire";

/** 明るさの決め方（シャッターの上限か、暗め） */
export const SHOTS = {
  auto: { label: "自動", maxShutter: 0, bias: 0 },
  s500: { label: "1/500 秒", maxShutter: 1 / 500, bias: 0 },
  s1000: { label: "1/1000 秒", maxShutter: 1 / 1000, bias: 0 },
  s2000: { label: "1/2000 秒", maxShutter: 1 / 2000, bias: 0 },
  dim: { label: "暗め", maxShutter: 0, bias: -1 },
};
/** ライトの強さ（0〜1） */
export const LIGHTS = {
  off: { label: "なし", torch: 0 },
  low: { label: "弱い", torch: 0.3 },
  mid: { label: "ふつう", torch: 0.6 },
  high: { label: "強い", torch: 1 },
};
export type Shot = keyof typeof SHOTS;
export type Light = keyof typeof LIGHTS;
/** 端末と書き出しに残す名前。ライトなしは明るさの決め方だけ */
export type CamLookName = Shot | `${Shot}+${Exclude<Light, "off">}`;
export interface CamLook {
  /** シャッターの上限（秒。0 = 撮る fps のまま = 1/250 秒ほど） */
  maxShutter: number;
  /** 明るさの目標（EV） */
  bias: number;
  /** ライトの強さ（0〜1）。計測の記録を取っている間だけ点ける（熱） */
  torch: number;
}
export const lookName = (shot: Shot, light: Light): CamLookName => (light === "off" ? shot : `${shot}+${light}`);
export function lookParts(name: CamLookName): { shot: Shot; light: Light } {
  const [shot, light = "off"] = name.split("+") as [Shot, Light?];
  return { shot, light };
}
export function camLook(name: CamLookName): CamLook {
  const { shot, light } = lookParts(name);
  return { maxShutter: SHOTS[shot].maxShutter, bias: SHOTS[shot].bias, torch: LIGHTS[light].torch };
}
export function lookLabel(name: CamLookName): string {
  const { shot, light } = lookParts(name);
  return SHOTS[shot].label + (light === "off" ? "" : `＋ライト（${LIGHTS[light].label}）`);
}
function isLook(v: unknown): v is CamLookName {
  if (typeof v !== "string") return false;
  const [shot, light = "off", more] = v.split("+");
  return Object.hasOwn(SHOTS, shot) && Object.hasOwn(LIGHTS, light) && more === undefined;
}

/** ソルブ 1 本の読み（回し始め〜止めるまで） */
export interface ReadScore {
  /** 1 枚に読めたマーカーの数 */
  markers: number;
  /** 読めたマーカーが 3 個以下だった枚数の割合（%） */
  few: number;
  /** 当てはめたキューブに合わなかったマーカーの割合（%） */
  off: number;
}
export interface TrialRow extends ReadScore {
  look: CamLookName;
  at: number; // 日時（ms）
  shutter?: number; // 止めたときのシャッター（秒）・ISO・点いていたライトの強さ（録画の間の平均）・熱
  iso?: number;
  torch?: number;
  thermal?: string;
}

export function readScore(data: readonly Float64Array[], offsetMs: number, from: number, to: number): ReadScore | null {
  let n = 0;
  let markers = 0;
  let few = 0;
  let off = 0;
  let fit = 0;
  for (const d of data)
    for (const f of decodeLat(d, offsetMs)) {
      if (f.t < from || f.t > to) continue;
      n++;
      markers += f.markers.length;
      if (f.markers.length <= 3) few++;
      off += f.out.outliers;
      fit += f.out.inliers;
    }
  return n ? { markers: markers / n, few: (100 * few) / n, off: off + fit ? (100 * off) / (off + fit) : 0 } : null;
}

// ---- 比べの順番 ----

/** 比べる撮り方 */
export const TRIAL_LOOKS: readonly CamLookName[] = ["auto", "s500", "s1000", "s1000+mid"];
export const ROUNDS = 4;
export const TRIAL_SOLVES = ROUNDS * TRIAL_LOOKS.length;
// 1 回りに 4 つを 1 度ずつ。並びは回りごとに替え、どの撮り方も早い番・遅い番（熱）に同じだけ来るようにする
const ORDER: CamLookName[][] = [
  ["auto", "s500", "s1000+mid", "s1000"],
  ["s500", "s1000", "auto", "s1000+mid"],
  ["s1000", "s1000+mid", "s500", "auto"],
  ["s1000+mid", "auto", "s1000", "s500"],
];
/** done 本を測り終えた次の撮り方（全部済んだら null） */
export const trialLook = (done: number): CamLookName | null => (done < TRIAL_SOLVES ? ORDER[Math.floor(done / TRIAL_LOOKS.length)][done % TRIAL_LOOKS.length] : null);

/** 撮り方ごとの平均。頼んだライトが点かなかったソルブは入れない */
export function trialTable(rows: readonly TrialRow[]): (ReadScore & { look: CamLookName; n: number })[] {
  return TRIAL_LOOKS.flatMap((look) => {
    const r = rows.filter((x) => x.look === look && (!camLook(look).torch || (x.torch ?? 0) > 0));
    const mean = (k: keyof ReadScore) => r.reduce((s, x) => s + x[k], 0) / r.length;
    return r.length ? [{ look, n: r.length, markers: mean("markers"), few: mean("few"), off: mean("off") }] : [];
  });
}

// ---- 端末に覚える ----

const LOOK_KEY = "cv-camlook";
const TRIAL_KEY = "cv-camtrial2"; // 比べる撮り方を替えたら、前の表と混ざらないように名前も替える
export interface CamTrial {
  on: boolean;
  rows: TrialRow[];
}
const read = (k: string): string | null => {
  try {
    return localStorage.getItem(k);
  } catch {
    return null;
  }
};
const write = (k: string, v: string): void => {
  try {
    localStorage.setItem(k, v);
  } catch {
    /* 覚えられなければ既定のまま */
  }
};

/** 設定の「シャッター」と「ライト」（既定は自動・なし） */
export const chosenLook = (): CamLookName => {
  const v = read(LOOK_KEY);
  return isLook(v) ? v : "auto";
};
export const setChosenLook = (n: CamLookName): void => write(LOOK_KEY, n);

export function camTrial(): CamTrial {
  try {
    const v = JSON.parse(read(TRIAL_KEY) ?? "") as CamTrial;
    if (Array.isArray(v.rows)) return { on: !!v.on, rows: v.rows.filter((r) => isLook(r.look)) };
  } catch {
    /* まだない */
  }
  return { on: false, rows: [] };
}
/** 比べを始める（前の結果が全部そろっていれば最初から。途中なら続きから）・やめる */
export function setTrialOn(on: boolean): void {
  const t = camTrial();
  write(TRIAL_KEY, JSON.stringify({ on, rows: on && t.rows.length >= TRIAL_SOLVES ? [] : t.rows }));
}
/** 次のソルブの撮り方 */
export function camLookNow(): CamLookName {
  const t = camTrial();
  return (t.on ? trialLook(t.rows.length) : null) ?? chosenLook();
}
/** 比べの途中のソルブを 1 本足す。全部そろったら比べを終える（true） */
export function addTrialRow(row: TrialRow): boolean {
  const t = camTrial();
  if (!t.on || row.look !== trialLook(t.rows.length)) return false;
  const rows = [...t.rows, row];
  const done = rows.length >= TRIAL_SOLVES;
  write(TRIAL_KEY, JSON.stringify({ on: !done, rows }));
  return done;
}
