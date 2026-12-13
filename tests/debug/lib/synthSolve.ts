// 合成のソルブ（層の動きの追跡を測る材料）: ランダムな手順を、視点・指・手ぶれ・回す速さを変えて高い fps で描き、フレームごとに
// 本当のこと（いま回している手と、その回り具合・カメラの向き）を添える。tests/debug/seqBench.debug.test.ts の場面の作り方を元に、
// 1 面だけ・2 面が映る低い視点と、実際のソルブに近い速さ（real）を足したもの。
// 描くのが重いので CACHE（フォルダ）に描いた画像を置ける（2 回目から描かない）
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { gunzipSync, gzipSync } from "node:zlib";
import { designOf, STICKERS } from "../../../src/aruco/design";
import { MOVE_NAMES, NORMAL, type Vec3, moveAmount, moveFace } from "../../../src/cube/model";
import type { CV } from "../../../src/vision/image";
import { type Sticker, applyMoveStickers, renderArucoCube, solvedStickers } from "../../arucoCube";
import type { Finger } from "../../render";

export interface SynthView {
  name: string;
  w: number;
  h: number;
  eye: Vec3;
}

// seqBench と同じ 5 つ（2〜3 面が映る）と、実機に多い 1 面・2 面の低い視点
export const SYNTH_VIEWS: SynthView[] = [
  { name: "near", w: 1280, h: 960, eye: [2.4, 2.4, 5.5] },
  { name: "far", w: 1280, h: 960, eye: [3, 2.6, 8.5] },
  { name: "tall", w: 720, h: 1280, eye: [1.5, 3, 8] },
  { name: "oblique", w: 1280, h: 720, eye: [4.2, 2, 4.8] },
  { name: "low", w: 1280, h: 720, eye: [1.8, 1.2, 6.5] },
  { name: "front", w: 1280, h: 720, eye: [0.3, 0.6, 7.5] }, // 正面だけ（上・右は映らない）
  { name: "front2", w: 1280, h: 720, eye: [0.4, 2.9, 7] }, // 正面と上
];

export type SynthSpeed = "normal" | "fast" | "real";

export interface SynthScene {
  seed: number;
  view: SynthView;
  speed: SynthSpeed;
  moves: number[];
  timing: { start: number; dur: number }[];
  rotations: { start: number; dur: number; dir: number }[];
  endT: number;
  fingerPhase: number;
  wobble: number;
  alg: string;
}

export function rng(seed: number) {
  let s = (seed * 2654435761) >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// 視点を縦の軸のまわりに回す（持ち替え y はカメラをキューブのまわりに回して描く）
export const orbit = (e: Vec3, a: number): Vec3 => [e[0] * Math.cos(a) + e[2] * Math.sin(a), e[1], -e[0] * Math.sin(a) + e[2] * Math.cos(a)];

// seed から場面を作る。views を渡すと seed で順に選ぶ（既定は SYNTH_VIEWS 全部）
export function synthScene(seed: number, o: { speed?: SynthSpeed; moves?: number; views?: SynthView[]; rot?: boolean } = {}): SynthScene {
  const r = rng(seed);
  const views = o.views ?? SYNTH_VIEWS;
  const view = views[seed % views.length];
  const speed = o.speed ?? "fast";
  const n = o.moves ?? 10;
  const moves: number[] = [];
  while (moves.length < n) {
    const m = Math.floor(r() * 18);
    const prev = moves[moves.length - 1];
    if (prev !== undefined && Math.floor(prev / 3) === Math.floor(m / 3)) continue;
    moves.push(m);
  }
  const lead = 300;
  const timing: { start: number; dur: number }[] = [];
  const rotations: { start: number; dur: number; dir: number }[] = [];
  let t = lead;
  for (let i = 0; i < moves.length; i++) {
    const half = moveAmount(moves[i]) === 2;
    // real: 速いソルブ（1/4 回転 60〜110ms・半回転 100〜170ms、手の間 0〜80ms、ときどき 200〜600ms 止まる）
    const dur = speed === "real" ? (half ? 100 + r() * 70 : 60 + r() * 50) : speed === "fast" ? 70 + r() * 70 : 110 + r() * 150;
    timing.push({ start: t, dur });
    const gap = speed === "real" ? (r() < 0.15 ? 200 + r() * 400 : r() * 80) : speed === "fast" ? r() * 120 : 60 + r() * 300;
    t += dur + gap;
    if (o.rot && i < moves.length - 1 && r() < 0.3) {
      const d = 220 + r() * 200;
      rotations.push({ start: t, dur: d, dir: r() < 0.5 ? 1 : -1 });
      t += d + 80 + r() * 150;
    }
  }
  const endT = t + 400;
  const fingerPhase = r() * 10;
  const wobble = 0.05 + r() * 0.15;
  return { seed, view, speed, moves, timing, rotations, endT, fingerPhase, wobble, alg: moves.map((m) => MOVE_NAMES[m]).join(" ") };
}

export interface CamBasis {
  eye: Vec3;
  right: Vec3;
  up: Vec3;
  fwd: Vec3; // カメラが見ている向き（カメラ座標の −z）
}

export interface FrameTruth {
  t: number;
  done: number; // 回し終えた手の数
  turning: { index: number; move: number; fraction: number } | null; // 回している手（fraction 0〜1）
  cam: CamBasis;
}

const subv = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const crossv = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a: Vec3): Vec3 => {
  const n = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / n, a[1] / n, a[2] / n];
};
export const dotv = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

export function camBasis(eye: Vec3): CamBasis {
  const fwd = unit(subv([0, 0, 0], eye));
  const right = unit(crossv(fwd, [0, 1, 0]));
  const up = crossv(right, fwd);
  return { eye, right, up, fwd };
}

// キューブ固定の向き（ワールド = キューブ固定。orient 0）をカメラ座標（+x 右・+y 上・+z カメラ側）に
export const toCam = (c: CamBasis, v: Vec3): Vec3 => [dotv(v, c.right), dotv(v, c.up), -dotv(v, c.fwd)];

// 面 f がカメラから見えているか（面の真ん中からカメラへの向きと法線の内積）
export function facing(c: CamBasis, f: number): number {
  const n = NORMAL[f] as Vec3;
  const center: Vec3 = [n[0] * 1.5, n[1] * 1.5, n[2] * 1.5];
  return dotv(n, unit(subv(c.eye, center)));
}

// 手の層の角度（面の外向きの法線のまわりに右手で、ラジアン）: 時計回りの 1/4 は −90°
export function truthAngle(move: number, fraction: number): number {
  const q = [1, 2, -1][moveAmount(move) - 1];
  return (-Math.PI / 2) * q * fraction;
}

export interface SynthFrame {
  img: { data: Uint8ClampedArray; width: number; height: number };
  truth: FrameTruth;
}

// 時刻 t のカメラの位置（手ぶれの揺れと、持ち替えの回転）
export function eyeAt(sc: SynthScene, t: number): Vec3 {
  const { eye } = sc.view;
  const ph = sc.fingerPhase;
  return orbit([eye[0] + sc.wobble * Math.sin(t / 310 + ph), eye[1] + sc.wobble * 0.6 * Math.sin(t / 470 + ph), eye[2]], sc.rotations.reduce((a, q) => a + ((q.dir * Math.PI) / 2) * Math.min(1, Math.max(0, (t - q.start) / q.dur)), 0));
}

// 場面を fps で描く（フレームごとに 1 枚ずつ返す。描いた画像は CACHE に置ける）
export function* synthFrames(cv: CV, sc: SynthScene, fps: number, o: { cache?: string; design?: string } = {}): Generator<SynthFrame> {
  const { w, h, eye } = sc.view;
  const design = designOf(o.design ?? STICKERS.arucoDesign);
  let st: Sticker[] = solvedStickers();
  let done = 0;
  const pitch = (75 * Math.min(w, h)) / 960 / (Math.hypot(...eye) / Math.hypot(2.4, 2.4, 5.5));
  if (o.cache) mkdirSync(o.cache, { recursive: true });
  for (let t = 0; t <= sc.endT; t += 1000 / fps) {
    while (done < sc.moves.length && t >= sc.timing[done].start + sc.timing[done].dur) st = applyMoveStickers(st, sc.moves[done++]);
    const cur = sc.timing[done];
    const turning = done < sc.moves.length && t >= cur.start ? { index: done, move: sc.moves[done], fraction: (t - cur.start) / cur.dur } : null;
    const ph = sc.fingerPhase;
    const fingers: Finger[] = [0.42, 0.58].map((x, i) => {
      const tip: [number, number] = [w * (x + 0.04 * Math.sin(t / 380 + i + ph)), h * 0.5 + pitch * (2.4 + 0.5 * Math.sin(t / 290 + i + ph))];
      return { a: [tip[0], tip[1] + pitch * 3.5], b: tip, width: pitch * 0.85 };
    });
    if (Math.sin(t / 700 + ph) > 0.6) {
      const tip: [number, number] = [w * (0.5 + 0.08 * Math.sin(t / 500 + ph)), h * 0.5 + pitch * 1.2];
      fingers.push({ a: [tip[0] - pitch * 3, tip[1] + pitch * 3], b: tip, width: pitch * 0.9 });
    }
    const e = eyeAt(sc, t);
    const file = o.cache ? `${o.cache}/${sc.view.name}-${sc.speed}-${sc.moves.length}-${sc.rotations.length}-${fps}-${sc.seed}-${Math.round(t * 10)}.gz` : null;
    const img =
      file && existsSync(file)
        ? { data: new Uint8ClampedArray(gunzipSync(readFileSync(file))), width: w, height: h }
        : renderArucoCube(cv as never, {
            width: w,
            height: h,
            stickers: st,
            orient: 0,
            eye: e,
            turn: turning ? { move: turning.move, fraction: turning.fraction, spread: Math.min(0.3, 1000 / fps / 2 / cur.dur) } : undefined,
            noise: 2.5,
            seed: Math.round(t) + sc.seed * 100000,
            scheme: "unique54",
            fingers,
            design,
          });
    if (file && !existsSync(file)) writeFileSync(file, gzipSync(img.data, { level: 1 }));
    yield { img, truth: { t, done, turning, cam: camBasis(e) } };
  }
}

// 手の面がカメラから見て「側面が映る」（回している層の側面のマスが、映っている隣の面にある）・「面だけ」・「映らない」のどれか
export function moveVisibility(c: CamBasis, move: number, minFacing = 0.15): "side" | "face" | "hidden" {
  const f = moveFace(move);
  const opp = (f + 3) % 6;
  const side = [0, 1, 2, 3, 4, 5].some((g) => g !== f && g !== opp && facing(c, g) > minFacing);
  if (side) return "side";
  return facing(c, f) > minFacing ? "face" : "hidden";
}

export const visibleFaces = (c: CamBasis, minFacing = 0.15) => [0, 1, 2, 3, 4, 5].filter((g) => facing(c, g) > minFacing).length;
